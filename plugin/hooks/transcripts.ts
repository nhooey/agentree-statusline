// The transcripts: the main transcript's two folds, kept between documents
// and saved to disk so a reload reads on from them, and each agent's file,
// folded the same way, with its label and its last reply.  A transcript is
// only ever appended to, so each document reads only the bytes past the
// last complete line folded before.
import type { EngineInterface } from 'claude-code'

import {
  _agentDir, _agentStatePath, _recordsOf, agentLabelId, agentLabelOfMeta,
  agentOffsetsOf, agentReadingOf, agentRecordsOf, foldAgentBytes,
  newAgentFold, transcriptFoldWith, turnsFinish, turnsFoldWith,
} from '../src/claude_records.ts'
import { cmpStr, joinPath } from '../src/exact.ts'
import type {
  AgentFold, AgentReading, AgentRec, Turn, TurnsFold,
} from '../src/claude_records.ts'
import {
  FOLD_CHECK_BYTES, FOLD_PART_BYTES, foldHeadOf, foldMain, foldOfSaved,
  foldWrites, HEAD_SLOTS, newMainFold, partName,
} from '../src/main_fold.ts'
import type { FoldMeta, MainFold, SaveMark } from '../src/main_fold.ts'
import {
  agentFoldText, FOLD_CHECK_BYTES as AGENT_CHECK_BYTES, foldCandidates,
  foldDir as agentFoldDir, slotNames, tailDigest,
} from '../src/agent_fold.ts'
import { statePath } from '../src/state.ts'
import {
  agentOfMeta, lastReply, repliesOfLines,
} from '../src/agent_message.ts'
import type { AgentLike } from '../src/agent_message.ts'
import { sha256Hex } from '../src/sha256.ts'
import { isDict } from '../src/py.ts'
import type { Dict } from '../src/py.ts'
import { CONFIG } from './config.ts'
import { log } from './log.ts'
import {
  AGENT_META_NAME, agentEntryOf, agentWalk, fileSize, listDir, listOrNull,
  placesOf, readRange, readText, RM_AT_ONCE, runVia, steps, timed,
} from './engine.ts'
import type { Listed, Places } from './engine.ts'

type $ = EngineInterface

/** One agent's files in a session's `subagents/` folder as this load last
 * read them, kept under the path of its transcript, `agent-<id>.jsonl`,
 * with its meta file, `agent-<id>.meta.json`, beside it.  A listing of the
 * folder (settle) makes a record for each agent it holds a file of, and
 * lets go of each part read from a file it no longer holds, so the records
 * are the files listed; forgetAgentFiles lets them all go when the session
 * changes.
 *
 * - `transcript`: its transcript folded, as agentReadings last left it;
 *   null until read, and once a read of it fails.
 * - `reply`: its transcript's last reply, as folderReply last read it;
 *   null until read.
 * - `meta`: its meta file, listed and then read; null where none is
 *   listed. */
type AgentFile = {
  transcript: AgentKept | null; reply: Reply | null; meta: Meta | null
}

/** An agent's transcript folded: its size and mtime it was read at, the
 * fold, its reading, the check digest of the bytes before the fold's
 * offset (tailDigest), which a read on from it checks the file still
 * holds, the sequence number of the last save of it (agent_fold.ts),
 * which the next save goes after, and when that save was, a live agent's
 * at most once per CONFIG.foldSaveMs. */
type AgentKept = {
  stamp: string; fold: AgentFold; reading: AgentReading; tail: string;
  seq: number; savedAt: number
}

/** An agent transcript's last reply (lastReply), read at its `size`: a
 * finished agent's file no longer grows, so each message row's lookup
 * reads it once, not once per message. */
type Reply = { size: number; reply: string }

/** An agent's meta file, at `stamp`, its size and mtime as listed: listed
 * and not read since, with `last`, what it parsed to at the stamp before,
 * null for none; or read, to what its JSON parsed to, null for JSON that
 * would not parse.  Claude Code writes the agent's task there at its
 * start, and its end; a listing at another stamp makes it listed again, so
 * one read half written is read again once it changes. */
