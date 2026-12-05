import {describe, expect, it} from 'vitest'
import {choices, tailFrame, tailStart} from './terminalTail'

const rule = '─'.repeat(120)
const answer = ['● Here is the answer.', '', '  | a | b |', '  |---|---|', '', '  Last paragraph of the answer.', '']

describe('the bottom part of the screen only the terminal shows', () => {
  it("is Claude Code's status line and input box, not the answer above it", () => {
    const working = [...answer, '✻ Thinking… (12s · ↓ 1.2k tokens · esc to interrupt)', '', rule, '❯ draft', rule, '  ⏵⏵ accept edits on (shift+tab to cycle)', '', '']
    expect(working.slice(tailStart(working)).filter(Boolean)[0]).toMatch(/^✻ Thinking/)
    const idle = [...answer, rule, '❯ ', rule, '  ? for shortcuts']
    expect(idle.slice(tailStart(idle))).toEqual([rule, '❯ ', rule, '  ? for shortcuts'])
    // The answer's own last bullet line is the conversation's.
    const bullet = ['● Updated the file.', '', rule, '❯', rule, '  footer']
    expect(tailStart(bullet)).toBe(2)
  })
  it('is the whole question when one replaces the input box', () => {
    const question = [...answer, rule, ' Bash command', '   npm test', '   Run the tests', '', ' Do you want to proceed?', ' ❯ 1. Yes',
      "   2. Yes, and don't ask again for npm test commands", '   3. No, and tell Claude what to do differently (esc)', '']
    const tail = question.slice(tailStart(question))
    expect(tail[0]).toBe(rule)
    expect(choices(tail)).toEqual([{key: '1', label: 'Yes'}, {key: '2', label: "Yes, and don't ask again for npm test commands"}, {key: '3', label: 'No, and tell Claude what to do differently (esc)'}])
  })
  it("is Codex's prompt with its working line", () => {
    const codex = ['• Done with the change.', '', '• Working (3s • esc to interrupt)', '', '› next request', '', '  gpt-5 high · /project']
    expect(codex.slice(tailStart(codex))).toEqual(['• Working (3s • esc to interrupt)', '', '› next request', '', '  gpt-5 high · /project'])
  })
  it("is Antigravity's input box with its spinner line", () => {
    const working = [...answer, '> Run the tests', '⣷  Working...', rule, '>', rule, 'esc to cancel                    auto · Gemini 4 Neon · low']
    expect(working.slice(tailStart(working))).toEqual(['⣷  Working...', rule, '>', rule, 'esc to cancel                    auto · Gemini 4 Neon · low'])
    const idle = [...answer, rule, '>', rule, '? for shortcuts                  auto · Gemini 4 Neon · low']
    expect(tailStart(idle)).toBe(answer.length)
    // The status line keeps its elapsed time and the line hanging under it.
    const busy = [...answer, '● Ran 1 command (ls)', '⣽  Reading the notes to check the table... 2m 17s', '└ Tip: press ctrl+o to expand', rule, '>', rule, 'esc to cancel']
    expect(busy.slice(tailStart(busy))[0]).toMatch(/^⣽ .*2m 17s$/)
    const tip = [...answer, '✻ Thinking… (12s · esc to interrupt)', '  ⎿  Tip: use /clear', '', rule, '❯ ', rule, '  ? for shortcuts']
    expect(tip.slice(tailStart(tip))[0]).toMatch(/^✻ Thinking/)
    // A tool's output hanging under the answer's bullet stays in the conversation.
    const output = [...answer, '⏺ Bash(ls)', '  ⎿  a.txt', '', rule, '❯ ', rule, '  ? for shortcuts']
    expect(tailStart(output)).toBe(output.length - 4)
  })
  it('never takes numbered text for a question', () => {
    expect(choices(['  2. second step only'])).toEqual([])
    expect(choices(['  2. b', '  3. c'])).toEqual([])
  })
})

describe('the strip frame', () => {
  it('keeps the cursor move and soft wraps of the rows it keeps, and cuts a snapshot to its screen', () => {
    const rows = ['history', 'answer', rule, '❯ text', rule, 'footer']
    const data = rows.join('\r\n') + '\r\x1b[2A\x1b[3C'
    const frame = tailFrame(data, 5, [0, 3], true)
    expect(frame.data).toBe([rule, '❯ text', rule, 'footer'].join('\r\n') + '\r\x1b[2A\x1b[3C')
    expect(frame.rows).toBe(4)
    expect(frame.wrappedRows).toEqual([1])
    expect(frame.plain[3]).toBe('footer')
  })
})
