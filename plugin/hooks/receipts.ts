// Stamping and filing receipts: turn receipts (under TurnDuration or
// AssistantMessage), missed receipts on reload, subagent run receipts, and
// typed /compact receipts.
import type { EngineInterface } from 'claude-code'

import type { Span } from '../src/spans.ts'
import { stampedSplit } from '../src/band_tree.ts'
import { _recordsOf } from '../src/claude_records.ts'
import type { Turn, TurnBuild } from '../src/claude_records.ts'
import { ROW_NAMES, bandRows } from '../src/band.ts'
import {
  COMPACTS_PREFIX, agentRunBilled, agentRunLines, agentRunRecords,
  agentRunRow, agentRunWindow, answerText, closingLine,
  compactCommand, compactRow, compactsHeld, compactsTaken,
  receiptJoined, receiptScoped, receiptTurnTs, rowLines, stampStep, stampedOf,
  withEngineDuration,
} from '../src/receipt.ts'
import type {
  AgentRunInput, Compaction, OwedCompact, OwedCompacts, TurnEnd,
} from '../src/receipt.ts'
import { sha256Hex } from '../src/sha256.ts'
import type { Dict } from '../src/py.ts'
import { quote } from '../src/yaml.ts'
import { CONFIG } from './config.ts'
import { fileSize, placesFor, readRange } from './engine.ts'
import { agentRecordsById, foldRead } from './transcripts.ts'
import { options } from './configuration.ts'
import {
  compactsInTurn, costDoc, lastFinishedMs, planNow, transcriptPath, turnsNow,
} from './edges.ts'
import { log } from './log.ts'
import {
  bandColsOf, bumpAnswered, bumpFiled, indexed, move, readStatus, refresh,
  remember, settingsOf, showHold, tagsShown,
} from './session.ts'

type $ = EngineInterface

/** A turn's prompt id as a log line names it: its first eight characters,
 * quoted, or "no prompt" for none. */
const promptShown = (prompt: string): string =>
  prompt ? quote(prompt.slice(0, 8)) : 'no prompt'

/** The store's key for a stamped receipt: its session and its turn. */
export const receiptKey = (session: string, turn: string) =>
  'receipt:' + sha256Hex(session + '\0' + turn).slice(0, 32)

const RECEIPT_OWED_PREFIX = 'receipt-owed:'
const RECEIPT_OWED_INDEX = 'receipt-owed'

/** Where the session's owed agents are kept: the ones a receipt left out
 * while they were still at work, stamped on the first receipt after they
 * end (stampedSplit). */
const receiptOwedKey = (session: string) =>
  RECEIPT_OWED_PREFIX + sha256Hex(session).slice(0, 32)

/** Moves any `receipt-owed:` keys sitting in the `receipts` index into
 * their own `receipt-owed` index, preserving order and avoiding
 * duplicates.  Writes `receipt-owed` before trimming `receipts` so an
 * interrupted migration loses no key. */
export async function migrateReceiptOwed($: $): Promise<void> {
  const receipts = ((await $.store.get('receipts')) as string[] | undefined) ?? []
  const moved = receipts.filter((k) => k.startsWith(RECEIPT_OWED_PREFIX))
  if (!moved.length) return
  const existing = ((await $.store.get(RECEIPT_OWED_INDEX)) as
    string[] | undefined) ?? []
  const nextOwed = [...new Set([...existing, ...moved])]
  await $.store.set(RECEIPT_OWED_INDEX, nextOwed)
  await $.store.set('receipts',
    receipts.filter((k) => !k.startsWith(RECEIPT_OWED_PREFIX)))
}

/** Where the session's typed /compacts are kept (OwedCompacts) from when
 * each is filed (fileCompacts) until a receipt takes it (stamp).  Kept
 * out of the receipts' index, so no filing pushes a receipt out of it,
 * and dropped when none is owed; pruneSessions drops one left
 * COMPACTS_KEEP_S. */
export const receiptCompactsKey = (session: string) =>
  COMPACTS_PREFIX + sha256Hex(session).slice(0, 32)

// The keys logged as holding an entry that is not a whole /compact, so
// each is logged once.
const compactsMalformed = new Set<string>()

