import asyncio
import os
import shutil
import subprocess
from pathlib import Path

import pytest

from backend import config, routes_lint, routes_tex, texlog
from backend.models import LintRequest

# A pdfTeX log as TeX writes it: files opened and closed with parentheses, a
# line broken at 79 bytes, help text after an error.
LOG = '''This is pdfTeX, Version 3.14159265-2.6-1.40.20 (TeX Live 2019/Debian)
**main.tex
(./main.tex
LaTeX2e <2020-02-02> patch level 2
(/usr/share/texlive/texmf-dist/tex/latex/base/article.cls
Document Class: article 2019/12/20 v1.4l Standard LaTeX document class
(/usr/share/texlive/texmf-dist/tex/latex/base/size10.clo))
No file main.aux.

LaTeX Warning: Reference `sec:missing' on page 1 undefined on input line 5.


LaTeX Warning: Citation `nobody2020' on page 1 undefined on input line 5.

(./sections/results.tex

Package natbib Warning: Citation `mayne2005' on page 1 undefined on input line
(natbib)                2.

! Undefined control sequence.
l.3 The robust MPC lowers the RMSE \\foo
                                       {} from $0.181$ to $0.137$.
The control sequence at the end of the top line
of your error message was never \\def'ed. If you have
misspelled it (e.g., `\\hobx'), type `I' and the correct
spelling (e.g., `I\\hbox'). Otherwise just continue,
and I'll forget about whatever was undefined.


! LaTeX Error: \\begin{table} on input line 4 ended by \\end{tabel}.

See the LaTeX manual or LaTeX Companion for explanation.
l.6 \\end{tabel}

(See the <inserted text> above.)
) [1] (./main.aux)

LaTeX Warning: There were undefined references.

 )
'''
MAIN = '\\documentclass{article}\n\\begin{document}\n\\section{Intro}\nText.\nSee Section~\\ref{sec:missing} and \\cite{nobody2020}.\n\\input{sections/results}\n\\end{document}\n'
RESULTS = ['\\section{Results}', 'As in \\citet{mayne2005}, we compare.', 'The robust MPC lowers the RMSE \\foo{} from $0.181$ to $0.137$.',
           '\\begin{table}[t]', '  \\caption{Tracking RMSE.}', '\\end{tabel}', '']


def test_the_log_names_each_problem_with_the_file_and_line_tex_was_reading():
    issues = texlog.parse(LOG.encode())
    assert [(i.file, i.line, i.severity, i.message, i.token) for i in issues] == [
        ('./main.tex', 5, 'warning', '정의되지 않은 참조: sec:missing', 'sec:missing'),
        ('./main.tex', 5, 'warning', '정의되지 않은 인용: nobody2020', 'nobody2020'),
        # A package continues its warning on lines marked with its name; the line number is there.
        ('./sections/results.tex', 2, 'warning', '정의되지 않은 인용: mayne2005', 'mayne2005'),
        ('./sections/results.tex', 3, 'error', '정의되지 않은 명령: \\foo', '\\foo'),
        ('./sections/results.tex', 6, 'error', '\\end{tabel}: 열린 환경은 4행의 \\begin{table}입니다', 'tabel'),
    ]


def test_a_line_tex_broke_at_79_bytes_is_read_whole():
    wrapped = 'LaTeX Warning: Reference `a-very-long-label-for-the-trajectory-figure\' on page '
    assert len(wrapped.encode()) == texlog.WRAP
    log = f'(./main.tex\n{wrapped}\n12 undefined on input line 41.\n)\n'
    assert [(i.line, i.token) for i in texlog.parse(log.encode())] == [(41, 'a-very-long-label-for-the-trajectory-figure')]
    # -file-line-error names the file itself.
    located = texlog.parse(b'(./main.tex\n./sections/a.tex:7: Undefined control sequence.\nl.7 \\bad\n         \n)\n')
    assert [(i.file, i.line, i.message) for i in located] == [('./sections/a.tex', 7, '정의되지 않은 명령: \\bad')]


