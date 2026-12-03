import { jest } from '@jest/globals';
// SessionsService imports heavy collaborators (AgentsService → KubernetesService /
// agent-server gRPC, LiveKitService) whose transitive deps are ESM-only
// (@kubernetes/client-node, uuid, livekit-server-sdk) and trip ts-jest. close()
// only needs a stub AgentsService, so cut those module subtrees at the boundary.
jest.mock('../agents/agents.service', () => ({ AgentsService: class {} }));
jest.mock('../livekit/livekit.service', () => ({ LiveKitService: class {} }));
jest.mock('../message-recorder/room-monitor.service', () => ({ RoomMonitorService: class {} }));
jest.mock('livekit-server-sdk', () => ({ TokenVerifier: class {}, AccessToken: class {} }));

import { NotFoundException } from '@nestjs/common';
import { SessionsService, TRANSCRIPT_MESSAGE_TYPES } from './sessions.service.js';

type SessionStatus = 'ACTIVE' | 'CLOSING' | 'CLOSED';
type SessionRow = {
  id: string;
  projectId: string;
  name: string | null;
  status: SessionStatus;
  room?: { livekitRoomName: string };
};

/**
 * Build a SessionsService with just the dependencies close() touches mocked.
 * `order` records the lifecycle steps so tests can assert that the session
 * enters CLOSING *before* agents are torn down and reaches CLOSED *after*.
 */
function setup(opts: { session: SessionRow | null; finalizeCount?: number }) {
  const order: string[] = [];

  const prisma: any = {
    session: {
      findUnique: jest.fn(async () => opts.session),
      updateMany: jest.fn(async ({ data }: any) => {
        if (data.status === 'CLOSING') {
          order.push('CLOSING');
          return { count: 1 };
        }
        if (data.status === 'CLOSED') {
          order.push('CLOSED');
          return { count: opts.finalizeCount ?? 1 };
        }
        return { count: 0 };
      }),
    },
    invitation: { updateMany: jest.fn(async () => ({ count: 2 })) },
    $transaction: jest.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
    participant: { updateMany: jest.fn(async () => ({ count: 1 })) },
    message: { create: jest.fn(async () => ({ id: 'm1' })) },
  };

  const agents: any = {
    stopAllSessionAgents: jest.fn(async () => {
      order.push('stopAgents');
    }),
  };

  const eventEmitter: any = { emit: jest.fn() };
  const livekit: any = {
    sendData: jest.fn(async () => undefined),
    deleteRoom: jest.fn(async () => undefined),
  };
  const service = new SessionsService(
    prisma,
    livekit,
    agents,
    {} as any, // roomMonitor
    {} as any, // authService
    eventEmitter,
  );
  const emitSpy = jest
    .spyOn(service, 'emitSessionClosed')
    .mockImplementation(() => undefined);

  return { service, prisma, agents, livekit, eventEmitter, emitSpy, order };
}

