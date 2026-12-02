// Session state, configuration settings, the refresh/tick/clock loops, store
// indexing, and layout/mode notes shared across the plugin's hooks modules.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { FiguresDoc } from '../types'
import { settings } from '../src/formatting.ts'
import type { Env, Settings } from '../src/formatting.ts'
import {
  drawnAgents, foldsKey, heldFolds, keptFolds, pruneFolds,
} from '../src/band_tree.ts'
import { modeOfHint, treeAgents } from '../src/band.ts'
import type { RowsLive, RowsPlace } from '../src/band.ts'
import { startTag, tagsHidden } from '../src/receipt.ts'
import type { Options } from '../src/options_spec.ts'
import { IDLE, rowsHeld, running, step } from '../src/main_turn.ts'
import type { MainEffect, MainEvent, MainTurn } from '../src/main_turn.ts'
import { sha256Hex } from '../src/sha256.ts'
import type { Dict } from '../src/py.ts'
import { quote } from '../src/yaml.ts'
import { CONFIG } from './config.ts'
import { forgetPlaces, placesFor, steps } from './engine.ts'
import { ioSinceLast, ioText, noteDrawing } from './profile.ts'
import { forgetAgentFiles } from './transcripts.ts'
import { options, readConfig } from './configuration.ts'
import {
  permissionModeOf, seen, statusDoc, transcriptPath,
} from './edges.ts'
import { log } from './log.ts'
import { fileCompacts, migrateReceiptOwed, stampMissed } from './receipts.ts'

type $ = EngineInterface

// Bumped by each load, so the timer an earlier load started stops.
const generation = atom(
  { plugin: 'agentree-statusline', key: 'generation' } as const, 0)
const status = atom(
  { plugin: 'agentree-statusline', key: 'status' } as const, null)
const rate = atom(
  { plugin: 'agentree-statusline', key: 'rate' } as const, null)
const filed = atom(
  { plugin: 'agentree-statusline', key: 'filed' } as const, 0)
// Bumped by each receipt filed under its turn's answer (underAnswer), so
// the answers draw again only then, and not on every receipt.
const answered = atom(
  { plugin: 'agentree-statusline', key: 'answered' } as const, 0)
// Bumped by each change to a subagent's filed runs (changeRuns), so only
// the task notifications draw again then.
const agentRunsFiled = atom(
  { plugin: 'agentree-statusline', key: 'agentRuns' } as const, 0)
const clockNow = atom(
  { plugin: 'agentree-statusline', key: 'now' } as const, 0)
// Whether the main turn holds a done turn's rows (rowsHeld), written from
// `mainTurn` (showHold) so the drawings that read it draw again.
const held = atom(
  { plugin: 'agentree-statusline', key: 'held' } as const, false)
// Bumped by each read of the configuration files that changes the
// options, so every drawing that reads it draws again with them.
const configured = atom(
  { plugin: 'agentree-statusline', key: 'configured' } as const, 0)
// The band tree's folds the person left, by key, and the session they are
// of, read back through heldFolds (band_tree.ts).
const folds = atom(
  { plugin: 'agentree-statusline', key: 'folds' } as const, {})
// The background shell whose log band is open, by its task id, or null
// for none (shellBand).
const shellLog = atom(
  { plugin: 'agentree-statusline', key: 'shellLog' } as const, null)

// Atom accessors: claude plugin validate requires `read($, a)` and
// `update($, a, ...)` to live in the file that declares each `atom(...)`,
// and requires cross-file helpers that take `$` to be function declarations.
export function readStatus($: $) { return read($, status) }
export function readRate($: $) { return read($, rate) }
export function readFiled($: $) { return read($, filed) }
export function bumpFiled($: $) { return update($, filed, (n) => n + 1) }
export function readAnswered($: $) { return read($, answered) }
export function bumpAnswered($: $) { return update($, answered, (n) => n + 1) }
export function readAgentRunsFiled($: $) { return read($, agentRunsFiled) }
export function readClockNow($: $) { return read($, clockNow) }
export function readConfigured($: $) { return read($, configured) }
export function readFolds($: $) { return read($, folds) }
export function updateFolds($: $, fn: (v: unknown) => unknown) {
  return update($, folds, fn as (v: any) => any)
}
export function readShellLog($: $) { return read($, shellLog) }
export function toggleShellLog($: $, row: string) {
  return update($, shellLog, (v) => v === row ? null : row)
}
export function closeShellLog($: $, open: string) {
  return update($, shellLog, (v) => v === open ? null : v)
}

