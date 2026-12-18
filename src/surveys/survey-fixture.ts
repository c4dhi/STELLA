/** A three-page survey with every v1 component type, plus a session page. Used by specs. */
import { emptySurveyContent, newComponent, SurveyContent } from './survey-content.js';

export function fullSurvey(): SurveyContent {
  const c = emptySurveyContent();
  const consent = { ...newComponent('consent', 'consent'), text: 'Info' } as any;
  const text = { ...newComponent('text', 'intro'), body: 'Hello' } as any;
  const image = { ...newComponent('image', 'img'), imageId: 'img-1', alt: 'A sphere' } as any;
  const used = { ...newComponent('single_choice', 'used'), question: 'Used a voice assistant?',
    options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] } as any;
  const which = { ...newComponent('multiple_choice', 'which'), question: 'Which ones?',
    options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }],
    condition: { match: 'all', rules: [{ questionId: 'used', op: 'equals', value: 'yes' }] } } as any;
  const age = { ...newComponent('number', 'age'), question: 'Age', min: 18, max: 99 } as any;
  const sus = { ...newComponent('matrix', 'sus'), question: 'How much do you agree?',
    rows: [{ id: 'r1', label: 'Easy' }, { id: 'r2', label: 'Fun' }, { id: 'r3', label: 'Calm' }],
    pointLabels: ['Strongly disagree', '', '', '', 'Strongly agree'] } as any;
  const natural = { ...newComponent('slider', 'natural'), question: 'How natural?', minLabel: 'Not at all', maxLabel: 'Very' } as any;
  const why = { ...newComponent('free_text', 'why'), question: 'Why did you stop?' } as any;
  c.pages = [
    { id: 'p1', title: 'Welcome & consent', kind: 'questions', components: [text, consent] },
    { id: 'p2', title: 'About you', kind: 'questions', components: [image, used, which, age, sus] },
    { id: 'p3', title: 'How it works', kind: 'fulltext', components: [], body: '# Read this' },
    { id: 'p4', title: 'Conversation', kind: 'session', components: [],
      session: { intro: 'Start when ready', routes: { completed: 'p5', left: 'p6', connection_lost: 'p6' }, allowResume: true } },
    { id: 'p5', title: 'After', kind: 'questions', components: [natural] },
    { id: 'p6', title: 'Why did you stop?', kind: 'questions', components: [why] },
  ];
  return c;
}
