import { diffCopy, rebaseCopy } from './survey-diff.js';
import { fullSurvey } from './survey-fixture.js';
import { validateSurveyContent } from './survey-content.js';

describe('project copy against its template', () => {
  it('lists what the copy changed', () => {
    const base = fullSurvey();
    const copy = fullSurvey();
    (copy.pages[0].components[0] as any).body = 'Hello, project';
    copy.pages[1].components = copy.pages[1].components.filter((c) => c.id !== 'img');
    copy.settings.progressBar = true;
    expect(diffCopy(base, copy)).toEqual(expect.arrayContaining([
      { kind: 'component', id: 'intro', change: 'changed' },
      { kind: 'component', id: 'img', change: 'removed' },
      { kind: 'page', id: 'p2', change: 'changed' },
      { kind: 'settings', id: 'settings', change: 'changed' },
    ]));
    expect(diffCopy(base, fullSurvey())).toEqual([]);
  });

  it('pulls a newer template version and keeps the project\'s own changes', () => {
    const base = fullSurvey();
    const copy = fullSurvey();
    (copy.pages[0].components[0] as any).body = 'Hello, project';
    const next = fullSurvey();
    (next.pages[1].components[3] as any).question = 'How old are you?';
    next.pages[4].components.push({ id: 'extra', type: 'free_text', question: 'Anything else?', answer: 'optional', multiline: true });

    const { content: out, notCarriedOver } = rebaseCopy(base, copy, next);
    expect(notCarriedOver).toEqual([]);
    expect((out.pages[0].components[0] as any).body).toBe('Hello, project');
    expect((out.pages[1].components[3] as any).question).toBe('How old are you?');
    expect(out.pages[4].components.map((c) => c.id)).toContain('extra');
    expect(validateSurveyContent(out)).toEqual([]);
  });

  it('keeps the copy\'s order of components after a pull', () => {
    const base = fullSurvey();
    const copy = fullSurvey();
    copy.pages[1].components.reverse(); // sus, age, which, used, img
    const next = fullSurvey();
    next.pages[1].components.splice(2, 0, { id: 'new1', type: 'free_text', question: 'New', answer: 'optional', multiline: false });
    const { content } = rebaseCopy(base, copy, next);
    // copy order, with the template's new component after its template predecessor ("used")
    expect(content.pages[1].components.map((c) => c.id)).toEqual(['sus', 'age', 'which', 'used', 'new1', 'img']);
  });

  it('lists an edit it cannot keep because the template removed that component or page', () => {
    const base = fullSurvey();
    const copy = fullSurvey();
    (copy.pages[1].components[3] as any).question = 'Your age';
    copy.pages[5].title = 'Why did you leave?';
    const next = fullSurvey();
    next.pages[1].components = next.pages[1].components.filter((c) => c.id !== 'age');
    next.pages.pop();
    next.pages[3].session!.routes = { completed: 'p5' };
    const { content, notCarriedOver } = rebaseCopy(base, copy, next);
    expect(notCarriedOver).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'component', id: 'age' }),
      expect.objectContaining({ kind: 'page', id: 'p6' }),
    ]));
    expect(content.pages.map((p) => p.id)).not.toContain('p6');
  });

  it("keeps the template's own reorder on a page the copy never reordered", () => {
    const base = fullSurvey();
    const copy = fullSurvey();
    (copy.pages[0].components[0] as any).body = 'Hello, project'; // a change elsewhere
    const next = fullSurvey();
    next.pages[1].components.reverse();
    const { content } = rebaseCopy(base, copy, next);
    expect(content.pages[1].components.map((c) => c.id)).toEqual(['sus', 'age', 'which', 'used', 'img']);
    expect((content.pages[0].components[0] as any).body).toBe('Hello, project');
  });

  it('does not count an added or removed component as a reorder', () => {
    const base = fullSurvey();
    const copy = fullSurvey();
    copy.pages[1].components = copy.pages[1].components.filter((c) => c.id !== 'which');
    const next = fullSurvey();
    next.pages[1].components.reverse();
    const { content } = rebaseCopy(base, copy, next);
    expect(content.pages[1].components.map((c) => c.id)).toEqual(['sus', 'age', 'used', 'img']);
  });
});