def _paper(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    monkeypatch.setattr(routes_tex, '_roots', {})
    monkeypatch.setattr(routes_tex, '_logs', {})
    paper = tmp_path / 'paper'
    (paper / 'sections').mkdir(parents=True)
    (paper / 'main.tex').write_text(MAIN)
    results = paper / 'sections' / 'results.tex'
    results.write_text('\n'.join(RESULTS))
    log = paper / 'main.log'
    log.write_text(LOG)
    stamp = log.stat().st_mtime
    os.utime(results, (stamp - 5, stamp - 5))   # saved before the compile
    return paper, results


def report(path: Path, content: str):
    return asyncio.run(routes_tex.tex_log(LintRequest(path=str(path), content=content)))


def test_a_compile_log_marks_the_file_s_own_lines_followed_into_the_edited_tab(tmp_path, monkeypatch):
    paper, results = _paper(tmp_path, monkeypatch)
    out = report(results, results.read_text())
    assert out['state'] == 'ok'
    assert [(i['line'], i['token']) for i in out['issues']] == [(2, 'mayne2005'), (3, '\\foo'), (6, 'tabel')]
    # The main file gets its own two, and nothing of the section's.
    assert [i['line'] for i in report(paper / 'main.tex', MAIN)['issues']] == [5, 5]
    # Two lines typed above move them; a fixed line (rewritten since) loses its mark.
    edited = RESULTS[:1] + ['New text.', ''] + RESULTS[1:5] + ['\\end{table}', '']
    assert [(i['line'], i['token']) for i in report(results, '\n'.join(edited))['issues']] == [(4, 'mayne2005'), (5, '\\foo')]


def test_a_file_saved_after_its_compile_without_the_compile_s_copy_gets_no_marks(tmp_path, monkeypatch):
    paper, results = _paper(tmp_path, monkeypatch)
    stamp = (paper / 'main.log').stat().st_mtime
    os.utime(results, (stamp + 30, stamp + 30))
    assert report(results, results.read_text()) == {'state': 'edited', 'issues': []}
    (paper / 'main.log').unlink()
    assert report(results, results.read_text()) == {'state': 'missing', 'issues': []}
    assert report(tmp_path.parent / 'x.tex', '').status_code == 403


@pytest.mark.skipif(not all(shutil.which(c) for c in ('pdflatex', 'gzip', 'sha1sum')), reason='needs TeX, gzip and sha1sum')
def test_a_real_compile_s_errors_follow_edits_through_the_wrapper_s_copy(tmp_path, monkeypatch):
    home, bin_, paper = tmp_path / 'home', tmp_path / 'bin', tmp_path / 'paper'
    for folder in (home, bin_, paper / 'sections'):
        folder.mkdir(parents=True)
    (bin_ / 'pdflatex').symlink_to(Path(__file__).resolve().parents[2] / 'tools' / 'synctex' / 'latex-synctex')
    (paper / 'main.tex').write_text('\\documentclass{article}\n\\begin{document}\n\\input{sections/a}\n\\end{document}\n')
    a = paper / 'sections' / 'a.tex'
    a.write_text('First line.\nSee \\ref{nowhere}.\nAnd \\undefinedthing here.\n')
    env = {**os.environ, 'HOME': str(home), 'PATH': f'{bin_}:{os.environ["PATH"]}'}
    subprocess.run(['pdflatex', '-interaction=nonstopmode', 'main.tex'], cwd=paper, env=env, capture_output=True, timeout=120)
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    monkeypatch.setattr(routes_tex, '_COPIES', home / '.cache' / 'agentboard' / 'synctex')
    monkeypatch.setattr(routes_tex, '_roots', {})
    monkeypatch.setattr(routes_tex, '_logs', {})
    # Saved since with a line on top: the compile's copy still places both.
    a.write_text('Added on top.\n' + a.read_text())
    stamp = (paper / 'main.log').stat().st_mtime
    os.utime(a, (stamp + 30, stamp + 30))
    out = report(a, a.read_text())
    assert out['state'] == 'ok'
    assert [(i['line'], i['severity'], i['token']) for i in out['issues']] == [(3, 'warning', 'nowhere'), (4, 'error', '\\undefinedthing')]


ruff = pytest.mark.skipif(not routes_lint._ruff(), reason='needs ruff')


def lint(path: Path, content: str):
    return asyncio.run(routes_lint.lint(LintRequest(path=str(path), content=content)))


@ruff
def test_python_is_linted_as_the_tab_holds_it_for_mistakes_only(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    script = tmp_path / 'analysis.py'   # never saved: the tab's text is what is read
    out = lint(script, 'import json\nimport numpy as np\n\n@dataclass\nclass Result:\n    x: int = 1\n\nprint(np.pi)\n')
    assert out['available']
    found = {f['code']: f for f in out['findings']}
    # Ruff's own defaults would also sort imports and modernise code; without the project's settings, mistakes only.
    assert set(found) == {'F401', 'F821'}
    assert found['F821']['severity'] == 'error' and (found['F821']['row'], found['F821']['col']) == (4, 2)
    assert found['F401']['severity'] == 'warning'
    assert found['F401']['fix']['edits'] == [{'row': 1, 'col': 1, 'endRow': 2, 'endCol': 1, 'content': ''}]
    # A syntax error is an error.
    broken = lint(script, 'def f(:\n    pass\n')['findings']
    assert broken and broken[0]['severity'] == 'error'
    assert lint(tmp_path / 'notes.md', 'import json')['findings'] == []
    assert lint(tmp_path.parent / 'x.py', '').status_code == 403


@ruff
def test_a_project_s_own_ruff_settings_apply(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    (tmp_path / 'pyproject.toml').write_text('[project]\nname = "x"\n\n[tool.ruff.lint]\nselect = ["I"]\n')
    (tmp_path / 'src').mkdir()
    codes = {f['code'] for f in lint(tmp_path / 'src' / 'a.py', 'import sys\nimport json\n')['findings']}
    assert codes == {'I001'}


@ruff
def test_python_is_laid_out_by_ruff_format_only_when_asked(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    fmt = lambda content, name='a.py': asyncio.run(routes_lint.format_source(LintRequest(path=str(tmp_path / name), content=content)))
    assert fmt('x = {1:2,\n  3:4}\ndef f( a ):\n  return a\n') == {'content': 'x = {1: 2, 3: 4}\n\n\ndef f(a):\n    return a\n'}
    assert fmt('def f(:\n')['error'].startswith('1행의 문법 오류 때문에 정렬하지 못했습니다')
    assert 'error' in fmt('{}', 'a.json')
