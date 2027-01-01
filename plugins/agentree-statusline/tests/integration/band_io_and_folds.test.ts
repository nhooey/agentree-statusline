// Integration tests: large-transcript piece reads, window-cost cache scans,
// idle refreshes, profiling lines, and saved main and agent folds.
import { expect } from 'claude-code/testing'
import { BUDGET_MS, test } from './budget.ts'
import type { On } from 'claude-code'
import { NOW } from './fixtures.gen.ts'
import { partOf, partOfRun } from '../../hooks/engine.ts'
import { NO_GIT_HERE, STATE, world } from './world.ts'
import type { World } from './world.ts'
import { drawingNote, ioText } from '../../hooks/profile.ts'
import { CONFIG } from '../../hooks/config.ts'
import {
  _recordsOf, foldAgentBytes, newAgentFold,
} from '../../src/claude_records.ts'
import {
  agentFoldText, FOLD_CHECK_BYTES as AGENT_CHECK_BYTES, foldDir, slotNames,
  tailDigest,
} from '../../src/agent_fold.ts'
import {
  foldLoad, foldMain, foldMeta, foldSave, newMainFold, partName,
} from '../../src/main_fold.ts'
import type { FoldMeta, MainFold } from '../../src/main_fold.ts'
import { statePath } from '../../src/state.ts'
import { _windowCostsFiles, _windowCostsText } from '../../src/claude_calib.ts'
import type { Dict } from '../../src/py.ts'
import { TRACKER_NO_PROFILES } from '../../hooks/usage.ts'
import {
  MAIN, STATUS, encoder, lastDoc, logOf, promptTagged, sessionFile, settle,
  start, statusOf, text,
} from './band_helpers.ts'

test('a tracker store with no profiles_v3 is logged once a load, and ' +
  'gives no reading', async ($, on) => {
    const w = world(on)
    w.files.set('/tracker.plist', encoder.encode(
      '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>' +
      '<key>activeProfileId</key><string>golden</string></dict></plist>\n'))
    const { doc } = await promptTagged($, w)
    expect((doc.limits as Dict).weekly_pct ?? null).toBe(null)
    await promptTagged($, w)
    expect(logOf(w).split(TRACKER_NO_PROFILES).length - 1).toBe(1)
  })

test('a transcript over 4 MiB is read in pieces through the shell',
  async ($, on) => {
    // The shell's `tail -c +N | head -c L | base64`, over the world's
    // files: what readRange asks for a file `$.fs.read` will not take.
    const ranged: string[] = []
    const w: World = world(on, (e) => {
      const [cmd, , script, , from, file, want] = e.argv
      if (cmd !== '/bin/sh' || !script.includes('base64')) return NO_GIT_HERE
      ranged.push(from)
      const f = w.files.get(file)!
      const piece = f.subarray(Number(from) - 1,
        Number(from) - 1 + Number(want))
      let s = ''
      for (const b of piece) s += String.fromCharCode(b)
      return { ...NO_GIT_HERE, exitCode: 0, stdout: btoa(s) + '\n',
        stderr: '' }
    })
    // main.jsonl's records again and again past the limit: the requests
    // repeat, so the reading is the one copy's, read through every piece.
    const one = w.files.get(MAIN)!
    const copies = Math.ceil((4.5 * 1024 * 1024) / one.length)
    const big = new Uint8Array(one.length * copies)
    for (let i = 0; i < copies; i++) big.set(one, i * one.length)
    w.files.set(MAIN, big)
    const path = await start($, w, 'terminal', MAIN)
    expect(ranged.length).toBeGreaterThan(1)
    const { agents: _, ...doc } = lastDoc(w)
    const want = await statusOf(w, path, doc.rate as number | null)
    expect(JSON.parse(JSON.stringify(doc)))
      .toEqual(JSON.parse(JSON.stringify(want)))
  })

