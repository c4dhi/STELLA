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
  const manifestOf = (starts?: 'agent' | 'participant') => ({
    version: '2.0',
    metadata: { name: 'A', slug: 'a-agent', version: '1.0.0', description: 'a' },
    image: { dockerfile: 'Dockerfile' },
    ...(starts ? { conversation: { starts } } : {}),
  });
  const typeRow = (starts?: 'agent' | 'participant') => ({ slug: 'a-agent', manifest: manifestOf(starts) });

  function resolver(opts: { agent?: any; lastAgentConfig?: unknown; typeBySlug?: any }) {
    const prisma: any = {
      agentInstance: { findFirst: jest.fn(async () => opts.agent ?? null) },
      session: { findUnique: jest.fn(async () => ({ lastAgentConfig: opts.lastAgentConfig ?? null })) },
      agentType: { findUnique: jest.fn(async () => opts.typeBySlug ?? null) },
    };
    const service = new InvitationsService(prisma, {} as any, {} as any, {} as any, {} as any);
    return { prisma, startsFor: (id: string) => (service as any).conversationStartsFor(id) as Promise<string> };
  }

  it("follows the newest agent's type", async () => {
    const { startsFor, prisma } = resolver({ agent: { agentType: 'a-agent', agentTypeRef: typeRow('agent') } });
    await expect(startsFor('s1')).resolves.toBe('agent');
    expect(prisma.agentInstance.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { sessionId: 's1' }, orderBy: { createdAt: 'desc' } }),
    );
  });

  it('an agent type that declares nothing waits for the participant', async () => {
    const { startsFor } = resolver({ agent: { agentType: 'a-agent', agentTypeRef: typeRow() } });
    await expect(startsFor('s1')).resolves.toBe('participant');
  });

  it('before any agent is deployed, reads the type an on-demand session will spawn', async () => {
    const { startsFor, prisma } = resolver({ lastAgentConfig: { agentType: 'a-agent' }, typeBySlug: typeRow('agent') });
    await expect(startsFor('s1')).resolves.toBe('agent');
    expect(prisma.agentType.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { slug: 'a-agent' } }));
  });

  it('with no agent and nothing saved, keeps today\'s behaviour', async () => {
    const { startsFor, prisma } = resolver({});
    await expect(startsFor('s1')).resolves.toBe('participant');
    expect(prisma.agentType.findUnique).not.toHaveBeenCalled();
  });
});