/** Changes the /compacts owed under `key` (receiptCompactsKey) to what
 * `change` makes of them, in turn with every other change
 * (compactsInTurn); `change` gives null to leave them as they are.  An
 * entry that is not a whole /compact is logged once and dropped, so it
 * never reaches a receipt.  None owed drops the key. */
async function changeCompacts($: $, key: string,
  change: (owed: OwedCompact[]) =>
    Promise<OwedCompact[] | null> | OwedCompact[] | null): Promise<void> {
  return compactsInTurn(async () => {
    const got = await $.store.get(key)
    const { owed, dropped } = compactsHeld(got)
    if (dropped && !compactsMalformed.has(key)) {
      compactsMalformed.add(key)
      await log($, 'compact receipt: ' + quote(dropped) +
        (dropped === 1 ? ' owed entry is' : ' owed entries are') +
        ' not a whole /compact, dropped')
    }
    const next = (await change(owed)) ?? (dropped ? owed : null)
    if (next === null) return
    if (next.length) {
      await $.store.set(key, { owed: next,
        saved_at: (await $.clock.now()) / 1000 } satisfies OwedCompacts)
    } else if (got !== undefined) {
      await $.store.delete(key)
    }
  })
}

// The receipts being stamped, so two turn.completes over one turn stamp it
// once even before the first has filed its key.
const stamping = new Set<string>()

/** The store's key for the receipt a closing line draws: the turn's
 * duration, which the line is drawn with and turn.complete carries. */
export const receiptAt = (durationMs: number) => 'receipt-at:' + durationMs

/** The store's key for the receipt drawn under a turn's answer, for a
 * turn the engine closes with no line (underAnswer): the answer's text. */
export const answerKey = (text: string) =>
  'receipt-answer:' + sha256Hex(answerText(text)).slice(0, 32)

/** A receipt as filed under receiptAt: its lines, each with its scope,
 * and `under: "answer"` where its turn's answer draws it instead
 * (underAnswer).  One filed as bare lines draws the same. */
export type FiledReceipt = { rows: { scope: string; spans: Span[] }[];
  under?: 'answer' }

// How much of the transcript's end underAnswer reads for the turn's
// closing line, the previous turn's and the records between.
const CLOSING_TAIL = 4 * 1024 * 1024

/** Files `receipt` under the turn's answer as well, when the engine draws
 * no closing line for the turn that took `durationMs` (closingLine): a
 * turn a task notification or an agent's hand-back opened while an agent
 * still runs.  The transcript at `path` is read every
 * CONFIG.receiptPollMs until its turn_duration has landed, up to
 * `deadline`.  The receipt under receiptAt is marked, so a closing line
 * that is drawn after all (the ctrl+o transcript) draws it once. */
async function underAnswer($: $, path: string, durationMs: number,
  receipt: FiledReceipt, deadline: number): Promise<void> {
  for (;;) {
    const size = await fileSize($, path)
    if (size === null) return
    const from = Math.max(0, size - CLOSING_TAIL)
    let data = await readRange($, path, from, size, size)
    if (from > 0) data = data.subarray(data.indexOf(10) + 1)
    const end = closingLine(_recordsOf(data), durationMs)
    if (end) {
      if (!end.hidden || !end.answer) return
      // Written under the answer before the closing line's is marked, so
      // a write that fails leaves it drawn somewhere; and indexed last, so
      // the closing line's never pushes it out of the index under a small
      // starts-kept.
      await $.store.set(answerKey(end.answer), receipt)
      await remember($, 'receipts', receiptAt(durationMs),
        { ...receipt, under: 'answer' } satisfies FiledReceipt)
      await indexed($, 'receipts', answerKey(end.answer))
      await bumpAnswered($)
      await log($, 'receipt under the answer: no closing line for ' +
        durationMs + 'ms')
      return
    }
    if ((await $.clock.now()) >= deadline) return
    await $.clock.sleep(CONFIG.receiptPollMs)
  }
}

/** Stamps the receipt of the turn that opened with `prompt` (its id, ""
 * for any) into the transcript.  Claude Code writes a turn's assistant
 * records only after its Stop hooks have run, after turn.complete, so the
 * transcript is read every CONFIG.receiptPollMs until the newest prompt's
 * turn is billed and two reads agree on what it billed, for up to
 * CONFIG.receiptWaitMs.  Then the cost document, the receipt's two lines,
 * filed for the closing line to draw.  Each turn is stamped once (receiptKey); one
 * whose records never land is logged, and nothing stamped.  One that billed
 * nothing, as `end` (how turn.complete says it ended) or the transcript
 * tells (billedNothing), is logged in a line as soon as that is known, and
 * nothing stamped.  True where this call filed the receipt. */
