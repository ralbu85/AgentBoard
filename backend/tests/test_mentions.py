import asyncio
import unicodedata

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import config, mentions, routes_conversation
from backend.auth import verify


@pytest.fixture
def work(tmp_path, monkeypatch):
    """A workspace with papers beside each other, next to another project."""
    root = tmp_path / 'Work'
    for name in ('README.md', 'papers/a/main.tex', 'papers/b/main.tex', 'papers/b/sections/ch2.tex', 'papers/b/figures/loss.pdf',
                 'papers/a/figures/speed.pdf', 'docs/README.md', '.git/HEAD.md', 'node_modules/x/only.js', '성적/결과 표.xlsx', '../Other/PLAN.md'):
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text('x')
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    mentions._too_big.clear()
    return root


def look(root, *names, near=()):
    """Each name's answer: the one path from the workspace, or the paths to choose from."""
    found = asyncio.run(mentions.find(str(root), list(names), [str(path) for path in near]))
    short = {name: [path.removeprefix(str(root) + '/') for path in answer['paths']] for name, answer in found.items()}
    return {name: paths[0] if len(paths) == 1 else paths for name, paths in short.items()}


def test_a_name_is_found_as_agents_write_it(work):
    assert look(work, str(work / 'papers/a/main.tex'), 'papers/b/main.tex', './README.md', 'sections/ch2.tex', 'loss.pdf', '결과 표.xlsx') == {
        str(work / 'papers/a/main.tex'): 'papers/a/main.tex', 'papers/b/main.tex': 'papers/b/main.tex', './README.md': 'README.md',
        'sections/ch2.tex': 'papers/b/sections/ch2.tex', 'loss.pdf': 'papers/b/figures/loss.pdf', '결과 표.xlsx': '성적/결과 표.xlsx'}
    # Another project, named from the folder the two share.
    assert look(work, 'Other/PLAN.md', '../Other/PLAN.md') == {name: str(work.parent / 'Other/PLAN.md') for name in ('Other/PLAN.md', '../Other/PLAN.md')}


def test_what_is_not_there_is_left_out(work):
    (work.parent / 'secret').mkdir()
    assert look(work, 'np.array', 'gone.tex', 'python main.tex', '*.tex', 'ch3/main.tex', 'only.js', 'HEAD.md', '/etc/passwd', '~nobody/x.md', 'a\0b.md', '..', '/') == {}


def test_a_name_several_files_share_is_the_readers_choice_unless_the_agent_worked_on_one(work):
    a, b = work / 'papers/a/main.tex', work / 'papers/b/main.tex'
    assert look(work, 'main.tex') == {'main.tex': ['papers/a/main.tex', 'papers/b/main.tex']}
    assert look(work, 'main.tex', near=[b, work / 'gone/main.tex']) == {'main.tex': 'papers/b/main.tex'}
    assert look(work, 'main.tex', near=[b, a]) == {'main.tex': ['papers/b/main.tex', 'papers/a/main.tex']}
    # One in the agent's own folder is what its bare name says, unless its tools say another.
    assert look(work, 'README.md') == {'README.md': 'README.md'}
    assert look(work, 'README.md', near=[work / 'docs/README.md']) == {'README.md': 'docs/README.md'}
    assert look(work, 'README.md', near=[work / 'docs/README.md', work / 'README.md']) == {'README.md': 'README.md'}
    # A file its tools wrote outside the workspace is found by its name too.
    assert look(work, 'PLAN.md', near=[work.parent / 'Other/PLAN.md']) == {'PLAN.md': str(work.parent / 'Other/PLAN.md')}


def test_two_ways_to_write_one_name_are_both_answered(work):
    assert look(work, 'ch2.tex', './ch2.tex', 'sections//ch2.tex') == {name: 'papers/b/sections/ch2.tex' for name in ('ch2.tex', './ch2.tex', 'sections//ch2.tex')}


