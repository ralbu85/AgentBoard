import {expect, it} from 'vitest'
import {plainTitle, texOutline} from './texOutline'

const Q = '``quotes' + "''"   // LaTeX quotes (backticks can't sit in a template)
const SRC = String.raw`\documentclass{elsarticle}
\newcommand{\mysec}[1]{\section{#1}}
\input{glyphtounicode}
\begin{document}
\begin{abstract}
Short.
\end{abstract}
\section{Introduction}\label{sec:intro}
Text with 50\% of it.
% \section{Old introduction}
\subsection[Short]{A long \textbf{bold} title with $x_0$}
\begin{figure}[t]
\includegraphics{a.pdf}
\caption[Pipeline]{The full pipeline, with ${Q}.}
\end{figure}
\iffalse
\section{Hidden draft}
\fi
\begin{comment}
\section{Commented out}
\end{comment}
\subsubsection*{Unnumbered
  over two lines}
\begin{table*}
\caption{Results by \texorpdfstring{$\alpha$}{alpha}.}
\end{table*}
\paragraph{Run-in.} Text.
\input{sections/method}
\section{Conclusion}
\bibliography{refs}
\appendix
\section{Extra}
\end{document}
`

it('lists what the source itself marks, where it is', () => {
  const items = texOutline(SRC)
  expect(items.map(i => `${i.depth}:${i.kind}:${i.title}`)).toEqual([
    '0:abstract:Abstract',
    '0:section:Introduction',
    '1:subsection:A long bold title with x_0',
    '2:figure:Pipeline',
    '2:subsubsection:Unnumbered over two lines',
    '3:table:Results by alpha.',
    '3:paragraph:Run-in.',
    '4:input:sections/method',
    '0:section:Conclusion',
    '0:references:References',
    '0:appendix:Appendix',
    '0:section:Extra',
  ])
  const lines = SRC.split('\n')
  for (const item of items) expect(lines[item.line - 1].slice(item.from - SRC.split('\n').slice(0, item.line - 1).join('\n').length - (item.line > 1 ? 1 : 0)).startsWith('\\'), item.title).toBe(true)
  expect(items.find(i => i.kind === 'input')?.file).toBe('sections/method')
})

it('reads a section file without a preamble, chapters as the top level', () => {
  const items = texOutline('\\chapter{One}\n\\section{A}\n\\section{B}\n\\chapter{Two}\n')
  expect(items.map(i => `${i.depth}:${i.title}:${i.line}`)).toEqual(['0:One:1', '1:A:2', '1:B:3', '0:Two:4'])
})

it('reads a title as it shows', () => {
  expect(plainTitle(String.raw`Results~and \emph{Discussion}\footnote{See \cite{x}.}\label{s}`)).toBe('Results and Discussion')
  expect(plainTitle('Costs (\\$) \\& ``savings' + "''")).toBe('Costs ($) & “savings”')
  expect(texOutline('text \\% \\section{Kept}\n')[0]?.title).toBe('Kept')
})

it('lists a Markdown document\'s headings, outside front matter and code', async () => {
  const {markdownOutline} = await import('./texOutline')
  const src = '---\ntitle: "# Not a heading"\n---\n\n# Week 1 {#sec-w1}\n\nIntro with **bold**.\n\n```python\n# a comment, not a heading\n```\n\n## The [RMSE](https://x) of $x$\n\nSetext Title\n------------\n\n- item\n---\n'
  const items = markdownOutline(src)
  expect(items.map(i => [i.title, i.depth, i.line])).toEqual([['Week 1', 0, 5], ['The RMSE of x', 1, 13], ['Setext Title', 1, 15]])
  expect(src.slice(items[0].from).startsWith('# Week 1')).toBe(true)
  expect(src.slice(items[2].from).startsWith('Setext Title')).toBe(true)
  expect(markdownOutline('no headings here\n')).toEqual([])
})
