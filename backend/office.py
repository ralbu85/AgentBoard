"""What is inside an Office file, enough to read it in a tab: an Excel book's
sheets as rows of the values it last saved (not its formulas), a Word
document's headings, paragraphs and tables, a PowerPoint deck's slides as text,
and a Hangul (.hwpx) document's paragraphs. They are zip files of XML, read
with the standard library; the older binary formats (.xls, .doc, .ppt, .hwp)
are not read. Sizes are capped so a large book or a zip bomb stays cheap."""
import re
import zipfile
from pathlib import PurePosixPath
from xml.etree import ElementTree

MEMBER_MAX = 64 * 1024 * 1024   # bytes of one unpacked part
SHEETS, ROWS, COLUMNS = 20, 1000, 60
BLOCKS, SLIDES = 3000, 300
_R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'


def _local(tag: str) -> str:
    return tag.rsplit('}', 1)[-1]


def _xml(book: zipfile.ZipFile, name: str):
    try:
        info = book.getinfo(name)
    except KeyError:
        return None
    if info.file_size > MEMBER_MAX:
        raise ValueError('too large')
    return ElementTree.fromstring(book.read(info))


def _rels(book: zipfile.ZipFile, part: str) -> dict[str, str]:
    """A part's relationships: id → the target's path in the zip."""
    folder = PurePosixPath(part).parent
    root = _xml(book, str(folder / '_rels' / (PurePosixPath(part).name + '.rels')))
    out = {}
    for rel in root if root is not None else []:
        target = rel.get('Target') or ''
        path = target.lstrip('/') if target.startswith('/') else str(folder / target)
        parts: list[str] = []
        for piece in path.split('/'):   # resolve ../
            if piece == '..':
                if parts:
                    parts.pop()
            elif piece and piece != '.':
                parts.append(piece)
        out[rel.get('Id') or ''] = '/'.join(parts)
    return out


def _attr(el, name: str) -> str:
    return next((v for k, v in el.attrib.items() if _local(k) == name), '')


def _text(el) -> str:
    """The text of a paragraph-like element: its runs, tabs and breaks."""
    out = []
    for node in el.iter():
        name = _local(node.tag)
        if name == 't' and node.text:
            out.append(node.text)
        elif name == 'tab':
            out.append('\t')
        elif name in ('br', 'cr'):
            out.append('\n')
    return ''.join(out)


def _column(ref: str) -> int:
    letters = re.match(r'[A-Z]+', ref or '')
    n = 0
    for ch in letters[0] if letters else '':
        n = n * 26 + ord(ch) - 64
    return n - 1


def xlsx(book: zipfile.ZipFile) -> dict:
    strings = []
    shared = _xml(book, 'xl/sharedStrings.xml')
    for si in shared if shared is not None else []:
        strings.append(_text(si))
    workbook = _xml(book, 'xl/workbook.xml')
    rels = _rels(book, 'xl/workbook.xml')
    sheets = []
    for sheet in (workbook.iter() if workbook is not None else []):
        if _local(sheet.tag) != 'sheet' or len(sheets) >= SHEETS:
            continue
        root = _xml(book, rels.get(sheet.get(f'{_R}id') or '', ''))
        rows: list[list[str]] = []
        more = False
        for row in (root.iter() if root is not None else []):
            if _local(row.tag) != 'row':
                continue
            if len(rows) >= ROWS:
                more = True
                break
            index = int(row.get('r') or len(rows) + 1) - 1
            while len(rows) < min(index, ROWS):
                rows.append([])
            if index >= ROWS:
                more = True
                break
            cells: list[str] = []
            for c in row:
                if _local(c.tag) != 'c':
                    continue
                col = _column(c.get('r') or '')
                col = col if col >= 0 else len(cells)
                if col >= COLUMNS:
                    more = True
                    continue
                kind, value = c.get('t'), ''
                v = next((x for x in c if _local(x.tag) == 'v'), None)
                if kind == 'inlineStr':
                    value = _text(c)
                elif v is not None and v.text is not None:
                    value = v.text
                    if kind == 's':
                        value = strings[int(value)] if value.isdigit() and int(value) < len(strings) else ''
                    elif kind == 'b':
                        value = 'TRUE' if value == '1' else 'FALSE'
                while len(cells) < col:
                    cells.append('')
                cells.append(value)
            rows.append(cells)
        while rows and not any(rows[-1]):
            rows.pop()
        sheets.append({"name": sheet.get('name') or f'Sheet{len(sheets) + 1}', "rows": rows, "more": more})
    return {"kind": "sheets", "sheets": sheets}


def docx(book: zipfile.ZipFile) -> dict:
    root = _xml(book, 'word/document.xml')
    blocks: list[dict] = []
    body = next((el for el in (root.iter() if root is not None else []) if _local(el.tag) == 'body'), None)
    for el in body if body is not None else []:
        if len(blocks) >= BLOCKS:
            break
        name = _local(el.tag)
        if name == 'p':
            style = next((_attr(s, 'val') for s in el.iter() if _local(s.tag) == 'pStyle'), '')
            text = _text(el)
            level = re.search(r'(?:Heading|제목)\s*(\d)', style)
            if level and text.strip():
                blocks.append({"kind": "heading", "level": int(level[1]), "text": text})
            elif style.lower() == 'title' and text.strip():
                blocks.append({"kind": "heading", "level": 1, "text": text})
            else:
                blocks.append({"kind": "paragraph", "text": text})
        elif name == 'tbl':
            rows = [[_text(cell) for cell in tr if _local(cell.tag) == 'tc'] for tr in el if _local(tr.tag) == 'tr']
            blocks.append({"kind": "table", "rows": rows[:ROWS]})
    return {"kind": "blocks", "blocks": blocks}


def pptx(book: zipfile.ZipFile) -> dict:
    root = _xml(book, 'ppt/presentation.xml')
    rels = _rels(book, 'ppt/presentation.xml')
    slides = []
    for sid in (root.iter() if root is not None else []):
        if _local(sid.tag) != 'sldId' or len(slides) >= SLIDES:
            continue
        slide = _xml(book, rels.get(sid.get(f'{_R}id') or '', ''))
        paragraphs = [_text(p) for p in (slide.iter() if slide is not None else []) if _local(p.tag) == 'p']
        slides.append({"paragraphs": [p for p in paragraphs if p.strip()]})
    return {"kind": "slides", "slides": slides}


def hwpx(book: zipfile.ZipFile) -> dict:
    sections = sorted((n for n in book.namelist() if re.fullmatch(r'Contents/section\d+\.xml', n)),
                      key=lambda n: int(re.search(r'\d+', n)[0]))
    blocks: list[dict] = []
    for name in sections:
        root = _xml(book, name)
        for p in (root.iter() if root is not None else []):
            if _local(p.tag) != 'p' or len(blocks) >= BLOCKS:
                continue
            # A paragraph's own runs, not those of paragraphs nested in its tables.
            text = ''.join(t.text or '' for run in p if _local(run.tag) == 'run' for t in run if _local(t.tag) == 't')
            blocks.append({"kind": "paragraph", "text": text})
    return {"kind": "blocks", "blocks": blocks}


READERS = {'.xlsx': xlsx, '.xlsm': xlsx, '.docx': docx, '.pptx': pptx, '.hwpx': hwpx}


def preview(path) -> dict | None:
    """The file's contents as `READERS` give them, or None when it isn't one they read."""
    reader = READERS.get(PurePosixPath(str(path)).suffix.lower())
    if not reader:
        return None
    with zipfile.ZipFile(path) as book:
        return reader(book)
