// Shared resumed-session, live-turn, receipt, and subagent fixture builders
// for the agentree-statusline integration suites.
import { expect } from 'claude-code/testing'
import type { AgentInfo } from 'claude-code'
import { CALIB, NOW } from './fixtures.gen.ts'
import { CWD, SESSION } from './world.ts'
import type { World } from './world.ts'
import { receiptCompactsKey } from '../../hooks/receipts.ts'
import {
  _recordsOf, agentRecordsOf, turnsOf,
} from '../../src/claude_records.ts'
import { seedLimitsSnapshot } from '../../src/claude_calib.ts'
import { baseLimits, costFigures, windowFor } from '../../src/claude.ts'
import { bandRows } from '../../src/band.ts'
import {
  receiptLines, stampedOf, withEngineDuration,
} from '../../src/receipt.ts'
import type { Span } from '../../src/spans.ts'
import {
  BAND, BAND_ST, COLS, HIDE, INSET, OPTIONS, STAMPED, STATUS, bytesOf,
  drawnRows, encoder, labelIn, lastDoc, preparedOf, readingsOf, sessionFile,
  settle,
} from './band_helpers.ts'

export const RESUMED = sessionFile('-work')
export const ASKED = 'Say done.'
export const ASKED_MS = 5_000

/** The history a resume opens on: the status fixture, where the session's
 * id would put it. */
export function resumed(w: World) {
  w.files.set(RESUMED, w.files.get(STATUS)!)
}

/** The transcript grown by `recs`, one line each, as the engine appends. */
export function grow(w: World, ...recs: object[]) {
  const add = encoder.encode(recs.map((r) => JSON.stringify(r) + '\n')
    .join(''))
  const before = w.files.get(RESUMED)!
  const grown = new Uint8Array(before.length + add.length)
  grown.set(before)
  grown.set(add, before.length)
  w.files.set(RESUMED, grown)
}

/** A turn that calls no tool: the prompt's record as it opens, the
 * answer's as it ends. */
export async function askAndAnswer($: any, w: World) {
  grow(w, { message: { content: ASKED }, promptId: 'p-resume',
    promptSource: 'typed', timestamp: '2026-08-16T02:20:00Z', type: 'user',
    userType: 'external' })
  await $.turn.start({ text: ASKED, turnId: 't-resume' })
  await settle()
  grow(w, ANSWER)
  await $.turn.complete(COMPLETE)
  await settle()
}

export const ANSWER = { isSidechain: false, message: { content: [{ text: 'Done.',
  type: 'text' }], id: 'req-r1', usage: { cache_creation_input_tokens: 500,
  cache_read_input_tokens: 41000, input_tokens: 3, output_tokens: 40 } },
requestId: 'req-r1', timestamp: '2026-08-16T02:20:05Z', type: 'assistant' }
export const COMPLETE = { answer: 'Done.', durationMs: ASKED_MS, isAborted: false,
  turnId: 't-resume', reason: 'answer' } as const

/** A turn as Claude Code runs one live: the prompt's record as it opens,
 * and turn.complete before the answer's record, which Claude Code writes
 * only after its Stop hooks; `land` says whether it is written at all. */
export async function askLive($: any, w: World, land: boolean) {
  grow(w, { message: { content: ASKED }, promptId: 'p-resume',
    promptSource: 'typed', timestamp: '2026-08-16T02:20:00Z', type: 'user',
    userType: 'external' })
  await $.turn.start({ text: ASKED, turnId: 't-resume' })
  await settle()
  await $.turn.complete(COMPLETE)
  await settle()
  await w.clock.settle()
  expect(stamped(w)).toBe(false)
  if (land) grow(w, ANSWER)
}

/** Whether the plugin has filed a receipt for a closing line to draw. */
export function stamped(w: World): boolean {
  return [...w.store.keys()].some((k) => k.startsWith('receipt-at:'))
}

/** Moves the clock on in the plugin's polling steps until it has stamped, or
 * `ms` have passed. */
export async function until(w: World, ms: number) {
  for (let t = 0; t < ms && !stamped(w); t += 500) {
    await w.clock.advance(500)
  }
}

/** The receipt's lines as the closing line should draw them at `now`,
 * worked out from the transcript's bytes: receiptLines over the cost
 * document, at the band's width with the band's indent, for a turn that
 * took `durationMs`. */
export async function receiptOf(w: World, now: number,
  durationMs = ASKED_MS): Promise<Span[][]> {
  const doc = lastDoc(w)
  const records = _recordsOf(bytesOf(w, RESUMED))
  const readings = readingsOf(w, RESUMED)
  const turns = turnsOf(records, (s) => agentRecordsOf(readings, s, null),
    null, new Map(), labelIn(w))
  const prepared = await preparedOf(now)
  const snap = seedLimitsSnapshot(baseLimits(prepared), prepared.reading)
  const fig = withEngineDuration(costFigures(turns, windowFor(turns,
    Number(doc.context_window)), CALIB, snap, prepared, now,
  Intl.DateTimeFormat().resolvedOptions().timeZone), durationMs)
  const main = bandRows(BAND_ST, doc,
    { rate: null, phase: 'done' }).main
  return receiptLines(BAND_ST, fig, COLS, HIDE, true, main, STAMPED, INSET,
    true, OPTIONS.rows.subagents.transcript ? stampedOf(doc) : null)
}

/** The closing line of a turn that took `durationMs`, as drawn. */
export async function closing($: any, durationMs: number) {
  return drawnRows(await $.ui.mount({ plugin: 'agentree-statusline',
    surface: 'terminal', component: 'TurnDuration',
    props: { word: 'Worked', durationMs },
    viewport: { columns: COLS, rows: 40 } }))
}

export const AGENT = 'a1'

/** The clock `ago` ms back, as a transcript stamps it. */
export const stampAgo = (w: World, ago: number) =>
  new Date(w.clock.now() - ago).toISOString()

/** turn.complete of the agent's run, as agentEnds raises it. */
export function agentEnd(turn: string, durationMs: number, requests = 1,
  agent = AGENT) {
  const n = (v: number) => v * requests
  return { agentId: agent, answer: 'Done.', durationMs,
    isAborted: false, turnId: turn, reason: 'answer' as const,
    ...(requests ? { usage: { input_tokens: n(12), output_tokens: n(400),
      cache_creation_input_tokens: n(1500),
      cache_read_input_tokens: n(30000), model: 'claude-opus-5' } } : {}) }
}

/** A resumed session, its band drawn, so the receipt is laid out at its
 * width. */
export async function agentSession($: any, w: World) {
  resumed(w)
  await $.session.start({ cwd: CWD, surface: 'terminal',
    isInteractive: true })
  await settle()
  await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
    component: 'AbovePrompt', props: BAND })
}

/** How many times the plugin wrote the /compacts owed. */
export const compactWrites = (w: World) =>
  w.stored.filter((k) => k === receiptCompactsKey(SESSION)).length

/** What an agent of the list carries beyond what PARENT and KID give. */
export const LISTED: Omit<AgentInfo, 'id' | 'type' | 'description' | 'status'> = {
  kind: 'local_agent', taskStatus: 'running', label: '',
  startTime: NOW * 1000, cwd: CWD, tokenCount: 0, tokenSamples: [],
  hasRow: true }

export const PARENT: AgentInfo = { ...LISTED, id: 'p1', type: 'Explore', name: 'Parent',
  description: 'Look about', status: 'running' }
export const KID: AgentInfo = { ...LISTED, id: 'c1', type: 'Explore', name: 'Kid',
  description: 'Look closer', status: 'running', parentId: 'p1' }
