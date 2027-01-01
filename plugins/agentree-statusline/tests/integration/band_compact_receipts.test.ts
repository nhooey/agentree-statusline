// Integration tests: typed /compact rows owed to subsequent turn receipts,
// concurrency serialization, partial store failures, and rows.compact.
import { expect } from 'claude-code/testing'
import { test } from './budget.ts'
import { NOW } from './fixtures.gen.ts'
import { CWD, SESSION, world } from './world.ts'
import type { World } from './world.ts'
import { receiptCompactsKey } from '../../hooks/receipts.ts'
import { CONFIG } from '../../hooks/config.ts'
import { _recordsOf, turnsOf, P_CR, P_OUT } from '../../src/claude_records.ts'
import {
  compactRow, inTurns, receiptTurn, rowLines,
} from '../../src/receipt.ts'
import type { Span } from '../../src/spans.ts'
import {
  BAND, BAND_ST, COLS, HIDE, INSET, LOCAL, STATUS, bytesOf, drawnRows,
  encoder, expected, logOf, settle, start, text,
} from './band_helpers.ts'
import {
  ANSWER, ASKED, ASKED_MS, COMPLETE, RESUMED, agentEnd, agentSession,
  closing, compactWrites, grow, receiptOf, resumed, stampAgo, stamped,
} from './receipt_helpers.ts'
import * as spec from '../../src/spec.ts'

// ════════════════════════════════════════════════════════════════════════════
// A typed /compact, and its row on the receipt of the turn after it.
// ════════════════════════════════════════════════════════════════════════════

// The uuid of the typed /compact's own record, which its row is drawn as.
const COMPACT_UUID = 'c0c0c0c0-1111-4222-8333-444444444444'
const COMPACT_PRE = 366_000
const COMPACT_MS = 12_105
// 63 characters: 15 tokens at the summary's 4 characters a token.
const COMPACT_SUMMARY = 'This session is being continued from a ' +
  'previous conversation...'

/** A typed /compact as Claude Code writes it once its compaction is done,
 * its boundary stamped `ago` ms back, having read `pre` tokens in `ms`
 * and summarised them as `summary`: the boundary, the summary and the
 * caveat, then (`command`) the /compact's own record, `uuid`, stamped when
 * it was typed, and its output. */
function compactWritten(w: World, ago: number, uuid = COMPACT_UUID,
  pre = COMPACT_PRE, ms = COMPACT_MS, summary = COMPACT_SUMMARY) {
  const typed = stampAgo(w, ago + ms)
  const boundary = stampAgo(w, ago)
  return {
    boundary,
    head: [
      { compactMetadata: { trigger: 'manual', preTokens: pre,
        postTokens: 17_548, durationMs: ms },
      content: 'Conversation compacted', subtype: 'compact_boundary',
      timestamp: boundary, type: 'system', uuid: uuid + '-b' },
      { isCompactSummary: true, isVisibleInTranscriptOnly: true,
        message: { content: summary }, timestamp: boundary, type: 'user',
        userType: 'external', uuid: uuid + '-s' },
      { isMeta: true, message: { content: '<local-command-caveat>Caveat' +
        '</local-command-caveat>' }, timestamp: typed, type: 'user',
      userType: 'external', uuid: uuid + '-c' },
    ],
    command: [
      { message: { content: '<command-name>/compact</command-name>\n' +
        '<command-message>compact</command-message>\n' +
        '<command-args></command-args>' }, timestamp: typed,
      type: 'user', userType: 'external', uuid },
      { message: { content: '<local-command-stdout>Compacted' +
        '</local-command-stdout>' }, timestamp: boundary, type: 'user',
      userType: 'external', uuid: uuid + '-o' },
    ],
  }
}

/** A typed /compact's row mounted as record `requestId`. */
async function compactMounted($: any, requestId: string) {
  return $.ui.mount({ plugin: 'agentree-statusline',
    surface: 'terminal', component: 'UserMessage', requestId,
    props: { text: '/compact', isExpanded: false,
      origin: { kind: 'unclassified' } },
    viewport: { columns: COLS, rows: 40 } })
}

/** The rows a typed /compact's row draws under Claude Code's, drawn as
 * record `requestId`. */
async function compactDrawn($: any, requestId: string) {
  return drawnRows(await compactMounted($, requestId))
}

/** The boundaries of the /compacts filed and owed a row on a later
 * receipt, in the order they were filed. */
const compactsOwed = (w: World): string[] =>
  ((w.store.get(receiptCompactsKey(SESSION)) as
    { owed: { boundary: string }[] } | undefined)?.owed ?? [])
    .map((c) => c.boundary)