// With no calibration yet, a document starts the scan behind it, which
// writes the shared window-cost cache, in _windowCostsText's bytes,
// through the shell: a temporary file renamed over it, never
// `$.fs.write`, which a reader can see torn.
test('a scan writes the shared window-cost cache through a rename',
  async ($, on) => {
    const costs = statePath(STATE, 'window-costs')
    const viaShell: string[] = []
    const w: World = world(on, (e) => {
      const [cmd, , script, , path] = e.argv
      if (cmd !== '/bin/sh' || !script.includes('mv -f')) return NO_GIT_HERE
      viaShell.push(path)
      w.files.set(path, encoder.encode(e.init?.stdin ?? ''))
      return { ...NO_GIT_HERE, exitCode: 0, stderr: '' }
    }, false, false)
    const path = '/claude/projects/-work/scanned.jsonl'
    const bytes = w.files.get(MAIN)!
    w.files.set(path, bytes)
    await start($, w, 'terminal', MAIN)
    for (let i = 0; i < 20 && !w.files.has(costs); i++) await settle()
    expect(viaShell).toEqual([costs])
    const text = new TextDecoder().decode(w.files.get(costs)!)
    const files = _windowCostsFiles(text)!
    expect(_windowCostsText(files)).toBe(text)
    expect(files[path].off).toBe(bytes.lastIndexOf(10) + 1)
    expect(files[path].recs.length).toBeGreaterThan(0)
  })

// A scan reads each transcript once, its kept digest checked from the same
// read; a later scan reads no transcript whose size and mtime are as they
// were, and one appended to once, from before its kept offset.
test('a scan reads a transcript once, and a rescan only one that changed',
  async ($, on) => {
    const costs = statePath(STATE, 'window-costs')
    const w: World = world(on, (e) => {
      const [cmd, , script, , path] = e.argv
      if (cmd !== '/bin/sh' || !script.includes('mv -f')) return NO_GIT_HERE
      w.files.set(path, encoder.encode(e.init?.stdin ?? ''))
      return { ...NO_GIT_HERE, exitCode: 0, stderr: '' }
    }, false, false)
    const path = '/claude/projects/-work/rescanned.jsonl'
    const bytes = w.files.get(MAIN)!
    w.files.set(path, bytes)
    const of = (p: string) => w.reads.filter((r) => r === p).length
    const scans = () => w.lists.filter((p) => p === '/claude/projects').length
    const rescan = async () => {
      const was = scans()
      await w.clock.advance(301_000)
      for (let i = 0; i < 20 && scans() === was; i++) await settle()
      await settle()
      expect(scans()).toBeGreaterThan(was)
    }
    await start($, w, 'terminal', MAIN)
    for (let i = 0; i < 20 && !w.files.has(costs); i++) await settle()
    expect(of(path)).toBe(1)
    await rescan()
    expect(of(path)).toBe(1)
    // Appended to: read once more, and its records read on from the end.
    const more = new Uint8Array(bytes.length * 2)
    more.set(bytes)
    more.set(bytes, bytes.length)
    w.files.set(path, more)
    await rescan()
    expect(of(path)).toBe(2)
    const files = _windowCostsFiles(new TextDecoder()
      .decode(w.files.get(costs)!))!
    expect(files[path].off).toBe(more.lastIndexOf(10) + 1)
  })

