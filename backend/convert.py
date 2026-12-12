"""Office files made readable by LibreOffice: a Word, PowerPoint or OpenDocument
file into a PDF (shown in the PDF viewer, as it would print), and an old format
(.doc, .ppt, .xls and their OpenDocument and RTF kin) into its OOXML successor.
Each result is kept beside its source's version (path + mtime:size:inode), so a
file is converted once until it changes. One LibreOffice runs at a time: it
locks its profile. Hangul files are drawn in the browser (rhwp); an .hwp it
can't draw can still be printed here."""
import asyncio
import glob
import hashlib
import os
import shutil
import signal
import tempfile
from pathlib import Path

from .logger import log

CACHE = Path.home() / '.cache' / 'agentboard' / 'office'
TIMEOUT = 120
KEEP = 400   # converted files kept; the oldest go first
TO_PDF = {'.docx', '.doc', '.odt', '.rtf', '.pptx', '.ppt', '.odp', '.hwp'}   # .hwp: when rhwp can't draw one
# An old format and the OOXML one its editor opens.
TO_OOXML = {'.doc': 'docx', '.odt': 'docx', '.rtf': 'docx', '.ppt': 'pptx', '.odp': 'pptx', '.xls': 'xlsx', '.ods': 'xlsx'}
TO_XLSX = {'.xls', '.ods'}
_lock = asyncio.Lock()
_running: dict[str, asyncio.Future] = {}
_soffice: tuple[str, str] | None = None   # (soffice, its program folder), once one ran


def _candidates() -> list[str]:
    named = os.environ.get('AGENTBOARD_SOFFICE')
    found = sorted(glob.glob('/opt/libreoffice*/program/soffice'), reverse=True)   # the newest installed version first
    return [p for p in [named, *found, shutil.which('soffice')] if p]


def _env(program: str) -> dict:
    """LibreOffice's own libraries first: a conda or system path ahead of them
    made it load the wrong ones (libreglo.so not found)."""
    return {**os.environ, 'LD_LIBRARY_PATH': program, 'HOME': str(CACHE)}


async def _run(args: list[str], program: str) -> int:
    proc = await asyncio.create_subprocess_exec(*args, env=_env(program), stdout=asyncio.subprocess.DEVNULL,
                                                stderr=asyncio.subprocess.PIPE, start_new_session=True)
    try:
        _, err = await asyncio.wait_for(proc.communicate(), TIMEOUT)
    except asyncio.TimeoutError:
        os.killpg(proc.pid, signal.SIGKILL)   # soffice starts soffice.bin under it
        await proc.wait()
        return -1
    if proc.returncode:
        log.warning("LibreOffice failed (%s): %s", proc.returncode, err.decode(errors='replace')[-400:])
    return proc.returncode


async def soffice() -> tuple[str, str] | None:
    """A LibreOffice that runs here, found once."""
    global _soffice
    if _soffice:
        return _soffice
    for exe in _candidates():
        real = os.path.realpath(exe)
        program = str(Path(real).parent)
        if os.access(real, os.X_OK) and await _run([real, '--version'], program) == 0:
            _soffice = (real, program)
            return _soffice
    return None


def _target(source: Path, signature: str, suffix: str) -> Path:
    key = hashlib.sha1(f'{source}\0{signature}'.encode()).hexdigest()[:24]
    return CACHE / 'out' / f'{key}{suffix}'


def _prune():
    files = sorted((CACHE / 'out').glob('*'), key=lambda f: f.stat().st_mtime)
    for f in files[:-KEEP]:
        f.unlink(missing_ok=True)


async def converted(source: Path, signature: str, to: str) -> Path | str:
    """The `to` ('pdf' or 'xlsx') form of `source` at `signature`, or why there is none."""
    target = _target(source, signature, '.' + to)
    if target.is_file():
        os.utime(target)
        return target
    key = str(target)
    if key in _running:
        return await asyncio.shield(_running[key])
    future = asyncio.get_running_loop().create_future()
    _running[key] = future
    try:
        result = await _convert(source, target, to)
    except Exception as e:   # never leave the waiters hanging
        log.warning("conversion of %s failed: %s", source, e)
        result = '변환하지 못했습니다.'
    finally:
        _running.pop(key, None)
    future.set_result(result)
    return result


async def _convert(source: Path, target: Path, to: str) -> Path | str:
    found = await soffice()
    if not found:
        return '이 서버에 LibreOffice가 없어 미리 볼 수 없습니다.'
    exe, program = found
    async with _lock:
        if target.is_file():
            return target
        target.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=CACHE) as work:
            # A copy under a plain name: the source's name may hold anything.
            plain = Path(work) / ('in' + source.suffix.lower())
            shutil.copyfile(source, plain)
            code = await _run([exe, f'-env:UserInstallation=file://{CACHE / "profile"}', '--headless', '--norestore', '--nologo',
                               '--nodefault', '--nolockcheck', '--convert-to', to, '--outdir', str(Path(work) / 'out'), str(plain)], program)
            made = Path(work) / 'out' / ('in.' + to)
            if code == -1:
                return '변환이 너무 오래 걸려 멈췄습니다.'
            if code or not made.is_file():
                return 'LibreOffice가 이 파일을 열지 못했습니다.'
            os.replace(made, target)
    await asyncio.to_thread(_prune)
    return target
