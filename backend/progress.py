"""What each session is doing, told the same way whatever its agent is: the
last request, the opening line of what the agent said last, the run it is on
and when. Read from the agent's own transcript, on from where the last read ended."""
from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

from . import antigravity, conversations
from .redact import one_line

LINE = 160
LINK = re.compile(r'!?\[([^\]]*)\]\([^)\s]*\)')
LEAD = re.compile(r'^(?:>\s*|[-*+]\s+|\d+[.)]\s+)+')
EMPHASIS = re.compile(r'\*(\S(?:[^*]*\S)?)\*')
LABEL = re.compile(r'(?:\*\*)?작업:')          # the task's name on a line of its own (task_titles.task_label)
SKIP = re.compile(r'(?:[-=*_]{3,}|\|.*|<[^>]*>)$')   # rules, tables, tags


def plain(line: str):
    line = LINK.sub(r'\1', line).replace('**', '').replace('`', '')
    return one_line(EMPHASIS.sub(r'\1', line), LINE).rstrip(':')


def headline(text: str):
    """The first line of an answer that says something, without its markup.
    Its headings only when it has nothing else."""
    heading, fenced = '', False
    for line in text.splitlines():
        line = line.strip()
        if line.startswith(('```', '~~~')):
            fenced = not fenced
            continue
        if fenced or not line or SKIP.match(line) or LABEL.match(line):
            continue
        said = plain(LEAD.sub('', line.lstrip('# ')))
        if not said:
            continue
        if not line.startswith('#'):
            return said
        heading = heading or said
    return heading


@dataclass
class Turn:
    end: int = 0
    version: tuple = ()
    request: str = ''
    said: str = ''
    doing: str = ''
    tool: str = ''
    at: str = ''

    def take(self, entries):
        for entry in entries:
            kind = entry['kind']
            self.at = entry.get('timestamp') or self.at
            if conversations.asked(entry):
                self.request, self.said, self.doing = one_line(entry['text'], LINE), '', ''
            elif kind == 'note' or kind == 'message' and entry.get('role') == 'assistant':
                self.said, self.doing = headline(entry['text']) or self.said, ''
            elif kind == 'tool':
                self.tool, self.doing = entry['tool'], one_line(entry['summary'] or entry['name'], LINE)
            elif kind == 'result' and entry['tool'] == self.tool:
                self.doing = ''

    def shown(self):
        return {'request': self.request, 'said': self.said, 'doing': self.doing, 'at': self.at}


class Turns:
    """The last turn of each transcript in use."""

    def __init__(self):
        self.turns: dict[str, Turn] = {}

    def read(self, path: Path, provider: str):
        if provider == 'antigravity':
            version = antigravity.version(path)
        else:
            stat = path.stat()
            version = (stat.st_ino, stat.st_size)
        turn = self.turns.get(str(path))
        if turn and turn.version == version:
            return turn.shown()
        page = conversations.transcript(path, provider, after=turn.end) if turn else {'reset': True}
        if page.get('reset'):
            turn = Turn()
            found, end = conversations.last_turn(path, provider)
        else:
            found, end = page['entries'], page['end']
        turn.take(found)
        turn.end, turn.version = end, version
        self.turns[str(path)] = turn
        return turn.shown()

    def keep(self, paths):
        self.turns = {path: turn for path, turn in self.turns.items() if path in paths}