export async function stamp($: $, durationMs: number, prompt: string,
  end: TurnEnd | null = null): Promise<boolean> {
  const where = await placesFor($)
  const deadline = (await $.clock.now()) + CONFIG.receiptWaitMs
  let got: { path: string; turns: Turn[] } | null = null
  let last = ''
  let settledKey = ''
  for (;;) {
    got = await turnsNow($, where)
    const turns = got?.turns ?? []
    const late = (await $.clock.now()) >= deadline
    const next = stampStep(turns, prompt, end, last, late)
    if (next.kind === 'stamp') {
      settledKey = next.key
      break
    }
    if (next.kind === 'skip') {
      if (next.why === 'late') {
        const t = turns.at(-1)
        await log($, 'no receipt: the turn was not billed within ' +
          CONFIG.receiptWaitMs / 1000 + 's: ' + JSON.stringify(got ? [
            prompt.slice(0, 8), t ? [t.prompt_id.slice(0, 8), t.turn_index,
              t.calls, t.agent ?? null, t.compact ?? null] : null]
            : 'no transcript'))
      } else {
        await log($, 'no receipt: the turn billed nothing (' + next.why +
          '): ' + promptShown(prompt))
      }
      return false
    }
    last = next.key
    await $.clock.sleep(CONFIG.receiptPollMs)
  }
  const session = await $.session.id()
  const key = receiptKey(session, settledKey)
  // Taken before the store is read, so a second stamp of the turn that
  // reads it in the meantime stops here.
  if (stamping.has(key)) return false
  stamping.add(key)
  try {
    if (await $.store.get(key) !== undefined) return false
    // With no options, nothing to lay the receipt out under: the defaults
    // file is wrong, and the footer says so.
    const o = options()
    if (o === null) {
      await log($, 'no receipt: no options')
      return false
    }
    const doc = await readStatus($)
    const published = doc ? Number(doc.context_window) || 0 : 0
    const fig = withEngineDuration(await costDoc($, where, got!.path,
      got!.turns, published), durationMs)
    // 🤖 as the band drew it once the turn ended, from the band's last
    // status document.
    const st = await settingsOf($, o)
    const main = doc ? bandRows(st, doc as Dict,
      { rate: null, phase: 'done' }).main : null
    // Laid out as the band is, at its width and edge, and hint-inset
    // columns in, where every row of the band starts, above the prompt
    // and under the footer line, so the rows stack on the band's.  The
    // rows whose rows.<row>.transcript is true, and the tag line under
    // rows.tag.transcript.
    const stamped = ROW_NAMES.filter((r) => o.rows[r].transcript)
    // The turn's subagents under 🧵, as the band's tree drew them, from
    // the same document, where rows.subagents.transcript stamps them.
    const owedKey = receiptOwedKey(session)
    const owed = ((await $.store.get(owedKey)) as string[] | undefined) ?? []
    const agents = o.rows.subagents.transcript
      ? stampedOf(doc as Dict | null, owed) : null
    // The typed /compacts run before the turn's prompt (compactsTaken),
    // a row each after the turn's own rows, in the order they were filed,
    // laid out as those are, where rows.compact.transcript stamps them.
    // The receipt is filed in turn with every change to them
    // (changeCompacts), so none filed meanwhile is lost, and it takes
    // them, drawn or not; one run after the prompt stays owed to a later
    // receipt.
    const compactsKey = receiptCompactsKey(session)
    let rows: FiledReceipt['rows'] = []
    let filedReceipt = false
    // Why the receipt's key missed the index, where it did.
    const unindexed: unknown[] = []
    const drawnCompacts: string[] = []
    try {
      await changeCompacts($, compactsKey, async (owedCompacts) => {
        const [taken, left] = compactsTaken(owedCompacts,
          receiptTurnTs(got!.turns))
        const lines = (o.rows.compact.transcript ? taken : []).map((c) => {
          const drawn = rowLines(st, compactRow(st, c.compaction),
            bandColsOf() || 80, o.hide, o.hintInset)
          if (drawn.length) drawnCompacts.push(c.boundary)
          return drawn.map((spans) => ({ scope: 'turn', spans }))
        })
        rows = receiptJoined(receiptScoped(st, fig, bandColsOf() || 80,
          o.hide, true, main, stamped, o.hintInset, tagsShown(o), agents),
        lines.flat())
        await remember($, 'receipts', key, true)
        // The agents still at work, owed a row on the first receipt after
        // they end; with no document, what was owed stays owed.
        if (agents) {
          await remember($, RECEIPT_OWED_INDEX, owedKey,
            stampedSplit(agents.agents).owe)
        }
        // Filed once its value is written, which the closing line draws,
        // so the /compacts it takes are let go from there on.  The last key
        // indexed, so no later one pushes it out of the index under a
        // small starts-kept; one the index misses is drawn all the same.
        await $.store.set(receiptAt(durationMs),
          { rows } satisfies FiledReceipt)
        filedReceipt = true
        try {
          await indexed($, 'receipts', receiptAt(durationMs))
        } catch (err) {
          unindexed.push(err)
          await bumpFiled($)
        }
        return taken.length ? left : null
      })
    } catch (err) {
      if (!filedReceipt) throw err
      // The receipt is filed with their rows, but the /compacts it took
      // are still owed, so the next receipt draws them again: the lesser
      // evil beside a row drawn nowhere.
      await log($, 'compact receipt: the receipt is filed, but the ' +
        '/compacts it took could not be let go: the next receipt draws ' +
        'them again', err)
    }
    for (const err of unindexed) {
      await log($, 'receipt filed, but not kept in the receipts index, so ' +
        'starts-kept never drops it: ' + promptShown(prompt), err)
    }
    for (const boundary of drawnCompacts) {
      await log($, 'compact receipt: the /compact at ' + quote(boundary) +
        ' stamped on the receipt of ' + promptShown(prompt))
    }
    // Not awaited: the band's hold on the turn's rows ends with the stamp.
    void underAnswer($, got!.path, durationMs, { rows },
      (await $.clock.now()) + CONFIG.receiptWaitMs)
      .catch((err) => log($, 'no receipt under the answer', err))
    return true
  } finally {
    stamping.delete(key)
  }
}

