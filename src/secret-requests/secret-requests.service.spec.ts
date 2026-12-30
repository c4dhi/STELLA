import { jest } from '@jest/globals';
import { BadRequestException, GoneException, NotFoundException } from '@nestjs/common';
import { SecretRequestsService } from './secret-requests.service.js';
import { hashSecretRequestToken } from './secret-request.util.js';

const TOKEN = 'tok-one-time-0123456789';

function make(overrides: Record<string, unknown> = {}) {
  const row: any = {
    id: 'sr1',
    userId: 'u1',
    tokenHash: hashSecretRequestToken(TOKEN),
    kind: 'TEMPLATE_KEYS',
    envVarTemplateId: 'e1',
    connectorId: null,
    agentTypeId: null,
    keys: ['OPENAI_API_KEY'],
    expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    cancelledAt: null,
    openedAt: null,
    filledAt: null,
    filledVia: null,
    keysSet: [],
    valuesEncrypted: null,
    consumedAt: null,
    consumedByAgentId: null,
    createdAt: new Date(),
    ...overrides,
  };
  const prisma = {
    secretRequest: {
      findUnique: jest.fn(async ({ where }: any) =>
        where.tokenHash === row.tokenHash || where.id === row.id ? { ...row } : null,
      ),
      // The claim: only an open, unexpired, unfilled row matches.
      updateMany: jest.fn(async ({ where, data }: any) => {
        const open =
          (where.filledAt !== null || row.filledAt === null) &&
          (where.cancelledAt !== null || row.cancelledAt === null) &&
          (!where.expiresAt || row.expiresAt > where.expiresAt.gt) &&
          (where.consumedAt !== null || row.consumedAt === null);
        if (!open) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
      update: jest.fn(async ({ data }: any) => Object.assign(row, data)),
      create: jest.fn(async ({ data }: any) => ({ ...row, ...data, id: 'sr2' })),
    },
    envVarTemplate: { findUnique: jest.fn(async () => ({ name: 'Keys', agentTypeId: 'at1' })) },
    connector: { findUnique: jest.fn(async () => ({ name: 'ELIAS' })) },
    agentType: { findUnique: jest.fn(async () => ({ name: 'STELLA V2', manifest: null })) },
    $transaction: jest.fn(async (fn: any) => fn(prisma)),
  };
  const encryption = {
    encrypt: jest.fn((v: unknown) => `enc:${Buffer.from(JSON.stringify(v)).toString('base64')}`),
    decrypt: jest.fn((v: string) => JSON.parse(Buffer.from(v.slice(4), 'base64').toString())),
  };
  const envVarTemplates = {
    update: jest.fn(async () => ({})),
    findOne: jest.fn(async () => ({ id: 'e1', name: 'Keys', agentTypeId: 'at1', variableKeys: [] })),
  };
  const connectors = { update: jest.fn(async () => ({})), get: jest.fn() };
  const userMessages = { createSecretsSetMessage: jest.fn(async () => undefined) };
  const service = new SecretRequestsService(
    prisma as any,
    encryption as any,
    envVarTemplates as any,
    connectors as any,
    userMessages as any,
  );
  return { service, row, prisma, envVarTemplates, connectors, userMessages };
}

describe('SecretRequestsService (#1078)', () => {
  it('fills a template once from a .env file and tells the owner, with key names only', async () => {
    const { service, row, envVarTemplates, userMessages } = make();
    const report = await service.fill(
      TOKEN,
      { envFile: 'OPENAI_API_KEY=sk-1\nEXTRA=x\n' },
      { via: 'browser', userId: 'u1', ip: '10.0.0.1', userAgent: 'test' },
    );
    expect(report).toEqual({
      keysSet: ['OPENAI_API_KEY', 'EXTRA'],
      ignored: [],
      extra: ['EXTRA'],
      missing: [],
      problems: [],
    });
    expect(envVarTemplates.update).toHaveBeenCalledWith('e1', 'u1', {
      variables: { OPENAI_API_KEY: 'sk-1', EXTRA: 'x' },
    });
    expect(row).toMatchObject({ filledVia: 'browser', filledIp: '10.0.0.1', keysSet: ['OPENAI_API_KEY', 'EXTRA'] });
    expect(userMessages.createSecretsSetMessage).toHaveBeenCalledWith('u1', {
      secretRequestId: 'sr1',
      targetName: 'Keys',
      keys: ['OPENAI_API_KEY', 'EXTRA'],
      via: 'browser',
    });
    expect(JSON.stringify(userMessages.createSecretsSetMessage.mock.calls)).not.toContain('sk-1');

    await expect(
      service.fill(TOKEN, { values: { OPENAI_API_KEY: 'sk-2' } }, { via: 'upload' }),
    ).rejects.toThrow(GoneException);
    expect(envVarTemplates.update).toHaveBeenCalledTimes(1);
  });

  it("answers someone else's link, or a wrong token, as not found", async () => {
    const { service } = make();
    await expect(service.pageForOwner(TOKEN, 'u2')).rejects.toThrow(NotFoundException);
    await expect(service.pageForOwner('wrong', 'u1')).rejects.toThrow(NotFoundException);
    await expect(
      service.fill(TOKEN, { values: { OPENAI_API_KEY: 'x' } }, { via: 'browser', userId: 'u2' }),
    ).rejects.toThrow(NotFoundException);
  });

  it('refuses an expired or replaced link', async () => {
    const expired = make({ expiresAt: new Date(Date.now() - 1000) });
    await expect(
      expired.service.fill(TOKEN, { values: { OPENAI_API_KEY: 'x' } }, { via: 'upload' }),
    ).rejects.toThrow(GoneException);
    const replaced = make({ cancelledAt: new Date() });
    await expect(
      replaced.service.fill(TOKEN, { values: { OPENAI_API_KEY: 'x' } }, { via: 'upload' }),
    ).rejects.toThrow(GoneException);
    expect(replaced.envVarTemplates.update).not.toHaveBeenCalled();
  });

  it('leaves the link open when nothing usable was given or the write is refused', async () => {
    const { service, row, envVarTemplates } = make();
    await expect(service.fill(TOKEN, { envFile: '# nothing\n' }, { via: 'upload' })).rejects.toThrow(
      BadRequestException,
    );
    expect(row.filledAt).toBeNull();

    envVarTemplates.update.mockRejectedValueOnce(new BadRequestException('TTS_SPEED must be a number') as never);
    await expect(
      service.fill(TOKEN, { values: { TTS_SPEED: 'fast' } }, { via: 'browser', userId: 'u1' }),
    ).rejects.toThrow('TTS_SPEED must be a number');
    expect(row.filledAt).toBeNull();
    expect(row.keysSet).toEqual([]);
  });

  it("sets a connector's token from the key named in the file", async () => {
    const { service, connectors } = make({
      kind: 'CONNECTOR_TOKEN',
      envVarTemplateId: null,
      connectorId: 'c1',
      keys: ['token'],
    });
    await service.fill(TOKEN, { envFile: 'A=1\nELIAS_TOKEN=tok-9\n', key: 'ELIAS_TOKEN' }, { via: 'upload' });
    expect(connectors.update).toHaveBeenCalledWith('c1', 'u1', { token: 'tok-9' });
  });

  it('holds a deploy override until one deploy of its agent type takes it', async () => {
    const { service, row } = make({
      kind: 'DEPLOY_OVERRIDE',
      envVarTemplateId: null,
      agentTypeId: 'at1',
      keys: ['DEEPGRAM_API_KEY'],
    });
    await expect(service.claimDeployOverride('sr1', 'u1', 'at1')).rejects.toThrow(/has not been filled in/);

    await service.fill(TOKEN, { envFile: 'DEEPGRAM_API_KEY=dg-1\nOTHER=x\n' }, { via: 'upload' });
    expect(row.valuesEncrypted).not.toContain('dg-1');
    expect(row.keysSet).toEqual(['DEEPGRAM_API_KEY']);

    await expect(service.claimDeployOverride('sr1', 'u2', 'at1')).rejects.toThrow(NotFoundException);
    await expect(service.claimDeployOverride('sr1', 'u1', 'at2')).rejects.toThrow(/not at2/);

    expect(await service.claimDeployOverride('sr1', 'u1', 'at1')).toEqual({ DEEPGRAM_API_KEY: 'dg-1' });
    await expect(service.claimDeployOverride('sr1', 'u1', 'at1')).rejects.toThrow(/already used/);

    // A deploy that failed gives it back; one that started drops the values.
    await service.releaseDeployOverride('sr1');
    expect(await service.claimDeployOverride('sr1', 'u1', 'at1')).toEqual({ DEEPGRAM_API_KEY: 'dg-1' });
    await service.finishDeployOverride('sr1', 'agent-1');
    expect(row).toMatchObject({ valuesEncrypted: null, consumedByAgentId: 'agent-1' });
  });

  it('asks a first link only for required env vars the template lacks, and tells secrets apart', async () => {
    const { service, prisma, envVarTemplates } = make();
    const manifest = {
      version: '2.0',
      metadata: { name: 'A', slug: 'a-agent', version: '1.0.0', description: 'a' },
      image: { dockerfile: 'Dockerfile' },
      env: {
        required: ['OPENAI_API_KEY', 'DEEPGRAM_API_KEY'],
        optional: [
          { name: 'TTS_SPEED', type: 'number' },
          { name: 'ELEVENLABS_API_KEY', type: 'secret' },
          { name: 'LEGACY_API_KEY' },
        ],
      },
    };
    prisma.agentType.findUnique.mockResolvedValue({ slug: 'a-agent', name: 'A', manifest } as never);
    envVarTemplates.findOne.mockResolvedValue({
      id: 'e1', name: 'Keys', agentTypeId: 'at1', variableKeys: ['DEEPGRAM_API_KEY'],
    } as never);

    // Optional secrets are left to an explicit keys list.
    expect(await service.missingTemplateSecrets('e1', 'u1')).toEqual(['OPENAI_API_KEY']);
    expect(
      await service.secretKeysFor('at1', ['TTS_SPEED', 'ELEVENLABS_API_KEY', 'LEGACY_API_KEY', 'CUSTOM']),
    ).toEqual(['ELEVENLABS_API_KEY', 'LEGACY_API_KEY', 'CUSTOM']);
  });

  it('asks for the secrets of the choice the template made', async () => {
    const { service, prisma, envVarTemplates } = make();
    const manifest = {
      version: '2.0',
      metadata: { name: 'A', slug: 'a-agent', version: '1.0.0', description: 'a' },
      image: { dockerfile: 'Dockerfile' },
      env: {
        optional: [
          { name: 'KIND', type: 'string', default: 'cloud' },
          { name: 'CLOUD_KEY', type: 'secret', when: { name: 'KIND', is: 'cloud' }, required: true },
          { name: 'OWN_URL', type: 'string', format: 'url', when: { name: 'KIND', is: 'own' }, required: true },
          { name: 'OWN_MODEL', type: 'string', when: { name: 'KIND', is: 'own' }, required: true },
        ],
      },
    };
    prisma.agentType.findUnique.mockResolvedValue({ slug: 'a-agent', name: 'A', manifest } as never);
    const template = { id: 'e1', name: 'Keys', agentTypeId: 'at1' };
    envVarTemplates.findOne.mockResolvedValue({ ...template, variableKeys: [], settings: {} } as never);
    expect(await service.missingTemplateSecrets('e1', 'u1')).toEqual(['CLOUD_KEY']);
    envVarTemplates.findOne.mockResolvedValue({ ...template, variableKeys: ['KIND'], settings: { KIND: 'own' } } as never);
    expect(await service.missingTemplateSecrets('e1', 'u1')).toEqual(['OWN_URL']);
  });

  it('previews a file without setting anything', async () => {
    const { service, row, envVarTemplates } = make();
    const report = await service.preview(TOKEN, 'u1', { envFile: 'OPENAI_API_KEY=sk-1\nbroken line\n' });
    expect(report).toEqual({
      keysSet: ['OPENAI_API_KEY'],
      ignored: [],
      extra: [],
      missing: [],
      problems: ['line 2: no "=" after the key'],
    });
    expect(envVarTemplates.update).not.toHaveBeenCalled();
    expect(row.filledAt).toBeNull();
  });

  it('skips typed values whose name is not an env var name', async () => {
    const { service, envVarTemplates } = make();
    const report = await service.fill(
      TOKEN,
      { values: { OPENAI_API_KEY: 'sk-1', 'bad name=': 'x' } },
      { via: 'browser', userId: 'u1' },
    );
    expect(report.keysSet).toEqual(['OPENAI_API_KEY']);
    expect(report.problems).toEqual(['"bad name=" is not a variable name']);
    expect((envVarTemplates.update.mock.calls[0] as any[])[2]).toEqual({ variables: { OPENAI_API_KEY: 'sk-1' } });
  });

  it('asks a deploy override only for env vars the agent type declares', async () => {
    const { service, prisma } = make();
    prisma.agentType.findUnique.mockResolvedValue({
      slug: 'a-agent',
      name: 'A',
      manifest: {
        version: '2.0',
        metadata: { name: 'A', slug: 'a-agent', version: '1.0.0', description: 'a' },
        image: { dockerfile: 'Dockerfile' },
        env: { required: ['OPENAI_API_KEY'], optional: [{ name: 'TTS_SPEED', type: 'number' }] },
      },
    } as never);
    await expect(service.issueForDeploy('u1', 'at1', ['OPENAI_API_KEY', 'NOT_DECLARED'])).rejects.toThrow(
      'NOT_DECLARED is not an env var this agent type declares',
    );
    await expect(service.issueForDeploy('u1', 'at1', ['OPENAI_API_KEY'])).resolves.toMatchObject({
      kind: 'deploy',
      keys: ['OPENAI_API_KEY'],
    });
    prisma.agentType.findUnique.mockResolvedValue(null as never);
    await expect(service.issueForDeploy('u1', 'gone', ['A'])).rejects.toBeInstanceOf(NotFoundException);
  });

  it('says an unknown agent type is not found, rather than that every key is a secret', async () => {
    const { service, prisma } = make();
    prisma.agentType.findUnique.mockResolvedValue(null as never);
    await expect(service.secretKeysFor('gone', ['TTS_SPEED'])).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lets a filled deploy override wait an hour for its deploy, then drops its values', async () => {
    const filledAt = new Date(Date.now() - 61 * 60 * 1000);
    const { service, row, prisma } = make({
      kind: 'DEPLOY_OVERRIDE',
      envVarTemplateId: null,
      agentTypeId: 'at1',
      filledAt,
      valuesEncrypted: 'enc:' + Buffer.from('{"A":"1"}').toString('base64'),
    });
    await expect(service.claimDeployOverride('sr1', 'u1', 'at1')).rejects.toThrow('has not been filled in (expired)');
    expect(row.valuesEncrypted).toBeNull();
    expect(row.consumedAt).toBeNull();

    (prisma.secretRequest as any).updateMany = jest.fn(async () => ({ count: 2 }));
    const now = new Date();
    expect(await service.dropStaleOverrides(now)).toBe(2);
    expect((prisma.secretRequest as any).updateMany).toHaveBeenCalledWith({
      where: {
        kind: 'DEPLOY_OVERRIDE',
        valuesEncrypted: { not: null },
        filledAt: { lt: new Date(now.getTime() - 60 * 60 * 1000) },
      },
      data: { valuesEncrypted: null },
    });
  });
});
