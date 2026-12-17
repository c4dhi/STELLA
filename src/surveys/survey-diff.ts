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

/**
 * Moves a copy onto a newer template version, keeping the project's own
 * changes: start from the new template, then reapply every component and page
 * field the copy changed relative to its old base. A component the copy
 * removed stays removed; one it added is appended to its page (or dropped if
 * that page is gone from both). Settings the copy changed win.
 */
export function rebaseCopy(base: SurveyContent, copy: SurveyContent, next: SurveyContent): SurveyContent {
  const changes = diffCopy(base, copy);
  const out: SurveyContent = structuredClone(next);
  const copyComps = componentsById(copy);
  const copyPages = new Map(copy.pages.map((p) => [p.id, p]));

  if (changes.some((c) => c.kind === 'settings')) out.settings = structuredClone(copy.settings);

  for (const ch of changes) {
    if (ch.kind === 'component' && ch.change === 'changed') {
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
      if (target) Object.assign(target, structuredClone(pageOwn(mine)));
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
      if (target && !target.components.some((c) => c.id === ch.id)) {
        target.components.push(structuredClone(copyComps.get(ch.id)!));
      }
    }
  }
  return out;
}