type Meta =
  | { state: 'listed'; stamp: string; last: unknown }
  | { state: 'read'; stamp: string; json: unknown }

/** What `m` parsed to when last read: null for none. */
function lastJson(m: Meta | null): unknown {
  return m === null ? null : m.state === 'read' ? m.json : m.last
}

const agentFilesKept = new Map<string, AgentFile>()

/** A file's size and mtime as one string, which changes as the file does. */
function stampOf(f: { size: number; mtimeMs: number }): string {
  return f.size + ':' + f.mtimeMs
}

/** Agent transcript `path`'s meta file. */
function metaPathOf(path: string): string {
  return path.slice(0, -'.jsonl'.length) + '.meta.json'
}

/** The records under `dir` as a listing of it found the agents'
 * transcripts, `files`, and meta files, `metas`: the listing of every
 * folder under `dir` where `deep`, else of `dir` alone, but for the
 * folders of `unlisted`, which would not list.  Each file listed has its
 * record; a part read from a file not listed, or from a meta file at
 * another stamp, goes; a record of no file listed goes.  A record under
 * a folder of `unlisted` stays as it is: a listing that failed says
 * nothing of what the folder holds, and a record let go is read again
 * from its start. */
function settle(dir: string, deep: boolean, files: readonly Listed[],
  metas: readonly Listed[], unlisted: readonly string[]): void {
  if (unlisted.includes(dir)) return
  const listed = new Set(files.map((f) => f.path))
  const metaStamps = new Map(metas.map((m) =>
    [m.path.slice(0, -'.meta.json'.length) + '.jsonl', stampOf(m)]))
  const under = dir + '/'
  for (const [path, rec] of agentFilesKept) {
    if (!path.startsWith(under) ||
      (!deep && path.indexOf('/', under.length) >= 0) ||
      unlisted.some((d) => path.startsWith(d + '/'))) continue
    const stamp = metaStamps.get(path)
    if (!listed.has(path) && stamp === undefined) {
      agentFilesKept.delete(path)
      continue
    }
    if (!listed.has(path)) {
      rec.transcript = null
      rec.reply = null
    }
    if (stamp === undefined) rec.meta = null
    else if (rec.meta?.stamp !== stamp) {
      rec.meta = { state: 'listed', stamp, last: lastJson(rec.meta) }
    }
  }
  for (const path of new Set([...listed, ...metaStamps.keys()])) {
    if (agentFilesKept.has(path)) continue
    const stamp = metaStamps.get(path)
    agentFilesKept.set(path, { transcript: null, reply: null,
      meta: stamp === undefined ? null
        : { state: 'listed', stamp, last: null } })
  }
}

/** The folders of `failed`, which would not list, that hold a record and
 * are there: a folder that is not there holds no files, and one that
 * holds no record has none to keep. */
async function unlistedOf($: $, failed: readonly string[]):
  Promise<string[]> {
  const out: string[] = []
  for (const d of failed) {
    const under = d + '/'
    if (![...agentFilesKept.keys()].some((p) => p.startsWith(under))) {
      continue
    }
    let there = true
    try {
      there = await $.fs.exists(d)
    } catch {
      // Taken to be there: a record kept is read on, one let go read again.
    }
    if (there) out.push(d)
  }
  return out
}

/** What agent transcript `path`'s meta file parsed to, read once at each
 * stamp `rec`, its record, has it listed at: null where none is listed,
 * or it will not read or parse.  One that will not read is read again
 * next time.  With no record, as for a file no listing has held, read
 * and not kept. */
async function metaJson($: $, path: string, rec: AgentFile | undefined):
  Promise<unknown> {
  const m = rec?.meta
  if (rec && !m) return null
  if (m?.state === 'read') return m.json
  const text = await readText($, metaPathOf(path))
  if (text === null) return null
  let json: unknown = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  // Kept only where no listing has moved the record on meanwhile.
  if (rec && m && rec.meta === m) {
    rec.meta = { state: 'read', stamp: m.stamp, json }
  }
  return json
}