/** The store's key for a start line: its prompt's text. */
export const startKey = (text: string) =>
  'start:' + sha256Hex(text).slice(0, 32)

/** The band's rows in `band-order`'s `order`: the rows of each plugin it
 * names first, in its order, then every other row in the order it came,
 * each a plugin's rows in theirs.  Each row is passed on itself, once,
 * since the engine refuses a row changed or repeated; `rows` itself where
 * no row moves. */
export function orderRows<R extends { readonly plugin: string }>(
  rows: readonly R[], order: readonly string[]): readonly R[] {
  const names = [...new Set(order)]
  const named = names.flatMap((p) => rows.filter((r) => r.plugin === p))
  if (named.every((r, i) => rows[i] === r)) return rows
  return [...named, ...rows.filter((r) => !names.includes(r.plugin))]
}

let st: Settings | null = null
// The options `st` was made under.
let stKey = ''

/** Drops the cached Settings so the next settingsOf reads the terminal's
 * environment variables again. */
export function resetSettings(): void {
  st = null
}

/** Whether the last built Settings draws true colour. */
export function truecolorOf(): boolean {
  return st?.truecolor ?? false
}

/** The settings the rows are drawn under `o`, made again when the
 * options they take have changed. */
export async function settingsOf($: $, o: Options): Promise<Settings> {
  // right-edge: derived from rows.*.place, 2 with every row under the
  // footer line, where there is no [-], and 5 with any above the prompt,
  // where the band's [-] stands.
  const key = JSON.stringify([o.markSpacing, o.subscriptDecimals,
    o.rightEdge])
  if (st && key === stKey) return st
  const env: { [k: string]: string | undefined } = {}
  // The variables formatting.settings reads for the terminal's profile.
  env.TMUX = await $.env.get('TMUX')
  env.TERM_PROGRAM = await $.env.get('TERM_PROGRAM')
  // And the ones it reads for the colour level Claude Code draws at, from
  // the same process environment Claude Code read it from
  // (colourLevel in spans.ts).
  env.FORCE_COLOR = await $.env.get('FORCE_COLOR')
  env.NO_COLOR = await $.env.get('NO_COLOR')
  env.TERM = await $.env.get('TERM')
  env.COLORTERM = await $.env.get('COLORTERM')
  env.TERM_PROGRAM_VERSION = await $.env.get('TERM_PROGRAM_VERSION')
  env.CLAUDE_CODE_TMUX_TRUECOLOR = await $.env.get('CLAUDE_CODE_TMUX_TRUECOLOR')
  st = settings(env as Env, o.markSpacing, o.subscriptDecimals, o.rightEdge)
  stKey = key
  return st
}

/** When each of the band's rows is drawn, from the options' rows. */
export function liveOf(o: Options): RowsLive {
  return { turn: o.rows.turn.live, agent: o.rows.agent.live,
    session: o.rows.session.live }
}

/** Where each of the band's rows is drawn, from the options' rows. */
export function rowPlacesOf(o: Options): RowsPlace {
  return { turn: o.rows.turn.place, agent: o.rows.agent.place,
    session: o.rows.session.place }
}

/** Whether the turn's tag lines are drawn, 🔻🔖 under the prompt and the
 * receipt's 🔺🔖: rows.tag.transcript, and not the hide path `name.tag`;
 * never with no options. */
export function tagsShown(o: Options | null): boolean {
  return o !== null && o.rows.tag.transcript && !tagsHidden(o.hide)
}

/** How many start lines and receipts are kept: the option
 * starts-kept, and with no options every one, until they come. */
const keptMost = (): number => options()?.startsKept ?? Infinity