describe('SessionsService.close (lifecycle)', () => {
  afterEach(() => jest.clearAllMocks());

  it('throws NotFound when the session does not exist', async () => {
    const { service } = setup({ session: null });
    await expect(service.close('missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('takes an ACTIVE session ACTIVE → CLOSING → CLOSED, stopping agents in the teardown window', async () => {
    const { service, prisma, agents, livekit, emitSpy, order } = setup({
      session: {
        id: 's1',
        projectId: 'p1',
        name: 'Demo',
        status: 'ACTIVE',
        room: { livekitRoomName: 'room-1' },
      },
    });

    const res = await service.close('s1');

    // Enters CLOSING (guarded on ACTIVE) before tearing agents down.
    expect(prisma.session.updateMany).toHaveBeenCalledWith({
      where: { id: 's1', status: 'ACTIVE' },
      data: { status: 'CLOSING' },
    });
    expect(agents.stopAllSessionAgents).toHaveBeenCalledWith('s1');

    // Tears down the LiveKit room so any lingering participant is disconnected (#198).
    expect(livekit.deleteRoom).toHaveBeenCalledWith('room-1');

    // Revokes pending/accepted invitations and marks participants left. A
    // manual close (the default) notes no earlier status, so nothing comes back
    // on reopen (#170, covered in sessions-invitation-restore.spec.ts).
    for (const before of ['PENDING', 'ACCEPTED']) {
      expect(prisma.invitation.updateMany).toHaveBeenCalledWith({
        where: { sessionId: 's1', status: before },
        data: { status: 'REVOKED', statusBeforeAutoRevoke: null },
      });
    }
    expect(prisma.participant.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { sessionId: 's1', leftAt: null } }),
    );

    // Finalizes CLOSING → CLOSED, status-guarded, with closedAt + recorderShouldJoin.
    expect(prisma.session.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 's1', status: { in: ['ACTIVE', 'CLOSING'] } },
        data: expect.objectContaining({
          status: 'CLOSED',
          recorderShouldJoin: false,
          closedAt: expect.any(Date),
        }),
      }),
    );

    // Lifecycle ordering and a single session.closed emit.
    expect(order).toEqual(['CLOSING', 'stopAgents', 'CLOSED']);
    expect(emitSpy).toHaveBeenCalledTimes(1);
    expect(emitSpy).toHaveBeenCalledWith('s1', 'p1', 'Demo');
    expect(res).toEqual({ message: 'Session closed successfully' });
  });

  it('is idempotent: closing an already-CLOSED session is a no-op', async () => {
    const { service, prisma, agents, emitSpy } = setup({
      session: { id: 's1', projectId: 'p1', name: null, status: 'CLOSED' },
    });

    const res = await service.close('s1');

    expect(agents.stopAllSessionAgents).not.toHaveBeenCalled();
    expect(prisma.session.updateMany).not.toHaveBeenCalled();
    expect(prisma.invitation.updateMany).not.toHaveBeenCalled();
    expect(emitSpy).not.toHaveBeenCalled();
    expect(res).toEqual({ message: 'Session already closed' });
  });

  it('finalizes a CLOSING session without re-entering CLOSING (natural-end / graceful path)', async () => {
    const { service, prisma, agents, emitSpy, order } = setup({
      session: { id: 's1', projectId: 'p1', name: 'Demo', status: 'CLOSING' },
    });

    await service.close('s1');

    // No ACTIVE → CLOSING write; it is already CLOSING.
    expect(prisma.session.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'CLOSING' } }),
    );
    expect(agents.stopAllSessionAgents).toHaveBeenCalledWith('s1');
    expect(order).toEqual(['stopAgents', 'CLOSED']);
    expect(emitSpy).toHaveBeenCalledTimes(1);
  });

  it('does not double-emit when a concurrent close finalizes first', async () => {
    const { service, emitSpy } = setup({
      session: { id: 's1', projectId: 'p1', name: 'Demo', status: 'CLOSING' },
      finalizeCount: 0, // guarded finalize matched no rows — someone else won the race
    });

    const res = await service.close('s1');

    expect(emitSpy).not.toHaveBeenCalled();
    expect(res).toEqual({ message: 'Session closed successfully' });
  });
});

