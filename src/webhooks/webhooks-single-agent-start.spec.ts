import { jest } from '@jest/globals';
import { WebhooksService } from './webhooks.service.js';

/**
 * Two people (or one double-click) joining an on-demand session at the same
 * moment start one agent, not two that both ask every question (ELIAS study,
 * 23 Dec 2026).
 */
describe('one agent per on-demand session', () => {
  type Agent = { id: string; sessionId: string; status: string; pausedAt: Date | null; resumeCount: number };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 1));

  function setup(agents: Agent[] = []) {
    const live = (a: Agent) => a.status === 'RUNNING' || a.status === 'STARTING';
    const prisma: any = {
      session: {
        findUnique: jest.fn(async ({ where }: any) => {
          await tick();
          return {
            id: where.id, status: 'ACTIVE', projectId: 'proj', keptOpenAt: null, recorderShouldJoin: true,
            hasHumanParticipant: true, lastAgentConfig: { name: 'ELIAS', agentType: 'elias-interviewer' },
            agents: agents.filter((a) => a.sessionId === where.id && live(a)),
          };
        }),
        update: jest.fn(async () => ({})),
      },
      agentInstance: {
        findFirst: jest.fn(async ({ where }: any) => {
          await tick();
          return (
            agents.find((a) => a.sessionId === where.sessionId && (where.status ? live(a) : a.pausedAt !== null)) ?? null
          );
        }),
        update: jest.fn(async ({ where, data }: any) => Object.assign(agents.find((a) => a.id === where.id)!, data)),
      },
      projectMembership: { findFirst: jest.fn(async () => ({ userId: 'owner-1' })) },
    };
    const agentsService: any = {
      create: jest.fn(async (sessionId: string) => {
        await tick();
        const agent = { id: `a${agents.length + 1}`, sessionId, status: 'STARTING', pausedAt: null, resumeCount: 0 };
        agents.push(agent);
        return agent;
      }),
      restartAgent: jest.fn(async (id: string) => {
        await tick();
        agents.find((a) => a.id === id)!.status = 'STARTING';
      }),
    };
    const service = new WebhooksService(
      prisma, { emit: jest.fn() } as any, {} as any, {} as any, agentsService, {} as any,
    );
    return { service, agentsService };
  }

  it('starts one agent for two participants joining at once', async () => {
    const { service, agentsService } = setup();
    await Promise.all([
      service.handleParticipantActivity('s1', 'participant-1-a'),
      service.handleParticipantActivity('s1', 'participant-2-b'),
    ]);
    expect(agentsService.create).toHaveBeenCalledTimes(1);
  });

  it('resumes a paused agent once', async () => {
    const { service, agentsService } = setup([
      { id: 'a1', sessionId: 's1', status: 'STOPPED', pausedAt: new Date(), resumeCount: 0 },
    ]);
    await Promise.all([
      service.handleParticipantActivity('s1', 'participant-1-a'),
      service.handleParticipantActivity('s1', 'human'),
    ]);
    expect(agentsService.restartAgent).toHaveBeenCalledTimes(1);
    expect(agentsService.create).not.toHaveBeenCalled();
  });

  it('lets the next join try again when a start failed', async () => {
    const { service, agentsService } = setup();
    agentsService.create.mockImplementationOnce(async () => {
      throw new Error('no capacity');
    });
    await Promise.all([
      service.handleParticipantActivity('s1', 'participant-1-a'),
      service.handleParticipantActivity('s1', 'participant-2-b'),
    ]);
    await service.handleParticipantActivity('s1', 'participant-3-c');
    expect(agentsService.create).toHaveBeenCalledTimes(2);
  });

  it('still starts one agent for each session', async () => {
    const { service, agentsService } = setup();
    await Promise.all([
      service.handleParticipantActivity('s1', 'participant-1-a'),
      service.handleParticipantActivity('s2', 'participant-2-b'),
    ]);
    expect(agentsService.create).toHaveBeenCalledTimes(2);
  });
});
