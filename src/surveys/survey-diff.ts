/**
 * A project's copy against the template it came from (#1184). Pure.
 *
 * The unit of change is a component (or a page's own fields: title, kind,
 * body, session, condition). The builder marks changed items and offers a
 * reset; pulling a newer template version keeps the project's own changes.
 */
import type { SurveyComponent, SurveyContent, SurveyPage } from './survey-content.js';

export interface CopyChange {
  kind: 'page' | 'component' | 'settings';
  id: string;
  change: 'added' | 'removed' | 'changed';
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function pageOwn(p: SurveyPage) {
  const { components: _c, ...own } = p;
  return own;
}

function componentsById(c: SurveyContent): Map<string, SurveyComponent> {
  const m = new Map<string, SurveyComponent>();
  for (const p of c.pages) for (const comp of p.components) m.set(comp.id, comp);
  return m;
}

/** What the copy changed relative to its base. Order of components within a page counts as a page change. */
export function diffCopy(base: SurveyContent, copy: SurveyContent): CopyChange[] {
  const out: CopyChange[] = [];
  if (!same(base.settings, copy.settings)) out.push({ kind: 'settings', id: 'settings', change: 'changed' });

  const basePages = new Map(base.pages.map((p) => [p.id, p]));
  const copyPages = new Map(copy.pages.map((p) => [p.id, p]));
  for (const p of copy.pages) {
    const b = basePages.get(p.id);
    if (!b) out.push({ kind: 'page', id: p.id, change: 'added' });
    else if (
      !same(pageOwn(b), pageOwn(p)) ||
      !same(b.components.map((c) => c.id), p.components.map((c) => c.id))
    ) out.push({ kind: 'page', id: p.id, change: 'changed' });
  }
  for (const p of base.pages) if (!copyPages.has(p.id)) out.push({ kind: 'page', id: p.id, change: 'removed' });

  const bc = componentsById(base);
  const cc = componentsById(copy);
  for (const [id, c] of cc) {
    const b = bc.get(id);
    if (!b) out.push({ kind: 'component', id, change: 'added' });
    else if (!same(b, c)) out.push({ kind: 'component', id, change: 'changed' });
  }
  for (const id of bc.keys()) if (!cc.has(id)) out.push({ kind: 'component', id, change: 'removed' });
  return out;
}

export interface NotCarriedOver {
  kind: 'page' | 'component';
  id: string;
  reason: string;
}

export interface RebaseResult {
  content: SurveyContent;
  /** The copy's own changes that could not be kept, so the builder can say so. */
  notCarriedOver: NotCarriedOver[];
}

/**
 * Whether the copy changed the order of components it shares with the base.
 * Adding or removing a component is not a reorder.
 */
export function wasReordered(base: SurveyPage, copy: SurveyPage): boolean {
  const inCopy = new Set(copy.components.map((c) => c.id));
  const inBase = new Set(base.components.map((c) => c.id));
  const a = base.components.map((c) => c.id).filter((id) => inCopy.has(id));
  const b = copy.components.map((c) => c.id).filter((id) => inBase.has(id));
  return a.some((id, i) => id !== b[i]);
}

/**
 * Puts a page's components in the copy's order: those the copy has come first,
 * in its order; components new in the template go in after the component that
 * precedes them in the template (or first, if none does).
 */
function applyOrder(target: SurveyPage, copyIds: string[]) {
  const byId = new Map(target.components.map((c) => [c.id, c]));
  const ordered = copyIds.filter((id) => byId.has(id));
  target.components.forEach((c, i) => {
    if (ordered.includes(c.id)) return;
    const prev = target.components.slice(0, i).reverse().find((p) => ordered.includes(p.id));
    ordered.splice(prev ? ordered.indexOf(prev.id) + 1 : 0, 0, c.id);
  });
  target.components = ordered.map((id) => byId.get(id)!);
}

/**
 * Moves a copy onto a newer template version, keeping the project's own
 * changes: start from the new template, then reapply every component and page
 * field the copy changed relative to its old base, and the copy's order of
 * components on pages it reordered. A component the copy removed stays
 * removed; one it added goes back on its page. Settings the copy changed win.
 *
 * What can't be kept, because the new template version removed the page or
 * component it applied to, is listed in notCarriedOver rather than dropped
 * without a word.
 */
export function rebaseCopy(base: SurveyContent, copy: SurveyContent, next: SurveyContent): RebaseResult {
  const changes = diffCopy(base, copy);
  const out: SurveyContent = structuredClone(next);
  const notCarriedOver: NotCarriedOver[] = [];
  const copyComps = componentsById(copy);
  const copyPages = new Map(copy.pages.map((p) => [p.id, p]));
  const nextComps = componentsById(next);
  const nextPages = new Set(next.pages.map((p) => p.id));
  const gone = 'removed from the new template version';

  if (changes.some((c) => c.kind === 'settings')) out.settings = structuredClone(copy.settings);

  for (const ch of changes) {
    if (ch.kind === 'component' && ch.change === 'changed') {
      if (!nextComps.has(ch.id)) {
        notCarriedOver.push({ kind: 'component', id: ch.id, reason: `edited in this project, but ${gone}` });
        continue;
      }
      for (const p of out.pages) {
        const i = p.components.findIndex((c) => c.id === ch.id);
        if (i >= 0) p.components[i] = structuredClone(copyComps.get(ch.id)!);
      }
    }
    if (ch.kind === 'component' && ch.change === 'removed') {
      for (const p of out.pages) p.components = p.components.filter((c) => c.id !== ch.id);
    }
    if (ch.kind === 'page' && ch.change === 'removed') {
      out.pages = out.pages.filter((p) => p.id !== ch.id);
    }
    if (ch.kind === 'page' && ch.change === 'changed') {
      const mine = copyPages.get(ch.id)!;
      const target = out.pages.find((p) => p.id === ch.id);
      if (!target) {
        notCarriedOver.push({ kind: 'page', id: ch.id, reason: `changed in this project, but ${gone}` });
        continue;
      }
      Object.assign(target, structuredClone(pageOwn(mine)));
    }
  }
  for (const ch of changes) {
    if (ch.kind === 'page' && ch.change === 'added') {
      const mine = copyPages.get(ch.id)!;
      const at = copy.pages.findIndex((p) => p.id === ch.id);
      out.pages.splice(Math.min(at, out.pages.length), 0, structuredClone(mine));
    }
    if (ch.kind === 'component' && ch.change === 'added') {
      const page = copy.pages.find((p) => p.components.some((c) => c.id === ch.id))!;
      const target = out.pages.find((p) => p.id === page.id);
      if (!target) {
        notCarriedOver.push({ kind: 'component', id: ch.id, reason: `added in this project to a page ${gone}` });
      } else if (!target.components.some((c) => c.id === ch.id)) {
        target.components.push(structuredClone(copyComps.get(ch.id)!));
      }
    }
  }
  // The copy's order wins only on pages the copy itself reordered, so its
  // reorder survives the pull. Everywhere else the new template's order stands,
  // including a reorder the template made on a page the project never touched.
  const basePages = new Map(base.pages.map((p) => [p.id, p]));
  for (const p of out.pages) {
    const mine = copyPages.get(p.id);
    const was = basePages.get(p.id);
    if (mine && was && nextPages.has(p.id) && wasReordered(was, mine)) {
      applyOrder(p, mine.components.map((c) => c.id));
    }
  }
  return { content: out, notCarriedOver };
}