/** A turn's records as askLive writes them: its prompt, `id`, stamped at
 * the clock, and its answer, a request of its own. */
const promptOf = (w: World, id: string) => ({ message: { content: ASKED },
  promptId: id, promptSource: 'typed', timestamp: stampAgo(w, 0),
  type: 'user', userType: 'external' })
const answerOf = (w: World, id: string) => ({ ...ANSWER,
  message: { ...ANSWER.message, id: 'req-' + id }, requestId: 'req-' + id,
  timestamp: stampAgo(w, 0) })
/** turn.complete of the turn askAfter runs as `id`, after `ms`. */
const completeOf = (id: string, ms: number) => ({ ...COMPLETE,
  durationMs: ms, turnId: 't-' + id })

/** Moves the clock on in the plugin's polling steps until the receipt of
 * the turn that took `ms` is stamped, or 5 seconds have passed. */
async function untilAt(w: World, ms: number) {
  for (let t = 0; t < 5_000 && !w.store.has('receipt-at:' + ms); t += 500) {
    await w.clock.advance(500)
  }
  expect(w.store.has('receipt-at:' + ms)).toBe(true)
}

/** A turn typed after the /compacts, run as askLive runs one, opened with
 * prompt `id` and taking `ms`: its prompt stamped at the clock,
 * turn.complete, then its answer; and the clock moved on until its
 * receipt is stamped. */
async function askAfter($: any, w: World, id = 'p-resume', ms = ASKED_MS) {
  grow(w, promptOf(w, id))
  await $.turn.start({ text: ASKED, turnId: 't-' + id })
  await settle()
  await $.turn.complete(completeOf(id, ms))
  await settle()
  grow(w, answerOf(w, id))
  await untilAt(w, ms)
}

/** The receipt the turn askAfter ran, taking `ms`, should stamp with
 * `compacts`, each a /compact's lines: the turn's own rows (receiptOf),
 * then each /compact's in turn, then the blank row and the 🔺🔖 tag
 * line. */
async function receiptWith(w: World, compacts: Span[][][] = [],
  ms = ASKED_MS) {
  const turn = await receiptOf(w, w.clock.now() / 1000, ms)
  expect(text(turn.at(-2)!)).toBe(' ')
  return [...turn.slice(0, -2), ...compacts.flat(), ...turn.slice(-2)]
}

/** The receipt of a typed /compact that read `pre` tokens in `ms` and
 * summarised them as `summary` (compactWritten), as its row should draw
 * it: compactRow under the fold's label for it, ▴ `pre` from the
 * boundary's metadata and ▾ the summary's characters at 4 a token, at the
 * band's width with its inset. */
function compactWant(pre = COMPACT_PRE, ms = COMPACT_MS,
  summary = COMPACT_SUMMARY): Span[][] {
  return rowLines(BAND_ST, compactRow(BAND_ST, { label: '/compact (manual)',
    preTokens: pre, outTokens: Math.trunc(summary.length / 4),
    secs: ms / 1000 }), COLS, HIDE, INSET)
}

/** The fold's `/compact (manual)` turns in the transcript: what the
 * stamped receipt's 🎮 counts for each compaction. */
function compactTurns(w: World) {
  return turnsOf(_recordsOf(bytesOf(w, RESUMED)), () => [])
    .filter((u) => u.compact && u.text === '/compact (manual)')
}

