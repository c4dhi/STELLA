/**
 * #1192: importing LimeSurvey exports. The fixtures follow LimeSurvey's own
 * export layout: limesurvey3-* as LimeSurvey 3 writes it (texts on the rows,
 * a row per language), limesurvey6-* as LimeSurvey 6 does (texts in *_l10ns).
 */
import { readFileSync } from 'fs';
import { htmlToText, importLss } from './lss-import.js';
import { LssFormatError, readLss } from './lss-reader.js';
import { validateSurveyContent } from './survey-content.js';

const fixture = (name: string) => importLss(readLss(readFileSync(`src/surveys/fixtures/${name}`, 'utf8')));
const shape = (r: ReturnType<typeof importLss>) =>
  r.content.pages.map((p) => [p.title, p.kind, p.components.map((c) => `${c.id}:${c.type}`)]);
const component = (r: ReturnType<typeof importLss>, id: string): any =>
  r.content.pages.flatMap((p) => p.components).find((c) => c.id === id);

describe('importLss: a LimeSurvey 3 export (#1192)', () => {
  const r = fixture('limesurvey3-voice-study.lss');

  it('gives a valid survey: welcome, one page per group, thank-you', () => {
    expect(validateSurveyContent(r.content)).toEqual([]);
    expect(r.title).toBe('Voice assistant study (wave 1)');
    expect(r.language).toBe('en');
    expect(shape(r)).toEqual([
      ['Welcome', 'fulltext', []],
      ['About you', 'questions', ['g10_intro:text', 'age:number', 'edu:single_choice', 'used:single_choice', 'which:multiple_choice']],
      ['Your experience', 'questions', ['info:text', 'sus:matrix', 'why:free_text', 'feel_natural:slider', 'feel_warm:slider']],
      ['Follow-up', 'questions', ['email:free_text']],
      ['Thank you', 'fulltext', []],
    ]);
    expect(r.content.pages[0].body).toBe('Welcome, and thank you for taking part.');
  });

  it('keeps texts, answer rules, limits, order and scales', () => {
    expect(component(r, 'g10_intro').body).toBe('A few questions about you.');
    expect(component(r, 'age')).toMatchObject({ question: 'How old are you?', answer: 'required', min: 18, max: 99, integer: true });
    expect(component(r, 'edu')).toMatchObject({
      help: 'Pick the closest.', answer: 'optional', order: 'as_entered',
      options: [{ id: 'A1', label: 'Primary school' }, { id: 'A2', label: 'Secondary school' }, { id: 'A3', label: 'University' }, { id: 'other', label: 'Other' }],
    });
    expect(component(r, 'used')).toMatchObject({ answer: 'reminder', options: [{ id: 'Y', label: 'Yes' }, { id: 'N', label: 'No' }] });
    expect(component(r, 'which')).toMatchObject({ maxSelected: 2, options: [{ id: 'SQ001', label: 'Alexa' }, { id: 'SQ002', label: 'Siri' }, { id: 'SQ003', label: 'Google Assistant' }] });
    expect(component(r, 'info').body).toBe('Please rate the statements below.\nThere are no right answers.');
    expect(component(r, 'sus')).toMatchObject({
      points: 5, rowOrder: 'shuffle', answer: 'required',
      pointLabels: ['Strongly disagree', 'Disagree', 'Neutral', 'Agree', 'Strongly agree'],
      rows: [{ id: 'SQ001', label: 'The system was easy to use' }, { id: 'SQ002', label: 'I felt comfortable' }],
    });
    expect(component(r, 'why')).toMatchObject({ multiline: true });
    expect(component(r, 'feel_natural')).toMatchObject({ question: 'How did the conversation feel?: Natural', min: 0, max: 10, step: 1 });
    expect(component(r, 'email')).toMatchObject({ question: 'Your e-mail & phone (optional)', multiline: false });
  });

  it('imports only the base language, and lists what did not carry over', () => {
    expect(JSON.stringify(r.content)).not.toMatch(/Wie alt|Über Sie|Willkommen/);
    expect(r.report.imported).toBe(9);
    expect(r.report.skipped).toEqual([
      { code: 'dob', type: 'Date/Time', reason: 'STELLA has no date question' },
      { code: 'rank', type: 'Ranking', reason: 'STELLA has no ranking question' },
    ]);
    const notes = r.report.notes.map((n) => `${n.code}: ${n.note}`);
    expect(notes).toEqual(expect.arrayContaining([
      'edu: "Other" became a plain option; what participants typed for it is not asked',
      'which: Its condition was not imported (used == "Y"); the question is always shown',
      'Follow-up: Its condition was not imported (used == "Y"); the page is always shown',
      ': Only the base language (en) was imported; 1 other language(s) were left out',
      ': LimeSurvey has no consent component: add one on or before the first page with questions',
    ]));
  });
});

