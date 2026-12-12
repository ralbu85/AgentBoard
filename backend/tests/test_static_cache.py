import asyncio
import gzip

from starlette.requests import Request

from backend import main


def _request(headers: dict[str, str] | None = None):
    return Request({'type': 'http', 'method': 'GET', 'path': '/', 'headers': [(k.lower().encode(), v.encode()) for k, v in (headers or {}).items()]})


def _serve():
    return next(route.endpoint for route in main.app.routes if getattr(route, 'name', '') == 'serve_spa')


def test_only_a_versioned_font_folder_is_cached(tmp_path, monkeypatch):
    monkeypatch.setattr(main, '_frontend_dist', tmp_path)
    pieces = tmp_path / 'fonts' / 'pretendard-1.3.9' / 'woff2-dynamic-subset'
    pieces.mkdir(parents=True)
    (pieces / 'a.woff2').write_bytes(b'font')
    (tmp_path / 'fonts' / 'D2Coding.woff2').write_bytes(b'font')
    (tmp_path / 'index.html').write_text('<html></html>')
    serve = _serve()
    cache = lambda path: asyncio.run(serve(path, _request())).headers['cache-control']
    assert 'immutable' in cache('fonts/pretendard-1.3.9/woff2-dynamic-subset/a.woff2')
    assert cache('fonts/D2Coding.woff2') == 'no-cache, must-revalidate'
    assert cache('fonts/pretendard-1.3.9/../../index.html') == 'no-cache, must-revalidate'


def test_webassembly_goes_compressed_to_a_browser_that_takes_it(tmp_path, monkeypatch):
    monkeypatch.setattr(main, '_frontend_dist', tmp_path)
    (tmp_path / 'assets').mkdir()
    wasm = bytes(range(256)) * 4096   # the gateway compresses text types only
    (tmp_path / 'assets' / 'rhwp_bg-abc.wasm').write_bytes(wasm)
    serve = _serve()
    packed = asyncio.run(serve('assets/rhwp_bg-abc.wasm', _request({'Accept-Encoding': 'gzip, br'})))
    assert packed.headers['content-encoding'] == 'gzip' and packed.media_type == 'application/wasm'
    assert gzip.decompress(packed.body) == wasm and len(packed.body) < len(wasm) // 10
    plain = asyncio.run(serve('assets/rhwp_bg-abc.wasm', _request()))
    assert 'content-encoding' not in plain.headers and plain.body == wasm


def test_a_missing_hangul_editor_page_is_not_this_app(tmp_path, monkeypatch):
    monkeypatch.setattr(main, '_frontend_dist', tmp_path)
    (tmp_path / 'index.html').write_text('<html>app</html>')
    serve = _serve()
    # Not built here: the editor's iframe must fail rather than load the whole app inside itself.
    assert asyncio.run(serve('rhwp-studio/index.html', _request())).status_code == 404
    (tmp_path / 'rhwp-studio').mkdir()
    (tmp_path / 'rhwp-studio' / 'index.html').write_text('<html>studio</html>')
    assert asyncio.run(serve('rhwp-studio/index.html', _request())).body == b'<html>studio</html>'
    assert b'app' in asyncio.run(serve('some/route', _request())).body