/** The configuration files read again where they have changed, or the
 * session's root has moved: a change draws everything again under the
 * new options, and reads the figures again, whose source or account may
 * be what changed. */
export async function reconfigure($: $): Promise<void> {
  if (!await readConfig($)) return
  await update($, configured, (n) => n + 1)
  void refresh($).catch((err) => log($, 'refresh', err))
}

/** `p`, or a rejection naming `what` once CONFIG.readLimitMs has passed
 * with it still running.  The step goes on, and what it gives is dropped:
 * nothing can stop a read the runtime has started. */
async function inTime<T>($: $, what: string, p: Promise<T>): Promise<T> {
  p.catch(() => {})
  const stop = new AbortController()
  const limit = $.clock.sleep(CONFIG.readLimitMs, { signal: stop.signal })
    .then(() => {
      const done = Object.entries(steps).map(([k, v]) => `${k} ${quote(v)}`)
      throw new Error(`${what} still running after ` +
        `${CONFIG.readLimitMs / 1000}s, dropped` +
        (done.length ? ` (done: ${done.join(', ')})` : ''))
    }, () => new Promise<never>(() => {}))
  try {
    return await Promise.race([p, limit])
  } finally {
    stop.abort()
  }
}

// What the receipts trial has logged, so each shape is logged once
// (agents/plans/closed/agent-compact-receipts.md, AR1).
const tried = new Set<string>()

/** `what` and `shape`, logged the first time that pair is seen. */
export async function trial($: $, what: string, shape: Dict): Promise<void> {
  const line = what + ' ' + JSON.stringify(shape)
  if (tried.has(line)) return
  tried.add(line)
  await log($, 'trial: ' + line)
}

let refreshing: Promise<void> | null = null
let again = false
// When the last read finished and how long it took, in ms: with whether a
// main-thread turn runs, the tick's pace.
let readAt = 0
let readMs = 0
// When the last slow read's toast was shown, in ms.
let toastAt = 0

/** A read that took `ms`: logged, with each step's ms, and shown as a
 * toast at most once per slowToastMs under the option slow-toast, so a slow
 * read is seen as it happens: the plugin times itself and warns when it is
 * slow.  Off by default: the toast takes the footer's line, hiding the 💳
 * account at its right end. */
async function slow($: $, ms: number, used: string): Promise<void> {
  const parts = Object.entries(steps).map(([k, v]) => `${k} ${quote(v)}`)
  const text = `slow read: ${Math.round(ms)}ms (${parts.join(', ')}; ` +
    `${used})`
  await log($, text)
  const now = await $.clock.now()
  if (options()?.slowToast && now - toastAt >= CONFIG.slowToastMs) {
    toastAt = now
    $.ui.toast(text)
  }
}
// The main thread's turn (main_turn.ts): whether one runs, how far a read
// has found the prompt it opened with, and the hold on its rows once it
// ends.  The receipt bills the prompt a read found while the turn ran:
// read after turn.complete instead, the newest prompt can be one written
// as the turn ended, a task notification's.
let mainTurn: MainTurn = IDLE

/** `mainTurn` moved by `event`, and what the step asks done. */
export function move(event: MainEvent): readonly MainEffect[] {
  const { state, effects } = step(mainTurn, event)
  mainTurn = state
  return effects
}

/** `held`, the drawings' trigger, written as `mainTurn` has it. */
export function showHold($: $) {
  return update($, held, () => rowsHeld(mainTurn))
}

/** Whether the band keeps a done turn's rows: `mainTurn`'s, `held` read
 * so a drawing draws again as it changes.  Its value is not what counts: a
 * session switched to keeps in its own `held` what it last had, and the
 * drawing that finds the switch may write nothing to set it right. */
export async function heldNow($: $): Promise<boolean> {
  await read($, held)
  return rowsHeld(mainTurn)
}

/** Reads the status document afresh; the write redraws the band.  One at
 * a time: a call while one runs asks for one more after it. */