describe('importLss: a LimeSurvey 6 export (#1192)', () => {
  const r = fixture('limesurvey6-after-call.lss');

  it('reads texts from the l10n tables and gives a valid survey', () => {
    expect(validateSurveyContent(r.content)).toEqual([]);
    expect(r.title).toBe('After-call questionnaire');
    expect(shape(r)).toEqual([
      ['Before the conversation', 'questions', ['country:single_choice', 'nick:free_text', 'gender:single_choice']],
      ['After the conversation', 'questions', ['g2_intro:text', 'tam:matrix', 'agree3:matrix', 'liked:multiple_choice', 'anything:free_text']],
      ['Thank you', 'fulltext', []],
    ]);
    expect(r.content.pages[2].body).toBe('Thanks & goodbye.');
  });

  it('maps dropdowns, fixed scales, "other" texts and length limits', () => {
    expect(component(r, 'country')).toMatchObject({ question: 'Where do you live?', answer: 'required', options: [{ id: 'CH', label: 'Switzerland' }, { id: 'DE', label: 'Germany' }, { id: 'AT', label: 'Austria' }, { id: 'OT', label: 'Elsewhere' }] });
    expect(component(r, 'nick')).toMatchObject({ help: 'Any name you like' });
    expect(component(r, 'tam')).toMatchObject({ points: 5, pointLabels: ['1', '', '', '', '5'], help: '1 = not at all, 5 = completely', rows: [{ id: 'SQ001', label: 'It was useful' }, { id: 'SQ002', label: 'It was easy' }] });
    expect(component(r, 'agree3')).toMatchObject({ points: 3, pointLabels: ['Yes', 'Uncertain', 'No'] });
    expect(component(r, 'liked').options.at(-1)).toEqual({ id: 'other', label: 'Something else' });
    expect(component(r, 'anything')).toMatchObject({ multiline: true, maxLength: 500 });
    expect(r.report.skipped).toEqual([{ code: 'score', type: 'Equation', reason: 'STELLA has no computed questions' }]);
    expect(r.report.notes.map((n) => n.code)).toEqual(expect.arrayContaining(['country', 'gender', 'liked']));
  });
});

describe('readLss (#1192)', () => {
  const minimal = (body: string) => `<?xml version="1.0"?><document><LimeSurveyDocType>Survey</LimeSurveyDocType><DBVersion>366</DBVersion>${body}</document>`;

  it('refuses DOCTYPE and entity declarations, so nothing expands or reaches outside the file', () => {
    expect(() => readLss('<?xml version="1.0"?><!DOCTYPE d [<!ENTITY x SYSTEM "file:///etc/passwd">]><document>&x;</document>')).toThrow(LssFormatError);
  });

  it('refuses what is not a survey export', () => {
    expect(() => readLss('<html><body>hi</body></html>')).toThrow(/no <document>/);
    expect(() => readLss('<document><LimeSurveyDocType>Group</LimeSurveyDocType></document>')).toThrow(/Group export/);
    expect(() => readLss(minimal('<groups><rows><row><gid>1</gid></rows></groups>'))).toThrow(LssFormatError);
    expect(() => readLss('<document><LimeSurveyDocType>Survey</LimeSurveyDocType><groups>')).toThrow(/never closed/);
  });

  it('reads CDATA, entities, empty fields and a byte-order mark', () => {
    const d = readLss('\uFEFF' + minimal('<groups><rows><row><gid>1</gid><group_name>A &amp; B &#233;</group_name><description/><x><![CDATA[<b>x</b>]]></x></row></rows></groups>'));
    expect(d.dbVersion).toBe(366);
    expect(d.tables.groups).toEqual([{ gid: '1', group_name: 'A & B é', description: '', x: '<b>x</b>' }]);
  });

  it('turns LimeSurvey HTML into plain text', () => {
    expect(htmlToText('<p>One<br>two</p><ul><li>a</li><li>b</li></ul><script>alert(1)</script>&nbsp;x')).toBe('One\ntwo\n\n- a\n- b\nx');
  });

  it('keeps an out-of-range character reference as written instead of throwing (sable, PR 1225)', () => {
    expect(htmlToText('a &#99999999; b &#x110000; c &#233;&#xE9;&amp;&unknown;')).toBe('a &#99999999; b &#x110000; c éé&&unknown;');
  });

  it('refuses a file with more elements than any LimeSurvey export', () => {
    expect(() => readLss(minimal(`<groups><rows>${'<x/>'.repeat(200_001)}</rows></groups>`))).toThrow(/more elements/);
  });
});
