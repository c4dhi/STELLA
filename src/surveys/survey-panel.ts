/**
 * Panels such as Prolific (#1187): URL parameters kept from the survey link,
 * a redirect for each outcome, and the participant code. Pure functions; the
 * service stores and serves what they return.
 */
import type { SurveySettings } from './survey-content.js';

/** The three outcomes a panel knows. Every run outcome maps to one. */
export type PanelOutcome = 'completed' | 'screened_out' | 'failed';
export const PANEL_OUTCOMES: readonly PanelOutcome[] = ['completed', 'screened_out', 'failed'];

export interface PanelSettings {
  /** URL parameter names kept from the survey link, e.g. PROLIFIC_PID. */
  keepParams: string[];
  /** Where a participant goes at the end, per outcome; none stays on the thank-you page. */
  redirects: Partial<Record<PanelOutcome, string>>;
  /** Also show the participant code on the end page, for panels that ask for one. */
  showCode: boolean;
}

export const DEFAULT_PANEL: PanelSettings = { keepParams: [], redirects: {}, showCode: false };

/** Prolific's three parameters; its study link adds them as {{%NAME%}}. */
export const PROLIFIC_PARAMS = ['PROLIFIC_PID', 'STUDY_ID', 'SESSION_ID'] as const;

export const PARAM_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
export const MAX_PARAMS = 10;
export const MAX_PARAM_VALUE = 200;

export function panelOf(settings: Pick<SurveySettings, 'panel'> | undefined): PanelSettings {
  const p = settings?.panel;
  return {
    keepParams: p?.keepParams ?? [],
    redirects: p?.redirects ?? {},
    showCode: p?.showCode ?? false,
  };
}

/**
 * Declined consent ends the survey early, as a screen-out does; dropping out
 * counts as failed, as a lost connection does.
 */
export function panelOutcomeOf(outcome: string | null): PanelOutcome | null {
  switch (outcome) {
    case 'completed':
      return 'completed';
    case 'screened_out':
    case 'declined_consent':
      return 'screened_out';
    case 'failed':
    case 'dropped_out':
      return 'failed';
    default:
      return null;
  }
}

/**
 * The parameters to store from the link's query: only the names the survey
 * keeps, first value of each, trimmed and capped. Names match exactly.
 */
export function keptParams(panel: PanelSettings, query: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!query) return out;
  for (const name of panel.keepParams) {
    let v = query[name];
    if (Array.isArray(v)) v = v[0];
    if (typeof v !== 'string') continue;
    const value = v.trim().slice(0, MAX_PARAM_VALUE);
    if (value) out[name] = value;
  }
  return out;
}

/** The code shown for an outcome, in the scheme STELLA's session codes use: a prefix per outcome. */
export function participantCodeFor(code: string, outcome: PanelOutcome): string {
  return outcome === 'completed' ? code : `${outcome === 'screened_out' ? 's' : 'f'}-${code}`;
}

/**
 * The redirect for an outcome, with {NAME} replaced by a kept parameter and
 * {code} by the participant code, each URL-encoded. An unknown placeholder is
 * left as written. Null when the survey sets none for this outcome.
 */
export function redirectFor(
  panel: PanelSettings,
  outcome: PanelOutcome,
  params: Record<string, string>,
  code: string,
): string | null {
  const url = panel.redirects[outcome];
  if (!url) return null;
  return url.replace(/\{([A-Za-z0-9_.-]{1,64})\}/g, (whole, name: string) => {
    if (name === 'code') return encodeURIComponent(code);
    return name in params ? encodeURIComponent(params[name]) : whole;
  });
}

/** A redirect must be an absolute http(s) URL. */
export function isRedirectUrl(v: string): boolean {
  if (v.length > 2000) return false;
  try {
    const u = new URL(v.replace(/\{[A-Za-z0-9_.-]{1,64}\}/g, 'x'));
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

/** A short code, easy to read and type: no 0/O, 1/I/L. */
export function newParticipantCode(random: () => number = Math.random): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 8; i++) s += alphabet[Math.floor(random() * alphabet.length)];
  return s;
}
