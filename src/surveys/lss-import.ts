/**
 * A LimeSurvey survey (.lss) as a STELLA survey (#1192). Each question group
 * becomes a questions page, each question a v1 component where one fits, and
 * everything that doesn't carry over is listed so the researcher can check it.
 *
 * Both export layouts are read: LimeSurvey 3 (texts on the question, group and
 * answer rows, one row per language) and LimeSurvey 4 to 6 (texts in
 * question_l10ns, group_l10ns and answer_l10ns). Only the survey's base
 * language is imported.
 */
import {
  AnswerRule,
  ChoiceOption,
  emptySurveyContent,
  SurveyComponent,
  SurveyContent,
  SurveyPage,
} from './survey-content.js';
import { LssDocument, LssRow } from './lss-reader.js';

export interface LssSkipped {
  /** The LimeSurvey question code, or the group name for a whole group. */
  code: string;
  /** LimeSurvey's name for its question type, e.g. "Date/Time". */
  type: string;
  reason: string;
}

export interface LssNote {
  code: string;
  note: string;
}

export interface LssImport {
  title: string;
  description: string;
  language: string;
  content: SurveyContent;
  report: {
    /** Questions imported as components (one LimeSurvey question can give several). */
    imported: number;
    skipped: LssSkipped[];
    notes: LssNote[];
  };
}

/** LimeSurvey's question type codes, with the names its editor shows. */
export const LSS_TYPES: Record<string, string> = {
  '1': 'Array dual scale',
  '5': '5 point choice',
  A: 'Array (5 point choice)',
  B: 'Array (10 point choice)',
  C: 'Array (Yes/No/Uncertain)',
  D: 'Date/Time',
  E: 'Array (Increase/Same/Decrease)',
  F: 'Array',
  G: 'Gender',
  H: 'Array by column',
  I: 'Language switch',
  K: 'Multiple numerical input',
  L: 'List (radio)',
  M: 'Multiple choice',
  N: 'Numerical input',
  O: 'List with comment',
  P: 'Multiple choice with comments',
  Q: 'Multiple short text',
  R: 'Ranking',
  S: 'Short free text',
  T: 'Long free text',
  U: 'Huge free text',
  X: 'Text display',
  Y: 'Yes/No',
  '!': 'List (dropdown)',
  ':': 'Array (numbers)',
  ';': 'Array (texts)',
  '|': 'File upload',
  '*': 'Equation',
};

/** Why a type has no v1 counterpart. */
const NOT_MAPPED: Record<string, string> = {
  '1': 'STELLA has no dual-scale matrix',
  D: 'STELLA has no date question',
  H: 'STELLA has no column-wise matrix',
  I: 'STELLA surveys have one language',
  R: 'STELLA has no ranking question',
  ':': 'STELLA has no matrix of number inputs',
  ';': 'STELLA has no matrix of text inputs',
  '|': 'STELLA surveys take no file uploads',
  '*': 'STELLA has no computed questions',
};

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_COMPONENTS_PER_PAGE = 100;
const MAX_PAGES = 100;