test('a typed /compact\'s row goes on the receipt of the turn after it, ' +
  'filed once its record follows its boundary', async ($, on) => {
  const w = world(on)
  await agentSession($, w)
  // The boundary lands, its record not yet: nothing filed.
  await w.clock.advance(20_000)
  const c = compactWritten(w, 100)
  grow(w, ...c.head)
  await w.clock.advance(CONFIG.tickMs - 20_000)
  expect(logOf(w)).toContain('compact receipt: the /compact at "' +
    c.boundary + '" waits for its record')
  expect(compactsOwed(w)).toEqual([])
  // Its record is written: the next refresh files it, owed to the next
  // turn's receipt.
  grow(w, ...c.command)
  await w.clock.advance(CONFIG.tickMs)
  expect(compactsOwed(w)).toEqual([c.boundary])
  expect(logOf(w)).toContain('compact receipt: the /compact at "' +
    c.boundary + '" filed for the next receipt, its record "' +
    COMPACT_UUID + '"')
  // The /compact's own row draws none of it: Claude Code draws that row
  // as it is typed, before its boundary lands, and never again.
  expect(await compactDrawn($, COMPACT_UUID)).toEqual([])
  const want = compactWant()
  // Its figures are the fold's for the compaction, which the stamped
  // receipt's 🎮 counts: the same tokens, priced the same.
  const [t] = compactTurns(w)
  expect([t.cache_read, t.out, t.dur_s]).toEqual([COMPACT_PRE, 15,
    COMPACT_MS / 1000])
  expect(Math.abs(t.usd_cr + t.usd_out - (COMPACT_PRE * P_CR +
    15 * P_OUT)) < 1e-12).toBe(true)
  // One dim row, hint-inset columns in: 🤏 🏁 and the compaction's own
  // label, 💰 marked an estimate, 🧩 and ⌛.
  expect(want.length).toBe(1)
  const row = text(want[0])
  expect(row.startsWith(' '.repeat(INSET) + spec.E_ROW_COMPACT + ' ' +
    spec.E_PHASE_DONE + ' /compact (manual)')).toBe(true)
  expect(row).toContain('~')
  expect(row).toContain(spec.E_IDLE)
  expect(want[0].every((s) => s.dim)).toBe(true)
  // Filed once: the refreshes after file it no more.
  await w.clock.advance(CONFIG.tickMs)
  expect(compactWrites(w)).toBe(1)
  // The next turn's receipt draws it, after the turn's own rows and
  // before its tag line, and owes it no more.
  await askAfter($, w)
  expect(await closing($, ASKED_MS)).toEqual(expected(
    await receiptWith(w, [want])))
  expect(compactsOwed(w)).toEqual([])
  expect(w.store.has(receiptCompactsKey(SESSION))).toBe(false)
  expect(logOf(w)).toContain('compact receipt: the /compact at "' +
    c.boundary + '" stamped on the receipt of "' + 'p-resume'.slice(0, 8) +
    '"')
  // Counted once: 🎤 bills the turn alone, its prompt's tokens and none of
  // the compaction's, which the fold keeps as a turn of its own; 🎮 sums
  // that turn once, with the rest.
  const [turns] = inTurns(turnsOf(_recordsOf(bytesOf(w, RESUMED)),
    () => []), [])
  const billed = turns[receiptTurn(turns)]
  expect([billed.prompt_id, billed.compact, billed.cache_read])
    .toEqual(['p-resume', false, 41_000])
  expect(turns.filter((u) => u.compact).length).toBe(1)
  // The turn after draws it no more, and nothing files it again.
  await w.clock.advance(CONFIG.tickMs)
  await askAfter($, w, 'p-second', 7_000)
  expect(await closing($, 7_000)).toEqual(expected(
    await receiptWith(w, [], 7_000)))
  expect(compactWrites(w)).toBe(1)
  expect(logOf(w).split('stamped on the receipt').length).toBe(2)
  expect(logOf(w)).not.toContain('no /compact receipt')
  expect(logOf(w)).not.toContain('no receipt')
  expect(w.logged).toEqual([])
})

test('two typed /compacts before one turn both go on its receipt, in the ' +
  'order they ran', async ($, on) => {
  const w = world(on)
  await agentSession($, w)
  const first = compactWritten(w, 100)
  grow(w, ...first.head, ...first.command)
  await w.clock.advance(CONFIG.tickMs)
  // A minute on, a second /compact, of fewer tokens, less time and a
  // longer summary.
  await w.clock.advance(60_000)
  const longer = 'x'.repeat(40_000)
  const second = compactWritten(w, 100, 'c1c1c1c1', 120_000, 4_000,
    longer)
  grow(w, ...second.head, ...second.command)
  await w.clock.advance(CONFIG.tickMs)
  expect(compactsOwed(w)).toEqual([first.boundary, second.boundary])
  const want1 = compactWant()
  const want2 = compactWant(120_000, 4_000, longer)
  expect(text(want1[0])).not.toBe(text(want2[0]))
  await askAfter($, w)
  expect(await closing($, ASKED_MS)).toEqual(expected(
    await receiptWith(w, [want1, want2])))
  expect(compactsOwed(w)).toEqual([])
  expect(logOf(w)).not.toContain('no /compact receipt')
})