export async function refresh($: $): Promise<void> {
  if (refreshing) {
    again = true
    return refreshing
  }
  refreshing = (async () => {
    do {
      again = false
      // The figures are read under the options: until the configuration
      // is read, and while the defaults file is wrong, there are none.
      if (options() === null) {
        await inTime($, 'the configuration', readConfig($))
          .catch((err) => log($, 'config', err))
        if (options() === null) continue
      }
      let doc: Dict
      const began = await $.clock.now()
      try {
        doc = await inTime($, 'the status document',
          (async () => statusDoc($, await placesFor($)))())
        readAt = await $.clock.now()
        readMs = readAt - began
        const used = ioSinceLast()
        if (readMs > CONFIG.slowReadMs) {
          await slow($, readMs, ioText(used))
        } else if (used.readBytes >= CONFIG.ioNoteBytes ||
                   used.spawns >= CONFIG.ioNoteSpawns) {
          await log($, `heavy refresh: ${Math.round(readMs)}ms ` +
            `(${ioText(used)})`)
        }
      } catch (err) {
        // A read that failed leaves the last document up, and the next
        // event reads again.
        await log($, 'refresh: no status document', err)
        continue
      }
      // The folds of the conversation the document is of, before the band
      // draws them.
      const id = (doc.payload as Dict | undefined)?.session_id
      const session = typeof id === 'string' ? id : ''
      try {
        if (session) await foldsOf($, session)
      } catch (err) {
        await log($, 'refresh: the folds were not read', err)
      }
      try {
        await update($, status, () => doc as FiguresDoc)
        await update($, rate, () => (doc.rate as number | null) ?? null)
      } catch (err) {
        await log($, 'refresh: the band was not updated', err)
      }
      // A row the tree would no longer draw takes its fold with it, so no
      // later row is drawn under a fold it never had: an agent paused,
      // finished under finished-within or over one at work keeps its
      // fold.  Every row opened, whatever the phase draws, so a fold
      // outlasts the gap between turns.  Only the document's session's.
      try {
        const o = options()
        const a = o === null ? null : treeAgents(doc, false, o.finishedWithin)
        if (a !== null) {
          const drawn = drawnAgents(a)
          const pruned = (v: unknown): boolean => {
            const h = heldFolds(v)
            return h.session === session &&
              pruneFolds(h.folds, drawn) !== h.folds
          }
          if (pruned(await read($, folds))) {
            await update($, folds, (v) => {
              const h = heldFolds(v)
              return pruned(v) ? { ...h, folds: pruneFolds(h.folds, drawn) }
                : v
            })
            await keepFolds($)
          }
        }
      } catch (err) {
        await log($, 'refresh: the folds were not pruned', err)
      }
      try {
        await fileStart($, doc)
      } catch (err) {
        await log($, 'refresh: no start line', err)
      }
      // A typed /compact's receipt, once its boundary and its own record
      // are written: a /compact raises no turn.complete.
      try {
        await inTime($, 'the /compact receipts', fileCompacts($))
      } catch (err) {
        await log($, 'refresh: no /compact receipt', err)
      }
      // The permission mode, off the transcript's newest prompt.
      try {
        noteMode($, 'transcript', await inTime($, 'the permission mode',
          (async () => permissionModeOf($,
            await transcriptPath($, await placesFor($))))()))
      } catch (err) {
        await log($, 'refresh: no permission mode', err)
      }
    } while (again)
  })()
  try {
    await refreshing
  } finally {
    refreshing = null
  }
}

/** Puts session `id`'s folds in `folds`, from its entry in the store
 * (keptFolds), once `folds` holds another session's: at the first refresh
 * of a new process (a restart, a `--resume`, a `--continue`), whose
 * `$.state` starts empty, and when a /resume or a /clear switches the
 * session under the process.  Folds of no session yet, as a reload from
 * a version that kept them in `$.state` alone left them, are kept over
 * the store's, and the store given them.  A store that will not read
 * rejects, and `folds` is left as it was, so the next refresh asks
 * again. */
