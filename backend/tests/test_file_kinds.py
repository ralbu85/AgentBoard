import asyncio
import hashlib
import zipfile

from backend import config, routes_file, textfile
from backend.models import FileWriteRequest

read = lambda p: asyncio.run(routes_file.read_file(str(p)))
write = lambda p, content, version, encoding='utf-8': asyncio.run(routes_file.write_file(
    FileWriteRequest(path=str(p), content=content, expectedVersion=version, encoding=encoding)))


def test_a_korean_cp949_file_is_read_and_saved_in_its_own_encoding(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    csv = tmp_path / 'fuel.csv'
    csv.write_bytes('선박,연료\n한빛호,12.5\n'.encode('cp949'))   # Excel's Korean CSV export
    got = read(csv)
    assert (got['content'], got['encoding']) == ('선박,연료\n한빛호,12.5\n', 'cp949')
    saved = write(csv, '선박,연료\n한빛호,13.0\n', got['version'], 'cp949')
    assert saved['ok'] and csv.read_bytes() == '선박,연료\n한빛호,13.0\n'.encode('cp949')
    assert saved['version'] == hashlib.sha256(csv.read_bytes()).hexdigest()
    # A character CP949 lacks is refused, not written as '?'.
    refused = write(csv, '선박 🚢\n', saved['version'], 'cp949')
    assert refused['ok'] is False and '🚢' in refused['error'] and csv.read_bytes() == '선박,연료\n한빛호,13.0\n'.encode('cp949')


def test_utf16_with_its_mark_is_text_and_a_binary_file_has_none(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    wide = tmp_path / 'export.txt'
    wide.write_bytes('표\t값\n'.encode('utf-16'))
    assert (read(wide)['content'], read(wide)['encoding']) == ('표\t값\n', 'utf-16')
    for name, data in [('model.pkl', b'\x80\x04\x95\x10\x00\x00\x00\x00\x00\x00\x00}\x94.'), ('tiny.docx', b'PK\x03\x04\x14\x00\x06\x00\x08\x00\x00\x00!\x00'),
                       ('data.npy', b'\x93NUMPY\x01\x00v\x00{"descr": "<f8"}' + bytes(range(256)))]:
        (tmp_path / name).write_bytes(data)
        got = read(tmp_path / name)
        assert got['binary'] is True and got['content'] == '' and got['version'] == hashlib.sha256(data).hexdigest(), name
    # Plain UTF-8, a log with colour codes, and an empty file stay text.
    (tmp_path / 'run.log').write_text('\x1b[32mok\x1b[0m\tdone\n')
    (tmp_path / 'empty.py').write_text('')
    assert read(tmp_path / 'run.log')['encoding'] == 'utf-8' and read(tmp_path / 'empty.py')['content'] == ''
    assert textfile.decode('ünïcödé'.encode()) == ('ünïcödé', 'utf-8')


def _zip(path, parts: dict[str, str]):
    with zipfile.ZipFile(path, 'w') as z:
        for name, text in parts.items():
            z.writestr(name, text)


R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'


def test_office_files_are_read_into_sheets_blocks_and_slides(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    preview = lambda p: asyncio.run(routes_file.office_preview(str(p)))
    S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    _zip(tmp_path / 'fuel.xlsx', {
        'xl/workbook.xml': f'<workbook {S} {R}><sheets><sheet name="연료" sheetId="1" r:id="rId1"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
        'xl/sharedStrings.xml': f'<sst {S}><si><t>선박</t></si><si><r><t>연</t></r><r><t>료</t></r></si></sst>',
        'xl/worksheets/sheet1.xml': f'<worksheet {S}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
                                    '<row r="3"><c r="A3" t="inlineStr"><is><t>한빛호</t></is></c><c r="C3"><v>12.5</v></c><c r="D3" t="b"><v>1</v></c></row></sheetData></worksheet>',
    })
    book = preview(tmp_path / 'fuel.xlsx')
    assert book == {'kind': 'sheets', 'sheets': [{'name': '연료', 'rows': [['선박', '연료'], [], ['한빛호', '', '12.5', 'TRUE']], 'more': False}]}
    W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    _zip(tmp_path / 'memo.docx', {'word/document.xml': f'<w:document {W}><w:body>'
        '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>결과</w:t></w:r></w:p>'
        '<w:p><w:r><w:t>RMSE는</w:t></w:r><w:r><w:tab/><w:t>0.137</w:t></w:r></w:p>'
        '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>방법</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>값</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
        '</w:body></w:document>'})
    assert preview(tmp_path / 'memo.docx')['blocks'] == [
        {'kind': 'heading', 'level': 1, 'text': '결과'}, {'kind': 'paragraph', 'text': 'RMSE는\t0.137'}, {'kind': 'table', 'rows': [['방법', '값']]}]
    P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
    _zip(tmp_path / 'talk.pptx', {
        'ppt/presentation.xml': f'<p:presentation {P} {R}><p:sldIdLst><p:sldId id="257" r:id="rId3"/><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>',
        'ppt/_rels/presentation.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId2" Target="slides/slide1.xml"/><Relationship Id="rId3" Target="slides/slide2.xml"/></Relationships>',
        'ppt/slides/slide1.xml': f'<p:sld {P}><a:p><a:r><a:t>Second</a:t></a:r></a:p></p:sld>',
        'ppt/slides/slide2.xml': f'<p:sld {P}><a:p><a:r><a:t>First</a:t></a:r></a:p><a:p></a:p></p:sld>',
    })
    assert preview(tmp_path / 'talk.pptx')['slides'] == [{'paragraphs': ['First']}, {'paragraphs': ['Second']}]   # the deck's order, not the files'
    H = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"'
    _zip(tmp_path / 'report.hwpx', {'Contents/section0.xml': f'<hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" {H}>'
        '<hp:p><hp:run><hp:t>연구 보고서</hp:t></hp:run></hp:p><hp:p><hp:run><hp:t>본문</hp:t></hp:run><hp:run><hp:t>입니다</hp:t></hp:run></hp:p></hs:sec>'})
    assert [b['text'] for b in preview(tmp_path / 'report.hwpx')['blocks']] == ['연구 보고서', '본문입니다']
    # Not a zip, an old binary format, outside the roots.
    (tmp_path / 'broken.xlsx').write_bytes(b'not a zip')
    assert preview(tmp_path / 'broken.xlsx').status_code == 422
    (tmp_path / 'deck.key').write_bytes(b'PK')
    assert preview(tmp_path / 'deck.key').status_code == 415
    assert preview(tmp_path.parent / 'x.xlsx').status_code == 403


def test_a_shown_file_answers_ranges_so_media_can_seek(tmp_path, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from backend.auth import verify
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    app = FastAPI()
    app.include_router(routes_file.router)
    app.dependency_overrides[verify] = lambda: None
    clip = tmp_path / 'run.mp4'
    clip.write_bytes(bytes(range(256)) * 4)
    client = TestClient(app)
    part = client.get('/api/file-raw', params={'path': str(clip)}, headers={'Range': 'bytes=100-199'})
    assert part.status_code == 206 and part.content == clip.read_bytes()[100:200]
    assert part.headers['content-type'] == 'video/mp4' and 'x-file-signature' in part.headers
    whole = client.get('/api/file-raw', params={'path': str(clip)})
    assert whole.status_code == 200 and len(whole.content) == 1024 and 'attachment' not in whole.headers.get('content-disposition', '')
    # A browser keeps the bytes and asks whether they are still the file's.
    kept = {'If-None-Match': whole.headers['etag']}
    again = client.get('/api/file-raw', params={'path': str(clip)}, headers=kept)
    assert whole.headers['cache-control'] == 'private, no-cache' and again.status_code == 304 and not again.content
    clip.write_bytes(b'another cut')
    assert client.get('/api/file-raw', params={'path': str(clip)}, headers=kept).content == b'another cut'


def _soffice():
    from backend import convert
    return asyncio.run(convert.soffice())


def test_word_and_old_excel_files_go_through_libreoffice_once_per_version(tmp_path, monkeypatch):
    import os
    import subprocess
    import pytest
    from backend import convert
    found = _soffice()
    if not found:
        pytest.skip('needs LibreOffice')
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    monkeypatch.setattr(convert, 'CACHE', tmp_path / 'cache')
    # A Word file and an old Excel file, made by LibreOffice itself from plain sources.
    (tmp_path / 'memo.txt').write_text('결과 보고\nRMSE 0.137\n')
    (tmp_path / 'fuel.csv').write_text('ship,fuel\nHanbit,12.5\n')
    env = convert._env(found[1])
    for src, to in (('memo.txt', 'docx:MS Word 2007 XML'), ('fuel.csv', 'xls')):
        subprocess.run([found[0], f'-env:UserInstallation=file://{tmp_path / "profile"}', '--headless', '--convert-to', to, '--outdir', str(tmp_path), str(tmp_path / src)],
                       env=env, capture_output=True, timeout=180)
    docx, xls = tmp_path / 'memo.docx', tmp_path / 'fuel.xls'
    assert docx.is_file() and xls.is_file()
    checked = asyncio.run(routes_file.office_pdf(str(docx), check=True))
    assert checked == {'ok': True}
    pdf = asyncio.run(routes_file.office_pdf(str(docx)))
    made = next((tmp_path / 'cache' / 'out').glob('*.pdf'))
    assert str(pdf.path) == str(made) and made.read_bytes().startswith(b"%PDF")
    assert pdf.headers['x-file-signature'] == routes_file._signature(docx.stat())
    # The same version isn't converted again; a new one is.
    stamp = made.stat().st_mtime_ns
    asyncio.run(routes_file.office_pdf(str(docx), check=True))
    assert len(list((tmp_path / 'cache' / 'out').glob('*.pdf'))) == 1
    os.utime(docx, ns=(stamp + 5_000_000_000, stamp + 5_000_000_000))
    asyncio.run(routes_file.office_pdf(str(docx), check=True))
    assert len(list((tmp_path / 'cache' / 'out').glob('*.pdf'))) == 2
    # An .xls is read as a table through its .xlsx form.
    sheets = asyncio.run(routes_file.office_preview(str(xls)))
    assert sheets['kind'] == 'sheets' and sheets['sheets'][0]['rows'][:2] == [['ship', 'fuel'], ['Hanbit', '12.5']]
    assert asyncio.run(routes_file.office_pdf(str(tmp_path / 'memo.txt'))).status_code == 415
    # An old format opens in the browser's editor as the OOXML file LibreOffice makes of it.
    book = asyncio.run(routes_file.office_convert(str(xls)))
    assert zipfile.ZipFile(book.path).namelist() and str(book.path).endswith('.xlsx')
    assert book.headers['x-file-signature'] == routes_file._signature(xls.stat())
    assert asyncio.run(routes_file.office_convert(str(docx))).status_code == 415   # already OOXML
    # Without LibreOffice the page is told why.
    monkeypatch.setattr(convert, '_soffice', None)
    monkeypatch.setattr(convert, '_candidates', lambda: [])
    (tmp_path / 'other.docx').write_bytes(docx.read_bytes())
    missing = asyncio.run(routes_file.office_pdf(str(tmp_path / 'other.docx'), check=True))
    assert missing.status_code == 422 and 'LibreOffice' in missing.body.decode()


def _client(tmp_path, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from backend.auth import verify
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    monkeypatch.setattr(routes_file, 'BACKUPS', tmp_path / 'kept')
    app = FastAPI()
    app.include_router(routes_file.router)
    app.dependency_overrides[verify] = lambda: None
    return TestClient(app)


def test_an_edited_document_goes_over_the_version_it_came_from_and_keeps_the_original(tmp_path, monkeypatch):
    client = _client(tmp_path, monkeypatch)
    book = tmp_path / 'fuel.xlsx'
    _zip(book, {'xl/workbook.xml': '<workbook/>'})
    original = book.read_bytes()
    opened = client.get('/api/file-raw', params={'path': str(book)}).headers['x-file-signature']
    edited = original.replace(b'<workbook/>', b'<workbook >')
    put = lambda data, expected, **extra: client.post('/api/file-bytes', params={'path': str(book), 'expected': expected, **extra}, content=data)
    first = put(edited, opened, backup=1)
    assert first.status_code == 200 and first.json()['ok'] and book.read_bytes() == edited
    kept = first.json()['backup']
    assert kept and kept.startswith(str(tmp_path / 'kept')) and open(kept, 'rb').read() == original
    assert first.json()['signature'] == routes_file._signature(book.stat())
    # Over a version it didn't come from (an agent wrote meanwhile): refused, file untouched.
    stale = put(original, opened)
    assert stale.status_code == 409 and stale.json()['signature'] == first.json()['signature'] and book.read_bytes() == edited
    # Bytes that aren't the file's format, or a format not written here, never land.
    assert put(b'not a zip', first.json()['signature']).status_code == 422
    (tmp_path / 'notes.txt').write_text('x')
    assert client.post('/api/file-bytes', params={'path': str(tmp_path / 'notes.txt'), 'expected': 'x'}, content=b'PK\x03\x04').status_code == 415
    # A Hangul .hwp must be an OLE file; later writes keep no second copy.
    hwp = tmp_path / '보고서.hwp'
    ole = b'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1'
    hwp.write_bytes(ole + b'v1')
    sig = routes_file._signature(hwp.stat())
    assert client.post('/api/file-bytes', params={'path': str(hwp), 'expected': sig}, content=b'PK\x03\x04').status_code == 422
    again = client.post('/api/file-bytes', params={'path': str(hwp), 'expected': sig}, content=ole + b'v2')
    assert again.json()['ok'] and again.json()['backup'] is None and hwp.read_bytes() == ole + b'v2'
    assert len(list((tmp_path / 'kept').iterdir())) == 1