// A load's first scan, with the shared window-cost cache on disk: a file
// the cache holds to its end, last written before the cache was, is not
// read; one written since is, as is one the cache holds only part of.
test('a load\'s first scan reads no file the cost cache holds whole',
  async ($, on) => {
    const costs = statePath(STATE, 'window-costs')
    const w: World = world(on, (e) => {
      const [cmd, , script, , path] = e.argv
      if (cmd !== '/bin/sh' || !script.includes('mv -f')) return NO_GIT_HERE
      w.files.set(path, encoder.encode(e.init?.stdin ?? ''))
      return { ...NO_GIT_HERE, exitCode: 0, stderr: '' }
    }, false, false)
    const main = w.files.get(MAIN)!
    const bytes = main.subarray(0, main.lastIndexOf(10) + 1)
    const held = '/claude/projects/-work/held-whole.jsonl'
    const since = '/claude/projects/-work/written-since.jsonl'
    const part = '/claude/projects/-work/held-in-part.jsonl'
    for (const p of [held, since, part]) w.files.set(p, bytes)
    const kept = { off: bytes.length, tail: null, recs: [] }
    w.files.set(costs, encoder.encode(_windowCostsText({ [held]: kept,
      [since]: kept, [part]: { ...kept, off: bytes.length - 1 } })))
    w.mtimes.set(costs, NOW * 1000)
    w.mtimes.set(held, NOW * 1000 - 60_000)
    w.mtimes.set(part, NOW * 1000 - 60_000)
    w.mtimes.set(since, NOW * 1000 + 1)
    const of = (p: string) => w.reads.filter((r) => r === p).length
    await start($, w, 'terminal', MAIN)
    for (let i = 0; i < 20 && of(since) === 0; i++) await settle()
    await settle()
    expect(of(held)).toBe(0)
    expect(of(since)).toBe(1)
    expect(of(part)).toBe(1)
  })

// What an idle refresh, with nothing written since the last, asks of the
// engine: no transcript, agent file or project file read, no process
// started, and a handful of small reads; a calibration scan due behind
// it lists the projects and reads none of their unchanged files.  The
// budget is the count of each, so a new idle cost fails here rather than
// being found on a CPU meter.
test('an idle refresh reads no transcript and starts no process',
  async ($, on) => {
    const w: World = world(on)
    const scanned = '/claude/projects/-work/idle-scanned.jsonl'
    w.files.set(scanned, w.files.get(MAIN)!)
    const path = await start($, w, 'terminal', STATUS)
    // Two refreshes in, so the first reads of everything are done, and
    // the calibration due once its 5 minutes are up has run once.
    for (const ms of [31_000, 301_000]) {
      await w.clock.advance(ms)
      await settle()
    }
    const idle = async (ms: number) => {
      const at = { reads: w.reads.length, lists: w.lists.length,
        runs: w.runs.length, docs: w.docs.length }
      await w.clock.advance(ms)
      await settle()
      expect(w.docs.length).toBeGreaterThan(at.docs)
      return { reads: w.reads.slice(at.reads), lists: w.lists.slice(at.lists),
        runs: w.runs.slice(at.runs).map((a) => a[0] === 'git' ? 'git'
          : a.join(' ')) }
    }
    const notGit = (runs: string[]) => runs.filter((r) => r !== 'git')
    // An idle refresh: the session's git, and nothing else started.
    const plain = await idle(31_000)
    expect(plain.reads.filter((p) => p.endsWith('.jsonl'))).toEqual([])
    expect(notGit(plain.runs)).toEqual([])
    expect(plain.runs.length).toBeLessThanOrEqual(2)
    // The state files the document is made from, each a few KiB: 6 today.
    expect(plain.reads.every((p) => p.startsWith('/state/') ||
      p === '/tracker.plist')).toBe(true)
    expect(plain.reads.length).toBeLessThanOrEqual(8)
    expect(plain.lists.length).toBeLessThanOrEqual(6)
    expect(path).toContain('/claude/projects/')
    // One with a calibration scan due: the projects listed, none of their
    // unchanged files read, and the shared cost cache, unchanged, not
    // written again.
    const scan = await idle(301_000)
    expect(scan.reads.filter((p) => p.endsWith('.jsonl'))).toEqual([])
    expect(scan.lists).toContain('/claude/projects')
    expect(notGit(scan.runs)).toEqual([])
  })

