"""The files an agent's words name, found on disk, so a reader can open them
from the conversation.

Agents name a file as they think of it: whole, from their folder, from a folder
inside it, or by its name alone. Only what is there is answered, and a name
several files share comes back with all of them for the reader to choose."""
from __future__ import annotations

import asyncio
import os
import time
import unicodedata
from itertools import islice
from pathlib import Path

from . import config
from .logger import log

SKIP = ('node_modules', '__pycache__', 'site-packages', 'venv')   # and hidden folders: installed or generated
CHOICES = 20      # files offered for one name
SEARCH = 4.0      # seconds a search of the folder may take
AGAIN = 600.0     # before a folder too big to search is tried again

_too_big: dict[str, float] = {}


def _forms(text: str):
    """A Mac writes Hangul decomposed into file names; agents usually compose it."""
    return dict.fromkeys((text, unicodedata.normalize('NFC', text), unicodedata.normalize('NFD', text)))


def _end(name: str):
    """A name without what doesn't tell files apart: `./a//b/` is `a/b`."""
    return '/'.join(part for part in unicodedata.normalize('NFC', name).split('/') if part not in ('', '.'))


def _there(root: str, name: str):
    """`name` seen from `root`, when it is there and the file API would open it.
    Links in the path stay, as the file explorer keeps them: a file is one tab."""
    real_root = os.path.realpath(root)
    for path in _forms(os.path.normpath(os.path.join(root, os.path.expanduser(name)))):
        try:
            real = Path(path).resolve()
            if real.exists():
                if path.startswith(real_root + '/'):
                    path = root + path[len(real_root):]
                return path if any(real.is_relative_to(allowed) for allowed in config.ALLOWED_ROOTS) else None
        except (OSError, ValueError):
            return None
    return None


async def _search(root: str, wanted: set[str]):
    """Under `root`, the paths that end in each of these, the nearest first. `find`
    walks it in a process of its own: 60,000 files here would hold up every terminal."""
    if not wanted or _too_big.get(root, 0) > time.monotonic():
        return {}
    ends: dict[bytes, dict[bytes, str]] = {}   # by their last part, the one test nearly every file fails
    for end in wanted:
        for form in _forms(end):
            ends.setdefault(form.rsplit('/', 1)[-1].encode(), {})[f'/{form}'.encode()] = end
    skipped = [test for name in SKIP for test in ('-o', '-name', name)]
    process = await asyncio.create_subprocess_exec(
        'find', os.path.realpath(root), '-mindepth', '1', '(', '-name', '.*', *skipped, ')', '-prune', '-o', '-printf', '/%P\\0',
        stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    hits, rest = {}, b''
    try:
        async with asyncio.timeout(SEARCH):
            while chunk := await process.stdout.read(1 << 20):
                *whole, rest = (rest + chunk).split(b'\0')
                for path in whole:
                    for tail, end in ends.get(path[path.rfind(b'/') + 1:], {}).items():
                        if path.endswith(tail):
                            hits.setdefault(end, []).append(path)
    except TimeoutError:
        log.warning('file names: %s is too big to search in %.0f s', root, SEARCH)
        _too_big[root] = time.monotonic() + AGAIN
        return {}
    finally:
        if process.returncode is None:
            try:
                process.kill()
            except ProcessLookupError:
                pass   # it ended by itself
        await process.wait()
    return {end: [os.fsdecode(path)[1:] for path in sorted(paths, key=lambda path: (path.count(b'/'), path))] for end, paths in hits.items()}


def _answer(paths, root: str, name: str):
    """What the page gets for a name: files, or folders of the workspace, which are the ones its explorer shows."""
    files, folders = [], []
    for path in dict.fromkeys(paths):
        if os.path.isdir(path):
            if path.startswith(root + '/'):
                folders.append(path)
        elif not name.endswith('/'):
            files.append(path)
    some = files or folders
    return {'paths': some[:CHOICES], 'folder': not files, 'cut': len(some) > CHOICES} if some else None


async def find(cwd: str, names: list[str], near: list[str]):
    """Each name that is a file or folder here: `{name: {paths, folder, cut}}`.
    `near` holds the files the agent's own tools read and wrote: of several files
    with one name, the only one of those is the one it means."""
    root = os.path.normpath(os.path.expanduser(cwd))

    def known():
        touched = [path for path in (_there(root, one) for one in dict.fromkeys(near)) if path and os.path.isfile(path)]
        found, unsure = {}, {}
        for name in dict.fromkeys(names):
            direct, end = _there(root, name), _end(name)
            if not end or name.startswith(('/', '~')) or direct and '/' in end:
                found[name] = [direct] if direct else []
                continue
            mine = [path for path in touched if f'/{_end(path)}'.endswith('/' + end)]
            if direct and (not mine or direct in mine):
                found[name] = [direct]
            elif len(mine) == 1:
                found[name] = mine
            else:
                unsure[name] = mine + ([direct] if direct else [])
        return found, unsure

    found, unsure = await asyncio.to_thread(known)
    hits = await _search(root, {_end(name) for name in unsure})

    def answers():
        for name, first in unsure.items():
            inside = filter(None, (_there(root, path) for path in hits.get(_end(name), [])))
            found[name] = first + list(islice(inside, 2 * CHOICES))
            if not found[name] and '/' in _end(name):   # another project, named from the folder they share
                beside = _there(os.path.dirname(root), name)
                found[name] = [beside] if beside else []
        told = {name: _answer(paths, root, name) for name, paths in found.items()}
        return {name: answer for name, answer in told.items() if answer}

    return await asyncio.to_thread(answers)
