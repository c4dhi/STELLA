/**
 * The participant's interaction mode as a LiveKit participant attribute (#281).
 *
 * A data-channel announcement (`stella.interaction_mode`) can arrive after an
 * agent that speaks first has already started its opening aloud, or be lost
 * when it is sent before the agent listens. An attribute is part of the
 * participant itself: it is there from the moment the participant appears in
 * the room, and the participant page updates it when the face is switched.
 * The SDK reads it from session participants only (`participant-*`), so an
 * organiser watching from the session page never sets the agent's mode.
 */
export const INTERACTION_MODE_ATTRIBUTE = 'stella.interaction_mode';

export type InteractionMode = 'voice' | 'text';

/** The mode a participant page opens in: the Text face is text, every other face is voice. */
export function interactionModeForVisualizer(visualizerType: string | null | undefined): InteractionMode {
  return visualizerType === 'text' ? 'text' : 'voice';
}

/** The join token's attributes for a participant whose page opens on `visualizerType`. */
export function interactionModeAttributes(visualizerType: string | null | undefined): Record<string, string> {
  return { [INTERACTION_MODE_ATTRIBUTE]: interactionModeForVisualizer(visualizerType) };
}