// The heavy lines name what cost what: each read and process counted under
// the part its path serves, the parts listed costliest first, and a
// minute's drawing logged only past CONFIG.drawNoteMs, its components
// costliest first.
test('the heavy lines split the cost by part and by component', () => {
  expect(partOf('/p/-work/s/subagents/agent-a.jsonl')).toBe('agents')
  expect(partOf('/p/-other/other-session.jsonl')).toBe('scan')
  expect(partOf('/state/claude-window-costs-x.cache')).toBe('files')
  expect(partOfRun(['/bin/sh', '-c', 'tail', 'sh', '1',
    '/p/-other/big.jsonl', '4096'])).toBe('scan')
  expect(partOfRun(['git', 'rev-parse'])).toBe('git')
  expect(partOfRun(['/bin/rm', '-f', '--', '/state/old'])).toBe('sweep')
  const c = (reads: number, mib: number, spawns: number) =>
    ({ reads, readBytes: mib * 1048576, lists: 0, spawns })
  expect(ioText({ ...c(150, 180, 273), parts: { files: c(3, 0, 0),
    scan: c(147, 180, 273) } })).toBe('since the last refresh: 150 reads, ' +
    '180.0 MiB, 0 listings, 273 processes; scan: 147 reads, 180.0 MiB, ' +
    '0 listings, 273 processes; files: 3 reads, 0.0 MiB, 0 listings, ' +
    '0 processes')
  const cheap = CONFIG.drawNoteMs / 2
  expect(drawingNote([['AbovePrompt', { draws: 60, ms: cheap }]], 1))
    .toBeNull()
  expect(drawingNote([['UserMessage', { draws: 900, ms: 300 }],
    ['AbovePrompt', { draws: 60, ms: CONFIG.drawNoteMs }]], 1))
    .toBe(`heavy drawing: ${CONFIG.drawNoteMs + 300}ms in 1.0 min ` +
      `(AbovePrompt 60 draws ${CONFIG.drawNoteMs}ms, ` +
      'UserMessage 900 draws 300ms)')
})

// ════════════════════════════════════════════════════════════════════════════
// The folds saved, and a reload reading on from them.
// ════════════════════════════════════════════════════════════════════════════

/** A transcript of main.jsonl's bytes at a path no other test reads, so no
 * fold is kept for it yet; and the line end halfway through. */
function savedWorld(on: On, path: string) {
  const w = world(on)
  const bytes = w.files.get(MAIN)!
  w.files.set(path, bytes)
  const half = bytes.indexOf(10, bytes.length >> 1) + 1
  return { w, bytes, half, dir: statePath(STATE, 'main-fold', path) }
}

/** `fold` saved for a transcript, with `meta`, into `dir`, as a first save
 * writes it. */
function plant(w: World, dir: string, fold: MainFold, meta: FoldMeta) {
  const save = foldSave(fold, meta)!
  for (const [i, t] of save.parts) {
    w.files.set(dir + '/' + partName(i), encoder.encode(t))
  }
  w.files.set(dir + '/' + save.slot, encoder.encode(save.head))
}

/** A status document's figures, as JSON, without the plugin's own `agents`,
 * which statusOf does not make. */
function figuresOf(doc: Dict): Dict {
  const { agents: _, ...figures } = doc
  return JSON.parse(JSON.stringify(figures)) as Dict
}

/** The status document over `bytes` in place of `path`'s own. */
async function statusOver(w: World, path: string, bytes: Uint8Array,
  rate: number | null) {
  const was = w.files.get(path)!
  w.files.set(path, bytes)
  try {
    return JSON.parse(JSON.stringify(await statusOf(w, path, rate)))
  } finally {
    w.files.set(path, was)
  }
}

// The saved fold planted empty, at the halfway line: a reload that reads
// on from it folds only the lines after it, which the document shows.
test('a reload reads on from the saved fold, not the whole transcript',
  async ($, on) => {
    const path = sessionFile('-saved-fold')
    const { w, bytes, half, dir } = savedWorld(on, path)
    plant(w, dir, newMainFold(), foldMeta(bytes, half))
    await start($, w, 'terminal', path)
    const doc = figuresOf(lastDoc(w))
    const rate = doc.rate as number | null
    expect(doc).toEqual(await statusOver(w, path, bytes.subarray(half), rate))
    expect(doc).not.toEqual(await statusOver(w, path, bytes, rate))
  })

