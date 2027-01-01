/**
 * Reads a LimeSurvey survey export (.lss) into its tables (#1192). An .lss is
 * XML that LimeSurvey's writer produces in one fixed shape:
 *
 *   <document>
 *     <LimeSurveyDocType>Survey</LimeSurveyDocType>
 *     <DBVersion>…</DBVersion>
 *     <languages><language>en</language>…</languages>
 *     <questions><fields>…</fields><rows><row><qid><![CDATA[1]]></qid>…</row></rows></questions>
 *     …
 *   </document>
 *
 * This is not a general XML parser, on purpose: it reads elements, text and
 * CDATA, the five predefined entities and numeric character references, and
 * refuses DOCTYPE and entity declarations, so an uploaded file can't expand
 * entities or reach outside itself.
 */

export type LssRow = Record<string, string>;

export interface LssDocument {
  dbVersion: number;
  languages: string[];
  /** Each table by its section name, e.g. questions, question_l10ns, answers. */
  tables: Record<string, LssRow[]>;
}

export class LssFormatError extends Error {}

interface El {
  name: string;
  children: El[];
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e] ?? m;
  });
}

const MAX_DEPTH = 8;
/** Far above any real export (a large one has a few thousand), and bounds memory per upload. */
const MAX_ELEMENTS = 200_000;

/** Elements with their text; attributes are ignored (an .lss has none that matter). */
function parse(xml: string): El {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new LssFormatError('The file declares a DOCTYPE or entities, which a LimeSurvey export never does');
  const root: El = { name: '#root', children: [], text: '' };
  const stack: El[] = [root];
  let elements = 0;
  let i = 0;
  while (i < xml.length) {
    const lt = xml.indexOf('<', i);
    const top = stack[stack.length - 1];
    if (lt < 0) {
      top.text += decodeEntities(xml.slice(i));
      break;
    }
    if (lt > i) top.text += decodeEntities(xml.slice(i, lt));
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end < 0) throw new LssFormatError('Unclosed CDATA section');
      top.text += xml.slice(lt + 9, end);
      i = end + 3;
    } else if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end < 0) throw new LssFormatError('Unclosed comment');
      i = end + 3;
    } else if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end < 0) throw new LssFormatError('Unclosed processing instruction');
      i = end + 2;
    } else {
      const end = xml.indexOf('>', lt + 1);
      if (end < 0) throw new LssFormatError('Unclosed tag');
      const tag = xml.slice(lt + 1, end).trim();
      i = end + 1;
      if (tag.startsWith('/')) {
        const name = tag.slice(1).trim();
        if (stack.length < 2 || top.name !== name) throw new LssFormatError(`Unexpected </${name}>`);
        stack.pop();
      } else {
        const selfClosing = tag.endsWith('/');
        const name = (selfClosing ? tag.slice(0, -1) : tag).trim().split(/\s/)[0];
        if (!/^[A-Za-z_][\w.-]*$/.test(name)) throw new LssFormatError(`Bad tag <${tag}>`);
        if (++elements > MAX_ELEMENTS) throw new LssFormatError('The file has more elements than a LimeSurvey export');
        const el: El = { name, children: [], text: '' };
        top.children.push(el);
        if (!selfClosing) {
          if (stack.length > MAX_DEPTH) throw new LssFormatError('The file is nested deeper than a LimeSurvey export');
          stack.push(el);
        }
      }
    }
  }
  if (stack.length !== 1) throw new LssFormatError(`<${stack[stack.length - 1].name}> is never closed`);
  return root;
}

const child = (el: El, name: string) => el.children.find((c) => c.name === name);

/** The tables of a LimeSurvey survey export, or LssFormatError. */
export function readLss(xml: string): LssDocument {
  const doc = child(parse(xml.replace(/^\uFEFF/, '')), 'document');
  if (!doc) throw new LssFormatError('Not a LimeSurvey export: no <document>');
  const kind = child(doc, 'LimeSurveyDocType')?.text.trim();
  if (kind !== 'Survey') {
    throw new LssFormatError(kind ? `This is a LimeSurvey ${kind} export; import a survey (.lss)` : 'Not a LimeSurvey survey export');
  }
  const tables: Record<string, LssRow[]> = {};
  for (const section of doc.children) {
    const rows = child(section, 'rows');
    if (!rows) continue;
    tables[section.name] = rows.children
      .filter((r) => r.name === 'row')
      .map((r) => Object.fromEntries(r.children.map((f) => [f.name, f.text])));
  }
  const languages = (child(doc, 'languages')?.children ?? []).map((l) => l.text.trim()).filter(Boolean);
  return { dbVersion: Number(child(doc, 'DBVersion')?.text.trim()) || 0, languages, tables };
}
