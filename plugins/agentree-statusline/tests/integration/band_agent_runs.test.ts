// Integration tests: subagent run receipts under task notifications,
// SendMessage continuations, missing/late records, and rows.agent-run.
import { expect } from 'claude-code/testing'
import { test } from './budget.ts'
import { CALIB } from './fixtures.gen.ts'
import { CWD, SESSION, world } from './world.ts'
import type { World } from './world.ts'
import { agentRunsKey } from '../../hooks/receipts.ts'
import { CONFIG } from '../../hooks/config.ts'
import { _readAgentBytes, agentRecordsOf } from '../../src/claude_records.ts'
import { seedLimitsSnapshot } from '../../src/claude_calib.ts'
import { baseLimits } from '../../src/claude.ts'
import {
  agentRunLines, agentRunRecords, agentRunRow, agentRunWindow,
} from '../../src/receipt.ts'
import type { Span } from '../../src/spans.ts'
import {
  BAND_ST, COLS, HIDE, INSET, LOCAL, bytesOf, drawnRows, encoder, expected,
  logOf, preparedOf, settle, text,
} from './band_helpers.ts'
import {
  AGENT, RESUMED, agentEnd, agentSession, resumed, stampAgo,
} from './receipt_helpers.ts'
import * as spec from '../../src/spec.ts'

// ════════════════════════════════════════════════════════════════════════════
// A subagent's run, and its receipt under its task notification.
// ════════════════════════════════════════════════════════════════════════════

const AGENT_FILE = RESUMED.slice(0, -'.jsonl'.length) +
  '/subagents/agent-' + AGENT + '.jsonl'
const AGENT_META = { agentType: 'Explore', description: 'Read the docs' }
const RUN_MS = 42_000
const RUN2_MS = 9_000

/** The agent's file grown by `recs`, one line each, as Claude Code appends
 * them, its sidecar beside it. */
function agentWrites(w: World, ...recs: object[]) {
  const add = encoder.encode(recs.map((r) => JSON.stringify(r) + '\n')
    .join(''))
  const before = w.files.get(AGENT_FILE) ?? new Uint8Array()
  w.files.set(AGENT_FILE, new Uint8Array([...before, ...add]))
  w.files.set(AGENT_FILE.slice(0, -'.jsonl'.length) + '.meta.json',
    encoder.encode(JSON.stringify(AGENT_META)))
}

/** The prompt a run of the agent was given, or a message SendMessage sent
 * it, stamped `ago` ms back. */
function agentPrompt(w: World, prompt: string, ago: number) {
  return { isSidechain: true, agentId: AGENT, message: { content: prompt },
    promptId: 'p-resume', timestamp: stampAgo(w, ago), type: 'user' }
}

/** What one request of the agent's bills on its input side. */
const AGENT_INPUT = { input_tokens: 12, cache_creation_input_tokens: 1500,
  cache_read_input_tokens: 30000 }

/** The agent's answer to request `id`, `out` tokens long, stamped `ago` ms
 * back: one request, AGENT_INPUT's. */
function agentAnswer(w: World, id: string, out: number, ago: number) {
  return { isSidechain: true, agentId: AGENT, requestId: id,
    timestamp: stampAgo(w, ago), type: 'assistant',
    message: { id, model: 'claude-opus-5', stop_reason: 'end_turn',
      content: [{ text: 'Done.', type: 'text' }],
      usage: { ...AGENT_INPUT, output_tokens: out } } }
}

/** A run of the agent that took `durationMs` and ends at the clock: its
 * prompt, and its answer to request `id`, `out` tokens long. */
function agentRun(w: World, durationMs: number, prompt: string, id: string,
  out: number) {
  return [agentPrompt(w, prompt, durationMs - 500),
    agentAnswer(w, id, out, 500)]
}

/** The agent's run ending as `turn`, after `durationMs`, as turn.complete
 * hears it, `requests` requests billed (AGENT_INPUT's each), none
 * counted for 0.  When it ended. */
