"""How a file's bytes become a tab's text and back. UTF-8 is read as it is.
UTF-16 (marked by its byte-order mark) and CP949, the Korean encoding older
Windows programs and Excel's CSV export write, are read in their own encoding
and written back in it, so saving never changes a file's encoding. Bytes that
are none of these are a binary file: they have no text to show or save (read
with replacement characters, one keystroke would have saved a broken file)."""
import codecs

ENCODINGS = ('utf-8', 'utf-16', 'cp949')
_SAMPLE = 8192
_CONTROLS = set(range(32)) - {9, 10, 12, 13, 27, 8}   # text may hold tabs, newlines, form feeds, ANSI escapes


def _binary(text: str) -> bool:
    sample = text[:_SAMPLE]
    if '\x00' in sample:
        return True
    controls = sum(1 for c in sample if ord(c) in _CONTROLS)
    return controls > max(2, len(sample) // 100)


def decode(raw: bytes) -> tuple[str, str] | None:
    """(text, encoding), or None for a binary file."""
    if raw.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        try:
            return raw.decode('utf-16'), 'utf-16'
        except UnicodeDecodeError:
            return None
    for encoding in ('utf-8', 'cp949'):
        try:
            text = raw.decode(encoding)
        except UnicodeDecodeError:
            continue
        return None if _binary(text) else (text, encoding)
    return None


def encode(text: str, encoding: str) -> bytes:
    """`text` in the file's own encoding; UnicodeEncodeError when it has a character that encoding lacks."""
    return text.encode(encoding if encoding in ENCODINGS else 'utf-8')
