import {expect, it} from 'vitest'
import {checkTex} from './texCheck'

const found = (src: string) => checkTex(src).map(p => [src.slice(p.from, p.to), p.message])

it('names the environment an \\end closes by mistake, and the line it opened on', () => {
  const src = String.raw`\section{Results}
\begin{table}[t]
  \caption{Tracking RMSE over $N = 50$ runs.}\label{tab:rmse}
\end{tabel}
`
  expect(found(src)).toEqual([['tabel', '\\end{tabel}: 열린 환경은 2행의 \\begin{table}입니다']])
})

it('marks what is left open or closed twice', () => {
  expect(found(String.raw`\begin{itemize}
  \item one {\bf bold
\end{itemize}`)).toEqual([['{', '닫지 않은 {']])
  expect(found('\\begin{figure}\n\\centering\n')).toEqual([['\\begin{figure}', '닫지 않은 환경: \\begin{figure}']])
  expect(found('text}\n')).toEqual([['}', '짝이 없는 }']])
  expect(found('\\end{proof}\n')).toEqual([['\\end{proof}', '짝이 없는 \\end{proof}']])
  // An inner environment left open is named when the outer one ends.
  expect(found('\\begin{figure}\n\\begin{center}\n\\end{figure}\n')).toEqual([['\\begin{center}', '닫지 않은 환경: \\begin{center}']])
})

it('ends inline math at a paragraph, as TeX does', () => {
  expect(found('Lowers the RMSE from $0.181 to 0.137.\n\nNext paragraph.\n')).toEqual([['$', '닫지 않은 수식 $']])
  expect(found('A \\(x + y\n')).toEqual([['\\(', '닫지 않은 수식 \\(']])
  expect(found('B \\)\n')).toEqual([['\\)', '짝이 없는 \\)']])
  expect(found('Display $$a$ b$$\n')).toEqual([['$', '수식 $$ 안의 $']])
})

it('passes over what TeX does not read and what is written as text', () => {
  const src = String.raw`\documentclass{article}
\newcommand{\be}{\begin{equation}}
\newcommand{\ee}{\end{equation}}
\newenvironment{note}[1][Note]{\begin{quote}\textbf{#1.}}{\end{quote}}
\def\half{\frac{1}{2}}
\let\oldsection\section
\begin{document}
% \begin{table} only in a comment {
Costs \$5 and 50\% off; see \url{https://example.com/a%20b#c} and \verb|{$|.
\iffalse
\begin{figure} not read {
\fi
\begin{verbatim}
\end{table} $ { raw
\end{verbatim}
A $x \text{ for $y$ }$ and \[ \left( a \right] \] and $$ b $$.
\begin{align}
  a &= \{ b \} \\
\end{align}
\end{document}
\begin{after} anything past the end {
`
  expect(found(src)).toEqual([])
})

it('lets a text command inside math hold math of its own', () => {
  expect(found(String.raw`\[ w_k^c = \text{importance of $k$ for class $c$} \]
\[ D_i=\begin{cases}1 & \text{선박 $i$를 청소했다}\\ 0 & \text{않았다}\end{cases} \]
`)).toEqual([])
  expect(found('\\[ \\text{a $b} \\]\n')).toEqual([['$', '닫지 않은 수식 $']])
})

it('reads an environment the file makes verbatim as verbatim', () => {
  expect(found('\\DefineVerbatimEnvironment{code}{Verbatim}{}\n\\begin{code}\n\\begin{enumerate} { $\n\\end{code}\n')).toEqual([])
})

it('reads a section file on its own: no \\begin{document} is asked for', () => {
  expect(found('\\section{Intro}\nSee Fig.~\\ref{fig:traj} and \\cite{mayne2005}.\n')).toEqual([])
})
