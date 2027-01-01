import * as path from 'path';
import { loadAgentDirectory } from '../agent-package/agent-directory.js';
import { manifestToAgentTypeData } from '../agent-package/manifest-mapper.js';
import { parseAgentManifest, type AgentManifest } from '../agent-package/schemas/agent-manifest.schema.js';
import { jest } from '@jest/globals';
import { ConfigService } from '@nestjs/config';
import type { AgentTypeService } from '../agent-type/agent-type.service.js';

// Real ES module namespace objects are frozen, so an auto-mock of a bare
// `import * as childProcess from 'child_process'` can't be reassigned per-test
// the way `jest.mock('child_process')` + `exec`
// worked under CJS. Mock the module before importing the service under test,
// per Jest's documented ESM mocking pattern, and use these fns directly.
const exec = jest.fn();
const execSync = jest.fn();
jest.unstable_mockModule('child_process', () => ({ exec, execSync }));

const { AgentImageService } = await import('./agent-image.service.js');

describe('AgentImageService.checkContainerdHealth', () => {
  const agentTypeService = {} as AgentTypeService;
  const originalK8sEnv = process.env.KUBERNETES_SERVICE_HOST;

  function makeService(env: Record<string, string | undefined>): AgentImageService {
    const config = new ConfigService();
    jest.spyOn(config, 'get').mockImplementation((key: string, defaultValue?: unknown) => {
      return env[key] ?? defaultValue;
    });
    return new AgentImageService(config, agentTypeService);
  }

  beforeEach(() => {
    jest.clearAllMocks();
    // execSync is called by the constructor's checkDockerSocket(); make it succeed by default.
    execSync.mockReturnValue(Buffer.from(''));
  });

  afterEach(() => {
    if (originalK8sEnv === undefined) {
      delete process.env.KUBERNETES_SERVICE_HOST;
    } else {
      process.env.KUBERNETES_SERVICE_HOST = originalK8sEnv;
    }
  });

  it('returns ok when CONTAINER_RUNTIME is not k3s (local dev)', async () => {
    delete process.env.KUBERNETES_SERVICE_HOST;
    const svc = makeService({ NODE_ENV: 'local' });

    await expect(svc.checkContainerdHealth()).resolves.toEqual({ ok: true });
    expect(exec).not.toHaveBeenCalled();
  });

  it('returns ok when CONTAINER_RUNTIME=none even if NODE_ENV=production', async () => {
    process.env.KUBERNETES_SERVICE_HOST = '10.0.0.1';
    const svc = makeService({ NODE_ENV: 'production', CONTAINER_RUNTIME: 'none' });

    await expect(svc.checkContainerdHealth()).resolves.toEqual({ ok: true });
    expect(exec).not.toHaveBeenCalled();
  });

  it('returns ok when k3s ctr version succeeds', async () => {
    process.env.KUBERNETES_SERVICE_HOST = '10.0.0.1';
    exec.mockImplementation(
      (_cmd: string, _opts: unknown, cb: (err: Error | null, stdout: string, stderr: string) => void) => {
        cb(null, 'Client version', '');
      },
    );
    const svc = makeService({ NODE_ENV: 'production', CONTAINER_RUNTIME: 'k3s' });

    await expect(svc.checkContainerdHealth()).resolves.toEqual({ ok: true });
    expect(exec).toHaveBeenCalledWith(
      'k3s ctr version',
      expect.objectContaining({ timeout: 5000 }),
      expect.any(Function),
    );
  });

  it('returns ok=false with error when k3s ctr version fails', async () => {
    process.env.KUBERNETES_SERVICE_HOST = '10.0.0.1';
    exec.mockImplementation(
      (_cmd: string, _opts: unknown, cb: (err: Error | null, stdout: string, stderr: string) => void) => {
        cb(new Error('connect: connection refused'), '', '');
      },
    );
    const svc = makeService({ NODE_ENV: 'production', CONTAINER_RUNTIME: 'k3s' });

    await expect(svc.checkContainerdHealth()).resolves.toEqual({
      ok: false,
      error: 'connect: connection refused',
    });
  });
});

