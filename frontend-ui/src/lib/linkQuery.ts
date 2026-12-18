/**
 * The parameters on the link the participant opened, such as Prolific's
 * PROLIFIC_PID (#1187), first value of each. The server keeps only the names
 * the survey's settings list.
 */
export function linkQuery(search: string): Record<string, string> {
  const out: Record<string, string> = {}
  new URLSearchParams(search).forEach((v, k) => {
    if (!(k in out)) out[k] = v
  })
  return out
}