def test_a_workspace_reached_through_a_link_keeps_the_explorers_paths(work):
    link = work.parent / 'Link'
    link.symlink_to(work)
    (work / 'shared').symlink_to(work.parent / 'Other')
    assert look(link, 'papers/a/main.tex', 'loss.pdf', str(work / 'README.md'), 'shared/PLAN.md') == {
        'papers/a/main.tex': 'papers/a/main.tex', 'loss.pdf': 'papers/b/figures/loss.pdf', str(work / 'README.md'): 'README.md', 'shared/PLAN.md': 'shared/PLAN.md'}
    assert asyncio.run(mentions.find(str(link), ['shared/'], []))['shared/'] == {'paths': [str(link / 'shared')], 'folder': True, 'cut': False}


def test_a_link_out_of_what_the_file_api_opens_is_not_answered(work, tmp_path, monkeypatch):
    (work / 'papers/secret.md').symlink_to('/etc/passwd')
    assert look(work, 'secret.md', 'papers/secret.md') == {}


def test_a_long_list_is_cut_and_says_so(work, monkeypatch):
    monkeypatch.setattr(mentions, 'CHOICES', 1)
    assert asyncio.run(mentions.find(str(work), ['main.tex'], []))['main.tex'] == {'paths': [str(work / 'papers/a/main.tex')], 'folder': False, 'cut': True}


def test_a_folder_is_one_of_the_workspace(work):
    answer = asyncio.run(mentions.find(str(work), ['papers/b', 'sections/', 'figures/', '../Other', 'README.md/'], []))
    assert {name: (found['folder'], len(found['paths'])) for name, found in answer.items()} == {'papers/b': (True, 1), 'sections/': (True, 1), 'figures/': (True, 2)}


def test_a_name_a_mac_wrote_is_the_name_an_agent_writes(work):
    decomposed = unicodedata.normalize('NFD', '기말고사.xls')
    (work / 'papers' / decomposed).write_text('x')
    assert look(work, '기말고사.xls', 'papers/기말고사.xls') == {name: 'papers/' + decomposed for name in ('기말고사.xls', 'papers/기말고사.xls')}


def test_a_folder_too_big_to_search_answers_what_needs_no_search(work, monkeypatch):
    monkeypatch.setattr(mentions, 'SEARCH', 0)
    assert look(work, 'loss.pdf', 'papers/a/main.tex') == {'papers/a/main.tex': 'papers/a/main.tex'}
    monkeypatch.setattr(mentions, 'SEARCH', 4)
    assert look(work, 'loss.pdf') == {}      # not tried again for a while
    mentions._too_big.clear()
    assert look(work, 'loss.pdf') == {'loss.pdf': 'papers/b/figures/loss.pdf'}


def test_the_page_asks_for_a_sessions_names(work, monkeypatch):
    app = FastAPI()
    app.include_router(routes_conversation.router)
    client = TestClient(app)
    assert client.post('/api/conversations/3/files', json={'names': ['loss.pdf']}).status_code == 401
    app.dependency_overrides[verify] = lambda: True
    session = type('Session', (), {'cwd': str(work)})()
    monkeypatch.setattr(routes_conversation.store, 'get', lambda id: session if id == '3' else None)
    answer = client.post('/api/conversations/3/files', json={'names': ['loss.pdf', 'x.y'], 'near': []})
    assert answer.json() == {'files': {'loss.pdf': {'paths': [str(work / 'papers/b/figures/loss.pdf')], 'folder': False, 'cut': False}}}
    assert client.post('/api/conversations/office:3/files', json={'names': ['loss.pdf']}).status_code == 404
    for body in ({'names': ['x'] * 401}, {'names': ['x' * 1001]}, {'names': ['']}, {'names': 'x'}, {'names': [], 'near': ['x' * 4097]}):
        assert client.post('/api/conversations/3/files', json=body).status_code == 422