/** Lets go of every agent file's record: the session has changed. */
export function forgetAgentFiles(): void {
  agentFilesKept.clear()
}

/** How many agent files are kept: no more than the folder lists, which
 * the tests hold it to. */
export function keptAgentFiles(): number {
  return agentFilesKept.size
}

// ════════════════════════════════════════════════════════════════════════════
// The transcripts.
// ════════════════════════════════════════════════════════════════════════════

/** The main transcript's two folds as they stand, kept between documents:
 * folded to the last complete line, with the bytes after it, since a live
 * transcript's last line can be half written, folded on a copy each time.
 * A reload reads on from the state saved under the contract
 * (src/main_fold.ts), else from the start; and the state is saved again at
 * most once per CONFIG.foldSaveMs.  What is past the fold is folded here,
 * FOLD_PIECE at a time, each piece read through the shell before it is
 * folded, so a long stretch, as on the first read of a long session, holds
 * no more than a piece and leaves the hooks worker free between pieces.  A
 * file that shrank is folded again from the start.  null where there is no
 * file. */
export async function foldOf($: $, path: string): Promise<MainFold | null> {
  return (await foldRead($, path))?.fold ?? null
}

/** foldOf's fold, and whether it is `whole`: read to the file's end.  It
 * is not where reading or folding a piece throws, which leaves the fold
 * where the last piece folded whole left it. */
export async function foldRead($: $, path: string):
  Promise<{ fold: MainFold; whole: boolean } | null> {
  const size = await fileSize($, path)
  if (size === null) {
    folded.delete(path)
    return null
  }
  const { stateDir } = await placesOf($)
  if (!cutsDropped) {
    cutsDropped = true
    void dropCuts($, stateDir).catch(() => {})
  }
  let got = folded.get(path)
  if (got && size < got.offset) got = undefined
  if (!got) {
    got = await timed($, 'load', () => loadFold($, stateDir, path, size))
    folded.set(path, got)
  }
  // A piece of FOLD_PIECE at a time: the stretch can be the whole
  // transcript, and read in one piece a 157 MB transcript crashes the hooks
  // worker.
  let data: Uint8Array = new Uint8Array(0)
  let want = FOLD_PIECE
  try {
    for (;;) {
      const end = Math.min(size, got.offset + want)
      data = await readRange($, path, got.offset, end, size)
      if (end === size) break
      const nl = data.lastIndexOf(10)
      if (nl < 0) {
        // One line longer than a piece: the piece grows to hold it.
        want *= 2
        continue
      }
      await foldLines($, got, data.subarray(0, nl + 1))
      steps.foldPieces = ((steps.foldPieces as number) || 0) + 1
      want = FOLD_PIECE
    }
  } catch {
    await saveMainFold($, stateDir, path, got, size)
    return { fold: got.fold, whole: false }
  }
  const nl = data.lastIndexOf(10)
  if (nl >= 0) await foldLines($, got, data.subarray(0, nl + 1))
  await saveMainFold($, stateDir, path, got, size)
  const rest = data.subarray(nl + 1)
  if (!rest.length) return { fold: got.fold, whole: true }
  const tail = _recordsOf(rest)
  return { fold: { tr: transcriptFoldWith(got.fold.tr, tail),
    tu: turnsFoldWith(got.fold.tu, tail) }, whole: true }
}

/** The bytes foldOf, and agentReadings, fold at a time. */
const FOLD_PIECE = 8 * 1024 * 1024

/** `got`'s folds read on over `lines`, the whole lines from its offset. */
async function foldLines($: $, got: Folded, lines: Uint8Array):
  Promise<void> {
  const f = got.fold
  await timed($, 'fold', async () => {
    for (const r of _recordsOf(lines)) foldMain(f, r)
  })
  got.offset += lines.length
}

/** What foldOf keeps of a transcript: its folds to `offset`, a whole
 * line's end; the mark the last save left, null for none since the folds
 * were started over; when it was saved, and to where. */
type Folded = { fold: MainFold; offset: number; mark: SaveMark | null;
  savedAt: number; savedTo: number }