test('a /compact filed while a receipt is stamped stays owed, and is drawn ' +
  'once, on the next receipt', async ($, on) => {
  const w = world(on)
  await agentSession($, w)
  // A turn ends; its answer is not written yet, so its receipt waits.
  await endedUnanswered($, w)
  await w.clock.advance(1_000)
  expect(stamped(w)).toBe(false)
  // Its answer lands, then a /compact typed once it ended, 600 ms ago, and
  // a refresh, which a subagent's end asks for, files the /compact before
  // the clock moves on to the receipt's next read.
  grow(w, answerOf(w, 'p-resume'))
  const c = compactWritten(w, 100, COMPACT_UUID, COMPACT_PRE, 500)
  grow(w, ...c.head, ...c.command)
  await $.turn.complete(agentEnd('t-other', 1_000, 0, 'other'))
  await settle()
  expect(stamped(w)).toBe(false)
  expect(compactsOwed(w)).toEqual([c.boundary])
  // The turn's receipt takes none of it: the /compact came after its
  // prompt.
  await untilAt(w, ASKED_MS)
  expect(await closing($, ASKED_MS)).toEqual(expected(
    await receiptWith(w)))
  expect(compactsOwed(w)).toEqual([c.boundary])
  // The next turn's receipt draws it, once.
  await w.clock.advance(1_000)
  await askAfter($, w, 'p-second', 7_000)
  expect(await closing($, 7_000)).toEqual(expected(
    await receiptWith(w, [compactWant(COMPACT_PRE, 500)], 7_000)))
  expect(compactsOwed(w)).toEqual([])
  expect(compactWrites(w)).toBe(1)
  expect(logOf(w).split('" stamped on the receipt of "' +
    'p-second'.slice(0, 8) + '"').length).toBe(2)
  expect(logOf(w).split('stamped on the receipt').length).toBe(2)
})

/** A turn opened with prompt p-resume and ended, taking ASKED_MS, its
 * answer not yet written, so its receipt waits for it. */
async function endedUnanswered($: any, w: World) {
  grow(w, promptOf(w, 'p-resume'))
  await $.turn.start({ text: ASKED, turnId: 't-p-resume' })
  await settle()
  await $.turn.complete(completeOf('p-resume', ASKED_MS))
  await settle()
}

/** A gate for the store's writes or reads: `held` once a call waits at
 * it, until `release`. */
function storeGate() {
  const gate = { held: false, release: () => {} }
  const open = new Promise<void>((r) => { gate.release = r })
  return { gate, wait: async () => { gate.held = true; await open } }
}

test('a /compact filed while a receipt takes the /compacts owed waits for ' +
  'the take, and stays owed', async ($, on) => {
  const w = world(on)
  // The receipt's own write waits, inside its take of the /compacts owed.
  const { gate, wait } = storeGate()
  w.storeCalls.set = (key) => key === 'receipt-at:' + ASKED_MS &&
    !gate.held ? wait() : undefined
  await agentSession($, w)
  const a = compactWritten(w, 100)
  grow(w, ...a.head, ...a.command)
  await w.clock.advance(CONFIG.tickMs)
  await endedUnanswered($, w)
  grow(w, answerOf(w, 'p-resume'))
  for (let t = 0; t < 5_000 && !gate.held; t += 500) {
    await w.clock.advance(500)
  }
  expect(gate.held).toBe(true)
  // A /compact typed once the turn ended, and a refresh, which a
  // subagent's end asks for, to file it: the filing waits for the take,
  // so what is owed is as the take found it.
  const b = compactWritten(w, 100, 'c1c1c1c1', COMPACT_PRE, 100)
  grow(w, ...b.head, ...b.command)
  const ended = $.turn.complete(agentEnd('t-other', 1_000, 0, 'other'))
  await settle()
  expect(compactsOwed(w)).toEqual([a.boundary])
  // The take lets go of the first; the filing then owes the second.
  gate.release()
  await ended
  await settle()
  // The receipt draws the first alone; its 🎮 was laid out before the
  // second landed, so only its /compact rows are compared.
  const rows = (await closing($, ASKED_MS)).map((r) => r.text)
  expect(rows.filter((t) => t.includes('/compact (manual)'))).toEqual(
    expected(compactWant()).map((r) => r.text))
  expect(compactsOwed(w)).toEqual([b.boundary])
})

test('a /compact whose filing runs on past readLimitMs is filed once, by ' +
  'that filing alone', async ($, on) => {
  const w = world(on)
  await agentSession($, w)
  const c = compactWritten(w, 100)
  grow(w, ...c.head, ...c.command)
  // The filing's read of the /compacts owed waits.
  const { gate, wait } = storeGate()
  w.storeCalls.get = (key) => key === receiptCompactsKey(SESSION) &&
    !gate.held ? wait() : undefined
  await w.clock.advance(CONFIG.tickMs)
  expect(gate.held).toBe(true)
  // Dropped by its refresh, it runs on; the refreshes after run beside
  // it, and file nothing.
  await w.clock.advance(CONFIG.readLimitMs)
  expect(logOf(w)).toContain('refresh: no /compact receipt: the /compact ' +
    'receipts still running after ' + CONFIG.readLimitMs / 1000 +
    's, dropped')
  await w.clock.advance(CONFIG.tickMs)
  expect(compactWrites(w)).toBe(0)
  gate.release()
  await settle()
  expect(compactsOwed(w)).toEqual([c.boundary])
  await w.clock.advance(CONFIG.tickMs)
  expect(compactWrites(w)).toBe(1)
  expect(logOf(w).split('" filed for the next receipt').length).toBe(2)
})