// One whose transcript's bytes are not the ones it was folded from is
// passed over, the transcript folded from the start, and saved afresh.
test('a saved fold of other bytes is not read, and is saved over',
  async ($, on) => {
    const path = sessionFile('-saved-other')
    const { w, bytes, half, dir } = savedWorld(on, path)
    const other = bytes.slice()
    other[0] = 0x20
    plant(w, dir, newMainFold(), foldMeta(other, half))
    await start($, w, 'terminal', path)
    const doc = figuresOf(lastDoc(w))
    expect(doc).toEqual(await statusOver(w, path, bytes,
      doc.rate as number | null))
    const whole = newMainFold()
    for (const r of _recordsOf(bytes)) foldMain(whole, r)
    const back = foldLoad((n) => {
      const f = w.files.get(dir + '/' + n)
      return f ? new TextDecoder().decode(f) : null
    })
    expect(back?.meta).toEqual(foldMeta(bytes, bytes.lastIndexOf(10) + 1))
    expect(JSON.stringify(foldSave(back!.fold, back!.meta)))
      .toBe(JSON.stringify(foldSave(whole, back!.meta)))
  })

/** A world whose shell reads (`tail -c +N | head -c L | base64`) are
 * recorded: the widest asked for, and where each read over the check
 * digests' 4 KiB starts.  Read whole, every one of those is a multiple of
 * its 2 MiB; read in pieces, each piece after the first starts at a line's
 * end, off that grid. */
function shellWorld(on: On) {
  const seen = { widest: 0, froms: [] as number[] }
  const w: World = world(on, (e) => {
    const [cmd, , script, , from, file, want] = e.argv
    if (cmd !== '/bin/sh' || !script.includes('base64')) return NO_GIT_HERE
    seen.widest = Math.max(seen.widest, Number(want))
    if (Number(want) > 4096) seen.froms.push(Number(from) - 1)
    const f = w.files.get(file)!
    const piece = f.subarray(Number(from) - 1,
      Number(from) - 1 + Number(want))
    const s: string[] = []
    for (let i = 0; i < piece.length; i += 8192) {
      s.push(String.fromCharCode(...piece.subarray(i, i + 8192)))
    }
    return { ...NO_GIT_HERE, exitCode: 0, stdout: btoa(s.join('')) + '\n',
      stderr: '' }
  })
  return { w, seen }
}

/** `one` repeated past `mib` MiB. */
function repeated(one: Uint8Array, mib: number): Uint8Array {
  const copies = Math.ceil((mib * 1024 * 1024) / one.length)
  const bytes = new Uint8Array(one.length * copies)
  for (let i = 0; i < copies; i++) bytes.set(one, i * one.length)
  return bytes
}

/** The shell reads `seen` recorded within 2 MiB each, and at least two of
 * them starting at a line's end of `bytes` off the 2 MiB grid. */
function readInPieces(seen: { widest: number; froms: number[] },
  bytes: Uint8Array) {
  expect(seen.widest).toBeLessThanOrEqual(2 * 1024 * 1024)
  const starts = seen.froms.filter((at) => at % (2 * 1024 * 1024) !== 0 &&
    bytes[at - 1] === 10)
  expect(starts.length).toBeGreaterThanOrEqual(2)
}

// A long stretch past the fold, as on the first read of a long session,
// is folded a piece at a time, so no more than a piece of it is held at
// once, and the fold saved.  The copies of main.jsonl's records past two
// pieces' length put piece ends mid-record.  It folds 17 MiB twice, some
// 11 s on an idle machine: three budgets.
test('a long transcript is folded in pieces, and saved',
  { timeoutMs: 3 * BUDGET_MS }, async ($, on) => {
    const path = sessionFile('-pieces')
    const { w, seen } = shellWorld(on)
    const bytes = repeated(w.files.get(MAIN)!, 17)
    w.files.set(path, bytes)
    await start($, w, 'terminal', path)
    readInPieces(seen, bytes)
    const doc = figuresOf(lastDoc(w))
    expect(doc).toEqual(await statusOver(w, path, bytes,
      doc.rate as number | null))
    const whole = newMainFold()
    for (const r of _recordsOf(bytes)) foldMain(whole, r)
    const dir = statePath(STATE, 'main-fold', path)
    const back = foldLoad((n) => {
      const f = w.files.get(dir + '/' + n)
      return f ? new TextDecoder().decode(f) : null
    })
    expect(back?.meta).toEqual(foldMeta(bytes, bytes.length))
    expect(JSON.stringify(foldSave(back!.fold, back!.meta)))
      .toBe(JSON.stringify(foldSave(whole, back!.meta)))
  })