async function agentEnds($: any, w: World, turn: string, durationMs: number,
  requests = 1, agent = AGENT): Promise<number> {
  const end = w.clock.now()
  await $.turn.complete(agentEnd(turn, durationMs, requests, agent))
  await settle()
  return end
}

type RunFiled = { turn: string; endMs: number; durationMs: number;
  rows: unknown[] }

/** The agent's runs the plugin has filed, with lines or not yet. */
function runsFiled(w: World, agent = AGENT): RunFiled[] {
  return (w.store.get(agentRunsKey(SESSION, agent)) as
    { runs: RunFiled[] } | undefined)?.runs ?? []
}

/** The records of the agent's file stamped within the window of its run
 * that ended at `end` after `durationMs`, the run before having ended at
 * `after`, as its file stands. */
function runRecords(w: World, end: number, durationMs: number,
  after: number | null) {
  return agentRunRecords(agentRecordsOf([[AGENT_FILE,
    _readAgentBytes(bytesOf(w, AGENT_FILE))]]), agentRunWindow(end,
    durationMs, CONFIG.agentRunLeadMs, CONFIG.agentRunLagMs, after))
}

/** The agent's runs filed with their lines. */
const runsDrawn = (w: World) => runsFiled(w).filter((r) => r.rows.length)

/** Moves the clock on in the plugin's polling steps until it has filed `n`
 * runs of the agent with their lines, or `ms` have passed. */
async function untilRuns(w: World, n: number, ms: number) {
  for (let t = 0; t < ms && runsDrawn(w).length < n; t += 500) {
    await w.clock.advance(500)
  }
}

/** The request ids runRecords gives. */
function runIds(w: World, end: number, durationMs: number,
  after: number | null = null): unknown[] {
  return runRecords(w, end, durationMs, after).map((r) => r.request_id)
}

/** The rows a task notification of the agent draws under Claude Code's
 * row, the notification saying the task took `durationMs`, where it
 * says. */
async function notified($: any, durationMs?: number, id = AGENT,
  type?: string) {
  return drawnRows(await $.ui.mount({ plugin: 'agentree-statusline',
    surface: 'terminal', component: 'UserMessage',
    props: { text: 'Agent "Read the docs" completed', isExpanded: false,
      origin: { kind: 'task-notification' },
      task: { id, status: 'completed',
        ...(durationMs === undefined ? {} : { durationMs }),
        ...(type === undefined ? {} : { type }) } },
    viewport: { columns: COLS, rows: 40 } }))
}

/** The receipt of the agent's run that ended at `end` after `durationMs`,
 * the run before having ended at `after`, as the notification should draw
 * it, worked out from the file's bytes as they stand: agentRunLines over
 * the records stamped while it ran (runRecords), priced under the
 * tracker's reading and the planted calibration, at the band's width with
 * its inset. */
async function agentRunWant(w: World, end: number, durationMs: number,
  after: number | null = null): Promise<Span[][]> {
  const records = runRecords(w, end, durationMs, after)
  const prepared = await preparedOf(w.clock.now() / 1000)
  const snap = seedLimitsSnapshot(baseLimits(prepared), prepared.reading)
  return agentRunLines(BAND_ST, agentRunRow(BAND_ST, { id: AGENT,
    meta: AGENT_META, records, durationMs }, prepared.limits, CALIB, snap),
  COLS, HIDE, INSET)
}