async function foldsOf($: $, id: string): Promise<void> {
  if (heldFolds(await read($, folds)).session === id) return
  const kept = keptFolds(await $.store.get(foldsKey(id)), id) ?? {}
  let merged = false
  await update($, folds, (v) => {
    const h = heldFolds(v)
    if (h.session === id) return v
    merged = h.session === '' && Object.keys(h.folds).length > 0
    return { session: id, folds: merged ? { ...kept, ...h.folds } : kept }
  })
  if (merged) await keepFolds($)
}

// The store write of the folds under way, which each next one waits on.
let keeping: Promise<void> = Promise.resolve()

/** Keeps the folds `$.state` holds, as they stand once the writes before
 * have landed, in the store under their session's foldsKey (heldFolds),
 * with when, for a restart or a `--resume` to read back (foldsOf), and for
 * pruneSessions to sweep once it is old.  The writes go one at a time,
 * each reading the folds afresh, so the last to land is the newest. */
export function keepFolds($: $): Promise<void> {
  const write = keeping.then(async () => {
    const h = heldFolds(await read($, folds))
    const id = h.session || await $.session.id()
    await $.store.set(foldsKey(id), { session: id, folds: h.folds,
      saved_at: (await $.clock.now()) / 1000 })
  })
  keeping = write.catch(() => {})
  return write
}

/** The start line, once a document shows the running turn's prompt's
 * record: filed under the prompt's text for its UserMessage to find.  A
 * record with no turn index files it tentatively, so a later record that
 * has one files over it (main_turn.ts): a task notification queued while
 * idle is written just before the prompt that opens the turn, with no
 * turnPosition of its own, and the turn bills the prompt.  Filed for good,
 * the notification's record would give the tag an id with no #, and the
 * receipt would wait on that id while the turn bills the prompt's. */
async function fileStart($: $, doc: Dict): Promise<void> {
  const tr = doc.transcript as Dict | undefined
  const read: MainEvent = { kind: 'read', promptId: tr?.prompt_id,
    turnIndex: tr?.turn_index }
  const ahead = step(mainTurn, read)
  if (ahead.state === mainTurn) return
  if (!ahead.effects.some((f) => f.kind === 'file')) {
    move(read)
    return
  }
  // Filed whether or not the tag lines are drawn: the UserMessage that
  // draws it asks the options (tagsShown), so a change shows or hides it.
  // The account's windows are this document's, read as the turn starts,
  // and drawn under the hide paths as they stand now, as the receipt's are
  // as it is stamped.  refresh reads a document only under options.  A
  // read that files moves the turn only once the spans are drawn, so one
  // that throws leaves the line for the next read to file.
  const o = options()
  const spans = o === null ? [] : startTag(await settingsOf($, o), doc,
    o.hide)
  for (const f of move(read)) {
    if (f.kind !== 'file' || !spans.length) continue
    await remember($, 'starts', startKey(f.text), spans)
  }
}

// Reads the figures again every tickMs while idle, and every
// tickRunningMs while a turn runs, spaced by readSpacing times the last
// read's length.  It looks each clockMs, so a turn that starts mid-wait
// gets the faster pace at once.  Every tickMs it looks at the
// configuration files too, a stat of each, and reads them again where one
// has changed or the session's root has moved (reconfigure): the engine
// has no file-watch event for a plugin.
async function tick($: $, loop: Loop) {
  let configAt = loop.at
  await each($, loop, 'tick', async () => {
    const now = await $.clock.now()
    if (now - configAt >= CONFIG.tickMs) {
      configAt = now
      await reconfigure($).catch((err) => log($, 'config', err))
    }
    const pace = running(mainTurn)
      ? Math.max(CONFIG.tickRunningMs, CONFIG.readSpacing * readMs)
      : CONFIG.tickMs
    if ((await $.clock.now()) - readAt >= pace) await refresh($)
  })
}

// Moves the time the band draws at every clockMs, so its clocks run
// between reads; the figures wait for the next read.
async function clock($: $, loop: Loop) {
  await each($, loop, 'clock', async () => {
    const ms = await $.clock.now()
    await update($, clockNow, () => ms / 1000)
    await noteDrawing($, ms).catch((err) => log($, 'drawing', err))
  })
}