describe('AgentImageService.pruneOldConfigImages', () => {
  const agentTypeService = {} as AgentTypeService;
  const originalK8sEnv = process.env.KUBERNETES_SERVICE_HOST;

  const config = {
    imageName: 'stella-v2-agent',
    dockerfilePath: 'agents/stella-v2-agent/Dockerfile',
    contextPath: '.',
    tag: 'latest',
  };

  // Newest first, matching `docker images` ordering.
  const ALL_TAGS = [
    'stella-v2-agent:cfg-111111111111',
    'stella-v2-agent:cfg-222222222222',
    'stella-v2-agent:cfg-333333333333',
    'stella-v2-agent:cfg-444444444444',
    'stella-v2-agent:cfg-555555555555',
    'stella-v2-agent:cfg-666666666666',
  ];

  let issued: string[];

  function makeService(env: Record<string, string | undefined> = {}): AgentImageService {
    const configService = new ConfigService();
    jest.spyOn(configService, 'get').mockImplementation((key: string, defaultValue?: unknown) => {
      return env[key] ?? defaultValue;
    });
    return new AgentImageService(configService, agentTypeService);
  }

  /** Route each shell command to a canned result, recording every command issued. */
  function routeExec(router: (cmd: string) => { stdout?: string; error?: Error }): void {
    exec.mockImplementation(
      (cmd: string, optsOrCb: unknown, maybeCb?: unknown) => {
        issued.push(cmd);
        const cb = (typeof optsOrCb === 'function' ? optsOrCb : maybeCb) as (
          err: Error | null,
          stdout: string,
          stderr: string,
        ) => void;
        const result = router(cmd);
        if (result.error) {
          cb(result.error, '', '');
        } else {
          // jest.mock('child_process') strips exec's util.promisify.custom symbol, so
          // promisify() resolves the FIRST callback value rather than { stdout, stderr }.
          // Hand it the object shape the service destructures.
          cb(null, { stdout: result.stdout ?? '', stderr: '' } as never, '');
        }
      },
    );
  }

  function removedImages(): string[] {
    return issued
      .filter((cmd) => cmd.startsWith('docker rmi '))
      .map((cmd) => cmd.slice('docker rmi '.length).trim());
  }

  beforeEach(() => {
    jest.clearAllMocks();
    issued = [];
    delete process.env.KUBERNETES_SERVICE_HOST;
    execSync.mockReturnValue(Buffer.from(''));
  });

  afterEach(() => {
    if (originalK8sEnv === undefined) {
      delete process.env.KUBERNETES_SERVICE_HOST;
    } else {
      process.env.KUBERNETES_SERVICE_HOST = originalK8sEnv;
    }
  });

  it('keeps the newest N tags and removes the rest', async () => {
    routeExec((cmd) => {
      if (cmd.startsWith('docker images --filter=reference=')) return { stdout: ALL_TAGS.join('\n') + '\n' };
      if (cmd.startsWith('kubectl get pods')) return { stdout: 'stella-v2-agent:cfg-111111111111\npostgres:16-alpine\n' };
      return { stdout: '' };
    });

    const svc = makeService({ NODE_ENV: 'local', AGENT_IMAGE_KEEP_VERSIONS: '3' });
    await (svc as any).pruneOldConfigImages(config, 'stella-v2-agent:cfg-111111111111');

    expect(removedImages()).toEqual([
      'stella-v2-agent:cfg-444444444444',
      'stella-v2-agent:cfg-555555555555',
      'stella-v2-agent:cfg-666666666666',
    ]);
  });

  it('never removes a tag a live pod still references', async () => {
    // A pod is still pinned to the OLDEST tag - the auto-pause/wake case.
    routeExec((cmd) => {
      if (cmd.startsWith('docker images --filter=reference=')) return { stdout: ALL_TAGS.join('\n') + '\n' };
      if (cmd.startsWith('kubectl get pods')) {
        return { stdout: 'stella-v2-agent:cfg-111111111111\nstella-v2-agent:cfg-666666666666\n' };
      }
      return { stdout: '' };
    });

    const svc = makeService({ NODE_ENV: 'local', AGENT_IMAGE_KEEP_VERSIONS: '3' });
    await (svc as any).pruneOldConfigImages(config, 'stella-v2-agent:cfg-111111111111');

    expect(removedImages()).not.toContain('stella-v2-agent:cfg-666666666666');
    expect(removedImages()).toEqual([
      'stella-v2-agent:cfg-444444444444',
      'stella-v2-agent:cfg-555555555555',
    ]);
  });

  it('normalises docker.io/library/ prefixes when matching in-use images', async () => {
    routeExec((cmd) => {
      if (cmd.startsWith('docker images --filter=reference=')) return { stdout: ALL_TAGS.join('\n') + '\n' };
      if (cmd.startsWith('kubectl get pods')) {
        return { stdout: 'docker.io/library/stella-v2-agent:cfg-555555555555\n' };
      }
      return { stdout: '' };
    });

    const svc = makeService({ NODE_ENV: 'local', AGENT_IMAGE_KEEP_VERSIONS: '3' });
    await (svc as any).pruneOldConfigImages(config, 'stella-v2-agent:cfg-111111111111');

    expect(removedImages()).not.toContain('stella-v2-agent:cfg-555555555555');
  });

  it('removes nothing when the in-use set cannot be determined', async () => {
    routeExec((cmd) => {
      if (cmd.startsWith('docker images --filter=reference=')) return { stdout: ALL_TAGS.join('\n') + '\n' };
      return { error: new Error('command not found') };
    });

    const svc = makeService({ NODE_ENV: 'local', AGENT_IMAGE_KEEP_VERSIONS: '3' });
    await (svc as any).pruneOldConfigImages(config, 'stella-v2-agent:cfg-111111111111');

    expect(removedImages()).toEqual([]);
  });

  it('asks only for pods in its own namespace, which is all its role allows', async () => {
    routeExec((cmd) => {
      if (cmd.startsWith('docker images --filter=reference=')) return { stdout: ALL_TAGS.join('\n') + '\n' };
      if (cmd.startsWith("kubectl get pods -n 'stella-test' ")) {
        return { stdout: 'stella-v2-agent:cfg-666666666666\n' };
      }
      return { error: new Error('pods is forbidden at the cluster scope') };
    });

    const svc = makeService({ NODE_ENV: 'local', AGENT_IMAGE_KEEP_VERSIONS: '3', KUBERNETES_NAMESPACE: 'stella-test' });
    await (svc as any).pruneOldConfigImages(config, 'stella-v2-agent:cfg-111111111111');

    expect(issued.some((cmd) => cmd.startsWith('docker ps'))).toBe(false);
    expect(issued.some((cmd) => cmd.startsWith('docker rmi stella-v2-agent:cfg-555555555555'))).toBe(true);
    expect(issued.some((cmd) => cmd.startsWith('docker rmi stella-v2-agent:cfg-666666666666'))).toBe(false);
  });

  it("removes nothing in production when the cluster doesn't answer, though Docker does", async () => {
    process.env.KUBERNETES_SERVICE_HOST = '10.0.0.1';
    routeExec((cmd) => {
      if (cmd.startsWith('docker images --filter=reference=')) return { stdout: ALL_TAGS.join('\n') + '\n' };
      if (cmd.startsWith('docker ps')) return { stdout: 'redis:7-alpine\n' };
      return { error: new Error('connection refused') };
    });

    const svc = makeService({ NODE_ENV: 'production', CONTAINER_RUNTIME: 'k3s', AGENT_IMAGE_KEEP_VERSIONS: '3' });
    await (svc as any).pruneOldConfigImages(config, 'stella-v2-agent:cfg-111111111111');

    expect(removedImages()).toEqual([]);
    expect(issued.some((cmd) => cmd.includes('images rm'))).toBe(false);
  });

  it('does nothing when the tag count is within the retention limit', async () => {
    routeExec((cmd) => {
      if (cmd.startsWith('docker images --filter=reference=')) return { stdout: ALL_TAGS.slice(0, 3).join('\n') + '\n' };
      return { stdout: '' };
    });

    const svc = makeService({ NODE_ENV: 'local', AGENT_IMAGE_KEEP_VERSIONS: '3' });
    await (svc as any).pruneOldConfigImages(config, 'stella-v2-agent:cfg-111111111111');

    expect(removedImages()).toEqual([]);
    expect(issued.some((cmd) => cmd.startsWith('kubectl'))).toBe(false);
  });

  it('never force-removes images', async () => {
    routeExec((cmd) => {
      if (cmd.startsWith('docker images --filter=reference=')) return { stdout: ALL_TAGS.join('\n') + '\n' };
      if (cmd.startsWith('kubectl get pods')) return { stdout: 'stella-v2-agent:cfg-111111111111\n' };
      return { stdout: '' };
    });

    const svc = makeService({ NODE_ENV: 'local', AGENT_IMAGE_KEEP_VERSIONS: '3' });
    await (svc as any).pruneOldConfigImages(config, 'stella-v2-agent:cfg-111111111111');

    expect(issued.some((cmd) => cmd.includes('rmi -f') || cmd.includes('--force'))).toBe(false);
  });

  it('also removes from containerd in production', async () => {
    process.env.KUBERNETES_SERVICE_HOST = '10.0.0.1';
    routeExec((cmd) => {
      if (cmd.startsWith('docker images --filter=reference=')) return { stdout: ALL_TAGS.join('\n') + '\n' };
      if (cmd.includes('kubectl get pods')) return { stdout: 'stella-v2-agent:cfg-111111111111\n' };
      return { stdout: '' };
    });

    const svc = makeService({ NODE_ENV: 'production', CONTAINER_RUNTIME: 'k3s', AGENT_IMAGE_KEEP_VERSIONS: '3' });
    await (svc as any).pruneOldConfigImages(config, 'stella-v2-agent:cfg-111111111111');

    expect(issued).toContain('k3s ctr images rm docker.io/library/stella-v2-agent:cfg-444444444444');
    expect(removedImages()).toContain('stella-v2-agent:cfg-444444444444');
  });
});