/** Stamps the session's last finished turn where no receipt is filed for
 * it, as its turn.complete would have: a load unloaded while its stamp
 * waits on the transcript, as by a /reload-plugins queued during the turn,
 * which runs as it ends, leaves the turn with none.  Finished is a
 * turn_duration record after the turn's prompt (lastFinishedMs), whose
 * durationMs the closing line is drawn with; a turn still running is left
 * to its own turn.complete.  The prompt is the newest the refresh reads,
 * as turn.complete takes it for a turn no document saw open, and how the
 * turn ended is not in the transcript.  The band holds the turn's rows
 * while it stamps, as turn.complete's hold does (holdWhile), where no turn
 * of this load runs or holds them already. */
export async function stampMissed($: $): Promise<void> {
  const path = await transcriptPath($, await placesFor($))
  const durationMs = path ? await lastFinishedMs($, path) : null
  if (durationMs === null) return
  if (await $.store.get(receiptAt(durationMs)) !== undefined) return
  const work = async () => {
    await refresh($)
    const tr = (await readStatus($))?.transcript as Dict | undefined
    const prompt = typeof tr?.prompt_id === 'string' ? tr.prompt_id : ''
    if (await stamp($, durationMs, prompt)) {
      await log($, 'receipt stamped on load: ' + promptShown(prompt))
    }
  }
  const hold = move({ kind: 'missed' }).find((f) => f.kind === 'stamp')
  if (hold === undefined) return work()
  holdWhile($, hold.hold, work)
  await showHold($)
}

/** Runs `work`, the stamp of the turn whose rows hold `hold` keeps, then
 * ends that hold once receiptHoldMs more has passed: the band keeps the
 * turn's 🎤 and 🎮 until its receipt is stamped, and a second more, so the
 * two lines are never missing from both.  A stamp that fails is logged and
 * the hold still ends.  Not awaited: the stamp waits on Claude Code's own
 * write, for longer than a handler's budget. */