// A long agent file is folded a piece at a time too, and the fold it saves
// is the whole file's.  Its records repeated past three pieces' length put
// piece ends mid-record.
test('a long agent file is folded in pieces, and saved',
  { timeoutMs: 3 * BUDGET_MS }, async ($, on) => {
    const { w, seen } = shellWorld(on)
    const path = sessionFile('-agent-pieces')
    const agent = path.slice(0, -'.jsonl'.length) +
      '/subagents/agent-fork1.jsonl'
    w.files.set(path, w.files.get(STATUS)!)
    const bytes = repeated(w.files.get(
      '/fixtures/transcripts/status/agents/subagents/agent-fork1.jsonl')!, 25)
    w.files.set(agent, bytes)
    await start($, w, 'terminal', path)
    readInPieces(seen, bytes)
    const slot = foldDir(STATE, path) + '/' + slotNames(agent)[1]
    const end = bytes.lastIndexOf(10) + 1
    expect(new TextDecoder().decode(w.files.get(slot)!)).toBe(
      agentFoldText(readOn(bytes, 0), 1, tailAt(bytes, end)))
  })

// The saved cuts the plugin once kept are removed on its first read: `rm`
// is handed only the names a cut was saved under, and `rmdir` each
// directory, so one that holds anything else stays.
test('the old saved cuts are removed, by their names alone', async ($, on) => {
  const ran: (readonly string[])[] = []
  const w = world(on, (e) => {
    if (e.argv[0] === '/bin/rm' || e.argv[0] === '/bin/rmdir') {
      ran.push(e.argv)
      return { ...NO_GIT_HERE, exitCode: 0, stderr: '' }
    }
    return NO_GIT_HERE
  })
  const cuts = STATE + '/claude-main-cuts-mod'
  const a = cuts + '/' + '0123456789abcdef'.repeat(2)
  const b = cuts + '/' + 'fedcba9876543210'.repeat(2)
  for (const p of [a + '/head.json', a + '/part-0.jsonl', a + '/part-12.jsonl',
    b + '/head.json', b + '/notes.txt', cuts + '/keep/head.json',
    cuts + '/stray.json']) {
    w.files.set(p, encoder.encode('{}'))
  }
  await start($, w, 'terminal', MAIN)
  expect(ran).toEqual([
    ['/bin/rm', '-f', '--', a + '/head.json', a + '/part-0.jsonl',
      a + '/part-12.jsonl', b + '/head.json'],
    ['/bin/rmdir', '--', a, b, cuts],
  ])
})

// ════════════════════════════════════════════════════════════════════════════
// The agents' folds saved, and a reload reading on from them.
// ════════════════════════════════════════════════════════════════════════════

/** The status fixture and its agent at paths no other test reads, so no
 * fold is kept for them yet: the transcript, the agent's path and bytes,
 * the line end halfway through those, and the agent's two slots. */
function agentWorld(on: On, name: string) {
  const w = world(on)
  const path = sessionFile('-' + name)
  const agent = path.slice(0, -'.jsonl'.length) +
    '/subagents/agent-fork1.jsonl'
  w.files.set(path, w.files.get(STATUS)!)
  const bytes = w.files.get(
    '/fixtures/transcripts/status/agents/subagents/agent-fork1.jsonl')!
  w.files.set(agent, bytes)
  const half = bytes.indexOf(10, bytes.length >> 1) + 1
  const dir = foldDir(STATE, path)
  const slots = slotNames(agent).map((n) => dir + '/' + n)
  return { w, path, agent, bytes, half, slots }
}

