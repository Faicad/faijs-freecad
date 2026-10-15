#!/usr/bin/env node
/**
 * N-1 (2026-10-14): repository integrity gate — text-file encoding check.
 *
 * WHY THIS EXISTS
 * ---------------
 *
 * Commit fd7ea2e performed a mechanical cross-file rename and replaced the
 * TRAILING byte of every multi-byte UTF-8 sequence with `?` (0x3F) across 29
 * files in src/ and scripts/ (em-dashes, Chinese comments, unit symbols). The
 * result is INVALID UTF-8 (e.g. `E4 BD 8D` -> `E4 3F 3F`: truncated sequence),
 * so every parser downstream failed with syntax errors (tsc TS1128/TS1002) —
 * and this repo has NO pre-commit hook framework, so the corruption entered
 * history directly and was only discovered by a red `tsc`.
 *
 * A second corruption mode exists: a file decoded with U+FFFD replacement and
 * re-saved is VALID UTF-8 but silently carries replacement characters. Both
 * modes are checked here.
 *
 * A third mode, diagnosed on 2026-10-15 (commit 32d69ec in fcstd-port), is a
 * CP936/GBK decode->encode round-trip: any byte >= 0x81 followed by a byte
 * < 0x40 is collapsed into a single `?` (0x3F). Because 0x0A (newline),
 * 0x20 (space) and 0x30-0x39 (digits) are all < 0x40, this silently eats
 * whole newlines and digit runs. It also produces invalid UTF-8, so check 1
 * below catches it; the root cause is a tool that reads/writes text through
 * the system ANSI code page (classically Windows PowerShell 5.1's default
 * Get-Content / Set-Content / Out-File / `>` / `>>`).
 *
 * WHAT IT CHECKS
 * --------------
 * For every text file under the scanned content roots:
 *   1. strict UTF-8 validity — reports the byte offset of the first invalid
 *      byte, with line/col and a hex context window;
 *   2. absence of U+FFFD (replacement character) anywhere in the decoded text.
 *
 * Scanned roots (2026-10-15 widening):
 *   - directories walked recursively: src/, scripts/, docs/, test/, .github/
 *   - repo-root level files (non-recursive): README.md, AGENTS.md, package.json,
 *     tsconfig*.json, eslint.config.mjs, vitest.config.ts, ...
 *
 * Root-level files were added because the 32d69ec corruption hit README.md
 * (repo root) and tools/README.md, neither of which any include-root covered —
 * a genuine blind spot. Root-level scanning is non-recursive on purpose so that
 * incidental root directories (node_modules/, dist/, out/, .workbuddy/, ...)
 * are never traversed.
 *
 * The working tree is scanned (not just git-tracked files): the gate must see
 * what a commit would capture.
 *
 * Wired into `npm test` as a pre-vitest step (package.json), so both local
 * runs and CI (.github/workflows/ci.yml runs `npm run test` through
 * scripts/run-tests-with-watchdog.mjs) fail fast on corruption.
 *
 * DISCIPLINE: after ANY mechanical cross-file rewrite (rename, sed, codegen
 * emitter changes), run this check BEFORE committing.
 *
 * EXIT CODES: 0 = clean, 1 = corruption found, 2 = setup error.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, extname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const SCAN_DIRS = ['src', 'scripts', 'docs', 'test', '.github']

// Text extensions only — binary assets (images, .brp, .zip) are never valid
// UTF-8 by construction and would false-positive.
const TEXT_EXTENSIONS = new Set([
  '.ts', '.tsx', '.mts', '.cts',
  '.mjs', '.cjs', '.js',
  '.json', '.jsonc', '.json5',
  '.md', '.markdown',
  '.py', '.ps1', '.psm1', '.sh', '.bash',
  '.yml', '.yaml', '.toml', '.ini', '.cfg',
  '.txt', '.text', '.csv', '.tsv',
  '.html', '.htm', '.css', '.svg', '.xml',
])

// Directories never scanned even if nested under a scanned root (defence in
// depth: none of the scanned roots currently contains these).
const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', '.git', '.workbuddy', 'coverage'])

/**
 * Byte offset of the first invalid UTF-8 byte, or -1 when the buffer is
 * well-formed UTF-8. Implements RFC 3629 strictly (no overlong forms, no
 * surrogates, max U+10FFFF) — Node's TextDecoder(fatal) detects the same
 * class of errors but does not report an offset.
 */