export function holdWhile($: $, hold: number, work: () => Promise<void>): void {
  void (async () => {
    await work().catch((err) => log($, 'no receipt', err)).catch(() => {})
    await $.clock.sleep(CONFIG.receiptHoldMs)
    move({ kind: 'holdEnded', hold })
    await showHold($)
  })().catch((err) => log($, 'hold not ended', err))
}

/** The store's key for a subagent's receipts: its session and its id. */
export const agentRunsKey = (session: string, agent: string) =>
  'agent-runs:' + sha256Hex(session + '\0' + agent).slice(0, 32)

/** A subagent's receipts as filed under agentRunsKey: one for each run it
 * finished, in the order they finished, so a run's count of finishes is
 * its place in the list.  Each has the turn it ran as (turn.complete's
 * `turnId`), when it ended in epoch ms and how long it took, which match
 * it to its notification (notifiedRun), and its drawn lines: none until
 * its records are read, and none ever for a run that billed nothing or
 * whose records never came, so its notification draws nothing rather
 * than another run's receipt. */
type AgentRunFiled = { turn: string; endMs: number; durationMs: number;
  rows: { scope: string; spans: Span[] }[] }
type AgentRuns = { runs: AgentRunFiled[] }

/** The runs filed for agentRunsKey `key`, none where none is. */
export async function agentRunsOf($: $, key: string): Promise<AgentRunFiled[]> {
  return ((await $.store.get(key)) as AgentRuns | undefined)?.runs ?? []
}

// Every change to the filed runs, one after another: each reads what is
// filed and writes it back changed, so two runs ending together each keep
// the other's, and the index remember keeps loses neither key.  A change
// that fails fails its caller alone; the next goes on.
let runsFiling: Promise<unknown> = Promise.resolve()

/** Changes the runs filed under `key` to what `change` makes of them, in
 * turn with every other change (runsFiling); `change` gives null to leave
 * them as they are.  Whether it changed them.  Each change bumps
 * agentRunsFiled, which the notifications alone draw from. */
async function changeRuns($: $, key: string,
  change: (runs: AgentRunFiled[]) => AgentRunFiled[] | null):
  Promise<boolean> {
  const done = runsFiling.then(async () => {
    const runs = change(await agentRunsOf($, key))
    if (runs === null) return false
    const kept: AgentRuns = { runs }
    await remember($, 'agent-runs', key, kept, 'agentRuns')
    return true
  })
  runsFiling = done.catch(() => {})
  return done
}

/** Files the receipt of the run of subagent `agent` that ended as turn
 * `turn` at `endMs`, after `durationMs`, under agentRunsKey, for its task
 * notification to draw (agentRunRow, notifiedRun).  The run is filed at
 * once with no lines, once by its turn, a run that billed nothing too;
 * its lines are filed when its records are read.  Its records are the
 * agent file's stamped while it ran, to the millisecond (agentRunWindow:
 * CONFIG.agentRunLeadMs before its start, but not before the run filed
 * before it ended, to CONFIG.agentRunLagMs past its end), so a run
 * continued with SendMessage bills its own, whatever came of the run
 * before.  The file is read every CONFIG.receiptPollMs until their input
 * adds up to `usage`'s (agentRunBilled), for up to CONFIG.receiptWaitMs,
 * then filed as they stand; given up after CONFIG.agentFileReads reads
 * that find no file.
 * Laid out as the turn's receipt is, at the band's width, hint-inset
 * columns in, dim.  A run that billed nothing, as `usage` (absent where
 * turn.complete counted no request) or the file tells, is logged.
 * Nothing is filed while rows.agent-run.transcript is false. */