test('a subagent\'s run gets its own receipt under its task notification, ' +
  'from its own records, filed once', async ($, on) => {
  const w = world(on)
  await agentSession($, w)
  agentWrites(w, ...agentRun(w, RUN_MS, 'Read the docs', 'q1', 400))
  // Nothing under the notification before the run is filed.
  expect(await notified($, RUN_MS)).toEqual([])
  const end = await agentEnds($, w, 't-a1', RUN_MS)
  await untilRuns(w, 1, 5_000)
  expect(runsFiled(w).map((r) => [r.turn, r.endMs, r.durationMs]))
    .toEqual([['t-a1', end, RUN_MS]])
  const want = await agentRunWant(w, end, RUN_MS)
  // One dim row, hint-inset columns in: the kind, 🏁 and the agent's name,
  // then its cells on the band's columns.
  expect(want.length).toBe(1)
  const row = text(want[0])
  expect(row.startsWith(' '.repeat(INSET) + spec.E_KIND_EXPLORE + ' ' +
    spec.E_PHASE_DONE)).toBe(true)
  expect(row).toContain('Read the docs')
  expect(row).toContain(spec.E_IDLE)
  expect(want[0].every((s) => s.dim)).toBe(true)
  // Drawn under the notification, which says how long the task ran, a
  // little longer than the run's turn; with none said, under none, since
  // nothing says the run is its.
  expect(await notified($, RUN_MS + 310)).toEqual(expected(want))
  expect(await notified($)).toEqual([])
  // Said to be a subagent's, as `local_agent`: the same.
  expect(await notified($, RUN_MS + 310, AGENT, 'local_agent'))
    .toEqual(expected(want))
  // Another task's notification, a shell's, draws none and logs nothing;
  // one of another kind draws none under the same id.
  expect(await notified($, RUN_MS, 'b2')).toEqual([])
  expect(logOf(w)).not.toContain('"b2"')
  expect(await notified($, RUN_MS + 310, AGENT, 'remote_agent')).toEqual([])
  // turn.complete again over the same run: filed once.
  await agentEnds($, w, 't-a1', RUN_MS)
  await w.clock.advance(5_000)
  expect(runsFiled(w).length).toBe(1)
  expect(logOf(w)).toContain('agent receipt: "a1" run 1 filed')
  // The match is logged once, with both durations.
  expect(logOf(w).split('agent receipt: "a1" notification of 42310ms is ' +
    'run 1 of 42000ms').length).toBe(2)
  expect(logOf(w)).not.toContain('no agent receipt')
  expect(w.logged).toEqual([])
})

test('a subagent continued with SendMessage gets a receipt for each run, ' +
  'each billing its own records under its own notification',
async ($, on) => {
  const w = world(on)
  await agentSession($, w)
  agentWrites(w, ...agentRun(w, RUN_MS, 'Read the docs', 'q1', 400))
  const end1 = await agentEnds($, w, 't-a1', RUN_MS)
  await untilRuns(w, 1, 5_000)
  const first = await agentRunWant(w, end1, RUN_MS)
  // SendMessage wakes it a minute on: the message and its answer go on in
  // its file.
  await w.clock.advance(60_000)
  agentWrites(w, ...agentRun(w, RUN2_MS, 'And the changelog', 'q2', 2_000))
  const end2 = await agentEnds($, w, 't-a1b', RUN2_MS)
  await untilRuns(w, 2, 5_000)
  expect(runsFiled(w).map((r) => r.durationMs)).toEqual([RUN_MS, RUN2_MS])
  expect(runIds(w, end1, RUN_MS)).toEqual(['q1'])
  expect(runIds(w, end2, RUN2_MS, end1)).toEqual(['q2'])
  const second = await agentRunWant(w, end2, RUN2_MS, end1)
  expect(text(second[0])).not.toBe(text(first[0]))
  // Each notification draws its own run: SendMessage began the task its
  // time counts from.
  expect(await notified($, RUN_MS + 310)).toEqual(expected(first))
  expect(await notified($, RUN2_MS + 120)).toEqual(expected(second))
  // One that says none could be either: it draws none.
  expect(await notified($)).toEqual([])
  expect(logOf(w)).toContain('agent receipt: "a1" run 2 filed')
})

