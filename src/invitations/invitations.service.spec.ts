import { jest } from '@jest/globals';
// InvitationsService pulls in LiveKitService / AuthService whose transitive deps
// are ESM-only (livekit-server-sdk) and trip ts-jest. create() only needs a stub
// of each, so cut those module subtrees at the boundary.
jest.mock('../livekit/livekit.service', () => ({ LiveKitService: class {} }));
jest.mock('../auth/auth.service', () => ({ AuthService: class {} }));
jest.mock('livekit-server-sdk', () => ({ TokenVerifier: class {}, AccessToken: class {} }));

import { InvitationsService } from './invitations.service.js';

type SessionRow = {
  id: string;
  status: 'ACTIVE' | 'CLOSING' | 'CLOSED';
  room?: { id: string } | null;
  firstAgentMessageAt?: Date | null;
};

function setup(session: SessionRow) {
  const prisma: any = {
    session: {
      findUnique: jest.fn(async () => session),
      update: jest.fn(async () => ({})),
    },
    surveyRun: { findFirst: jest.fn(async () => null) },
    invitation: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: any) => ({
        id: 'inv1',
        token: 'tok',
        ...data,
      })),
    },
  };
  const livekit: any = {};
  const authService: any = {};
  const configService: any = { get: jest.fn(() => 'http://localhost:8080') };
  const eventEmitter: any = { emit: jest.fn() };
  const service = new InvitationsService(
    prisma,
    livekit,
    authService,
    configService,
    eventEmitter,
  );
  return { service, prisma, eventEmitter };
}

describe('InvitationsService.create — max-duration cap propagation (#198)', () => {
  const activeSession: SessionRow = {
    id: 's1',
    status: 'ACTIVE',
    room: { id: 'r1' },
    firstAgentMessageAt: null,
  };

  it('propagates an invitation cap onto the session and announces the change', async () => {
    const { service, prisma, eventEmitter } = setup(activeSession);

    await service.create('s1', { maxSessionDurationSeconds: 600 } as any);

    expect(prisma.invitation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ maxSessionDurationSeconds: 600 }),
      }),
    );
    // Agent hasn't spoken yet → no re-anchor; onAgentMessage will stamp it.
    expect(prisma.session.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: { maxSessionDurationSeconds: 600 },
    });
    expect(eventEmitter.emit).toHaveBeenCalledWith('session.cap-changed', { sessionId: 's1' });
  });

  it('re-anchors the budget to NOW when the agent has already spoken (mid-session re-invite)', async () => {
    // The cap is applied after the agent first spoke long ago. Measuring the new cap
    // from that stale anchor would make it already-exhausted and instantly close the
    // live session — so the budget must restart from now.
    const stale = new Date(Date.now() - 60 * 60 * 1000); // 1h ago
    const { service, prisma, eventEmitter } = setup({
      ...activeSession,
      firstAgentMessageAt: stale,
    });

    await service.create('s1', { maxSessionDurationSeconds: 600 } as any);

    const updateArg = prisma.session.update.mock.calls[0][0];
    expect(updateArg.where).toEqual({ id: 's1' });
    expect(updateArg.data.maxSessionDurationSeconds).toBe(600);
    expect(updateArg.data.firstAgentMessageAt).toBeInstanceOf(Date);
    // Re-anchored to ~now, not the stale 1h-ago timestamp.
    expect(updateArg.data.firstAgentMessageAt.getTime()).toBeGreaterThan(stale.getTime());
    expect(eventEmitter.emit).toHaveBeenCalledWith('session.cap-changed', { sessionId: 's1' });
  });

  it('leaves the session uncapped and silent when no cap is supplied', async () => {
    const { service, prisma, eventEmitter } = setup(activeSession);

    await service.create('s1', {} as any);

    expect(prisma.invitation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ maxSessionDurationSeconds: null }),
      }),
    );
    expect(prisma.session.update).not.toHaveBeenCalled();
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });
});