test('a receipt whose index write fails is drawn all the same, and lets ' +
  'go of the /compacts it took', async ($, on) => {
  const w = world(on)
  // The index's write that adds the receipt fails, once, its value
  // written before it.
  let failed = false
  w.storeCalls.set = (key, value) => {
    if (!failed && key === 'receipts' && Array.isArray(value) &&
      value.includes('receipt-at:' + ASKED_MS)) {
      failed = true
      throw new Error('store.set failed: receipts')
    }
  }
  await agentSession($, w)
  const c = compactWritten(w, 100)
  grow(w, ...c.head, ...c.command)
  await w.clock.advance(CONFIG.tickMs)
  await askAfter($, w)
  expect(failed).toBe(true)
  expect(await closing($, ASKED_MS)).toEqual(expected(
    await receiptWith(w, [compactWant()])))
  expect(compactsOwed(w)).toEqual([])
  expect(logOf(w)).toContain('receipt filed, but not kept in the receipts ' +
    'index, so starts-kept never drops it: "' + 'p-resume'.slice(0, 8) + '"')
  expect(logOf(w)).not.toContain('could not be let go')
  // The next receipt draws it no more.
  await w.clock.advance(CONFIG.tickMs)
  await askAfter($, w, 'p-second', 7_000)
  expect(await closing($, 7_000)).toEqual(expected(
    await receiptWith(w, [], 7_000)))
})

test('a receipt that cannot let go of the /compacts it took is drawn, and ' +
  'the next receipt draws them again', async ($, on) => {
  const w = world(on)
  await agentSession($, w)
  const a = compactWritten(w, 100)
  grow(w, ...a.head, ...a.command)
  await w.clock.advance(CONFIG.tickMs)
  // A turn ends, and a /compact typed once it ended is filed while its
  // receipt waits for its answer.
  await endedUnanswered($, w)
  await w.clock.advance(1_000)
  grow(w, answerOf(w, 'p-resume'))
  const b = compactWritten(w, 100, 'c1c1c1c1', COMPACT_PRE, 500)
  grow(w, ...b.head, ...b.command)
  await $.turn.complete(agentEnd('t-other', 1_000, 0, 'other'))
  await settle()
  expect(compactsOwed(w)).toEqual([a.boundary, b.boundary])
  // The receipt's write of the second, still owed, fails.
  w.failSet.add(receiptCompactsKey(SESSION))
  await untilAt(w, ASKED_MS)
  expect(w.failSet.size).toBe(0)
  expect(await closing($, ASKED_MS)).toEqual(expected(
    await receiptWith(w, [compactWant()])))
  expect(logOf(w)).toContain('compact receipt: the receipt is filed, but ' +
    'the /compacts it took could not be let go: the next receipt draws ' +
    'them again')
  expect(compactsOwed(w)).toEqual([a.boundary, b.boundary])
  // The next receipt draws the first again, the lesser evil beside a row
  // drawn nowhere, and the second.
  await w.clock.advance(1_000)
  await askAfter($, w, 'p-second', 7_000)
  expect(await closing($, 7_000)).toEqual(expected(
    await receiptWith(w, [compactWant(), compactWant(COMPACT_PRE, 500)],
      7_000)))
  expect(compactsOwed(w)).toEqual([])
})

test('a /compact owed when a session ends is drawn on the first receipt ' +
  'after the session is resumed', async ($, on) => {
  const w = world(on)
  // The load before filed a /compact after the session's last turn; the
  // store keeps it under the session's id.
  const c = compactWritten(w, 60_000)
  w.store.set(receiptCompactsKey(SESSION), { owed: [{ boundary: c.boundary,
    compaction: { label: '/compact (manual)', preTokens: COMPACT_PRE,
      outTokens: 15, secs: COMPACT_MS / 1000 } }], saved_at: NOW })
  await agentSession($, w)
  await askAfter($, w)
  expect(await closing($, ASKED_MS)).toEqual(expected(
    await receiptWith(w, [compactWant()])))
  expect(compactsOwed(w)).toEqual([])
})

