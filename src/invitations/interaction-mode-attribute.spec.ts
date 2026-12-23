import { jest } from '@jest/globals';
// Same boundary cuts as invitations.service.spec.ts: livekit-server-sdk is ESM-only.
jest.mock('../livekit/livekit.service', () => ({ LiveKitService: class {} }));
jest.mock('../auth/auth.service', () => ({ AuthService: class {} }));
jest.mock('livekit-server-sdk', () => ({ TokenVerifier: class {}, AccessToken: class {} }));

import { InvitationsService } from './invitations.service.js';
import {
  INTERACTION_MODE_ATTRIBUTE,
  interactionModeAttributes,
  interactionModeForVisualizer,
} from '../livekit/interaction-mode-attribute.js';

describe('the participant carries its interaction mode as a LiveKit attribute (#281)', () => {
  it('the Text face is text, every other face (or none) is voice', () => {
    expect(interactionModeForVisualizer('text')).toBe('text');
    expect(interactionModeForVisualizer('face')).toBe('voice');
    expect(interactionModeForVisualizer('sphere')).toBe('voice');
    expect(interactionModeForVisualizer(null)).toBe('voice');
    expect(interactionModeForVisualizer(undefined)).toBe('voice');
    expect(interactionModeAttributes('text')).toEqual({ 'stella.interaction_mode': 'text' });
    expect(INTERACTION_MODE_ATTRIBUTE).toBe('stella.interaction_mode');
  });

  function setup(visualizerType: string | null, participant: any = null) {
    const invitation = {
      id: 'inv1',
      token: 'tok',
      status: participant ? 'ACCEPTED' : 'PENDING',
      sessionId: 's1',
      participantName: 'P',
      visualizerType,
      visualizerLocked: false,
      maxSessionDurationSeconds: null,
      expiresAt: null,
      session: { id: 's1', status: 'ACTIVE', room: { livekitRoomName: 'room-1' } },
      participant,
    };
    const prisma: any = {
      surveyRun: { findFirst: jest.fn(async () => null) },
      invitation: {
        findUnique: jest.fn(async () => invitation),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      $transaction: async (fn: any) => fn(prisma),
      participant: {
        create: jest.fn(async ({ data }: any) => ({ id: 'part1', ...data })),
        update: jest.fn(async () => ({})),
      },
    };
    const livekit: any = {
      createToken: jest.fn(async () => 'lk-token'),
      getPublicServerUrl: jest.fn(() => 'wss://lk'),
    };
    const authService: any = { generateParticipantToken: jest.fn(() => 'jwt') };
    const service = new InvitationsService(prisma, livekit, authService, {} as any, { emit: jest.fn() } as any, {} as any, {} as any, {} as any);
    // Who starts the conversation is #277's concern, not this one.
    (service as any).conversationStartsFor = jest.fn(async () => 'participant');
    return { service, livekit };
  }

  it.each([
    ['text', 'text'],
    ['face', 'voice'],
    [null, 'voice'],
  ])('accept: an invitation opening on %s joins with mode %s', async (visualizer, mode) => {
    const { service, livekit } = setup(visualizer);
    await service.accept('tok', {} as any);
    expect(livekit.createToken).toHaveBeenCalledTimes(1);
    expect(livekit.createToken.mock.calls[0][4]).toEqual({ 'stella.interaction_mode': mode });
  });

  it('rejoin: the new token carries the mode the page reopens on', async () => {
    const { service, livekit } = setup('text', {
      id: 'part1',
      identity: 'participant-1',
      name: 'P',
      leftAt: new Date(),
      lastSeenAt: null,
    });
    await service.rejoin('tok');
    expect(livekit.createToken.mock.calls[0][1]).toBe('participant-1');
    expect(livekit.createToken.mock.calls[0][4]).toEqual({ 'stella.interaction_mode': 'text' });
  });
});
