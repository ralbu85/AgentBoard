// A terminal's colours, for the desktop xterm and the native text view phones
// and the conversation's live bottom use: the page's own grey and text
// (index.css --bg-primary, --text-primary) and 16 colours from the code colours'
// family (--syn-*), so a terminal sits in the app like any other sheet.
export const TERMINAL_BACKGROUND = '#242427'
export const TERMINAL_FOREGROUND = '#e3e3e6'

export const TERMINAL_COLORS = [
  '#7a7a83', '#f27272', '#5cc48c', '#e8b04f', '#6aa3f8', '#d78fc9', '#5cc9bb', '#e3e3e6',
  '#9a9aa3', '#f69a9a', '#84d8a8', '#f0c878', '#93bdfb', '#e3aee0', '#86dccf', '#f4f4f6',
] as const

const [black, red, green, yellow, blue, magenta, cyan, white,
  brightBlack, brightRed, brightGreen, brightYellow, brightBlue, brightMagenta, brightCyan, brightWhite] = TERMINAL_COLORS

export const XTERM_THEME = {
  background: TERMINAL_BACKGROUND, foreground: TERMINAL_FOREGROUND, cursor: TERMINAL_FOREGROUND,
  selectionBackground: 'rgba(47, 116, 232, 0.35)',
  black, red, green, yellow, blue, magenta, cyan, white,
  brightBlack, brightRed, brightGreen, brightYellow, brightBlue, brightMagenta, brightCyan, brightWhite,
}