test('an owed entry that is not a whole /compact is dropped and logged ' +
  'once, and the receipt is stamped with the rest', async ($, on) => {
  const w = world(on)
  const c = compactWritten(w, 60_000)
  w.store.set(receiptCompactsKey(SESSION), { owed: [
    { boundary: '2026-08-16T02:00:00Z' },
    { boundary: c.boundary, compaction: { label: '/compact (manual)',
      preTokens: COMPACT_PRE, outTokens: 15, secs: COMPACT_MS / 1000 } }],
  saved_at: NOW })
  await agentSession($, w)
  await askAfter($, w)
  expect(await closing($, ASKED_MS)).toEqual(expected(
    await receiptWith(w, [compactWant()])))
  expect(compactsOwed(w)).toEqual([])
  expect(logOf(w).split('compact receipt: 1 owed entry is not a whole ' +
    '/compact, dropped').length).toBe(2)
  expect(logOf(w)).not.toContain('no receipt')
})

test('under starts-kept 1 the receipt that takes a /compact keeps its ' +
  'closing line', async ($, on) => {
  const w = world(on)
  w.files.set(LOCAL, encoder.encode('starts-kept: 1\n'))
  await agentSession($, w)
  const c = compactWritten(w, 100)
  grow(w, ...c.head, ...c.command)
  await w.clock.advance(CONFIG.tickMs)
  expect(compactsOwed(w)).toEqual([c.boundary])
  await askAfter($, w)
  expect(await closing($, ASKED_MS)).toEqual(expected(
    await receiptWith(w, [compactWant()])))
})

test('a session start drops the /compact receipts drawn under their own ' +
  'row, and owed /compacts written over 31 days ago', async ($, on) => {
  const w = world(on)
  const owed = (days: number) => ({ owed: [], saved_at: NOW - days * 86400 })
  w.store.set('compacts', ['compact:a'])
  w.store.set('compact:a', { rows: [], boundary: 'b', command: 'u' })
  w.store.set('compact-command:a', 'compact:a')
  w.store.set('receipt-compacts:old', owed(40))
  w.store.set('receipt-compacts:new', owed(30))
  w.store.set('receipt-compacts:no-time', { owed: [] })
  // A key that only starts as the index's did is another's, and kept.
  w.store.set('compacts-kept', 1)
  await start($, w, 'terminal', STATUS)
  for (const k of ['compacts', 'compact:a', 'compact-command:a',
    'receipt-compacts:old', 'receipt-compacts:no-time']) {
    expect(w.store.has(k)).toBe(false)
  }
  expect(w.store.get('receipt-compacts:new')).toEqual(owed(30))
  expect(w.store.get('compacts-kept')).toBe(1)
})

test('a turn that bills nothing leaves the /compacts owed to the next ' +
  'receipt', async ($, on) => {
  const w = world(on)
  await agentSession($, w)
  const c = compactWritten(w, 100)
  grow(w, ...c.head, ...c.command)
  await w.clock.advance(CONFIG.tickMs)
  // A turn interrupted before any request: no receipt, and the /compact
  // stays owed.
  grow(w, { message: { content: 'Stop.' }, promptId: 'p-stop',
    promptSource: 'typed', timestamp: stampAgo(w, 1_000), type: 'user',
    userType: 'external' })
  await $.turn.start({ text: 'Stop.', turnId: 't-stop' })
  await settle()
  await $.turn.complete({ answer: '', durationMs: 1_000, isAborted: true,
    turnId: 't-stop', reason: 'aborted' })
  await settle()
  await w.clock.advance(5_000)
  expect(stamped(w)).toBe(false)
  expect(compactsOwed(w)).toEqual([c.boundary])
  await askAfter($, w)
  expect(await closing($, ASKED_MS)).toEqual(expected(
    await receiptWith(w, [compactWant()])))
  expect(compactsOwed(w)).toEqual([])
})

test('a /compact whose record is not written within receiptWaitMs of its ' +
  'boundary is given up, and files nothing after', async ($, on) => {
  const w = world(on)
  await agentSession($, w)
  await w.clock.advance(20_000)
  const c = compactWritten(w, 100)
  grow(w, ...c.head)
  // Waits on the first refresh, 10s after its boundary; gives up on the
  // next, 40s after.
  await w.clock.advance(CONFIG.tickMs - 20_000)
  expect(logOf(w)).toContain('compact receipt: the /compact at "' +
    c.boundary + '" waits for its record')
  await w.clock.advance(CONFIG.tickMs)
  expect(logOf(w)).toContain('no /compact receipt: its record was not ' +
    'written within ' + CONFIG.receiptWaitMs / 1000 + 's: "' + c.boundary +
    '"')
  // Its record comes after all: given up, it is filed no receipt, and the
  // next turn's receipt draws the next /compact alone.
  grow(w, ...c.command)
  await w.clock.advance(CONFIG.tickMs)
  expect(compactWrites(w)).toBe(0)
  const next = compactWritten(w, 100, 'c1c1c1c1')
  grow(w, ...next.head, ...next.command)
  await w.clock.advance(CONFIG.tickMs)
  expect(compactsOwed(w)).toEqual([next.boundary])
  await askAfter($, w)
  expect(await closing($, ASKED_MS)).toEqual(expected(
    await receiptWith(w, [compactWant()])))
})