/** Runs `body` each clockMs while `loop` goes on (current); `alive` holds
 * the loop's start under its kind until it ends, however it ends. */
async function each($: $, loop: Loop, kind: LoopKind,
  body: () => Promise<void>) {
  try {
    while (await current($, loop)) {
      await nap($, CONFIG.clockMs)
      if (!await current($, loop)) return
      await body()
    }
  } finally {
    if (alive[kind] === loop.run) alive[kind] = null
  }
}

/** `doc` drawn at `now` where that is later than when it was read: its
 * figures as read, its clocks as they stand now. */
export function at(doc: Dict, now: number): Dict {
  const clock = doc.clock as Dict | undefined
  const then = clock ? Number(clock.now) : NaN
  return clock && now > then ? { ...doc, clock: { ...clock, now } } : doc
}

// The session this load of the module last started its tick for, set
// once the start has written its generation.
let startedFor: string | null = null
// The starts, one at a time, so that two never both start one session.
let starting: Promise<void> = Promise.resolve()
// The render hook that asked for a start (askStart), until one is made.
let startDue: string | null = null
// How many starts this load has made, which numbers each start's loops,
// and, by kind, the start whose loop of that kind still runs.
let runs = 0
type LoopKind = 'tick' | 'clock'
const alive: Record<LoopKind, number | null> = { tick: null, clock: null }
// The starts that failed in a row for one session, and when, in ms, the
// tick or a drawing may next try one.
let failing: { session: string; failures: number; retryAt: number } |
  null = null
// The waker of each nap under way, which askStart calls.
const napping = new Set<() => void>()

/** One start's loop: the start's number in `runs`, the generation it
 * wrote to `$.state`, and when it began, in ms. */
type Loop = { readonly run: number; readonly mine: number;
  readonly at: number }

/** When, in ms, the tick may next try to start session `id`: 0 where its
 * last start did not fail. */
function retryAt(id: string): number {
  return failing?.session === id ? failing.retryAt : 0
}

/** Starts this load's tick, once per session, from whichever event comes
 * first: the engine sends session.start at a process's start and at a
 * reload, but a plugin must not lean on its coming before a turn's events,
 * and a /resume in a running process switches the session under the
 * module with none, which the tick finds itself (current).  Each start
 * numbers its loops, and a loop of an earlier start stops: `$.state` is
 * the session's, and a session never started reads generation 0, so the
 * generation alone tells only a later load's loops from this one's.  What
 * this module kept for the old session is let go.  A start writes
 * `$.state`, so only an event's handler or the tick makes one; the render
 * hooks ask for it (askStart).  A start whose write fails leaves the
 * session unstarted, for the next event, or the tick once its wait is
 * over, to start again; a session started whose tick or clock has ended
 * is started again too.  The log's line says which load ran in which
 * session, so a live test can tell a plugin that failed from one that was
 * never loaded (a `claude --resume` without `--plugin-dir`).  `fromTick`:
 * asked by a loop, which waits out the session's last failure, so the
 * tick and the clock, both asking, make one try a round between them. */
export function start($: $, by: string, fromTick = false): Promise<void> {
  const run = starting.then(() => startNow($, by, fromTick))
  starting = run.catch(() => {})
  return run
}