/** The check digest of `bytes` at `pos`. */
function tailAt(bytes: Uint8Array, pos: number) {
  return tailDigest(bytes.subarray(Math.max(0, pos - AGENT_CHECK_BYTES), pos))
}

/** An empty fold at `pos`, read on over `bytes` from there. */
function readOn(bytes: Uint8Array, pos: number) {
  const f = newAgentFold()
  f.pos = pos
  foldAgentBytes(f, bytes.subarray(pos))
  return f
}

// An agent's fold planted empty at its halfway line, as a first save
// writes it, to the second slot: a reload reads on from it, so the fold
// the plugin saves, to the first slot, holds only the second half.
test('a reload reads an agent on from its saved fold, and saves it to ' +
  'the other slot', async ($, on) => {
  const { w, path, bytes, half, slots } = agentWorld(on, 'agent-saved')
  const empty = newAgentFold()
  empty.pos = half
  w.files.set(slots[1], encoder.encode(
    agentFoldText(empty, 1, tailAt(bytes, half))))
  await start($, w, 'terminal', path)
  const end = bytes.lastIndexOf(10) + 1
  expect(new TextDecoder().decode(w.files.get(slots[0])!)).toBe(
    agentFoldText(readOn(bytes, half), 2, tailAt(bytes, end)))
})

// The newer slot torn, as $.fs.write can leave it to a reader, and the
// older one sound: the older is read on from, and saved over.
test('a torn agent fold falls back to the other slot', async ($, on) => {
  const { w, path, bytes, half, slots } = agentWorld(on, 'agent-torn')
  const sound = readOn(bytes.subarray(0, half), 0)
  w.files.set(slots[1], encoder.encode(
    agentFoldText(sound, 3, tailAt(bytes, half))))
  const torn = agentFoldText(sound, 4, tailAt(bytes, half))
  w.files.set(slots[0], encoder.encode(torn.slice(0, torn.length >> 1)))
  await start($, w, 'terminal', path)
  const end = bytes.lastIndexOf(10) + 1
  expect(new TextDecoder().decode(w.files.get(slots[0])!)).toBe(
    agentFoldText(readOn(bytes, 0), 4, tailAt(bytes, end)))
})

// A fold saved against other bytes is passed over, and the file folded
// from its start, saved after the highest seq either slot holds.
test('an agent fold of other bytes is not read', async ($, on) => {
  const { w, path, bytes, half, slots } = agentWorld(on, 'agent-other')
  w.files.set(slots[0], encoder.encode(
    agentFoldText(readOn(bytes.subarray(0, half), 0), 6, 'f'.repeat(64))))
  await start($, w, 'terminal', path)
  const end = bytes.lastIndexOf(10) + 1
  expect(new TextDecoder().decode(w.files.get(slots[1])!)).toBe(
    agentFoldText(readOn(bytes, 0), 7, tailAt(bytes, end)))
  expect(w.files.get(slots[0])!.length).toBeGreaterThan(0)
})

test('the old agent folds are removed, by their names alone',
  async ($, on) => {
    const ran: (readonly string[])[] = []
    const w = world(on, (e) => {
      if (e.argv[0] === '/bin/rm' || e.argv[0] === '/bin/rmdir') {
        ran.push(e.argv)
        return { ...NO_GIT_HERE, exitCode: 0, stderr: '' }
      }
      return NO_GIT_HERE
    })
    const old = STATE + '/claude-agent-folds-mod'
    const a = old + '/' + '0123456789abcdef'.repeat(2)
    const f = '89abcdef01234567'.repeat(2) + '.json'
    for (const p of [a + '/' + f, a + '/notes.txt', old + '/stray.json']) {
      w.files.set(p, encoder.encode('{}'))
    }
    await start($, w, 'terminal', STATUS)
    expect(ran.filter((r) => r.some((x) => x.startsWith(old)))).toEqual([
      ['/bin/rm', '-f', '--', a + '/' + f],
      ['/bin/rmdir', '--', a, old],
    ])
  })