const folded = new Map<string, Folded>()
// Logged once a process: a head too big to save.
let headTooBig = false

/** Where a transcript's folds are saved: the contract's directory, with
 * the heads and parts inside. */
function mainFoldDir(stateDir: string, transcript: string): string {
  return statePath(stateDir, 'main-fold', transcript)
}

/** The check digests of `path`, `size` long, folded to `offset`, as
 * foldMeta takes them over the whole file. */
async function metaOf($: $, path: string, offset: number, size: number):
  Promise<FoldMeta> {
  const first = await readRange($, path, 0,
    Math.min(FOLD_CHECK_BYTES, offset), size)
  const tail = await readRange($, path,
    Math.max(0, offset - FOLD_CHECK_BYTES), offset, size)
  return { offset, first: sha256Hex(first), tail: sha256Hex(tail) }
}

/** The folds a reload starts from: the newest saved head whose transcript
 * still holds what it was folded from and whose parts read whole; else
 * nothing folded. */
async function loadFold($: $, stateDir: string, path: string, size: number):
  Promise<Folded> {
  const dir = mainFoldDir(stateDir, path)
  const heads = []
  for (const slot of HEAD_SLOTS) {
    const h = foldHeadOf(await readText($, joinPath(dir, slot)))
    if (h) heads.push(h)
  }
  heads.sort((a, b) => b.seq - a.seq)
  const now = await $.clock.now()
  for (const got of heads) {
    if (got.meta.offset > size) continue
    try {
      const meta = await metaOf($, path, got.meta.offset, size)
      if (meta.first !== got.meta.first || meta.tail !== got.meta.tail) {
        continue
      }
    } catch {
      continue
    }
    const parts: (string | null)[] = []
    for (let i = 0; i < got.counts.length; i++) {
      parts.push(await readText($, joinPath(dir, partName(i))))
    }
    const back = await timed($, 'parse', async () => foldOfSaved(got, parts))
    if (back) {
      steps.saved = got.meta.offset
      return { fold: back.fold, offset: got.meta.offset, mark: back.mark,
        savedAt: now, savedTo: got.meta.offset }
    }
  }
  return { fold: newMainFold(), offset: 0, mark: null, savedAt: -Infinity,
    savedTo: 0 }
}

/** Save `got` under the contract, at most once per CONFIG.foldSaveMs and
 * only once it reaches further, in foldWrites' order: the parts first,
 * then the head, in the slot the one before it is not in.  $.fs.write
 * truncates and then writes, so a save started over first empties both
 * heads: neither could then read a part it was not written beside. */
async function saveMainFold($: $, stateDir: string, path: string,
  got: Folded, size: number): Promise<void> {
  const at = await $.clock.now()
  if (got.offset <= got.savedTo || at - got.savedAt < CONFIG.foldSaveMs) {
    return
  }
  got.savedAt = at
  const dir = mainFoldDir(stateDir, path)
  try {
    const meta = await metaOf($, path, got.offset, size)
    const save = foldWrites(got.fold, meta, got.mark)
    if (!save) {
      if (!headTooBig) {
        headTooBig = true
        void log($, 'main fold not saved: its head is over ' +
          FOLD_PART_BYTES + ' bytes')
      }
      return
    }
    for (const [name, text] of save.writes) {
      await $.fs.write(joinPath(dir, name), text)
    }
    got.mark = save.mark
    got.savedTo = got.offset
  } catch (err) {
    // Started over next time: a part may be half written.
    got.mark = null
    void log($, 'main fold not saved', err)
  }
}

/** Where the plugin once saved each session's transcript cut down to its
 * records (20 MB for one session), which nothing reads now that the folds
 * are saved: a directory of digests, each holding a head and its parts. */
const CUTS_DIR = 'claude-main-cuts-mod'
const CUT_DIR_NAME = /^[0-9a-f]{32}$/
const CUT_FILE_NAME = /^(?:head\.json|part-\d+\.jsonl)$/
// Tried once a load.
let cutsDropped = false

/** CUTS_DIR removed from the state directory.  `$.fs` removes nothing, so
 * `rm` does, handed only the names a cut was saved under, and `rmdir`
 * then each directory, which leaves one that holds anything else. */