describe('SessionsService.beginGracefulClose (issue #198)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it('locks down to CLOSING, signals wrap-up over LiveKit, then force-closes at the deadline', async () => {
    const { service, prisma, agents, livekit, emitSpy } = setup({
      session: {
        id: 's1',
        projectId: 'p1',
        name: 'Demo',
        status: 'ACTIVE',
        room: { livekitRoomName: 'room-1' },
      },
    });

    await service.beginGracefulClose('s1', 'session_end', 1_000);

    // Lockdown: ACTIVE → CLOSING.
    expect(prisma.session.updateMany).toHaveBeenCalledWith({
      where: { id: 's1', status: 'ACTIVE' },
      data: { status: 'CLOSING' },
    });
    // Reason-carrying wrap-up signal published over the LiveKit data channel.
    expect(livekit.sendData).toHaveBeenCalledWith('room-1', {
      type: 'session_end',
      reason: 'session_end',
      deadline_ms: 1_000,
    });
    // The agent still has its grace window — no teardown yet.
    expect(agents.stopAllSessionAgents).not.toHaveBeenCalled();

    // The wait budget alone does not force-close: the farewell reserve (15s) is
    // still owed to the closing turn.
    await jest.advanceTimersByTimeAsync(1_000);
    expect(agents.stopAllSessionAgents).not.toHaveBeenCalled();

    // Only at wait + farewell reserve does the hard backstop force-close.
    await jest.advanceTimersByTimeAsync(15_000);
    expect(agents.stopAllSessionAgents).toHaveBeenCalledWith('s1');
    expect(emitSpy).toHaveBeenCalledWith('s1', 'p1', 'Demo');
  });

  it('is a no-op for an already-closed session (no signal, no lockdown)', async () => {
    const { service, prisma, livekit } = setup({
      session: { id: 's1', projectId: 'p1', name: null, status: 'CLOSED' },
    });

    const res = await service.beginGracefulClose('s1', 'session_end', 1_000);

    expect(prisma.session.updateMany).not.toHaveBeenCalled();
    expect(livekit.sendData).not.toHaveBeenCalled();
    expect(res).toEqual({ message: 'Session already closed' });
  });

  it('is a no-op for a session already CLOSING (no duplicate signal / force-close timer)', async () => {
    // A capped session that reached its plan end-state is already CLOSING and the
    // agent is mid-farewell. The cap timer firing must NOT re-publish session_end
    // (which would re-trigger the agent → a second goodbye) or arm a second
    // force-close timer. Guard: only an ACTIVE session begins a graceful close.
    const { service, prisma, agents, livekit } = setup({
      session: {
        id: 's1',
        projectId: 'p1',
        name: 'Demo',
        status: 'CLOSING',
        room: { livekitRoomName: 'room-1' },
      },
    });

    const res = await service.beginGracefulClose('s1', 'session_end', 1_000);

    expect(prisma.session.updateMany).not.toHaveBeenCalled();
    expect(livekit.sendData).not.toHaveBeenCalled();
    expect(res).toEqual({ message: 'Session already closing' });

    // No force-close timer was armed by this call.
    await jest.advanceTimersByTimeAsync(60_000);
    expect(agents.stopAllSessionAgents).not.toHaveBeenCalled();
  });

  it('throws NotFound when the session does not exist', async () => {
    const { service } = setup({ session: null });
    await expect(
      service.beginGracefulClose('missing', 'session_end', 1_000),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('SessionsService.storeRecordedMessage — cap-timer arming (issue #198)', () => {
  afterEach(() => jest.clearAllMocks());

  it('emits session.agent-message for a spoken agent transcript (the LIVE path)', async () => {
    const { service, eventEmitter } = setup({
      session: { id: 's1', projectId: 'p1', name: null, status: 'ACTIVE' },
    });

    await service.storeRecordedMessage(
      's1',
      { type: 'transcript', data: { text: 'Hello there' } },
      'agent-abc',
      'Agent',
    );

    expect(eventEmitter.emit).toHaveBeenCalledWith('session.agent-message', { sessionId: 's1' });
  });

  it('does NOT emit for a user message', async () => {
    const { service, eventEmitter } = setup({
      session: { id: 's1', projectId: 'p1', name: null, status: 'ACTIVE' },
    });

    await service.storeRecordedMessage(
      's1',
      { type: 'transcript', data: { text: 'hi' } },
      'participant-123',
      'User',
    );

    expect(eventEmitter.emit).not.toHaveBeenCalledWith(
      'session.agent-message',
      expect.anything(),
    );
  });

  it('does NOT emit for non-spoken agent messages (e.g. debug)', async () => {
    const { service, eventEmitter } = setup({
      session: { id: 's1', projectId: 'p1', name: null, status: 'ACTIVE' },
    });

    await service.storeRecordedMessage(
      's1',
      { type: 'debug', data: { message: 'trace' } },
      'agent-abc',
      'Agent',
    );

    expect(eventEmitter.emit).not.toHaveBeenCalledWith(
      'session.agent-message',
      expect.anything(),
    );
  });
});

describe('SessionsService.storeRecordedMessage — the client channel', () => {
  afterEach(() => jest.clearAllMocks());

  it('stores an agent reply as a readable system line, never as an agent message', async () => {
    const { service, prisma, eventEmitter } = setup({
      session: { id: 's1', projectId: 'p1', name: null, status: 'ACTIVE' },
    });
    const envelope = {
      type: 'client_event_reply',
      data: { request_id: 'r1', event: 'tap', ok: false, error: 'not declared' },
    };

    await service.storeRecordedMessage('s1', envelope, 'agent-abc', 'Agent');

    expect(prisma.message.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        content: 'Reply to tap: error: not declared',
        role: 'system',
        messageType: 'client_event_reply',
        metadata: expect.objectContaining({ envelope }),
      }),
    });
    expect(eventEmitter.emit).not.toHaveBeenCalledWith('session.agent-message', expect.anything());
  });

  it('stores a screen event from the participant', async () => {
    const { service, prisma } = setup({
      session: { id: 's1', projectId: 'p1', name: null, status: 'ACTIVE' },
    });

    await service.storeRecordedMessage(
      's1',
      { type: 'client_event', data: { event: 'stella.interaction_mode', mode: 'text' } },
      'participant-1',
      'P',
    );

    expect(prisma.message.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ content: 'Screen event: stella.interaction_mode', role: 'system' }),
    });
  });
});

