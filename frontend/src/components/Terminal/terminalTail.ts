import {plainText} from './terminalText'

// The conversation view shows an agent's text from its transcript. What exists
// only on the terminal stays live below it: the status line, the input box and
// any question the agent is asking (a permission prompt, a choice list).

const rule = (line: string) => { const text = line.trim(); return text.length >= 20 && /^[─━═╌┄]+$/.test(text) }
// Claude Code's spinner frames, Antigravity's (braille: "⣷  Working..."), or any line offering to interrupt
// (Codex: "• Working (3s • esc to interrupt)").
// An answer's own bullet (●, ⏺, ⎿) is the conversation's, not status.
const status = (line: string) => /^\s*[·✢✳✶✻✽*\u2801-\u28ff]\s+\S/.test(line) || /esc to (interrupt|cancel)/i.test(line)
const promptLead = /^\s*[›❯>](\s|$)/
// Lines hanging under a status line: Antigravity's "└ …", Claude Code's "⎿ Tip: …".
const hanging = (line: string) => /^\s*[└├│⎿]/.test(line)

/** Where the bottom part of a screen starts that only the terminal shows. */
export function tailStart(lines: string[]): number {
  let end = lines.length
  while (end > 0 && !lines[end - 1].trim()) end--
  if (!end) return 0
  const rules: number[] = []
  for (let i = Math.max(0, end - 30); i < end; i++) if (rule(lines[i])) rules.push(i)
  const last = rules[rules.length - 1], previous = rules[rules.length - 2]
  let start: number
  // Claude Code's and Antigravity's input box: a rule above and below the prompt, then a help line or two.
  if (last !== undefined && previous !== undefined && end - 1 - last <= 4 && last - previous <= 12) start = previous
  // A question replaces the input box: a rule, then the question and its choices.
  else if (last !== undefined && end - last > 4) start = last
  else {
    // Codex and plain prompts: the prompt row and the lines below it.
    let prompt = -1
    for (let i = end - 1; i >= Math.max(0, end - 8); i--) if (promptLead.test(lines[i])) { prompt = i; break }
    start = prompt >= 0 ? prompt : Math.max(0, end - 8)
  }
  // The status line above it ("✻ Thinking… · esc to interrupt", "⣽  Reading… 2m 17s") with
  // the lines hanging under it, across one blank row. Hanging lines alone are the answer's.
  for (let i = start - 1, blanks = 0; i >= Math.max(0, start - 6); i--) {
    if (!lines[i].trim()) { if (++blanks > 1) break; continue }
    if (hanging(lines[i])) continue
    if (status(lines[i])) start = i
    break
  }
  return Math.max(start, end - 30)
}

export interface TailFrame { data: string; rows: number; wrappedRows: number[]; plain: string[] }

/** The screen rows from `tailStart` down, with the cursor and soft wraps kept. */
export function tailFrame(data: string, sourceRows: number, wrappedRows: number[] = [], snapshot = false): TailFrame {
  let rows = data.split('\r\n')
  let wraps = wrappedRows
  if (snapshot && rows.length > sourceRows) {
    const first = rows.length - sourceRows
    rows = rows.slice(first); wraps = wraps.filter(row => row >= first).map(row => row - first)
  }
  // The last row carries the cursor's relative move after a carriage return.
  const plain = rows.map((row, i) => plainText(i === rows.length - 1 ? row.split('\r')[0] : row))
  const start = tailStart(plain)
  return {data: rows.slice(start).join('\r\n'), rows: rows.length - start, wrappedRows: wraps.filter(row => row >= start).map(row => row - start), plain: plain.slice(start)}
}

/** Numbered choices the agent is asking about ("❯ 1. Yes", "2. No"), answered by their digit. */
export function choices(plain: string[]): {key: string; label: string}[] {
  const found: {key: string; label: string}[] = []
  for (const line of plain) {
    const match = /^\s*(?:[│|]\s*)?(?:[❯›>]\s*)?([1-9])[.)]\s+(.+?)\s*(?:│|\|)?\s*$/.exec(line)
    if (match && !found.some(choice => choice.key === match[1])) found.push({key: match[1], label: match[2].trim()})
  }
  // A single numbered line is text, not a question.
  return found.length >= 2 && found[0].key === '1' ? found : []
}