export async function dropCuts($: $, stateDir: string): Promise<void> {
  await dropOldDir($, joinPath(stateDir, CUTS_DIR), CUT_DIR_NAME,
    CUT_FILE_NAME)
}

/** Where the plugin once saved each agent file's fold, keyed by its version,
 * before state_spec.ts's agent-fold kind: a directory per session, a
 * file per agent, each named by a digest cut to 32 digits. */
const OLD_AGENT_FOLDS_DIR = 'claude-agent-folds-mod'
const OLD_AGENT_FOLD_NAME = /^[0-9a-f]{32}\.json$/
// Tried once a load.
let oldAgentFoldsDropped = false

/** `top`, a directory of directories, removed: in each directory whose
 * name `dirName` matches, the files whose names `fileName` matches, by
 * `rm`, then `rmdir` each directory and `top`, which leaves one that holds
 * anything else. */
async function dropOldDir($: $, top: string, dirName: RegExp,
  fileName: RegExp): Promise<void> {
  try {
    if ((await $.fs.stat(top)).kind !== 'dir') return
  } catch {
    return
  }
  const files: string[] = []
  const dirs: string[] = []
  for (const d of await listDir($, top)) {
    if (d.kind !== 'dir' || !dirName.test(d.name)) continue
    const dir = joinPath(top, d.name)
    for (const f of await listDir($, dir)) {
      if (f.kind === 'file' && fileName.test(f.name)) {
        files.push(joinPath(dir, f.name))
      }
    }
    dirs.push(dir)
  }
  for (let i = 0; i < files.length; i += RM_AT_ONCE) {
    await runVia($, ['/bin/rm', '-f', '--',
      ...files.slice(i, i + RM_AT_ONCE)], { timeoutMs: 15_000 })
  }
  await runVia($, ['/bin/rmdir', '--', ...dirs, top],
    { timeoutMs: 15_000 })
}

/** agentFiles through `$.fs.list`, sorted so the walk is stable; the
 * records under the session's `subagents/` folder settled to the walk. */
export async function agentFiles($: $, transcript: string):
  Promise<Listed[]> {
  const out: Listed[] = []
  const metas: Listed[] = []
  const d = _agentDir(transcript)
  if (!d) return out
  const failed = await agentWalk($, d, out, metas)
  settle(d, true, out, metas, await unlistedOf($, failed))
  return out.sort((a, b) => cmpStr(a.path, b.path))
}

/** The session's agents as its `subagents/` folder holds them, the
 * session's transcript being `transcript`: one for each meta file
 * (agentOfMeta), finished or not, each file read once at each size and
 * mtime it is listed at. */
export async function folderAgents($: $, transcript: string):
  Promise<AgentLike[]> {
  const dir = _agentDir(transcript)
  if (!dir) return []
  const files: Listed[] = []
  const metas: Listed[] = []
  const entries = await listOrNull($, dir)
  for (const e of entries ?? []) {
    const kind = agentEntryOf(e)
    const f = { path: joinPath(dir, e.name), size: e.size,
      mtimeMs: e.mtimeMs }
    if (kind === 'transcript') files.push(f)
    else if (kind === 'meta') metas.push(f)
  }
  settle(dir, false, files, metas,
    entries ? [] : await unlistedOf($, [dir]))
  const out: AgentLike[] = []
  for (const m of metas) {
    const id = AGENT_META_NAME.exec(m.path.slice(dir.length + 1))![1]
    const path = joinPath(dir, 'agent-' + id + '.jsonl')
    const agent = agentOfMeta(id,
      await metaJson($, path, agentFilesKept.get(path)))
    if (agent) out.push(agent)
  }
  return out.sort((a, b) => cmpStr(a.id ?? '', b.id ?? ''))
}

/** The agent's last reply (lastReply) as the end of its transcript beside
 * its meta file holds it, the last REPLY_TAIL bytes of it; '' where it
 * will not read.  A reply is written last, so its end holds it. */
