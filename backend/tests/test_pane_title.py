import asyncio
from backend import tmux


def test_display_info_preserves_automatic_title_with_separator(monkeypatch):
    async def run(args):
        return '/project|codex|123|456|1|문서 검토 | project\n'
    monkeypatch.setattr(tmux, 'tmux_run', run)
    info = asyncio.run(tmux.display_info('term-test'))
    assert info['auto_title'] == '문서 검토 | project'
    assert info['alt_screen'] is True
    assert info['pid'] == 456


def test_display_info_accepts_missing_title(monkeypatch):
    async def run(args):
        return '/project|bash|123|456|0'
    monkeypatch.setattr(tmux, 'tmux_run', run)
    assert asyncio.run(tmux.display_info('term-test'))['auto_title'] == ''


def test_a_terminal_nothing_has_titled_has_no_title():
    # tmux gives a new pane the machine's name; agy never writes over it, and every one of its sessions was called that.
    assert tmux.clean_pane_title(tmux.HOST) == ''
    assert tmux.clean_pane_title(f'{tmux.HOST} 점검') == f'{tmux.HOST} 점검'


def test_state_decoration_is_not_a_conversation_title():
    assert tmux.clean_pane_title('[ . ] Action Required | Research | project') == 'Research | project'
    assert tmux.clean_pane_title('[ ! ] Action Required | Current task') == 'Current task'
    assert tmux.clean_pane_title('✳ Current task') == 'Current task'
    assert tmux.clean_pane_title('[Design] Real title') == '[Design] Real title'