test('a notification of a run not yet filed, or that billed nothing, ' +
  'draws nothing, never the run before\'s receipt', async ($, on) => {
  const w = world(on)
  await agentSession($, w)
  agentWrites(w, ...agentRun(w, RUN_MS, 'Read the docs', 'q1', 400))
  const end1 = await agentEnds($, w, 't-a1', RUN_MS)
  await untilRuns(w, 1, 5_000)
  const first = await agentRunWant(w, end1, RUN_MS)
  // Run 2 has ended; its message is in the file, its answer not yet.
  await w.clock.advance(60_000)
  agentWrites(w, agentPrompt(w, 'And the changelog', RUN2_MS - 500))
  const end2 = await agentEnds($, w, 't-a1b', RUN2_MS)
  expect(runsFiled(w).map((r) => [r.turn, r.rows.length > 0]))
    .toEqual([['t-a1', true], ['t-a1b', false]])
  expect(await notified($, RUN2_MS + 120)).toEqual([])
  // Its answer lands, stamped as it was made: now it draws its own.
  agentWrites(w, agentAnswer(w, 'q2', 2_000, 400))
  await untilRuns(w, 2, 5_000)
  expect(await notified($, RUN2_MS + 120))
    .toEqual(expected(await agentRunWant(w, end2, RUN2_MS, end1)))
  // Run 3 billed nothing: filed with no lines, and its notification draws
  // none.
  await w.clock.advance(60_000)
  await agentEnds($, w, 't-a1c', 5_000, 0)
  expect(runsFiled(w).map((r) => [r.turn, r.rows.length > 0]))
    .toEqual([['t-a1', true], ['t-a1b', true], ['t-a1c', false]])
  expect(await notified($, 5_120)).toEqual([])
  expect(logOf(w)).toContain('no agent receipt: the run billed nothing: ' +
    '"a1"')
  expect(await notified($, RUN_MS + 310)).toEqual(expected(first))
})

test('a run whose records land too late for its receipt bills none of ' +
  'them to the run after it', async ($, on) => {
  const w = world(on)
  await agentSession($, w)
  agentWrites(w, agentPrompt(w, 'Read the docs', RUN_MS - 500))
  const end1 = await agentEnds($, w, 't-a1', RUN_MS)
  await untilRuns(w, 1, 31_000)
  expect(logOf(w)).toContain('no agent receipt: the run was not billed ' +
    'within 30s: "a1"')
  // Its answer lands after all, stamped as it was made.
  agentWrites(w, agentAnswer(w, 'q1', 400, w.clock.now() - end1 + 500))
  await w.clock.advance(60_000)
  agentWrites(w, ...agentRun(w, RUN2_MS, 'And the changelog', 'q2', 2_000))
  const end2 = await agentEnds($, w, 't-a1b', RUN2_MS)
  await untilRuns(w, 1, 5_000)
  expect(runIds(w, end1, RUN_MS)).toEqual(['q1'])
  expect(runIds(w, end2, RUN2_MS, end1)).toEqual(['q2'])
  expect(runsFiled(w).map((r) => [r.turn, r.rows.length > 0]))
    .toEqual([['t-a1', false], ['t-a1b', true]])
  expect(await notified($, RUN2_MS + 120))
    .toEqual(expected(await agentRunWant(w, end2, RUN2_MS, end1)))
  expect(await notified($, RUN_MS + 310)).toEqual([])
})

test('a notification of a run never filed draws nothing, not the receipt ' +
  'of a run filed after it', async ($, on) => {
  const w = world(on)
  await agentSession($, w)
  // Run 1 ran before the plugin heard any turn.complete of it.
  agentWrites(w, ...agentRun(w, RUN_MS, 'Read the docs', 'q1', 400))
  await w.clock.advance(60_000)
  agentWrites(w, ...agentRun(w, RUN2_MS, 'And the changelog', 'q2', 2_000))
  const end2 = await agentEnds($, w, 't-a1b', RUN2_MS)
  await untilRuns(w, 1, 5_000)
  expect(runIds(w, end2, RUN2_MS)).toEqual(['q2'])
  expect(await notified($, RUN2_MS + 63))
    .toEqual(expected(await agentRunWant(w, end2, RUN2_MS)))
  expect(await notified($, RUN_MS + 63)).toEqual([])
  expect(logOf(w)).toContain('agent receipt: "a1" notification of 42063ms ' +
    'fits none of 1 runs filed')
})