async function startNow($: $, by: string, fromTick: boolean):
  Promise<void> {
  const id = await $.session.id().catch(() => '')
  if (id === startedFor && alive.tick !== null && alive.clock !== null) {
    startDue = null
    return
  }
  const now = await $.clock.now().catch(() => 0)
  if (fromTick && now < retryAt(id)) return
  let mine: number
  try {
    mine = (await read($, generation)) + 1
    await update($, generation, () => mine)
  } catch (err) {
    // Logged at a session's first failure in a row, each tried again by
    // the tick twice as late as the last, up to startRetryMaxMs.
    const failures = failing?.session === id ? failing.failures + 1 : 1
    failing = { session: id, failures, retryAt: now +
      Math.min(CONFIG.clockMs * 2 ** failures, CONFIG.startRetryMaxMs) }
    if (failures === 1) await log($, 'no tick', err)
    return
  }
  const failed = failing?.session === id ? failing.failures : 0
  failing = null
  const switched = startedFor !== null && startedFor !== id
  startedFor = id
  startDue = null
  runs += 1
  alive.tick = runs
  alive.clock = runs
  const loop: Loop = { run: runs, mine, at: now }
  if (switched) forgetSession()
  const cwd = await $.session.cwd().catch(() => '?')
  await log($, `started by ${by} in ${quote(cwd)}` +
    (failed ? `, after ${failed} failed starts` : ''))
  // The configuration files, at each load; until they are read the
  // options are the plugin's settings and the defaults.
  void reconfigure($).catch((err) => log($, 'config', err))
  void tick($, loop).catch((err) => log($, 'tick stopped', err))
  void clock($, loop).catch((err) => log($, 'clock stopped', err))
  // The figures now, not a tick from now: a switched session has none.
  void refresh($).catch((err) => log($, 'refresh', err))
  // Move any receipt-owed: keys left in the receipts index into their own
  // index before stamping, then stamp the last turn where a prior load
  // stopped short of it.
  void migrateReceiptOwed($)
    .catch((err) => log($, 'receipt-owed not migrated', err))
    .then(() => stampMissed($))
    .catch((err) => log($, 'no receipt', err))
}

/** A render hook's start: a drawing writes no state, so where the session
 * is not the one started it marks a start due, and wakes the tick and the
 * clock to make it (current).  After a /resume the drawings may be the
 * only events for a while.  Where no loop runs, the next event's handler
 * starts the session.  Not before the session's last failed start has
 * been waited out: each drawing would wake the loops again, the clock's
 * write would draw again, and the two would spin. */
export async function askStart($: $, by: string): Promise<void> {
  const id = await $.session.id().catch(() => '')
  if (id === startedFor) return
  startDue = by
  if ((await $.clock.now()) < retryAt(id)) return
  for (const wake of napping) wake()
  napping.clear()
}

/** `ms` of sleep, cut short where a render asks for a start, unless a
 * failed start is still to be waited out. */
async function nap($: $, ms: number): Promise<void> {
  const sleep = $.clock.sleep(ms)
  // A sleep cut short that rejects later, as at a reload, is no one's.
  sleep.catch(() => {})
  let woke = false
  let wake = () => {}
  const woken = new Promise<void>((r) => {
    wake = () => {
      woke = true
      r()
    }
  })
  napping.add(wake)
  try {
    await Promise.race([sleep, woken])
  } finally {
    napping.delete(wake)
  }
  if (woke && (await $.clock.now()) < (failing?.retryAt ?? 0)) await sleep
}

/** Whether `loop` goes on: not once a later start has begun loops of its
 * own, nor once a later load of the module has moved the session's
 * generation on.  A session switched under the loop, or a start a render
 * asked for, is started from the loop, whose writes are its own and not a
 * drawing's; the loop stays while that start has yet to be made, so it is
 * tried again once its wait is over. */
async function current($: $, loop: Loop): Promise<boolean> {
  if (loop.run !== runs) return false
  const id = await $.session.id().catch(() => startedFor)
  if (id !== startedFor || startDue !== null) {
    if ((await $.clock.now()) >= retryAt(id ?? '')) {
      await start($, startDue ?? 'tick', true)
    }
    return loop.run === runs
  }
  return (await read($, generation)) === loop.mine
}

/** Lets go of what this module kept for the session it last drew: the
 * places and settings read for it, its turn under way, its permission
 * mode and the effort its requests asked for. */
function forgetSession(): void {
  forgetPlaces()
  forgetAgentFiles()
  st = null
  stKey = ''
  readAt = 0
  readMs = 0
  move({ kind: 'switch' })
  permissionMode = undefined
  hintMode = undefined
  modeless.clear()
  seen.effort = ''
}

/** Keep `key` in the store under `index`, the newest last, dropping the
 * oldest past the option starts-kept so the store stays small, and bump
 * the atom the drawings of what is kept read: `filed`, or for a
 * subagent's runs `agentRuns` (agentRunsFiled). */