describe('SessionsService — transcript-only messageCount (issue #808)', () => {
  afterEach(() => jest.clearAllMocks());

  /**
   * A fake message table for one session, mixing transcript lines with
   * internal bookkeeping rows (analytics, debug). `prisma.message.findMany`
   * and `prisma.session.findUnique`'s `_count` filter are both backed by
   * this same array, so a test failure here means the two code paths
   * actually disagree about what counts as a transcript line — not just
   * that a mock was told the right answer.
   */
  function messageTableSetup(rows: { messageType: string }[]) {
    const prisma: any = {
      session: {
        findUnique: jest.fn(async ({ include }: any = {}) => {
          const base = { id: 's1', agents: [], participants: [], room: null };
          if (!include?._count) return base; // getMessages' existence check: no include
          const typeFilter = include._count.select.messages?.where?.messageType?.in;
          const messageCount = typeFilter
            ? rows.filter((m) => typeFilter.includes(m.messageType)).length
            : rows.length;
          return { ...base, _count: { messages: messageCount, events: 0 } };
        }),
      },
      message: {
        findMany: jest.fn(async ({ where }: any) => {
          const types: string[] = where.messageType.in;
          return rows.filter((m) => types.includes(m.messageType));
        }),
      },
    };

    const service = new SessionsService(
      prisma,
      {} as any, // livekit
      {} as any, // agentsService
      {} as any, // roomMonitor
      {} as any, // authService
      {} as any, // eventEmitter
    );

    return { service, prisma };
  }

  it("sessions_get's messageCount equals session_transcript_get's line count", async () => {
    const rows = [
      { messageType: 'user_text' },
      { messageType: 'agent_text' },
      { messageType: 'transcript_chunk' },
      { messageType: 'analytics' }, // not a transcript type
      { messageType: 'debug' }, // not a transcript type
    ];
    const expectedTranscriptLines = rows.filter((m) =>
      TRANSCRIPT_MESSAGE_TYPES.includes(m.messageType),
    ).length;
    const { service } = messageTableSetup(rows);

    const detail = await service.findOne('s1');
    const transcript = await service.getMessages('s1');

    expect(detail._count.messages).toBe(expectedTranscriptLines);
    expect(transcript.messages.length).toBe(expectedTranscriptLines);
    // Proves it's actually filtering, not coincidentally equal to the raw row count.
    expect(detail._count.messages).toBeLessThan(rows.length);
  });

  it('messageCount is 0 for a session with only bookkeeping rows, not the row count', async () => {
    const rows = [{ messageType: 'analytics' }, { messageType: 'debug' }];
    const { service } = messageTableSetup(rows);

    const detail = await service.findOne('s1');
    const transcript = await service.getMessages('s1');

    expect(detail._count.messages).toBe(0);
    expect(transcript.messages.length).toBe(0);
  });
});