describe('InvitationsService.getByToken — public-link participants (#213)', () => {
  function withInvitation(isPublic: boolean) {
    const { service, prisma } = setup({ id: 's1', status: 'ACTIVE' });
    prisma.invitation.findUnique = jest.fn(async () => ({
      token: 'tok',
      status: 'PENDING',
      expiresAt: new Date(Date.now() + 3_600_000),
      participantName: 'user-12345',
      customMessage: 'Welcome',
      participant: null,
      session: { id: 's1', name: 'S', status: 'ACTIVE', project: { isPublic } },
    }));
    return service;
  }

  it('says when the invitation came from a public link, whose participant name is generated', async () => {
    await expect(withInvitation(true).getByToken('tok')).resolves.toMatchObject({
      customMessage: 'Welcome',
      fromPublicLink: true,
    });
  });

  it('says so too when it is a personal invitation', async () => {
    await expect(withInvitation(false).getByToken('tok')).resolves.toMatchObject({ fromPublicLink: false });
  });
});

describe('InvitationsService — who starts the conversation (#277)', () => {
  // Templates hold the variable encrypted; here a template is just its plain vars.
  const TEMPLATES: Record<string, Record<string, string>> = {
    starts: { OPENAI_API_KEY: 'k', STELLA_CONVERSATION_STARTS: 'agent' },
    plain: { OPENAI_API_KEY: 'k' },
  };

  function resolver(opts: { agent?: any; lastAgentConfig?: unknown; owner?: string }) {
    const prisma: any = {
      agentInstance: { findFirst: jest.fn(async () => opts.agent ?? null) },
      session: {
        findUnique: jest.fn(async () => ({ lastAgentConfig: opts.lastAgentConfig ?? null, projectId: 'p1' })),
      },
      projectMembership: { findFirst: jest.fn(async () => (opts.owner ? { userId: opts.owner } : null)) },
    };
    const envVarTemplates: any = {
      resolveEnvVars: jest.fn(async (templateId: string | null, userId: string | null, manual?: Record<string, string>) => {
        if (templateId && !userId) throw new Error('no user');
        if (templateId && !TEMPLATES[templateId]) throw new Error('gone');
        return { merged: { ...(templateId ? TEMPLATES[templateId] : {}), ...(manual ?? {}) } };
      }),
    };
    const encryption: any = { decrypt: jest.fn((cipher: string) => JSON.parse(cipher)) };
    const service = new InvitationsService(prisma, {} as any, {} as any, {} as any, {} as any, envVarTemplates, encryption, {} as any);
    return {
      envVarTemplates,
      startsFor: (id: string) => (service as any).conversationStartsFor(id) as Promise<string>,
    };
  }

  it("reads the newest agent's template, as its deployer", async () => {
    const { startsFor, envVarTemplates } = resolver({
      agent: { envVarTemplateId: 'starts', manualEnvVarsEncrypted: null, deployedByUserId: 'u1' },
    });
    await expect(startsFor('s1')).resolves.toBe('agent');
    expect(envVarTemplates.resolveEnvVars).toHaveBeenCalledWith('starts', 'u1', undefined);
  });

  it("the deploy's own env vars win over the template, as on the pod", async () => {
    const { startsFor } = resolver({
      agent: {
        envVarTemplateId: 'starts',
        manualEnvVarsEncrypted: JSON.stringify({ STELLA_CONVERSATION_STARTS: 'participant' }),
        deployedByUserId: 'u1',
      },
    });
    await expect(startsFor('s1')).resolves.toBe('participant');
  });

  it('unset keeps the old screen', async () => {
    const { startsFor } = resolver({ agent: { envVarTemplateId: 'plain', manualEnvVarsEncrypted: null, deployedByUserId: 'u1' } });
    await expect(startsFor('s1')).resolves.toBe('participant');
  });

  it('an older agent without a recorded deployer reads the template as the project owner', async () => {
    const { startsFor, envVarTemplates } = resolver({
      agent: { envVarTemplateId: 'starts', manualEnvVarsEncrypted: null, deployedByUserId: null },
      owner: 'owner-1',
    });
    await expect(startsFor('s1')).resolves.toBe('agent');
    expect(envVarTemplates.resolveEnvVars).toHaveBeenCalledWith('starts', 'owner-1', undefined);
  });

  it("before any agent is deployed, reads what a public session's spawn will get", async () => {
    const fromTemplate = resolver({ lastAgentConfig: { envVarTemplateId: 'starts', deployedByUserId: 'owner-1', envVars: {} } });
    await expect(fromTemplate.startsFor('s1')).resolves.toBe('agent');
    const fromEnvVars = resolver({
      lastAgentConfig: { envVarTemplateId: 'plain', deployedByUserId: 'owner-1', envVars: { STELLA_CONVERSATION_STARTS: 'agent' } },
    });
    await expect(fromEnvVars.startsFor('s1')).resolves.toBe('agent');
    // After a pause the saved config holds the deploy's own vars encrypted.
    const paused = resolver({
      lastAgentConfig: {
        envVarTemplateId: 'plain',
        deployedByUserId: 'owner-1',
        manualEnvVarsEncrypted: JSON.stringify({ STELLA_CONVERSATION_STARTS: 'agent' }),
      },
    });
    await expect(paused.startsFor('s1')).resolves.toBe('agent');
  });

  it('with nothing to read, or a template that is gone, keeps the old screen and does not fail the join', async () => {
    await expect(resolver({}).startsFor('s1')).resolves.toBe('participant');
    const gone = resolver({ agent: { envVarTemplateId: 'deleted', manualEnvVarsEncrypted: null, deployedByUserId: 'u1' } });
    await expect(gone.startsFor('s1')).resolves.toBe('participant');
  });
});