test('a /compact waiting for its record over several refreshes is logged ' +
  'as waiting once', async ($, on) => {
  const w = world(on)
  await agentSession($, w)
  // A turn running: a refresh each tickRunningMs.
  await $.turn.start({ text: '/compact', turnId: 't-compact' })
  await settle()
  await w.clock.advance(1_000)
  const c = compactWritten(w, 100)
  grow(w, ...c.head)
  const waits = 'compact receipt: the /compact at "' + c.boundary +
    '" waits for its record'
  // Three refreshes, 6s, 11s and 16s on, all within receiptWaitMs.
  for (let i = 0; i < 3; i++) await w.clock.advance(CONFIG.tickRunningMs)
  expect(logOf(w).split(waits).length).toBe(2)
  // Its record lands: the next refresh, one tickRunningMs on and still
  // short of tickMs since the session's start, files it, so the refreshes
  // above came each tickRunningMs.
  grow(w, ...c.command)
  await w.clock.advance(CONFIG.tickRunningMs)
  expect(1_000 + 4 * CONFIG.tickRunningMs).toBeLessThan(CONFIG.tickMs)
  expect(compactsOwed(w)).toEqual([c.boundary])
  expect(logOf(w).split(waits).length).toBe(2)
})

test('a /compact whose filing fails is filed on the next refresh',
  async ($, on) => {
    const w = world(on)
    await agentSession($, w)
    const c = compactWritten(w, 100)
    grow(w, ...c.head, ...c.command)
    w.failSet.add(receiptCompactsKey(SESSION))
    await w.clock.advance(CONFIG.tickMs)
    expect(compactsOwed(w)).toEqual([])
    expect(logOf(w)).toContain('compact receipt: the /compact at "' +
      c.boundary + '" not written, tried again each refresh for up to ' +
      CONFIG.receiptWaitMs / 1000 + 's: ')
    // The next refresh files it, and the next turn's receipt draws it.
    await w.clock.advance(CONFIG.tickMs)
    expect(compactsOwed(w)).toEqual([c.boundary])
    await askAfter($, w)
    expect(await closing($, ASKED_MS)).toEqual(expected(
      await receiptWith(w, [compactWant()])))
    expect(logOf(w)).not.toContain('no /compact receipt')
  })

test('a /compact whose receipt write keeps failing is tried each refresh ' +
  'for receiptWaitMs, logged once, then given up', async ($, on) => {
  const w = world(on)
  await agentSession($, w)
  // A turn running: a refresh each tickRunningMs.
  await $.turn.start({ text: '/compact', turnId: 't-compact' })
  await settle()
  await w.clock.advance(1_000)
  const c = compactWritten(w, 100)
  grow(w, ...c.head, ...c.command)
  const failed = 'compact receipt: the /compact at "' + c.boundary +
    '" not written'
  const gaveUp = 'no /compact receipt: it could not be written within ' +
    CONFIG.receiptWaitMs / 1000 + 's: "' + c.boundary + '"'
  // Failing at every refresh: tried at each, logged once, until
  // receiptWaitMs past the first failure.
  const steps = CONFIG.receiptWaitMs / CONFIG.tickRunningMs
  for (let i = 0; i < steps; i++) {
    w.failSet.add(receiptCompactsKey(SESSION))
    await w.clock.advance(CONFIG.tickRunningMs)
    // Tried: the failing write was taken.
    expect(w.failSet.size).toBe(0)
  }
  expect(logOf(w).split(failed).length).toBe(2)
  expect(logOf(w)).not.toContain(gaveUp)
  w.failSet.add(receiptCompactsKey(SESSION))
  await w.clock.advance(CONFIG.tickRunningMs)
  expect(logOf(w).split(gaveUp).length).toBe(2)
  // Given up: no refresh after tries it again.
  for (let i = 0; i < 4; i++) await w.clock.advance(CONFIG.tickRunningMs)
  expect(compactWrites(w)).toBe(0)
  expect(compactsOwed(w)).toEqual([])
  expect(logOf(w).split(failed).length).toBe(2)
  expect(logOf(w).split(gaveUp).length).toBe(2)
})

