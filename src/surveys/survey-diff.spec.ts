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

    const out = rebaseCopy(base, copy, next);
    expect((out.pages[0].components[0] as any).body).toBe('Hello, project');
    expect((out.pages[1].components[3] as any).question).toBe('How old are you?');
    expect(out.pages[4].components.map((c) => c.id)).toContain('extra');
    expect(validateSurveyContent(out)).toEqual([]);
  });
});
