import asyncio
import os
import shutil
import subprocess
from pathlib import Path

import pytest

from backend import config, routes_tex


@pytest.fixture(autouse=True)
def wrapper_check(tmp_path, monkeypatch):
    """Whether compiles here go through the wrapper is this machine's config (and
    the live tmux server's PATH): each test says what the check answers."""
    check = tmp_path / 'check.sh'
    check.write_text('exit 0\n')
    monkeypatch.setattr(routes_tex, '_CHECK', check)
    monkeypatch.setattr(routes_tex, '_wrapper_seen', None)
    return check


def test_a_latex_source_finds_its_main_file_and_pdf(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    paper = tmp_path / 'paper'
    (paper / 'sections').mkdir(parents=True)
    (paper / 'main.tex').write_text('\\documentclass{article}\n% \\input{old}\n\\begin{document}\n\\input{sections/intro}\n\\include{sections/method.tex}\n\\end{document}\n')
    (paper / 'sections' / 'intro.tex').write_text('\\section{Intro}\n\\input{sections/detail}\n')
    (paper / 'sections' / 'detail.tex').write_text('Details.\n')
    (paper / 'sections' / 'method.tex').write_text('\\section{Method}\n')
    (paper / 'old.tex').write_text('Never read.\n')
    (paper / 'main.pdf').write_bytes(b'%PDF')
    project = lambda p: asyncio.run(routes_tex.tex_project(str(p)))
    main = project(paper / 'main.tex')
    assert main['root'] == str(paper / 'main.tex') and main['pdf'] == str(paper / 'main.pdf') and main['exists']
    assert main['synctex'] == 'missing'
    assert [f.name for f in routes_tex._tex_files(paper / 'main.tex')] == ['main.tex', 'intro.tex', 'detail.tex', 'method.tex']
    # A section file belongs to the main file one folder up that reads it, even one read by an included file.
    assert project(paper / 'sections' / 'method.tex')['root'] == str(paper / 'main.tex')
    assert project(paper / 'sections' / 'detail.tex')['root'] == str(paper / 'main.tex')
    # A magic comment names the main file; a file nobody reads is its own.
    (paper / 'sections' / 'loose.tex').write_text('% !TEX root = ../main.tex\nText.\n')
    assert project(paper / 'sections' / 'loose.tex')['root'] == str(paper / 'main.tex')
    alone = project(paper / 'old.tex')
    assert alone['root'] == str(paper / 'old.tex') and not alone['exists']
    assert project(tmp_path.parent / 'x.tex').status_code == 403


def test_a_pdf_without_a_map_says_whether_compiling_again_would_write_one(tmp_path, monkeypatch, wrapper_check):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    (tmp_path / 'p.tex').write_text('\\documentclass{article}\n')
    (tmp_path / 'p.pdf').write_bytes(b'%PDF')
    project = lambda: asyncio.run(routes_tex.tex_project(str(tmp_path / 'p.tex')))
    # New sessions find TeX's own engines first (a rebuilt machine): no compile writes a map.
    fake = tmp_path / 'bin'
    fake.mkdir()
    (fake / 'tmux').write_text('#!/bin/sh\necho PATH=/usr/bin:/bin\n')
    (fake / 'tmux').chmod(0o755)
    monkeypatch.setenv('PATH', f'{fake}:{os.environ["PATH"]}')
    monkeypatch.setattr(routes_tex, '_CHECK', Path(__file__).resolve().parents[2] / 'tools' / 'synctex' / 'install.sh')
    assert project() == {'root': str(tmp_path / 'p.tex'), 'pdf': str(tmp_path / 'p.pdf'), 'exists': True,
                         'synctex': 'missing', 'wrapped': False}
    # An older copy of the wrapper still writes maps.
    wrapper_check.write_text('exit 2\n')
    monkeypatch.setattr(routes_tex, '_CHECK', wrapper_check)
    monkeypatch.setattr(routes_tex, '_wrapper_seen', None)
    assert project()['wrapped'] is True


@pytest.mark.skipif(not shutil.which('pdflatex') or not shutil.which('synctex'), reason='needs TeX and synctex')
def test_the_map_answers_only_for_the_pdf_and_source_it_was_made_from(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    tex = tmp_path / 'paper.tex'
    tex.write_text('\\documentclass{article}\n\\begin{document}\n\\section{Intro}\nFirst paragraph here.\n\n'
                   '\\section{Method}\nSecond paragraph.\n\\end{document}\n')
    subprocess.run(['pdflatex', '-synctex=1', '-interaction=nonstopmode', tex.name], cwd=tmp_path, capture_output=True, timeout=120)
    pdf = tmp_path / 'paper.pdf'
    assert asyncio.run(routes_tex.tex_project(str(tex)))['synctex'] == 'ok'
    view = lambda line: asyncio.run(routes_tex.synctex_view(str(pdf), str(tex), line))
    edit = lambda page, x, y: asyncio.run(routes_tex.synctex_edit(str(pdf), page, x, y))
    # Source → PDF → source comes back to the same line.
    for line in (4, 7):
        box = view(line)['boxes'][0]
        assert box['page'] == 1
        back = edit(1, box['h'] + box['W'] / 2, box['v'] - box['H'] / 2)
        assert back == {'file': str(tex), 'line': line, 'changed': False}
    # A source changed after the compile, or a PDF written by another one, gets no answer.
    stamp = pdf.stat().st_mtime
    os.utime(tex, (stamp + 60, stamp + 60))
    assert view(4).status_code == 409 and b'edited' in view(4).body
    os.utime(tex, (stamp - 60, stamp - 60))
    os.utime(pdf, (stamp + 60, stamp + 60))
    assert edit(1, 200, 160).status_code == 409 and b'stale' in edit(1, 200, 160).body
    (tmp_path / 'paper.synctex.gz').unlink()
    assert b'missing' in view(4).body


@pytest.mark.skipif(not all(shutil.which(c) for c in ('pdflatex', 'synctex', 'gzip', 'sha1sum')), reason='needs TeX, synctex, gzip and sha1sum')
def test_the_map_follows_the_lines_it_compiled_into_the_source_edited_since(tmp_path, monkeypatch):
    home, bin_, paper = tmp_path / 'home', tmp_path / 'bin', tmp_path / 'paper'
    for folder in (home, bin_, paper):
        folder.mkdir()
    wrapper = Path(__file__).resolve().parents[2] / 'tools' / 'synctex' / 'latex-synctex'
    (bin_ / 'pdflatex').symlink_to(wrapper)
    tex, pdf = paper / 'p.tex', paper / 'p.pdf'
    tex.write_text('\\documentclass{article}\n\\begin{document}\n\\section{Intro}\nFirst paragraph here.\n\n'
                   'Second paragraph, the one we follow.\n\\end{document}\n')
    env = {**os.environ, 'HOME': str(home), 'PATH': f'{bin_}:{os.environ["PATH"]}'}
    subprocess.run(['pdflatex', '-interaction=nonstopmode', 'p.tex'], cwd=paper, env=env, capture_output=True, timeout=120)
    assert (paper / 'p.synctex.gz').is_file()   # the wrapper asked for the map
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    monkeypatch.setattr(routes_tex, '_COPIES', home / '.cache' / 'agentboard' / 'synctex')
    view = lambda line: asyncio.run(routes_tex.synctex_view(str(pdf), str(tex), line))
    edit = lambda page, x, y: asyncio.run(routes_tex.synctex_edit(str(pdf), page, x, y))
    before = view(6)['boxes'][0]
    # After the compile, a paragraph is written above the section and the first one is reworded.
    text = tex.read_text().split('\n')
    text[2:4] = ['A new paragraph.', '', 'Another new one.', '', '\\section{Intro}', 'First paragraph, reworded.']
    tex.write_text('\n'.join(text))
    stamp = (paper / 'p.synctex.gz').stat().st_mtime
    os.utime(tex, (stamp + 30, stamp + 30))
    assert asyncio.run(routes_tex.tex_project(str(tex)))['synctex'] == 'ok'
    # Its line moved from 6 to 10: both ways follow it, unchanged.
    after = view(10)
    assert after['changed'] is False and after['boxes'][0] == before
    assert edit(1, before['h'] + 20, before['v'] - before['H'] / 2) == {'file': str(tex), 'line': 10, 'changed': False}
    # A line written since isn't in the PDF; the reworded one is, as it was.
    assert view(3).status_code == 409 and b'"new"' in view(3).body
    assert view(8)['changed'] is True
