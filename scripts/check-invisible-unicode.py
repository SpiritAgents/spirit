#!/usr/bin/env python3
"""Fail if tracked UTF-8 files contain invisible Unicode.

Default: scan git ls-files from the worktree. Pass --staged to scan
index blobs (git show :path) for the ACMR cached diff instead.

Banned ranges (no path or context exemptions):
- Zero-width: U+200B-200F, U+00AD, U+FEFF, U+2060
- Variation selectors: U+FE00-FE0F, U+E0100-E01EF
- Bidi overrides/isolates: U+202A-202E, U+2066-2069
- Unicode tags: U+E0000-E007F

Visible typographic spaces such as U+202F and U+00A0 are allowed.
Non-UTF-8 or NUL-containing files are skipped so compressed binaries
are not scanned as text. That is not a docs/locale exemption.
"""

from __future__ import print_function

import os
import re
import subprocess
import sys
import threading

FORBIDDEN = re.compile(
    "[\u200b-\u200f\u00ad\ufeff\u2060"
    "\ufe00-\ufe0f"
    "\u202a-\u202e\u2066-\u2069"
    "\U000e0100-\U000e01ef"
    "\U000e0000-\U000e007f]"
)


def repo_root():
    return subprocess.check_output(
        ["git", "rev-parse", "--show-toplevel"],
        text=True,
    ).strip()


def nul_split_paths(raw):
    for chunk in raw.split(b"\0"):
        if chunk:
            yield chunk.decode("utf-8", "surrogateescape")


def tracked_files(root):
    raw = subprocess.check_output(
        ["git", "-C", root, "ls-files", "-z"],
    )
    return nul_split_paths(raw)


def staged_entries(root):
    raw = subprocess.check_output(
        [
            "git",
            "-C",
            root,
            "diff",
            "--cached",
            "--raw",
            "--no-abbrev",
            "--no-renames",
            "--diff-filter=ACMR",
            "-z",
        ],
    )
    if not raw:
        return []
    tokens = raw.split(b"\0")
    entries = []
    idx = 0
    while idx + 1 < len(tokens):
        meta = tokens[idx]
        path_bytes = tokens[idx + 1]
        idx += 2
        if not meta or not path_bytes:
            continue
        fields = meta.split(b" ")
        if len(fields) < 5:
            continue
        # meta format: :<oldmode> <newmode> <oldoid> <newoid> <status>
        new_oid = fields[3]
        entries.append((path_bytes.decode("utf-8", "surrogateescape"), new_oid))
    return entries


def format_codepoint(cp):
    return "U+%04X" % cp if cp <= 0xFFFF else "U+%06X" % cp


def scan_bytes(relpath, data):
    # Every forbidden code point is non-ASCII (>= U+0080), so pure-ASCII buffers
    # (including pure-ASCII binaries) can never match.
    if data.isascii():
        return []
    if b"\x00" in data[:8192]:
        return []
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        return []
    if FORBIDDEN.search(text) is None:
        return []

    hits = []
    for line_no, line in enumerate(text.splitlines(), 1):
        for match in FORBIDDEN.finditer(line):
            cp = ord(match.group(0))
            col = match.start() + 1
            hits.append((relpath, line_no, col, format_codepoint(cp)))
    return hits


def scan_file(root, relpath):
    full = os.path.join(root, relpath)
    try:
        with open(full, "rb") as handle:
            data = handle.read()
    except OSError as exc:
        print("%s: failed to read: %s" % (relpath, exc), file=sys.stderr)
        return None
    return scan_bytes(relpath, data)


def scan_staged_entries(root, entries):
    if not entries:
        return []
    proc = subprocess.Popen(
        ["git", "-C", root, "cat-file", "--batch"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
    )

    stop_writing = threading.Event()

    def write_oids():
        try:
            for _, oid in entries:
                if stop_writing.is_set():
                    break
                proc.stdin.write(oid + b"\n")
        except (OSError, ValueError):
            pass
        finally:
            try:
                proc.stdin.close()
            except (OSError, ValueError):
                pass

    writer = threading.Thread(target=write_oids, daemon=True)
    writer.start()

    hits = []
    failed = False
    completed = False
    try:
        for relpath, _ in entries:
            header = proc.stdout.readline()
            if not header:
                print(
                    "%s: failed to read staged blob: unexpected EOF from git cat-file"
                    % relpath,
                    file=sys.stderr,
                )
                failed = True
                break
            parts = header.rstrip(b"\r\n").split(b" ")
            if len(parts) < 3 or parts[1] == b"missing":
                print(
                    "%s: failed to read staged blob: %s"
                    % (relpath, header.decode("utf-8", "replace").strip()),
                    file=sys.stderr,
                )
                failed = True
                break
            size = int(parts[2])
            data = proc.stdout.read(size)
            trailing = proc.stdout.read(1)
            if len(data) != size or trailing != b"\n":
                print(
                    "%s: failed to read staged blob: truncated object stream" % relpath,
                    file=sys.stderr,
                )
                failed = True
                break
            hits.extend(scan_bytes(relpath, data))
        completed = not failed
    finally:
        proc.stdout.close()
        if not completed:
            stop_writing.set()
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
            try:
                proc.stdin.close()
            except (OSError, ValueError):
                pass
        writer.join()
        rc = proc.wait()

    if failed or rc != 0:
        if not failed:
            print(
                "git cat-file --batch failed with exit code %d" % rc,
                file=sys.stderr,
            )
        return None
    return hits


def main():
    staged = "--staged" in sys.argv[1:]
    root = repo_root()
    if staged:
        hits = scan_staged_entries(root, staged_entries(root))
        if hits is None:
            return 1
    else:
        hits = []
        for relpath in tracked_files(root):
            found = scan_file(root, relpath)
            if found is None:
                return 1
            hits.extend(found)

    for path, line_no, col, code in hits:
        print("%s:%d:%d %s" % (path, line_no, col, code), file=sys.stderr)
        print(
            "::error file=%s,line=%d,col=%d::invisible Unicode %s"
            % (path, line_no, col, code)
        )

    if hits:
        print(
            "invisible Unicode check failed: %d hit(s)" % len(hits),
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