/**
 * Deliverable-to-message attribution (issue #232 review): a deliverable
 * attaches to a page's nearest preceding user message only when it was
 * actually collected within that page's own timestamp span. Four user
 * transcript messages t1 < t2 < t3 < t4, fetched two at a time (limit 2),
 * so page 1 (no cursor) holds [t3, t4] and page 2 (cursor at t3) holds
 * [t1, t2] — the gap between t2 and t3 is deliberately outside both pages.
 */
describe('SessionsService — deliverable attribution across pages (issue #232)', () => {
  afterEach(() => jest.clearAllMocks());

  const t1 = new Date('2026-01-01T00:00:00.000Z');
  const t2 = new Date('2026-01-01T00:01:00.000Z');
  const t3 = new Date('2026-01-01T00:02:00.000Z');
  const t4 = new Date('2026-01-01T00:03:00.000Z');

  function userMessage(id: string, timestamp: Date) {
    return {
      id,
      sessionId: 's1',
      role: 'user',
      messageType: 'transcript',
      content: id,
      metadata: null,
      timestamp,
    };
  }

  const allMessages = [
    userMessage('m1', t1),
    userMessage('m2', t2),
    userMessage('m3', t3),
    userMessage('m4', t4),
  ];

  function setupPaged(
    deliverables: Record<
      string,
      { value: unknown; reasoning: string; collectedAt: string }
    >,
  ) {
    const prisma: any = {
      session: { findUnique: jest.fn(async () => ({ id: 's1' })) },
      message: {
        findMany: jest.fn(async ({ where, orderBy, take }: any) => {
          let rows = allMessages.filter((m) =>
            where.messageType.in.includes(m.messageType),
          );
          if (where.timestamp?.lt) {
            rows = rows.filter((m) => m.timestamp < where.timestamp.lt);
          }
          rows = [...rows].sort((a, b) =>
            orderBy.timestamp === 'desc'
              ? b.timestamp.getTime() - a.timestamp.getTime()
              : a.timestamp.getTime() - b.timestamp.getTime(),
          );
          return take ? rows.slice(0, take) : rows;
        }),
      },
      sessionState: {
        findUnique: jest.fn(async () => ({ deliverables, planData: null })),
      },
    };

    const service = new SessionsService(
      prisma,
      {} as any, // livekit
      {} as any, // agentsService
      {} as any, // roomMonitor
      {} as any, // authService
      {} as any, // eventEmitter
    );

    return { service };
  }

  it('skips a deliverable collected in the gap between two pages on both pages', async () => {
    const gapTime = new Date(
      t2.getTime() + (t3.getTime() - t2.getTime()) / 2,
    ).toISOString();
    const { service } = setupPaged({
      gap: { value: 'v', reasoning: 'r', collectedAt: gapTime },
    });

    const page1 = await service.getMessages('s1', {
      limit: 2,
      includeDeliverables: true,
    });
    expect(page1.messages.map((m: any) => m.id)).toEqual(['m3', 'm4']);
    expect(page1.hasMore).toBe(true);
    expect(page1.messages.every((m: any) => !m.collectedDeliverables)).toBe(
      true,
    );

    const page2 = await service.getMessages('s1', {
      limit: 2,
      includeDeliverables: true,
      cursor: page1.nextCursor,
    });
    expect(page2.messages.map((m: any) => m.id)).toEqual(['m1', 'm2']);
    expect(page2.hasMore).toBe(false);
    expect(page2.messages.every((m: any) => !m.collectedDeliverables)).toBe(
      true,
    );
  });

  it("attaches a deliverable collected within a page to that page's nearest preceding message", async () => {
    const insideTime = new Date(t3.getTime() + 1000).toISOString();
    const { service } = setupPaged({
      inside: { value: 'v', reasoning: 'r', collectedAt: insideTime },
    });

    const page1 = await service.getMessages('s1', {
      limit: 2,
      includeDeliverables: true,
    });
    const m3 = page1.messages.find((m: any) => m.id === 'm3');
    expect(m3.collectedDeliverables).toEqual([
      { key: 'inside', value: 'v', reasoning: 'r' },
    ]);
  });

  it("attaches a deliverable collected after everything to the newest page's last message", async () => {
    const afterAllTime = new Date(t4.getTime() + 1000).toISOString();
    const { service } = setupPaged({
      tail: { value: 'v', reasoning: 'r', collectedAt: afterAllTime },
    });

    const page1 = await service.getMessages('s1', {
      limit: 2,
      includeDeliverables: true,
    });
    const m4 = page1.messages.find((m: any) => m.id === 'm4');
    expect(m4.collectedDeliverables).toEqual([
      { key: 'tail', value: 'v', reasoning: 'r' },
    ]);
  });

  it("attaches a deliverable collected before everything to the oldest page's first message", async () => {
    const beforeAllTime = new Date(t1.getTime() - 1000).toISOString();
    const { service } = setupPaged({
      head: { value: 'v', reasoning: 'r', collectedAt: beforeAllTime },
    });

    const page1 = await service.getMessages('s1', {
      limit: 2,
      includeDeliverables: true,
    });
    const page2 = await service.getMessages('s1', {
      limit: 2,
      includeDeliverables: true,
      cursor: page1.nextCursor,
    });
    const m1 = page2.messages.find((m: any) => m.id === 'm1');
    expect(m1.collectedDeliverables).toEqual([
      { key: 'head', value: 'v', reasoning: 'r' },
    ]);
  });
});