export async function remember($: $, index: string, key: string, value: unknown,
  drawn: 'filed' | 'agentRuns' = 'filed') {
  await $.store.set(key, value)
  await indexed($, index, key, drawn)
}

/** Keeps `key`, its value written, in the store under `index` and bumps
 * the atom `drawn`, as remember does. */
export async function indexed($: $, index: string, key: string,
  drawn: 'filed' | 'agentRuns' = 'filed') {
  const keys = ((await $.store.get(index)) as string[] | undefined) ?? []
  const kept = [...keys.filter((k) => k !== key), key]
  for (const old of kept.splice(0, Math.max(0,
    kept.length - keptMost()))) {
    await $.store.delete(old)
  }
  await $.store.set(index, kept)
  switch (drawn) {
    case 'filed':
      await update($, filed, (n) => n + 1)
      return
    case 'agentRuns':
      await update($, agentRunsFiled, (n) => n + 1)
      return
  }
  const unknown: never = drawn
  throw new Error('no such atom: ' + String(unknown))
}

// The width the band last drew at, the terminal's: the receipt is laid out
// at it, so its columns are the band's.  0 until the band has drawn.
let bandCols = 0
// The footer's hint and widths last logged.
let hintSeen = ''
// The band's widths and survey state last logged, and whether a survey
// held the band at its last draw, which the footer's log line repeats:
// what the trial above the prompt reads back (row-placement.md, RP1).
let bandSeen = ''
let surveyHeld = false
// The session's permission mode, as the transcript's newest prompt record
// names it (permissionModeOf, read on each refresh): the footer's `hint`
// leaves its pill out, so footerTail counts it apart.
let permissionMode: string | undefined
// The mode the footer's hint last named, which outranks the transcript's.
let hintMode: string | undefined

// The sources seen giving no mode, logged once each.
const modeless = new Set<string>()

/** Records the permission mode `from` gave, logging each change, and each
 * source that gave none, once. */
function noteMode($: $, from: string, mode: string | undefined): void {
  if (mode === undefined && !modeless.has(from)) {
    modeless.add(from)
    void log($, 'no permission mode on ' + from)
  }
  if (mode === undefined || mode === permissionMode) return
  permissionMode = mode
  void log($, 'permission mode ' + quote(mode) + ' from ' + from)
}

/** The width the band last drew at, or 0 until it has drawn. */
export function bandColsOf(): number {
  return bandCols
}

/** Records the band's width and survey state as AbovePrompt drew it,
 * logging each change. */
export function noteBandLayout($: $, bodyColumns: number, hasSurvey: boolean,
  viewport: { readonly columns?: number; readonly isFullscreen?: boolean } |
    undefined): void {
  bandCols = bodyColumns + 5
  surveyHeld = hasSurvey
  const seenLayout = JSON.stringify({ bodyColumns,
    viewportColumns: viewport?.columns ?? null,
    isFullscreen: viewport?.isFullscreen ?? null,
    hasSurvey })
  if (seenLayout !== bandSeen) {
    bandSeen = seenLayout
    void log($, 'band: ' + seenLayout)
  }
}

/** Updates the hint's permission mode from PromptHint's `hint` and returns
 * the active mode (hint outranking transcript). */
export function noteHintMode(hint: string): string | undefined {
  hintMode = modeOfHint(hint) ?? hintMode
  return hintMode ?? permissionMode
}

/** Logs the footer's hint, mode, widths and survey state when any changes. */
export function noteFooter($: $, hint: string, mode: string | undefined,
  viewport: { readonly columns?: number; readonly isFullscreen?: boolean } |
    undefined, tailLength: number): void {
  const seenHint = JSON.stringify([hint, mode ?? null, bandCols,
    viewport?.columns ?? null, tailLength,
    viewport?.isFullscreen ?? null, surveyHeld])
  if (seenHint !== hintSeen) {
    hintSeen = seenHint
    void log($, 'footer: ' + seenHint)
  }
}