async function folderReply($: $, transcript: string, id: string):
  Promise<string> {
  const path = joinPath(_agentDir(transcript), 'agent-' + id + '.jsonl')
  try {
    const size = await fileSize($, path)
    if (!size) return ''
    const rec = agentFilesKept.get(path)
    if (rec?.reply?.size === size) return rec.reply.reply
    const from = Math.max(0, size - REPLY_TAIL)
    const tail = await readRange($, path, from, size, size)
    const reply = lastReply(repliesOfLines(new TextDecoder().decode(tail),
      from > 0))
    if (rec) rec.reply = { size, reply }
    return reply
  } catch {
    return ''
  }
}

// How far back from an agent transcript's end folderReply looks.
const REPLY_TAIL = 256 * 1024

/** Each of `agents`, of the folder folderAgents read, with its last reply
 * (folderReply), AGENT_READS_AT_ONCE read at a time. */
export async function folderReplies($: $, transcript: string,
  agents: readonly AgentLike[]): Promise<[AgentLike, string][]> {
  const out = new Map<AgentLike, string>()
  await atOnce(agents, AGENT_READS_AT_ONCE, async (a) => {
    out.set(a, a.id ? await folderReply($, transcript, a.id) : '')
  })
  return agents.map((a) => [a, out.get(a)!])
}

// The agentReadings running, or done, that the next one waits on, and how
// many are running or waiting: with none, the next waits on nothing.
let agentReading: Promise<unknown> = Promise.resolve()
let agentReadsOwed = 0

/** Each agent file's reading, each read from where the last read of it
 * stopped: in this load, or saved by an earlier one (savedFold), so a
 * reload reads none of it again.  An agent's file is only ever appended
 * to, and reading each whole, 2.7 GB over one session's 231 agents, leaves
 * the plugin dead in that session.  A file that shrank, or no longer holds
 * the bytes before where its fold stopped, was rewritten, and is read from
 * its start.
 *
 * One read at a time, the next waiting on the one before: each reads on
 * the folds agentFilesKept holds, in place, and two at once, a refresh's
 * and a subagent receipt's, would fold the same bytes twice.  The next
 * waits CONFIG.readLimitMs at most, as a refresh does, so a read that
 * never ends holds up no other for good. */
export function agentReadings($: $, transcript: string):
  Promise<[string, AgentReading][]> {
  const before = agentReading
  const busy = agentReadsOwed > 0
  agentReadsOwed += 1
  const read = (async () => {
    try {
      if (busy) await atMost($, before, CONFIG.readLimitMs)
      return await agentReadingsNow($, transcript)
    } finally {
      agentReadsOwed -= 1
    }
  })()
  agentReading = read.catch(() => {})
  return read
}

/** Once `p` settles, or `ms` have passed, whichever comes first. */
async function atMost($: $, p: Promise<unknown>, ms: number): Promise<void> {
  const stop = new AbortController()
  const limit = $.clock.sleep(ms, { signal: stop.signal }).catch(() => {})
  try {
    await Promise.race([p, limit])
  } finally {
    stop.abort()
  }
}

async function agentReadingsNow($: $, transcript: string):
  Promise<[string, AgentReading][]> {
  const files = await agentFiles($, transcript)
  const stale = files.filter((f) =>
    agentFilesKept.get(f.path)?.transcript?.stamp !== stampOf(f))
  const { stateDir } = await placesOf($)
  if (!oldAgentFoldsDropped) {
    oldAgentFoldsDropped = true
    void dropOldDir($, joinPath(stateDir, OLD_AGENT_FOLDS_DIR), CUT_DIR_NAME,
      OLD_AGENT_FOLD_NAME).catch(() => {})
  }
  const dir = agentFoldDir(stateDir, transcript)
  await atOnce(stale, AGENT_READS_AT_ONCE, async (f) => {
    const rec = agentFilesKept.get(f.path)
    if (!rec) return
    const kept = rec.transcript
    let [fold, seq] = kept ? [kept.fold, kept.seq]
      : await savedFold($, dir, f.path, f.size)
    let savedAt = kept?.savedAt ?? -Infinity
    // savedFold's fold is checked; one kept is checked as it is read on.
    let check = kept?.tail ?? null
    if (fold.pos > f.size) [fold, check] = [newAgentFold(), null]
    const [start, from] = [fold, fold.pos]
    let tail: string
    try {
      [fold, tail] = await readOn($, f.path, fold, f.size, check)
    } catch {
      rec.transcript = null
      return
    }
    if (fold !== start || fold.pos > from) {
      [seq, savedAt] = await saveFold($, dir, f.path, fold, seq, tail,
        savedAt)
    }
    rec.transcript = { stamp: stampOf(f), fold,
      reading: agentReadingOf(fold), tail, seq, savedAt }
  })
  const out: [string, AgentReading][] = []
  for (const f of files) {
    const rec = agentFilesKept.get(f.path)
    if (!rec?.transcript) continue
    out.push([f.path, rec.transcript.reading])
    // Read for labelOf, which turnsVia asks without `$`.
    await metaJson($, f.path, rec)
  }
  return out
}