function firstInvalidUtf8Offset(buf) {
  let i = 0
  const n = buf.length
  while (i < n) {
    const b = buf[i]
    if (b < 0x80) { i++; continue }
    let len
    let cp
    if ((b & 0xe0) === 0xc0) { len = 2; cp = b & 0x1f }
    else if ((b & 0xf0) === 0xe0) { len = 3; cp = b & 0x0f }
    else if ((b & 0xf8) === 0xf0) { len = 4; cp = b & 0x07 }
    else return i // invalid lead byte (continuation byte or 0xF8..0xFF)
    if (i + len > n) return i // truncated sequence at end of file
    for (let k = 1; k < len; k++) {
      const cb = buf[i + k]
      if ((cb & 0xc0) !== 0x80) return i // missing/invalid continuation byte
      cp = (cp << 6) | (cb & 0x3f)
    }
    if (len === 2 && cp < 0x80) return i // overlong 2-byte form
    if (len === 3 && cp < 0x800) return i // overlong 3-byte form
    if (len === 4 && cp < 0x10000) return i // overlong 4-byte form
    if (cp > 0x10ffff) return i // beyond Unicode range
    if (cp >= 0xd800 && cp <= 0xdfff) return i // UTF-16 surrogate half
    i += len
  }
  return -1
}

function lineColOf(buf, offset) {
  let line = 1
  let lineStart = 0
  for (let i = 0; i < offset && i < buf.length; i++) {
    if (buf[i] === 0x0a) { line++; lineStart = i + 1 }
  }
  return { line, col: offset - lineStart + 1 }
}

function hexWindow(buf, offset, radius = 24) {
  const from = Math.max(0, offset - radius)
  const to = Math.min(buf.length, offset + radius)
  const hex = buf.slice(from, to).toString('hex').replace(/(..)/g, '$1 ').trim()
  const marker = ' '.repeat(Math.max(0, (offset - from) * 3)) + '^^'
  return { hex, marker }
}

function walk(dir, acc) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      walk(join(dir, entry.name), acc)
    } else if (entry.isFile()) {
      acc.push(join(dir, entry.name))
    }
  }
  return acc
}

const files = []
for (const dir of SCAN_DIRS) {
  const abs = join(ROOT, dir)
  let st
  try { st = statSync(abs) } catch { st = null }
  if (!st || !st.isDirectory()) {
    console.error(`[check-file-encoding] SETUP ERROR: expected directory not found: ${abs}`)
    process.exit(2)
  }
  walk(abs, files)
}
// Repo-root level files, non-recursive (see "Scanned roots" above).
for (const entry of readdirSync(ROOT, { withFileTypes: true })) {
  if (entry.isFile()) files.push(join(ROOT, entry.name))
}

const failures = []
let scanned = 0
let skippedBinary = 0

for (const file of files) {
  if (!TEXT_EXTENSIONS.has(extname(file).toLowerCase())) { skippedBinary++; continue }
  scanned++
  const buf = readFileSync(file)
  if (buf.length === 0) continue

  // Check 1: strict UTF-8 validity (offset-reporting).
  const bad = firstInvalidUtf8Offset(buf)
  if (bad >= 0) {
    const { line, col } = lineColOf(buf, bad)
    const { hex, marker } = hexWindow(buf, bad)
    failures.push({
      file: relative(ROOT, file),
      kind: 'invalid-utf-8',
      detail: `byte ${bad} (line ${line}, col ${col})`,
      hex, marker,
    })
    continue
  }

  // Check 2: no U+FFFD replacement characters (valid-UTF-8 corruption mode).
  const text = buf.toString('utf8')
  const fffd = text.indexOf('\uFFFD')
  if (fffd >= 0) {
    const byteOffset = Buffer.byteLength(text.slice(0, fffd), 'utf8')
    const { line, col } = lineColOf(buf, byteOffset)
    failures.push({
      file: relative(ROOT, file),
      kind: 'replacement-char (U+FFFD)',
      detail: `char ${fffd} (byte ${byteOffset}, line ${line}, col ${col})`,
    })
  }
}

if (failures.length > 0) {
  console.error('[check-file-encoding] FAIL — corrupted text file(s) detected:')
  for (const f of failures) {
    console.error(`  ${f.file}: ${f.kind} at ${f.detail}`)
    if (f.hex) {
      console.error(`    hex: ${f.hex}`)
      console.error(`         ${f.marker}`)
    }
  }
  console.error(
    `[check-file-encoding] ${failures.length} corrupted of ${scanned} scanned` +
      ` (${skippedBinary} non-text file(s) skipped).`,
  )
  console.error(
    '[check-file-encoding] Likely cause: a mechanical rewrite truncated or replaced' +
      ' multi-byte UTF-8 sequences (cf. fd7ea2e), or a tool read/wrote text through' +
      ' the system ANSI code page (CP936/GBK). Revert or repair the file, then re-run.',
  )
  process.exit(1)
}

console.error(`[check-file-encoding] ok: ${scanned} text file(s) valid UTF-8, no U+FFFD (${skippedBinary} non-text skipped).`)