test('a subagent woken by its own background work gets its receipt under ' +
  'the notification that counts from its spawn', async ($, on) => {
  const w = world(on)
  await agentSession($, w)
  agentWrites(w, ...agentRun(w, RUN_MS, 'Read the docs', 'q1', 400))
  const end1 = await agentEnds($, w, 't-a1', RUN_MS)
  await untilRuns(w, 1, 5_000)
  const spawn = end1 - RUN_MS
  // It ended its turn waiting on a background shell of its own, whose end
  // wakes it 50s on, with no SendMessage: its task goes on.
  await w.clock.advance(50_000)
  agentWrites(w, ...agentRun(w, RUN2_MS, 'Background task done', 'q2',
    2_000))
  const end2 = await agentEnds($, w, 't-a1b', RUN2_MS)
  await untilRuns(w, 2, 5_000)
  const first = await agentRunWant(w, end1, RUN_MS)
  const second = await agentRunWant(w, end2, RUN2_MS, end1)
  const told = end2 - spawn + 63
  expect(await notified($, told)).toEqual(expected(second))
  expect(await notified($, RUN_MS + 63)).toEqual(expected(first))
  // Nearest by duration would have drawn run 1 under run 2's notification.
  expect(Math.abs(told - RUN_MS)).toBeLessThan(Math.abs(told - RUN2_MS))
  expect(logOf(w)).toContain('agent receipt: "a1" notification of ' + told +
    'ms is run 2 of 9000ms')
})

test('a continuation written before a run is read bills nothing into it, ' +
  'and each run is filed once, though the next ends while it is filing',
async ($, on) => {
  const w = world(on)
  await agentSession($, w)
  agentWrites(w, agentPrompt(w, 'Read the docs', RUN_MS - 500))
  const end1 = await agentEnds($, w, 't-a1', RUN_MS)
  // turn.complete again over the run being filed: filed once.
  await agentEnds($, w, 't-a1', RUN_MS)
  expect(runsFiled(w).map((r) => r.turn)).toEqual(['t-a1'])
  // SendMessage wakes it 0.3s after it ended, its answer comes in the
  // same second, and the continuation ends before run 1's answer is in
  // the file, stamped as it was made.
  await w.clock.advance(1_200)
  agentWrites(w, agentPrompt(w, 'And the changelog', 900),
    agentAnswer(w, 'q2', 2_000, 300))
  const end2 = await agentEnds($, w, 't-a1b', 900)
  agentWrites(w, agentAnswer(w, 'q1', 400, 1_700))
  await untilRuns(w, 2, 5_000)
  expect(runsFiled(w).map((r) => [r.turn, r.rows.length > 0]))
    .toEqual([['t-a1', true], ['t-a1b', true]])
  expect(runIds(w, end1, RUN_MS)).toEqual(['q1'])
  expect(runIds(w, end2, 900, end1)).toEqual(['q2'])
  expect(await notified($, RUN_MS + 63))
    .toEqual(expected(await agentRunWant(w, end1, RUN_MS)))
  expect(await notified($, 963))
    .toEqual(expected(await agentRunWant(w, end2, 900, end1)))
  expect(logOf(w).split('agent receipt: "a1" run 1 filed').length).toBe(2)
  expect(logOf(w).split('agent receipt: "a1" run 2 filed').length).toBe(2)
})