describe('InvitationsService — participant codes setting', () => {
  function joining(project: { showParticipantCodes: boolean } | null) {
    const { service, prisma } = setup({ id: 's1', status: 'ACTIVE' });
    const invitation = {
      id: 'inv1',
      token: 'tok',
      sessionId: 's1',
      status: 'PENDING',
      expiresAt: new Date(Date.now() + 3_600_000),
      participantName: 'user-12345',
      session: { id: 's1', status: 'ACTIVE', room: { livekitRoomName: 'room' }, project },
      participant: { id: 'p1', identity: 'i1', name: 'user-12345', leftAt: new Date(), lastSeenAt: null },
    };
    prisma.invitation.findUnique = jest.fn(async () => invitation);
    prisma.invitation.updateMany = jest.fn(async () => ({ count: 1 }));
    prisma.$transaction = async (fn: any) => fn(prisma);
    prisma.participant = {
      create: jest.fn(async () => ({ id: 'p1', identity: 'i1', name: 'user-12345' })),
      update: jest.fn(async () => ({})),
    };
    Object.assign(service as any, {
      livekit: { createToken: jest.fn(async () => 'lk'), getPublicServerUrl: () => 'ws://lk' },
      authService: { generateParticipantToken: () => 'jwt' },
      conversationStartsFor: jest.fn(async () => 'participant'),
    });
    return { service, invitation, prisma };
  }

  it('refuses the slower of two accepts at the same moment', async () => {
    const { service, prisma } = joining(null);
    // The invitation was PENDING when read, but somebody else has it by now.
    prisma.invitation.updateMany.mockImplementation(async () => ({ count: 0 }));
    await expect(service.accept('tok', {} as any)).rejects.toThrow('already been used');
  });

  it.each([true, false])('tells a joining participant the project setting (%s)', async (shows) => {
    const { service } = joining({ showParticipantCodes: shows });
    await expect(service.accept('tok', {} as any)).resolves.toMatchObject({ showParticipantCodes: shows });
  });

  it('tells a rejoining participant too', async () => {
    const { service, invitation } = joining({ showParticipantCodes: true });
    invitation.status = 'ACCEPTED';
    await expect(service.rejoin('tok')).resolves.toMatchObject({ showParticipantCodes: true });
  });

  it('shows no codes for a session without a project', async () => {
    const { service } = joining(null);
    await expect(service.accept('tok', {} as any)).resolves.toMatchObject({ showParticipantCodes: false });
  });
});
