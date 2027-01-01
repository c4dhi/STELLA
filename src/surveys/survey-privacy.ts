/**
 * What a survey may store, and for how long (#1191). Pure functions; the
 * services that delete and refuse are in survey-data.service.ts and
 * survey-runs.service.ts.
 */
import { MAX_RETENTION_DAYS, QUESTION_TYPES, SurveyContent, SurveyPage } from './survey-content.js';

export { MAX_RETENTION_DAYS };

/** An uploaded image nobody refers to is kept this long, so an undo in the builder still finds it. */
export const IMAGE_GRACE_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

const storesData = (page: SurveyPage): boolean =>
  page.kind === 'session' ||
  (page.kind === 'questions' && page.components.some((c) => QUESTION_TYPES.includes(c.type)));

/**
 * Why this survey would store something before consent, or null when it
 * doesn't. Consent has to be asked, on a page every participant sees and with
 * no condition of its own, on or before the first page that stores an answer
 * or starts the conversation. On the same page is fine: if the participant
 * declines, nothing else on that page is kept.
 */
export function consentProblem(content: SurveyContent): string | null {
  for (const page of content.pages) {
    const consent =
      page.kind === 'questions' &&
      page.condition === undefined &&
      page.components.some((c) => c.type === 'consent' && c.condition === undefined);
    if (consent) return null;
    if (storesData(page)) {
      return page.kind === 'session'
        ? 'The conversation starts before the participant has given consent. Put a consent component on a page before it.'
        : `Page "${page.title || page.id}" asks questions before the participant has given consent. Put a consent component on this page or one before it, shown to everyone.`;
    }
  }
  return null;
}

/** The moment before which a finished or abandoned run is deleted, or null to keep runs. */
export function retentionCutoff(retentionDays: number | null | undefined, now: Date): Date | null {
  if (retentionDays == null) return null;
  return new Date(now.getTime() - retentionDays * DAY_MS);
}

/** Every image id a survey's pages place. */
export function imageIdsIn(content: unknown): string[] {
  const pages = (content as SurveyContent | null)?.pages;
  if (!Array.isArray(pages)) return [];
  const ids: string[] = [];
  for (const p of pages) {
    for (const c of Array.isArray(p?.components) ? p.components : []) {
      if (c?.type === 'image' && typeof c.imageId === 'string') ids.push(c.imageId);
    }
  }
  return ids;
}

/**
 * Uploaded images no template, project copy or saved version refers to, and
 * older than the grace period: these are deleted with their files.
 */
export function unusedImageIds(
  images: { id: string; createdAt: Date }[],
  referenced: Iterable<string>,
  now: Date,
  graceDays = IMAGE_GRACE_DAYS,
): string[] {
  const used = new Set(referenced);
  const before = now.getTime() - graceDays * DAY_MS;
  return images.filter((i) => !used.has(i.id) && i.createdAt.getTime() < before).map((i) => i.id);
}