test('a subagent with no file is given up after a few reads, its run ' +
  'filed with nothing to draw', async ($, on) => {
  const w = world(on)
  await agentSession($, w)
  await agentEnds($, w, 't-a1', RUN_MS)
  await w.clock.advance(1_500)
  expect(logOf(w)).toContain('no agent receipt: no agent file after 3 ' +
    'reads: "a1"')
  expect(runsFiled(w).map((r) => [r.turn, r.rows.length])).toEqual([
    ['t-a1', 0]])
  expect(await notified($, RUN_MS)).toEqual([])
})

test('two subagents ending together each keep their runs and their key ' +
  'in the index, and a filing that fails holds up none after it',
async ($, on) => {
  const w = world(on)
  await agentSession($, w)
  // Agent c3's runs are filed as no list: changing them throws.
  w.store.set(agentRunsKey(SESSION, 'c3'), { runs: 7 })
  agentWrites(w, ...agentRun(w, RUN_MS, 'Read the docs', 'q1', 400))
  await Promise.all([
    $.turn.complete(agentEnd('t-c3', RUN_MS, 1, 'c3')),
    $.turn.complete(agentEnd('t-b2', RUN_MS, 1, 'b2')),
    $.turn.complete(agentEnd('t-a1', RUN_MS)),
  ])
  await settle()
  await untilRuns(w, 1, 5_000)
  const index = w.store.get('agent-runs') as string[]
  expect(index).toContain(agentRunsKey(SESSION, AGENT))
  expect(index).toContain(agentRunsKey(SESSION, 'b2'))
  expect(runsFiled(w, 'b2').map((r) => r.turn)).toEqual(['t-b2'])
  expect(runsDrawn(w).map((r) => r.turn)).toEqual(['t-a1'])
  expect(logOf(w)).toContain('no agent receipt: ')
  expect(logOf(w)).toContain('agent receipt: "a1" run 1 filed')
})

test('a notification drawn before the options are read reads them, and ' +
  'draws its receipt', async ($, on) => {
  const w = world(on)
  resumed(w)
  agentWrites(w, ...agentRun(w, RUN_MS, 'Read the docs', 'q1', 400))
  const end = w.clock.now()
  const want = await agentRunWant(w, end, RUN_MS)
  // Filed by the load before a /reload-plugins.
  w.store.set(agentRunsKey(SESSION, AGENT), { runs: [{ turn: 't-a1',
    endMs: end, durationMs: RUN_MS,
    rows: want.map((spans) => ({ scope: 'agent', spans })) }] })
  w.store.set('agent-runs', [agentRunsKey(SESSION, AGENT)])
  const ui = await $.ui.mount({ plugin: 'agentree-statusline',
    surface: 'terminal', component: 'UserMessage',
    props: { text: 'Agent "Read the docs" completed', isExpanded: false,
      origin: { kind: 'task-notification' },
      task: { id: AGENT, status: 'completed', durationMs: RUN_MS + 63 } },
    viewport: { columns: COLS, rows: 40 } })
  // Drawn first, before any session event has read the options.
  expect(await drawnRows(ui)).toEqual(expected(want))
  await $.session.start({ cwd: CWD, surface: 'terminal',
    isInteractive: true })
  await settle()
  expect(await drawnRows(ui)).toEqual(expected(want))
})

test('rows.agent-run.transcript false files no subagent receipt',
  async ($, on) => {
    const w = world(on)
    w.files.set(LOCAL, encoder.encode('rows:\n' +
      '  agent-run: {transcript: false}\n'))
    await agentSession($, w)
    agentWrites(w, ...agentRun(w, RUN_MS, 'Read the docs', 'q1', 400))
    await agentEnds($, w, 't-a1', RUN_MS)
    await w.clock.advance(5_000)
    expect(runsFiled(w)).toEqual([])
    expect(await notified($, RUN_MS)).toEqual([])
    expect(logOf(w)).not.toContain('agent receipt')
  })