test('rows.compact.transcript false files no /compact and stamps no row on ' +
  'the next receipt, and turned on, files none for a /compact run while it ' +
  'was off', async ($, on) => {
  const w = world(on)
  w.files.set(LOCAL, encoder.encode('rows:\n' +
    '  compact: {transcript: false}\n'))
  await agentSession($, w)
  const c = compactWritten(w, 100)
  grow(w, ...c.head, ...c.command)
  await w.clock.advance(CONFIG.tickMs)
  expect(compactWrites(w)).toBe(0)
  // The next turn's receipt is its own rows alone.
  await askAfter($, w)
  expect(await closing($, ASKED_MS)).toEqual(expected(
    await receiptWith(w)))
  expect(logOf(w)).not.toContain('compact receipt')
  // Turned on: the /compact run while it was off stays without one, and
  // the next /compact gets its own on the next turn's receipt.
  w.files.set(LOCAL, encoder.encode('rows:\n' +
    '  compact: {transcript: true}\n'))
  w.mtimes.set(LOCAL, NOW * 1000 + 1)
  await w.clock.advance(CONFIG.tickMs)
  await settle()
  expect(logOf(w)).toContain('rows.compact.transcript true (project-local)')
  await w.clock.advance(CONFIG.tickMs)
  expect(compactWrites(w)).toBe(0)
  const next = compactWritten(w, 100, 'c1c1c1c1')
  grow(w, ...next.head, ...next.command)
  await w.clock.advance(CONFIG.tickMs)
  expect(compactsOwed(w)).toEqual([next.boundary])
  await askAfter($, w, 'p-second', 7_000)
  expect(await closing($, 7_000)).toEqual(expected(
    await receiptWith(w, [compactWant()], 7_000)))
})

test('rows.compact.transcript turned false before the next turn stamps no ' +
  '/compact row on its receipt', async ($, on) => {
  const w = world(on)
  await agentSession($, w)
  const c = compactWritten(w, 100)
  grow(w, ...c.head, ...c.command)
  await w.clock.advance(CONFIG.tickMs)
  expect(compactsOwed(w)).toEqual([c.boundary])
  // Turned off: the receipt is the turn's own rows alone, and the
  // /compact is owed no more.
  w.files.set(LOCAL, encoder.encode('rows:\n' +
    '  compact: {transcript: false}\n'))
  w.mtimes.set(LOCAL, NOW * 1000 + 1)
  await w.clock.advance(CONFIG.tickMs)
  await settle()
  expect(logOf(w)).toContain('rows.compact.transcript false (project-local)')
  await askAfter($, w)
  expect(await closing($, ASKED_MS)).toEqual(expected(
    await receiptWith(w)))
  expect(compactsOwed(w)).toEqual([])
  expect(logOf(w)).not.toContain('stamped on the receipt')
})

test('a /compact already in the transcript when the plugin loads gets no ' +
  'receipt', async ($, on) => {
  const w = world(on)
  resumed(w)
  const c = compactWritten(w, 100)
  grow(w, ...c.head, ...c.command)
  await $.session.start({ cwd: CWD, surface: 'terminal',
    isInteractive: true })
  await settle()
  await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
    component: 'AbovePrompt', props: BAND })
  await w.clock.advance(CONFIG.tickMs)
  await w.clock.advance(CONFIG.tickMs)
  expect(compactWrites(w)).toBe(0)
  expect(logOf(w)).not.toContain('/compact receipt')
  // A /compact heard after the load is filed, and the next turn's
  // receipt draws it alone.
  const next = compactWritten(w, 100, 'c1c1c1c1')
  grow(w, ...next.head, ...next.command)
  await w.clock.advance(CONFIG.tickMs)
  expect(compactsOwed(w)).toEqual([next.boundary])
  await askAfter($, w)
  expect(await closing($, ASKED_MS)).toEqual(expected(
    await receiptWith(w, [compactWant()])))
})

test('a /compact filed before the band has drawn is laid out on the next ' +
  'receipt at the band\'s width', async ($, on) => {
  const w = world(on)
  resumed(w)
  await $.session.start({ cwd: CWD, surface: 'terminal',
    isInteractive: true })
  await settle()
  const c = compactWritten(w, 100)
  grow(w, ...c.head, ...c.command)
  await w.clock.advance(CONFIG.tickMs)
  expect(compactsOwed(w)).toEqual([c.boundary])
  // The band draws, then the turn ends: its receipt lays the /compact out
  // with the turn's rows, at the band's width.
  await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
    component: 'AbovePrompt', props: BAND })
  await askAfter($, w)
  expect(await closing($, ASKED_MS)).toEqual(expected(
    await receiptWith(w, [compactWant()])))
})
