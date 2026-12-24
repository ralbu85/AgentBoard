"""Text cut from a conversation to be shown or sent somewhere else: on one
line, and with what is shaped like a credential masked."""
from __future__ import annotations

import re

# A net under the text, not a promise.
MASK = '•••'
NAMED = re.compile(r'(?i)\b(password|passwd|pwd|secret|token|api[_-]?key|authorization)(\s*[:=]\s*)(\S+)')
SPOKEN = re.compile(r'(비밀번호|비번|암호|패스워드|토큰)([은는이가]?\s*[:=]?\s*)([!-~]{6,})')
SHAPED = re.compile(r'\b(?:sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|xox[abprs]-[\w-]{10,}|AKIA[0-9A-Z]{16}'
                    r'|eyJ[\w-]{10,}\.[\w.-]+|Bearer\s+[\w.~+/=-]{16,})')
PRIVATE = re.compile(r'-----BEGIN [A-Z ]*PRIVATE KEY-----.*?(?:-----END [A-Z ]*PRIVATE KEY-----|\Z)', re.S)
OPAQUE = re.compile(r'(?<![\w-])[\w-]{32,}(?![\w-])', re.A)


def redact(text: str):
    text = PRIVATE.sub(MASK, text)
    text = SHAPED.sub(MASK, text)
    text = NAMED.sub(lambda m: m[1] + m[2] + MASK, text)
    text = SPOKEN.sub(lambda m: m[1] + m[2] + MASK, text)
    # A long run with letters and digits both: a key or a hash, not a word.
    return OPAQUE.sub(lambda m: MASK if re.search(r'\d', m[0]) and re.search(r'[A-Za-z]', m[0]) else m[0], text)


def one_line(text: str, limit: int):
    text = ' '.join(redact(text).split())
    return text if len(text) <= limit else text[:limit].rstrip() + '…'