export async function fileAgentRun($: $, agent: string, turn: string,
  endMs: number, durationMs: number, usage: AgentRunInput | undefined):
  Promise<void> {
  const o = options()
  if (o === null || !o.rows['agent-run'].transcript) return
  const shown = quote(agent)
  const key = agentRunsKey(await $.session.id(), agent)
  let after: number | null = null
  const opened = await changeRuns($, key, (runs) => {
    if (runs.some((r) => r.turn === turn)) return null
    after = runs.at(-1)?.endMs ?? null
    return [...runs, { turn, endMs, durationMs, rows: [] }]
  })
  if (!opened) return
  if (usage === undefined) {
    await log($, 'no agent receipt: the run billed nothing: ' + shown)
    return
  }
  const window = agentRunWindow(endMs, durationMs, CONFIG.agentRunLeadMs,
    CONFIG.agentRunLagMs, after)
  const where = await placesFor($)
  const deadline = (await $.clock.now()) + CONFIG.receiptWaitMs
  for (let reads = 1; ; reads++) {
    const path = await transcriptPath($, where)
    const got = path ? await agentRecordsById($, path, agent) : null
    const records = got ? agentRunRecords(got.records, window) : []
    const all = agentRunBilled(records, usage)
    const late = (await $.clock.now()) >= deadline
    if (path && got && records.length && (all || late)) {
      const now = (await $.clock.now()) / 1000
      const { prepared, snap, calib } = await planNow($, where, path, now)
      const st = await settingsOf($, o)
      const row = agentRunRow(st,
        { id: agent, meta: got.meta, records, durationMs },
        prepared.limits, calib, snap)
      const rows = agentRunLines(st, row, bandColsOf() || 80, o.hide,
        o.hintInset).map((spans) => ({ scope: 'agent', spans }))
      let at = -1
      const wrote = await changeRuns($, key, (runs) => {
        at = runs.findIndex((r) => r.turn === turn)
        return at < 0 ? null
          : runs.map((r, i) => i === at ? { ...r, rows } : r)
      })
      await log($, wrote
        ? 'agent receipt: ' + shown + ' run ' + quote(at + 1) + ' filed' +
          (all ? '' : ', short of its usage, after ' +
            CONFIG.receiptWaitMs / 1000 + 's')
        : 'no agent receipt: the run is no longer kept: ' + shown)
      return
    }
    if (got === null && reads >= CONFIG.agentFileReads) {
      await log($, 'no agent receipt: no agent file after ' +
        quote(reads) + ' reads: ' + shown)
      return
    }
    if (late) {
      await log($, 'no agent receipt: the run was not billed within ' +
        CONFIG.receiptWaitMs / 1000 + 's: ' + shown)
      return
    }
    await $.clock.sleep(CONFIG.receiptPollMs)
  }
}

// What the fold names a typed /compact's compaction turn.
const MANUAL_COMPACT = '/compact (manual)'

// How much of the transcript's end fileCompacts reads for a boundary and
// the /compact record after it.
const COMPACT_TAIL = 4 * 1024 * 1024

// The /compacts this load has filed or given up on, each by its session
// and its boundary's timestamp, so each is looked for in the transcript
// once.
const compactsDone = new Set<string>()
// The /compacts logged as waiting for their record, so each is logged
// once.
const compactsWaiting = new Set<string>()
// The session whose transcript fileCompacts has read whole once this load:
// the /compacts in it then were run before the plugin heard them.
let compactsHeardIn: string | null = null
// The /compacts whose filing could not be written, each with when, in
// epoch seconds, it first failed: tried again each refresh until
// CONFIG.receiptWaitMs past that, then given up.
const compactsFailing = new Map<string, number>()

/** Files each typed /compact the plugin heard for the next receipt
 * stamped (stamp) to draw a row of: one the fold shows as a
 * `/compact (manual)` turn that was not there at this load's first whole
 * read of the session's transcript, and whose boundary landed while
 * rows.compact.transcript was true.  Claude Code draws the /compact's own
 * row once, as it is typed, before its boundary lands, and draws its
 * `⎿ Compacted` line through no component a plugin can draw under, so
 * the row waits for the next receipt stamped in the session, whichever
 * load stamps it: a /compact after the session's last turn is drawn on
 * the first receipt after a restart, a `--resume` or a `--continue` of
 * it, and nowhere if none comes.  Every other /compact, one already in the
 * transcript at that read or one that landed with the option off, is
 * marked done and never filed, so turning the option on files none of
 * them.  A refresh whose transcript is not the session id's it read first,
 * as across a /resume, files nothing.  Each is filed under
 * receiptCompactsKey (changeCompacts), after the ones filed before it, by
 * its boundary's timestamp, with its compaction: its label, the fold's
 * turn's, the boundary's own `compactMetadata` and its summary's
 * estimate, from the boundary and the /compact's own record, which Claude
 * Code writes just after it (compactCommand).
 * A write that fails is logged once and tried again each refresh, for up
 * to CONFIG.receiptWaitMs from its first failure, then logged, marked done
 * and given up.
 * A boundary whose record is not written yet is logged once and left for
 * the next refresh, for up to CONFIG.receiptWaitMs from its stamp; one
 * with no record after it, or past the transcript's last COMPACT_TAIL
 * bytes, is logged, marked done and given up. */
