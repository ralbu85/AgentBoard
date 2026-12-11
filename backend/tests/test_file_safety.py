import asyncio
import hashlib
import json
import os
from pathlib import Path

from starlette.requests import Request
from backend import routes_file, config
from backend.models import FileWriteRequest, NotesSaveRequest
from backend.streamer import _background_stability
from backend.state_detector import detect_state


def test_edit_conflict_preserves_external_changes(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    path = tmp_path / 'a.py'
    path.write_text('original')
    read = asyncio.run(routes_file.read_file(str(path)))
    path.write_text('agent change')
    result = asyncio.run(routes_file.write_file(FileWriteRequest(path=str(path), content='user change', expectedVersion=read['version'])))
    assert result.status_code == 409
    assert path.read_text() == 'agent change'


def test_save_versions_and_new_file_collision(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    path = tmp_path / 'a.py'
    result = asyncio.run(routes_file.write_file(FileWriteRequest(path=str(path), content='hello', expectedVersion='')))
    assert result['version'] == hashlib.sha256(b'hello').hexdigest()
    conflict = asyncio.run(routes_file.write_file(FileWriteRequest(path=str(path), content='overwrite', expectedVersion='')))
    assert conflict.status_code == 409
    result2 = asyncio.run(routes_file.write_file(FileWriteRequest(path=str(path), content='updated', expectedVersion=result['version'])))
    assert result2['ok']
    assert path.read_text() == 'updated'
    assert not list(tmp_path.glob('.*.tmp-*'))


def test_file_stat_changes_with_every_write_and_stays_contained(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    path = tmp_path / 'deck.html'
    path.write_text('<h1>a</h1>')
    first = asyncio.run(routes_file.file_stat(str(path)))['signature']
    read = asyncio.run(routes_file.read_file(str(path)))
    asyncio.run(routes_file.write_file(FileWriteRequest(path=str(path), content='<h1>b</h1>', expectedVersion=read['version'])))
    assert asyncio.run(routes_file.file_stat(str(path)))['signature'] != first
    assert asyncio.run(routes_file.file_stat(str(tmp_path / 'gone.html'))).status_code == 404
    assert asyncio.run(routes_file.file_stat(str(tmp_path))).status_code == 404
    assert asyncio.run(routes_file.file_stat('/etc/passwd')).status_code == 403


def upload_request(body, disconnect=False):
    sent = []
    async def receive():
        if sent and disconnect:
            return {'type': 'http.disconnect'}
        sent.append(body)
        return {'type': 'http.request', 'body': body, 'more_body': disconnect}
    return Request({'type': 'http', 'method': 'POST', 'path': '/'}, receive)


def put(body, folder, name='a.txt', upload='', offset=0, size=-1, exists='ask', disconnect=False):
    """One upload request, called as FastAPI would (every query parameter given)."""
    return asyncio.run(routes_file.upload(upload_request(body, disconnect), name=name, dir=str(folder), upload=upload, offset=offset, size=size, exists=exists))


UP = 'a' * 32


def test_pdf_memos_are_kept_beside_the_file_and_replaced_whole(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    monkeypatch.setattr(routes_file, 'NOTES_DIR', tmp_path / 'notes')
    pdf = tmp_path / 'paper.pdf'
    pdf.write_bytes(b'%PDF-1.7')
    memo = {'id': 'a', 'kind': 'text', 'page': 2, 'rects': [[0.1, 0.2, 0.3, 0.02]], 'text': '수정', 'quote': 'the model', 'created': 1}
    for notes in ([memo], [memo, {**memo, 'id': 'b'}]):
        assert asyncio.run(routes_file.save_notes(NotesSaveRequest(path=str(pdf), notes=notes))) == {'ok': True}
    assert asyncio.run(routes_file.get_notes(str(pdf)))['notes'] == [memo, {**memo, 'id': 'b'}]
    assert pdf.read_bytes() == b'%PDF-1.7'                                   # the PDF itself is untouched
    assert [f.suffix for f in (tmp_path / 'notes').iterdir()] == ['.json']   # no temporary left behind


def test_upload_collision_and_temporary_cleanup(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    first = put(b'first', tmp_path)
    assert first['ok']
    second = put(b'second', tmp_path)
    assert second.status_code == 409
    assert (tmp_path / 'a.txt').read_bytes() == b'first'
    assert not list(tmp_path.glob('.upload-*'))


def test_upload_goes_in_pieces_and_continues_where_the_part_ends(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    assert put(b'abc', tmp_path, upload=UP, size=8) == {'ok': True, 'offset': 3}
    assert [p.name for p in tmp_path.iterdir()] == [f'.upload-{UP}.part']
    # A connection dropped mid-piece keeps what arrived; the next request is told where it ends.
    assert put(b'de', tmp_path, upload=UP, offset=3, size=8, disconnect=True).status_code == 499
    behind = put(b'def', tmp_path, upload=UP, offset=3, size=8)
    assert behind.status_code == 409 and json.loads(behind.body) == {'ok': False, 'offset': 5}
    done = put(b'fgh', tmp_path, upload=UP, offset=5, size=8)
    assert done == {'ok': True, 'path': str(tmp_path / 'a.txt'), 'name': 'a.txt'}
    assert [p.name for p in tmp_path.iterdir()] == ['a.txt']
    assert (tmp_path / 'a.txt').read_bytes() == b'abcdefgh'


def test_upload_asks_before_a_name_that_exists_then_replaces_or_keeps_both(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    (tmp_path / 'a.txt').write_bytes(b'old')
    asked = put(b'new', tmp_path, upload=UP, size=3)
    assert asked.status_code == 409 and json.loads(asked.body)['exists'] is True
    assert put(b'new', tmp_path, upload=UP, size=3, exists='keep')['name'] == 'a (2).txt'
    assert put(b'newer', tmp_path, upload='b' * 32, size=5, exists='replace')['name'] == 'a.txt'
    assert (tmp_path / 'a.txt').read_bytes() == b'newer' and (tmp_path / 'a (2).txt').read_bytes() == b'new'


def test_upload_needs_room_and_leaves_no_part_when_canceled_or_abandoned(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    monkeypatch.setattr(routes_file.shutil, 'disk_usage', lambda _: shutil_usage(free=routes_file.UPLOAD_RESERVE + 10))
    assert put(b'x', tmp_path, upload=UP, size=11).status_code == 507
    assert put(b'x', tmp_path, upload=UP, size=10)['offset'] == 1
    assert asyncio.run(routes_file.cancel_upload(dir=str(tmp_path), upload=UP)) == {'ok': True}
    assert not list(tmp_path.iterdir())
    old = tmp_path / ('.upload-' + 'c' * 32 + '.part')
    old.write_bytes(b'left')
    os.utime(old, (0, 0))
    put(b'x', tmp_path, upload=UP, size=10)
    assert not old.exists()


def shutil_usage(free):
    import shutil
    return shutil._ntuple_diskusage(free * 2, free, free)


def test_download_is_saved_under_its_name_and_can_resume(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    (tmp_path / '보고서.pdf').write_bytes(b'%PDF')
    response = asyncio.run(routes_file.read_file_raw(str(tmp_path / '보고서.pdf'), download=True))
    assert response.headers['content-disposition'].startswith('attachment;')
    assert "filename*=utf-8''%EB%B3%B4" in response.headers['content-disposition']
    assert response.headers['accept-ranges'] == 'bytes'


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
    project = lambda p: asyncio.run(routes_file.tex_project(str(p)))
    main = project(paper / 'main.tex')
    assert main['root'] == str(paper / 'main.tex') and main['pdf'] == str(paper / 'main.pdf') and main['exists']
    assert [f.name for f in routes_file._tex_files(paper / 'main.tex')] == ['main.tex', 'intro.tex', 'detail.tex', 'method.tex']
    # A section file belongs to the main file one folder up that reads it, even one read by an included file.
    assert project(paper / 'sections' / 'method.tex')['root'] == str(paper / 'main.tex')
    assert project(paper / 'sections' / 'detail.tex')['root'] == str(paper / 'main.tex')
    # A magic comment names the main file; a file nobody reads is its own.
    (paper / 'sections' / 'loose.tex').write_text('% !TEX root = ../main.tex\nText.\n')
    assert project(paper / 'sections' / 'loose.tex')['root'] == str(paper / 'main.tex')
    alone = project(paper / 'old.tex')
    assert alone['root'] == str(paper / 'old.tex') and not alone['exists']
    assert project(tmp_path.parent / 'x.tex').status_code == 403


def test_a_shown_file_names_the_version_it_is(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    pdf = tmp_path / 'main.pdf'
    pdf.write_bytes(b'%PDF-1')
    response = asyncio.run(routes_file.read_file_raw(str(pdf)))
    stat = asyncio.run(routes_file.file_stat(str(pdf)))
    assert response.headers['x-file-signature'] == stat['signature']
    pdf.write_bytes(b'%PDF-1.5 recompiled')
    assert asyncio.run(routes_file.file_stat(str(pdf)))['signature'] != response.headers['x-file-signature']


def test_background_idle_uses_output_stability():
    samples = {}
    output = 'Finished the requested task.\ncontext remaining: 95%'
    assert detect_state(output, 'codex', _background_stability(samples, '1', output, 10)) == 'working'
    assert detect_state(output, 'codex', _background_stability(samples, '1', output, 14)) == 'idle'
    assert detect_state('new output', 'codex', _background_stability(samples, '1', 'new output', 15)) == 'working'