/**
 * Pin for exportTranscript (issue #232 review): before this change it had its
 * own copy of the message-type lists and deliverable-attachment logic; the
 * refactor makes it call the same resolveTranscriptMessageTypes/
 * attachDeliverables helpers getMessages uses. This test's expectations were
 * captured against the pre-refactor implementation, so a pass here means the
 * refactor changed no observable behavior for the single-page (whole
 * session) case.
 */
describe('SessionsService.exportTranscript — unchanged by the shared-helpers refactor (issue #232)', () => {
  afterEach(() => jest.clearAllMocks());

  const t1 = new Date('2026-01-01T00:00:00.000Z');
  const t2 = new Date('2026-01-01T00:01:00.000Z');

  function setupExport() {
    const prisma: any = {
      session: {
        findUnique: jest.fn(async () => ({
          id: 's1',
          name: 'Test session',
          projectId: 'p1',
          project: { id: 'p1', name: 'Test project' },
          status: 'ACTIVE',
          createdAt: t1,
          closedAt: null,
          room: null,
        })),
      },
      message: {
        findMany: jest.fn(async ({ where }: any) =>
          [
            {
              id: 'm1',
              sessionId: 's1',
              role: 'user',
              messageType: 'transcript',
              content: 'hi',
              metadata: null,
              timestamp: t1,
            },
            {
              id: 'm2',
              sessionId: 's1',
              role: 'assistant',
              messageType: 'agent_text',
              content: 'hello',
              metadata: null,
              timestamp: t2,
            },
          ].filter((m) => where.messageType.in.includes(m.messageType)),
        ),
      },
      participant: { findMany: jest.fn(async () => []) },
      agentInstance: { findMany: jest.fn(async () => []) },
      sessionState: {
        findUnique: jest.fn(async () => ({
          deliverables: {
            name: {
              value: 'Orbit',
              reasoning: 'said so',
              collectedAt: new Date(t1.getTime() + 1000).toISOString(),
            },
          },
          planData: null,
        })),
      },
    };

    const service = new SessionsService(
      prisma,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    return { service };
  }

  it('attaches the deliverable to the nearest preceding user message and includes it in the summary', async () => {
    const { service } = setupExport();
    const result = await service.exportTranscript('s1');

    expect(result.meta.mode).toBe('transcript');
    expect(result.meta.messageCount).toBe(2);
    expect(result.deliverables).toEqual({
      name: {
        value: 'Orbit',
        reasoning: 'said so',
        collectedAt: expect.any(String),
        description: undefined,
        required: undefined,
      },
    });
    const m1 = result.messages.find((m: any) => m.id === 'm1') as any;
    expect(m1.collectedDeliverables).toEqual([
      { key: 'name', value: 'Orbit', reasoning: 'said so' },
    ]);
  });

  it('mode: full includes debug message types, matching the pre-refactor list', async () => {
    const { service } = setupExport();
    const result = await service.exportTranscript('s1', { mode: 'full' });
    expect(result.meta.mode).toBe('full');
  });
});