/** LimeSurvey's HTML texts as plain text with line breaks. */
export function htmlToText(html: string | undefined): string {
  if (!html) return '';
  return html
    .replace(/<\s*(script|style)[\s\S]*?<\/\s*\1\s*>/gi, '')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '\n- ')
    .replace(/<\/\s*(p|div|h[1-6]|tr|ul|ol)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (m, e: string) => {
      if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
      return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[e] ?? m;
    })
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const num = (v: string | undefined): number | undefined => {
  if (v === undefined || v.trim() === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

const byOrder = (key: string) => (a: LssRow, b: LssRow) => (num(a[key]) ?? 0) - (num(b[key]) ?? 0);

/** A condition that always holds, as LimeSurvey writes it. */
const alwaysShown = (expr: string | undefined) => !expr || expr.trim() === '' || expr.trim() === '1';

/** The survey's texts, questions, options and attributes, in its base language, whichever layout. */
class Tables {
  readonly language: string;

  constructor(private readonly doc: LssDocument) {
    const survey = doc.tables.surveys?.[0];
    this.language = survey?.language || doc.languages[0] || 'en';
  }

  private rows(name: string): LssRow[] {
    return this.doc.tables[name] ?? [];
  }

  /** Rows in the base language; rows without a language belong to every language. */
  private inLanguage(name: string): LssRow[] {
    return this.rows(name).filter((r) => !r.language || r.language === this.language);
  }

  settings(): LssRow {
    return this.inLanguage('surveys_languagesettings').find((r) => !r.surveyls_language || r.surveyls_language === this.language) ??
      this.rows('surveys_languagesettings')[0] ?? {};
  }

  groups(): (LssRow & { name: string; description: string })[] {
    const l10n = new Map(this.inLanguage('group_l10ns').map((r) => [r.gid, r]));
    return this.inLanguage('groups')
      .sort(byOrder('group_order'))
      .map((g) => ({
        ...g,
        name: g.group_name ?? l10n.get(g.gid)?.group_name ?? '',
        description: g.description ?? l10n.get(g.gid)?.description ?? '',
      }));
  }

  private questionText = new Map<string, LssRow>();

  private texts(): Map<string, LssRow> {
    if (!this.questionText.size) for (const r of this.inLanguage('question_l10ns')) this.questionText.set(r.qid, r);
    return this.questionText;
  }

  /** Top-level questions of a group, in order, with their text and help. */
  questions(gid: string): (LssRow & { text: string; helpText: string })[] {
    return this.inLanguage('questions')
      .filter((q) => q.gid === gid && (!q.parent_qid || q.parent_qid === '0'))
      .sort(byOrder('question_order'))
      .map((q) => ({ ...q, text: q.question ?? this.texts().get(q.qid)?.question ?? '', helpText: q.help ?? this.texts().get(q.qid)?.help ?? '' }));
  }

  /** Subquestions of a question on one scale, in order. */
  subquestions(qid: string, scale = '0'): ChoiceOption[] {
    const all = [...this.inLanguage('subquestions'), ...this.inLanguage('questions')];
    const seen = new Set<string>();
    return all
      .filter((s) => s.parent_qid === qid && (s.scale_id ?? '0') === scale && !seen.has(s.qid) && seen.add(s.qid))
      .sort(byOrder('question_order'))
      .map((s) => ({ id: s.title, label: htmlToText(s.question ?? this.texts().get(s.qid)?.question) }));
  }

  /** Answer options of a question on one scale, in order. */
  answers(qid: string, scale = '0'): ChoiceOption[] {
    const l10n = new Map(this.inLanguage('answer_l10ns').map((r) => [r.aid, r]));
    return this.inLanguage('answers')
      .filter((a) => a.qid === qid && (a.scale_id ?? '0') === scale)
      .sort(byOrder('sortorder'))
      .map((a) => ({ id: a.code, label: htmlToText(a.answer ?? l10n.get(a.aid)?.answer) }));
  }

  attributes(qid: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const r of this.rows('question_attributes')) {
      if (r.qid !== qid) continue;
      if (r.language && r.language !== this.language) continue;
      out[r.attribute] = r.value ?? '';
    }
    return out;
  }
}

/** The STELLA survey for a LimeSurvey export, with what didn't carry over. */
export function importLss(doc: LssDocument): LssImport {
  const t = new Tables(doc);
  const content = emptySurveyContent();
  const skipped: LssSkipped[] = [];
  const notes: LssNote[] = [];
  const ids = new Set<string>();
  let imported = 0;

  /** A component id from the LimeSurvey code, made unique and valid. */
  const claim = (wanted: string, fallback: string): string => {
    let base = ID_RE.test(wanted) ? wanted : fallback.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 56) || 'q';
    if (!ID_RE.test(base)) base = 'q';
    let id = base;
    for (let n = 2; ids.has(id); n++) id = `${base.slice(0, 56)}_${n}`;
    ids.add(id);
    return id;
  };
  /** Option ids must be valid and unique within their question. */
  const cleanOptions = (opts: ChoiceOption[]): ChoiceOption[] => {
    const used = new Set<string>();
    return opts.map((o, i) => {
      let id = ID_RE.test(o.id) ? o.id : `o${i + 1}`;
      for (let n = 2; used.has(id); n++) id = `${o.id || 'o'}_${n}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
      used.add(id);
      return { id, label: o.label || o.id };
    });
  };

  const freeOptionId = (opts: ChoiceOption[], wanted: string): string => {
    let id = wanted;
    for (let n = 2; opts.some((o) => o.id === id); n++) id = `${wanted}_${n}`;
    return id;
  };

  const settings = t.settings();
  const title = htmlToText(settings.surveyls_title) || 'Imported LimeSurvey survey';
  const welcome = htmlToText(settings.surveyls_welcometext);
  const end = htmlToText(settings.surveyls_endtext);
  if (welcome) content.pages.push({ id: claim('welcome', 'welcome'), title: 'Welcome', kind: 'fulltext', components: [], body: welcome });

  for (const g of t.groups()) {
    const components: SurveyComponent[] = [];
    if (!alwaysShown(g.grelevance)) notes.push({ code: g.name || `group ${g.gid}`, note: `Its condition was not imported (${g.grelevance!.trim()}); the page is always shown` });
    const description = htmlToText(g.description);
    if (description) components.push({ id: claim(`g${g.gid}_intro`, 'intro'), type: 'text', body: description });

    for (const q of t.questions(g.gid)) {
      const code = q.title || `q${q.qid}`;
      const type = LSS_TYPES[q.type] ?? `type ${q.type}`;
      const attrs = t.attributes(q.qid);
      const question = htmlToText(q.text) || code;
      const help = htmlToText(q.helpText) || undefined;
      const answer: AnswerRule = q.mandatory === 'Y' ? 'required' : q.mandatory === 'S' ? 'reminder' : 'optional';
      const order = attrs.random_order === '1' ? ('shuffle' as const) : ('as_entered' as const);
      const base = { question, ...(help ? { help } : {}), answer };
      const note = (n: string) => notes.push({ code, note: n });
      const made: SurveyComponent[] = [];

      if (NOT_MAPPED[q.type]) {
        skipped.push({ code, type, reason: NOT_MAPPED[q.type] });
        continue;
      }
      if (!alwaysShown(q.relevance)) note(`Its condition was not imported (${q.relevance!.trim()}); the question is always shown`);
      if (q.preg?.trim()) note('Its validation pattern was not imported');

      switch (q.type) {
        case 'X':
          made.push({ id: claim(code, `q${q.qid}`), type: 'text', body: question });
          break;
        case 'L':
        case '!':
        case 'O': {
          const options = cleanOptions(t.answers(q.qid));
          if (q.other === 'Y') {
            options.push({ id: freeOptionId(options, 'other'), label: htmlToText(attrs.other_replace_text) || 'Other' });
            note('"Other" became a plain option; what participants typed for it is not asked');
          }
          if (q.type === 'O') note('The comment box was not imported');
          if (q.type === '!') note('A dropdown list became radio buttons');
          if (!options.length) {
            skipped.push({ code, type, reason: 'It has no answer options' });
            continue;
          }
          made.push({ id: claim(code, `q${q.qid}`), type: 'single_choice', ...base, options, order });
          break;
        }
        case 'Y':
          made.push({ id: claim(code, `q${q.qid}`), type: 'single_choice', ...base, options: [{ id: 'Y', label: 'Yes' }, { id: 'N', label: 'No' }], order: 'as_entered' });
          break;
        case 'G':
          made.push({ id: claim(code, `q${q.qid}`), type: 'single_choice', ...base, options: [{ id: 'F', label: 'Female' }, { id: 'M', label: 'Male' }], order: 'as_entered' });
          note('Gender became a single choice with LimeSurvey\'s two options; check them against your study');
          break;
        case '5':
          made.push({ id: claim(code, `q${q.qid}`), type: 'single_choice', ...base, options: ['1', '2', '3', '4', '5'].map((v) => ({ id: `p${v}`, label: v })), order: 'as_entered' });
          break;
        case 'M':
        case 'P': {
          const options = cleanOptions(t.subquestions(q.qid));
          if (q.other === 'Y') {
            options.push({ id: freeOptionId(options, 'other'), label: htmlToText(attrs.other_replace_text) || 'Other' });
            note('"Other" became a plain option; what participants typed for it is not asked');
          }
          if (q.type === 'P') note('The comment boxes were not imported');
          if (!options.length) {
            skipped.push({ code, type, reason: 'It has no options' });
            continue;
          }
          const min = num(attrs.min_answers);
          const max = num(attrs.max_answers);
          made.push({
            id: claim(code, `q${q.qid}`), type: 'multiple_choice', ...base, options, order,
            ...(min && min > 0 ? { minSelected: Math.min(min, options.length) } : {}),
            ...(max && max > 0 ? { maxSelected: Math.min(max, options.length) } : {}),
          });
          break;
        }
        case 'S':
        case 'T':
        case 'U': {
          const maxLength = num(attrs.maximum_chars);
          made.push({ id: claim(code, `q${q.qid}`), type: 'free_text', ...base, multiline: q.type !== 'S', ...(maxLength && maxLength > 0 ? { maxLength } : {}) });
          break;
        }
        case 'Q':
          for (const s of t.subquestions(q.qid)) {
            made.push({ id: claim(`${code}_${s.id}`, `q${q.qid}_${s.id}`), type: 'free_text', ...base, question: `${question}: ${s.label}`, multiline: false });
          }
          if (made.length) note(`Became ${made.length} free-text questions, one per field`);
          break;
        case 'N': {
          const min = num(attrs.min_num_value_n);
          const max = num(attrs.max_num_value_n);
          made.push({
            id: claim(code, `q${q.qid}`), type: 'number', ...base, integer: attrs.num_value_int_only === '1',
            ...(min !== undefined ? { min } : {}), ...(max !== undefined && (min === undefined || max >= min) ? { max } : {}),
            ...(htmlToText(attrs.suffix) ? { unit: htmlToText(attrs.suffix) } : {}),
          });
          break;
        }
        case 'K': {
          const slider = attrs.slider_layout === '1';
          const smin = num(attrs.slider_min) ?? 0;
          const smax = num(attrs.slider_max) ?? 100;
          const step = num(attrs.slider_accuracy) ?? 1;
          for (const s of t.subquestions(q.qid)) {
            const id = claim(`${code}_${s.id}`, `q${q.qid}_${s.id}`);
            const label = `${question}: ${s.label}`;
            if (slider && smax > smin && step > 0) {
              made.push({ id, type: 'slider', ...base, question: label, min: smin, max: smax, step, minLabel: String(smin), maxLabel: String(smax) });
            } else {
              const min = num(attrs.min_num_value_n);
              const max = num(attrs.max_num_value_n);
              made.push({ id, type: 'number', ...base, question: label, integer: attrs.num_value_int_only === '1',
                ...(min !== undefined ? { min } : {}), ...(max !== undefined && (min === undefined || max >= min) ? { max } : {}) });
            }
          }
          if (made.length) note(`Became ${made.length} ${slider ? 'sliders' : 'number questions'}, one per field`);
          break;
        }
        case 'A':
        case 'B':
        case 'C':
        case 'E':
        case 'F': {
          const rows = cleanOptions(t.subquestions(q.qid));
          let labels: string[];
          if (q.type === 'A') labels = ['1', '', '', '', '5'];
          else if (q.type === 'B') labels = ['1', '', '', '', '', '', '', '', '', '10'];
          else if (q.type === 'C') labels = ['Yes', 'Uncertain', 'No'];
          else if (q.type === 'E') labels = ['Increase', 'Same', 'Decrease'];
          else labels = t.answers(q.qid).map((a) => a.label || a.id);
          if (!rows.length) {
            skipped.push({ code, type, reason: 'It has no rows' });
            continue;
          }
          if (labels.length < 2 || labels.length > 11) {
            skipped.push({ code, type, reason: `It has ${labels.length} scale points; a STELLA matrix has 2 to 11` });
            continue;
          }
          if (q.type === 'F') note('Its answer codes became scale points 1 to ' + labels.length);
          made.push({
            id: claim(code, `q${q.qid}`), type: 'matrix', ...base, rows, points: labels.length,
            pointLabels: labels.map((l, i) => (i === 0 || i === labels.length - 1 ? l || String(i + 1) : l)),
            rowOrder: order,
          });
          break;
        }
        default:
          skipped.push({ code, type, reason: 'STELLA doesn\'t know this question type' });
          continue;
      }
      if (!made.length) {
        skipped.push({ code, type, reason: 'It has no fields' });
        continue;
      }
      components.push(...made);
      imported += made.filter((c) => c.type !== 'text').length;
    }

    if (!components.length) continue;
    // A page holds at most 100 components: a bigger group is split.
    for (let i = 0, part = 1; i < components.length; i += MAX_COMPONENTS_PER_PAGE, part++) {
      const page: SurveyPage = {
        id: claim(`g${g.gid}${part > 1 ? `_${part}` : ''}`, 'page'),
        title: htmlToText(g.name) + (part > 1 ? ` (${part})` : ''),
        kind: 'questions',
        components: components.slice(i, i + MAX_COMPONENTS_PER_PAGE),
      };
      content.pages.push(page);
    }
  }

  if (end) content.pages.push({ id: claim('end', 'end'), title: 'Thank you', kind: 'fulltext', components: [], body: end });
  if (content.pages.length > MAX_PAGES) {
    const dropped = content.pages.splice(MAX_PAGES);
    notes.push({ code: '', note: `Only the first ${MAX_PAGES} pages were imported; ${dropped.length} more were left out` });
  }
  if (doc.languages.length > 1) notes.push({ code: '', note: `Only the base language (${t.language}) was imported; ${doc.languages.length - 1} other language(s) were left out` });
  notes.push({ code: '', note: 'LimeSurvey has no consent component: add one on or before the first page with questions' });

  return {
    title,
    description: htmlToText(settings.surveyls_description),
    language: t.language,
    content,
    report: { imported, skipped, notes },
  };
}
