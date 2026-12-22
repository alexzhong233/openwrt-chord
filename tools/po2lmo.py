#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""
Zero-dependency gettext .po -> OpenWrt LuCI .lmo compiler.
Matches OpenWrt LuCI's po2lmo binary format (SuperFastHash key hash,
big-endian 16-byte index records sorted by (key_hash, plural_id),
4-byte padded UTF-8 payload, trailing 4-byte BE index offset).
"""

import struct
import sys
from pathlib import Path


def sfh_hash(data: bytes) -> int:
    n = len(data)
    if n == 0:
        return 0
    h = n & 0xFFFFFFFF
    rem = n & 3
    n >>= 2
    idx = 0
    while n > 0:
        h = (h + (data[idx] | (data[idx + 1] << 8))) & 0xFFFFFFFF
        tmp = (((data[idx + 2] | (data[idx + 3] << 8)) << 11) ^ h) & 0xFFFFFFFF
        h = ((h << 16) ^ tmp) & 0xFFFFFFFF
        h = (h + (h >> 11)) & 0xFFFFFFFF
        idx += 4
        n -= 1
    if rem == 3:
        h = (h + (data[idx] | (data[idx + 1] << 8))) & 0xFFFFFFFF
        h = (h ^ ((h << 16) & 0xFFFFFFFF)) & 0xFFFFFFFF
        b = data[idx + 2] if data[idx + 2] < 128 else data[idx + 2] - 256
        h = (h ^ ((b << 18) & 0xFFFFFFFF)) & 0xFFFFFFFF
        h = (h + (h >> 11)) & 0xFFFFFFFF
    elif rem == 2:
        h = (h + (data[idx] | (data[idx + 1] << 8))) & 0xFFFFFFFF
        h = (h ^ ((h << 11) & 0xFFFFFFFF)) & 0xFFFFFFFF
        h = (h + (h >> 17)) & 0xFFFFFFFF
    elif rem == 1:
        b = data[idx] if data[idx] < 128 else data[idx] - 256
        h = (h + b) & 0xFFFFFFFF
        h = (h ^ ((h << 10) & 0xFFFFFFFF)) & 0xFFFFFFFF
        h = (h + (h >> 1)) & 0xFFFFFFFF
    h = (h ^ ((h << 3) & 0xFFFFFFFF)) & 0xFFFFFFFF
    h = (h + (h >> 5)) & 0xFFFFFFFF
    h = (h ^ ((h << 4) & 0xFFFFFFFF)) & 0xFFFFFFFF
    h = (h + (h >> 17)) & 0xFFFFFFFF
    h = (h ^ ((h << 25) & 0xFFFFFFFF)) & 0xFFFFFFFF
    h = (h + (h >> 6)) & 0xFFFFFFFF
    return h


def unescape_po(s: str) -> str:
    out = []
    i = 0
    n = len(s)
    while i < n:
        c = s[i]
        if c == "\\" and i + 1 < n:
            nxt = s[i + 1]
            if nxt == "n":
                out.append("\n")
            elif nxt == "t":
                out.append("\t")
            elif nxt == "r":
                out.append("\r")
            elif nxt == '"':
                out.append('"')
            elif nxt == "\\":
                out.append("\\")
            else:
                out.append(nxt)
            i += 2
        else:
            out.append(c)
            i += 1
    return "".join(out)


def extract_quoted(line: str) -> str:
    first = line.find('"')
    last = line.rfind('"')
    if first < 0 or last <= first:
        return ""
    return unescape_po(line[first + 1 : last])


def parse_po(text: str):
    entries = []
    ctx = None
    msgid = None
    msgid_plural = None
    msgstr = None
    msgstr_plurals = {}
    state = None

    def flush():
        nonlocal ctx, msgid, msgid_plural, msgstr, msgstr_plurals, state
        if msgid is not None and msgid != "":
            key_prefix = (ctx + "\x04") if ctx else ""
            if msgstr is not None and msgstr != "":
                entries.append((key_prefix + msgid, 1, msgstr))
            elif msgstr_plurals:
                for idx in sorted(msgstr_plurals):
                    val = msgstr_plurals[idx]
                    if val != "":
                        entries.append((key_prefix + msgid, idx + 1, val))
        ctx = None
        msgid = None
        msgid_plural = None
        msgstr = None
        msgstr_plurals = {}
        state = None

    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            flush()
            continue
        if line.startswith("#"):
            continue
        if line.startswith("msgctxt "):
            if msgid is not None:
                flush()
            ctx = extract_quoted(line)
            state = ("ctx", 0)
        elif line.startswith("msgid "):
            if msgid is not None and (msgstr is not None or msgstr_plurals):
                flush()
            msgid = extract_quoted(line)
            state = ("msgid", 0)
        elif line.startswith("msgid_plural "):
            msgid_plural = extract_quoted(line)
            state = ("msgid_plural", 0)
        elif line.startswith("msgstr["):
            rb = line.find("]")
            idx = int(line[7:rb]) if rb > 7 else 0
            msgstr_plurals[idx] = extract_quoted(line[rb + 1 :])
            state = ("msgstr_plural", idx)
        elif line.startswith("msgstr "):
            msgstr = extract_quoted(line)
            state = ("msgstr", 0)
        elif line.startswith('"') and state is not None:
            chunk = extract_quoted(line)
            kind, idx = state
            if kind == "ctx":
                ctx = (ctx or "") + chunk
            elif kind == "msgid":
                msgid = (msgid or "") + chunk
            elif kind == "msgid_plural":
                msgid_plural = (msgid_plural or "") + chunk
            elif kind == "msgstr":
                msgstr = (msgstr or "") + chunk
            elif kind == "msgstr_plural":
                msgstr_plurals[idx] = msgstr_plurals.get(idx, "") + chunk
    flush()
    return entries


def compile_lmo(po_path: Path, lmo_path: Path) -> int:
    text = po_path.read_text(encoding="utf-8")
    raw_entries = parse_po(text)

    # Deduplicate by (key_hash, plural_id)
    dedup = {}
    for key, plural_id, val in raw_entries:
        kh = sfh_hash(key.encode("utf-8"))
        dedup[(kh, plural_id)] = val.encode("utf-8")

    payload = bytearray()
    index_records = []
    for (kh, plural_id) in sorted(dedup.keys()):
        val_bytes = dedup[(kh, plural_id)]
        off = len(payload)
        payload.extend(val_bytes)
        pad = (4 - (len(payload) % 4)) % 4
        if pad:
            payload.extend(b"\x00" * pad)
        index_records.append((kh, plural_id, off, len(val_bytes)))

    index_offset = len(payload)
    out = bytearray(payload)
    for kh, plural_id, off, length in index_records:
        out.extend(struct.pack(">IIII", kh, plural_id, off, length))
    out.extend(struct.pack(">I", index_offset))

    lmo_path.parent.mkdir(parents=True, exist_ok=True)
    lmo_path.write_bytes(bytes(out))
    return len(index_records)


def main() -> int:
    if len(sys.argv) != 3:
        sys.stderr.write(f"Usage: {sys.argv[0]} <input.po> <output.lmo>\n")
        return 2
    count = compile_lmo(Path(sys.argv[1]), Path(sys.argv[2]))
    print(f"po2lmo: wrote {count} entries to {sys.argv[2]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