/** How many agent files are read at once. */
const AGENT_READS_AT_ONCE = 4

/** `f` over each of `items`, `n` at a time. */
async function atOnce<T>(items: readonly T[], n: number,
  f: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const lane = async () => {
    while (next < items.length) await f(items[next++])
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, lane))
}

/** Agent file `path`, `size` long, folded into `fold` to within a piece
 * of its end, FOLD_PIECE at a time, as foldOf folds the main transcript:
 * the first read of a session's agents goes through gigabytes, and read
 * whole each file is held at once.  agentReadings reads the rest whole,
 * with the check bytes before it. */
async function foldAgentPieces($: $, path: string, fold: AgentFold,
  size: number): Promise<void> {
  let want = FOLD_PIECE
  while (size - fold.pos > want) {
    const was = fold.pos
    const data = await readRange($, path, fold.pos, fold.pos + want, size)
    await timed($, 'fold', async () => foldAgentBytes(fold, data))
    steps.foldPieces = ((steps.foldPieces as number) || 0) + 1
    // One line longer than a piece: the piece grows to hold it.
    want = fold.pos === was ? want * 2 : FOLD_PIECE
  }
}

/** Agent file `path`, `size` long, folded into `fold` to its last whole
 * line, and the check digest there.  `check` is the digest the bytes
 * before `fold`'s offset had when it was folded to there, null where that
 * is known to hold: where the file no longer holds them, it was replaced
 * and is folded again from its start.  The check reads with the bytes
 * past the fold, not on its own, where those are one piece. */
async function readOn($: $, path: string, fold: AgentFold, size: number,
  check: string | null): Promise<[AgentFold, string]> {
  if (check !== null && size - fold.pos > FOLD_PIECE) {
    if (await agentTail($, path, fold.pos, size) !== check) {
      fold = newAgentFold()
    }
    check = null
  }
  await foldAgentPieces($, path, fold, size)
  // From the check bytes before the fold on, so the digest a save takes
  // is in hand.
  const lo = Math.max(0, fold.pos - AGENT_CHECK_BYTES)
  const data = await readRange($, path, lo, size)
  if (check !== null && tailDigest(data.subarray(0, fold.pos - lo)) !== check) {
    return readOn($, path, newAgentFold(), size, null)
  }
  foldAgentBytes(fold, data.subarray(fold.pos - lo))
  return [fold, tailDigest(data.subarray(
    Math.max(0, fold.pos - AGENT_CHECK_BYTES) - lo, fold.pos - lo))]
}

/** The check digest of agent file `path`, `size` long, at `pos`. */
async function agentTail($: $, path: string, pos: number, size: number):
  Promise<string> {
  return tailDigest(await readRange($, path,
    Math.max(0, pos - AGENT_CHECK_BYTES), pos, size))
}

/** The fold saved in `dir` for agent file `path`, `size` long, and its
 * sequence number, as agentFoldFile reads it: from the newer slot
 * whose offset is within the file and whose check digest still matches,
 * else the other; else a new fold, and the highest sequence number either
 * slot holds. */
