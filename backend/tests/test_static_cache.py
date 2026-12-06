import asyncio

from backend import main


def test_only_a_versioned_font_folder_is_cached(tmp_path, monkeypatch):
    monkeypatch.setattr(main, '_frontend_dist', tmp_path)
    pieces = tmp_path / 'fonts' / 'pretendard-1.3.9' / 'woff2-dynamic-subset'
    pieces.mkdir(parents=True)
    (pieces / 'a.woff2').write_bytes(b'font')
    (tmp_path / 'fonts' / 'D2Coding.woff2').write_bytes(b'font')
    (tmp_path / 'index.html').write_text('<html></html>')
    serve = next(route.endpoint for route in main.app.routes if getattr(route, 'name', '') == 'serve_spa')
    cache = lambda path: asyncio.run(serve(path)).headers['cache-control']
    assert 'immutable' in cache('fonts/pretendard-1.3.9/woff2-dynamic-subset/a.woff2')
    assert cache('fonts/D2Coding.woff2') == 'no-cache, must-revalidate'
    assert cache('fonts/pretendard-1.3.9/../../index.html') == 'no-cache, must-revalidate'