describe('AgentImageService.resolveAgentImage', () => {
  const originalK8sEnv = process.env.KUBERNETES_SERVICE_HOST;

  function makeService(record: Record<string, unknown> | null): InstanceType<typeof AgentImageService> {
    const configService = new ConfigService();
    jest.spyOn(configService, 'get').mockImplementation((_key: string, defaultValue?: unknown) => defaultValue);
    const agentTypeService = {
      findBySlug: jest.fn(async () => record),
    } as unknown as AgentTypeService;
    return new AgentImageService(configService, agentTypeService);
  }

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.KUBERNETES_SERVICE_HOST;
    // No Docker socket: built-ins resolve to their pre-built :latest without building.
    execSync.mockImplementation(() => {
      throw new Error('no docker');
    });
  });

  afterEach(() => {
    if (originalK8sEnv === undefined) {
      delete process.env.KUBERNETES_SERVICE_HOST;
    } else {
      process.env.KUBERNETES_SERVICE_HOST = originalK8sEnv;
    }
  });

  /** An AgentType row as the seed or upload stores it. */
  function row(manifest: AgentManifest, extra: Record<string, unknown>) {
    return { ...manifestToAgentTypeData(manifest, null), ...extra };
  }
  const builtIn = (slug: string) =>
    row(loadAgentDirectory(path.join(process.cwd(), 'agents', slug)).manifest, {
      isBuiltIn: true,
      validationStatus: 'APPROVED',
    });
  const upload = (extra: Record<string, unknown>, image: Record<string, unknown> = { dockerfile: 'Dockerfile' }) => {
    const manifest = parseAgentManifest({
      version: '2.0',
      metadata: { name: 'ELIAS', slug: 'elias-interviewer', version: '1.0.0', description: 'e' },
      image,
    }).manifest!;
    return row(manifest, { isBuiltIn: false, ...extra });
  };

  it('starts a built-in with the command its manifest declares', async () => {
    const svc = makeService(builtIn('stella-v2-agent'));
    await expect(svc.resolveAgentImage('stella-v2-agent')).resolves.toEqual({
      image: 'stella-v2-agent:latest',
      command: ['python', '-m', 'stella_v2_agent'],
    });
  });

  it('runs the image CMD of a built-in that declares no command', async () => {
    const svc = makeService(builtIn('stella-light-agent'));
    await expect(svc.resolveAgentImage('stella-light-agent')).resolves.toEqual({
      image: 'stella-light-agent:latest',
      command: undefined,
    });
  });

  it('runs an approved uploaded agent from its built image with the image CMD', async () => {
    const svc = makeService(upload({ validationStatus: 'APPROVED', imageUrl: 'elias-interviewer:1.0.0' }));
    await expect(svc.resolveAgentImage('elias-interviewer')).resolves.toEqual({
      image: 'elias-interviewer:1.0.0',
      command: undefined,
    });
  });

  it('starts an upload with its declared command', async () => {
    const svc = makeService(
      upload(
        { validationStatus: 'APPROVED', imageUrl: 'elias-interviewer:1.0.0' },
        { dockerfile: 'Dockerfile', command: ['python', 'main.py'] },
      ),
    );
    await expect(svc.resolveAgentImage('elias-interviewer')).resolves.toEqual({
      image: 'elias-interviewer:1.0.0',
      command: ['python', 'main.py'],
    });
  });

  it('refuses an uploaded agent that was rejected (restart / wake path)', async () => {
    const svc = makeService(upload({ validationStatus: 'REJECTED', imageUrl: 'elias-interviewer:1.0.0' }));
    await expect(svc.resolveAgentImage('elias-interviewer')).rejects.toThrow(/rejected/);
  });

  it('runs an unreviewed upload (who may deploy it is decided before this)', async () => {
    const svc = makeService(upload({ validationStatus: 'PENDING', imageUrl: 'mine:0.1.0' }));
    await expect(svc.resolveAgentImage('mine')).resolves.toMatchObject({ image: 'mine:0.1.0' });
  });

  it('refuses an uploaded agent with no build', async () => {
    const svc = makeService(upload({ validationStatus: 'APPROVED', imageUrl: null }));
    await expect(svc.resolveAgentImage('elias-interviewer')).rejects.toThrow(/no built image/);
  });

  it('refuses an unknown slug', async () => {
    const svc = makeService(null);
    await expect(svc.resolveAgentImage('nope')).rejects.toThrow(/Unknown agent type/);
  });
});
