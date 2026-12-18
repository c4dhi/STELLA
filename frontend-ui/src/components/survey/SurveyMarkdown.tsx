/**
 * A small Markdown renderer for survey text (#1185): headings, paragraphs,
 * bullet and numbered lists, bold, italic, inline code, links and images.
 * The app has no Markdown library; this builds React elements only (never
 * HTML strings), and links and images must be http(s) (links also mailto).
 */
import type { ReactNode } from 'react'

const SAFE_LINK = /^(https?:|mailto:)/i
const SAFE_IMAGE = /^https?:/i

const INLINE = /(!\[([^\]]*)\]\(([^)\s]+)\))|(\[([^\]]+)\]\(([^)\s]+)\))|(\*\*([^*]+)\*\*)|(`([^`]+)`)|(\*([^*\s][^*]*)\*)|(_([^_\s][^_]*)_)/

function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = []
  let rest = text
  let i = 0
  while (rest) {
    const m = INLINE.exec(rest)
    if (!m) {
      out.push(rest)
      break
    }
    if (m.index > 0) out.push(rest.slice(0, m.index))
    const key = `${keyBase}-${i++}`
    if (m[1]) {
      out.push(SAFE_IMAGE.test(m[3]) ? <img key={key} src={m[3]} alt={m[2]} className="max-w-full rounded-lg my-2" /> : m[2])
    } else if (m[4]) {
      out.push(
        SAFE_LINK.test(m[6]) ? (
          <a key={key} href={m[6]} target="_blank" rel="noopener noreferrer" className="underline">
            {inline(m[5], key)}
          </a>
        ) : (
          m[5]
        ),
      )
    } else if (m[7]) {
      out.push(<strong key={key}>{inline(m[8], key)}</strong>)
    } else if (m[9]) {
      out.push(<code key={key} className="px-1 rounded bg-surface-secondary dark:bg-surface-dark-tertiary text-[0.9em]">{m[10]}</code>)
    } else {
      out.push(<em key={key}>{inline(m[12] ?? m[14], key)}</em>)
    }
    rest = rest.slice(m.index + m[0].length)
  }
  return out
}

type Block =
  | { kind: 'h'; level: number; text: string }
  | { kind: 'p'; lines: string[] }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }

function blocks(src: string): Block[] {
  const out: Block[] = []
  for (const raw of src.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd()
    const last = out[out.length - 1]
    const h = /^(#{1,6})\s+(.*)$/.exec(line)
    const ul = /^\s*[-*+]\s+(.*)$/.exec(line)
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line)
    if (!line.trim()) {
      out.push({ kind: 'p', lines: [] })
    } else if (h) {
      out.push({ kind: 'h', level: h[1].length, text: h[2] })
    } else if (ul) {
      if (last?.kind === 'ul') last.items.push(ul[1])
      else out.push({ kind: 'ul', items: [ul[1]] })
    } else if (ol) {
      if (last?.kind === 'ol') last.items.push(ol[1])
      else out.push({ kind: 'ol', items: [ol[1]] })
    } else if (last?.kind === 'p') {
      last.lines.push(line)
    } else {
      out.push({ kind: 'p', lines: [line] })
    }
  }
  return out.filter((b) => b.kind !== 'p' || b.lines.length > 0)
}

export default function SurveyMarkdown({ text, className = '' }: { text: string; className?: string }) {
  return (
    <div className={`space-y-3 leading-relaxed ${className}`}>
      {blocks(text).map((b, i) => {
        const key = `b${i}`
        if (b.kind === 'h') {
          const cls = b.level <= 1 ? 'text-xl font-medium' : b.level === 2 ? 'text-lg font-medium' : 'text-base font-semibold'
          return <p key={key} role="heading" aria-level={b.level} className={cls}>{inline(b.text, key)}</p>
        }
        if (b.kind === 'ul' || b.kind === 'ol') {
          const items = b.items.map((it, j) => <li key={j}>{inline(it, `${key}-${j}`)}</li>)
          return b.kind === 'ul'
            ? <ul key={key} className="list-disc pl-5 space-y-1">{items}</ul>
            : <ol key={key} className="list-decimal pl-5 space-y-1">{items}</ol>
        }
        if (b.kind !== 'p') return null
        return (
          <p key={key}>
            {b.lines.map((l: string, j: number) => (
              <span key={j}>
                {j > 0 && <br />}
                {inline(l, `${key}-${j}`)}
              </span>
            ))}
          </p>
        )
      })}
    </div>
  )
}