async function savedFold($: $, dir: string, path: string, size: number):
  Promise<[AgentFold, number]> {
  const { folds, newest } = foldCandidates(await Promise.all(
    slotNames(path).map((n) => readText($, joinPath(dir, n)))))
  for (const [seq, tail, fold] of folds) {
    try {
      if (fold.pos <= size &&
        await agentTail($, path, fold.pos, size) === tail) {
        return [fold, seq]
      }
    } catch {
      // A file that will not read is read again from its start.
    }
  }
  return [newAgentFold(), newest]
}

/** `fold` of agent file `path`, with `tail` its check digest, saved to
 * the slot after the one `seq` went to, at most once per
 * CONFIG.foldSaveMs since `savedAt`: the sequence number it was saved
 * under, else `seq`, and when this save was, else `savedAt`.
 * `$.fs.write` can be read torn, which is why there are two slots: a
 * reader falls back to the other. */
async function saveFold($: $, dir: string, path: string, fold: AgentFold,
  seq: number, tail: string, savedAt: number): Promise<[number, number]> {
  const now = await $.clock.now()
  if (now - savedAt < CONFIG.foldSaveMs) return [seq, savedAt]
  try {
    await $.fs.write(joinPath(dir, slotNames(path)[(seq + 1) % 2]),
      agentFoldText(fold, seq + 1, tail))
    return [seq + 1, now]
  } catch (err) {
    void log($, 'agent fold not saved', err)
    return [seq, now]
  }
}

/** Each agent file's fold as the last agentReadings left it, by the
 * file's path: the band's tree reads each agent's figures off it
 * (hooks/subagents.ts).  The folds are this module's; a reader must not
 * change them. */
export function agentFolds(paths: readonly string[]): Map<string, AgentFold> {
  const out = new Map<string, AgentFold>()
  for (const p of paths) {
    const got = agentFilesKept.get(p)?.transcript
    if (got) out.set(p, got.fold)
  }
  return out
}

/** The agent `id`'s billed records, agentRecordsOf over its file alone,
 * each file of the session whose transcript is `transcript` read on as
 * agentReadings reads them, with its file's path and its sidecar's JSON
 * (null for none); null where the session holds no file of that agent's. */
export async function agentRecordsById($: $, transcript: string,
  id: string): Promise<{ path: string; records: AgentRec[];
    meta: Dict | null } | null> {
  const got = (await agentReadings($, transcript))
    .find(([path]) => agentLabelId(path) === id)
  if (got === undefined) return null
  return { path: got[0], records: agentRecordsOf([got]),
    meta: await sidecarOf($, got[0]) }
}

/** The `.meta.json` sidecar beside agent file `path`, as JSON, read once
 * at each size and mtime it is listed at; null where there is none or it
 * will not parse. */
export async function sidecarOf($: $, path: string): Promise<Dict | null> {
  const json = await metaJson($, path, agentFilesKept.get(path))
  return isDict(json) ? json : null
}

/** agentLabel's reading of a file's sidecar, as agentReadings read it,
 * or, listed at a stamp not read yet, as it was last read. */
export function labelOf(path: string): [string, string] {
  const m = agentFilesKept.get(path)?.meta ?? null
  return agentLabelOfMeta(path, lastJson(m))
}

/** The offsets the last Stop hook published for this transcript (the
 * status line's, which keeps publishing them), or null. */
export async function agentOffsets($: $, transcript: string,
  stateDir: string): Promise<Map<string, number> | null> {
  const text = await readText($, _agentStatePath(transcript, stateDir))
  if (text === null) return null
  try {
    return agentOffsetsOf(text)
  } catch {
    return null
  }
}

/** readTurns' finish over the turns' fold, with the agents' readings and
 * the published offsets. */
export async function turnsVia($: $, places: Places, path: string, fold: TurnsFold,
  readings: [string, AgentReading][]): Promise<Turn[]> {
  const offsets = await agentOffsets($, path, places.stateDir)
  return turnsFinish(fold, (s) => agentRecordsOf(readings, s, null),
    offsets, new Map(), labelOf)
}