export async function fileCompacts($: $): Promise<void> {
  const o = options()
  if (o === null) return
  const session = await $.session.id()
  const path = await transcriptPath($, await placesFor($))
  if (!path.endsWith('/' + session + '.jsonl')) return
  const read = await foldRead($, path)
  if (!read) return
  const fold = read.fold
  const heard = compactsHeardIn === session
  if (!heard && !read.whole) return
  compactsHeardIn = session
  const open: { key: string; t: TurnBuild }[] = []
  for (const t of fold.tu.turns) {
    if (!t.compact || t.text !== MANUAL_COMPACT) continue
    const key = session + '\0' + t.ts
    if (compactsDone.has(key)) continue
    if (!heard || !o.rows.compact.transcript) {
      compactsDone.add(key)
      continue
    }
    open.push({ key, t })
  }
  if (!open.length) return
  const size = await fileSize($, path)
  if (size === null) return
  const from = Math.max(0, size - COMPACT_TAIL)
  let data = await readRange($, path, from, size, size)
  if (from > 0) data = data.subarray(data.indexOf(10) + 1)
  const records = _recordsOf(data)
  const now = (await $.clock.now()) / 1000
  const owedKey = receiptCompactsKey(session)
  for (const { key, t } of open) {
    const found = compactCommand(records, t.ts)
    const shown = quote(t.ts)
    if (found === 'waiting' && t.t0 !== null &&
      now - t.t0 < CONFIG.receiptWaitMs / 1000) {
      if (!compactsWaiting.has(key)) {
        compactsWaiting.add(key)
        await log($, 'compact receipt: the /compact at ' + shown +
          ' waits for its record')
      }
      continue
    }
    if (typeof found === 'string') {
      compactsDone.add(key)
      const why = {
        absent: 'its boundary is past the transcript\'s last ' +
          COMPACT_TAIL / 1024 / 1024 + ' MiB',
        none: 'no /compact record after its boundary',
        waiting: 'its record was not written within ' +
          CONFIG.receiptWaitMs / 1000 + 's',
      }[found]
      await log($, 'no /compact receipt: ' + why + ': ' + shown)
      continue
    }
    const compaction: Compaction = { label: t.text,
      preTokens: found.preTokens, outTokens: found.outTokens,
      secs: found.durationMs === null ? null : found.durationMs / 1000 }
    // Marked done before it is written, so a refresh running beside this
    // one, one inTime let run on, passes it by; given back on a failure.
    if (compactsDone.has(key)) continue
    compactsDone.add(key)
    let filedCompact = false
    try {
      await changeCompacts($, owedKey, (owed) => {
        if (owed.some((c) => c.boundary === t.ts)) return null
        filedCompact = true
        return [...owed, { boundary: t.ts, compaction }]
      })
    } catch (err) {
      compactsDone.delete(key)
      const first = compactsFailing.get(key)
      if (first === undefined) {
        compactsFailing.set(key, now)
        await log($, 'compact receipt: the /compact at ' + shown +
          ' not written, tried again each refresh for up to ' +
          CONFIG.receiptWaitMs / 1000 + 's', err)
      } else if (now - first >= CONFIG.receiptWaitMs / 1000) {
        compactsFailing.delete(key)
        compactsDone.add(key)
        await log($, 'no /compact receipt: it could not be written within ' +
          CONFIG.receiptWaitMs / 1000 + 's: ' + shown, err)
      }
      continue
    }
    compactsFailing.delete(key)
    if (!filedCompact) continue
    await log($, 'compact receipt: the /compact at ' + shown + ' filed ' +
      'for the next receipt, its record ' + quote(found.uuid))
  }
}

// The notifications logged as matched to a run, so each is logged once.
const runsMatched = new Set<string>()

/** Logs a subagent task notification's match against filed runs once. */
export function noteAgentRunMatch($: $, taskId: string, noted: string): void {
  const key = taskId + '\0' + noted
  if (runsMatched.has(key)) return
  runsMatched.add(key)
  void log($, 'agent receipt: ' + quote(taskId) + ' ' + noted).catch(() => {})
}
