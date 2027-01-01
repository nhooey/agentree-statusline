// Integration tests: main turn receipt stamping, subagent receipt trees,
// task-notification wakes, starts-kept, moved transcripts, and compaction turns.
import { expect } from 'claude-code/testing'
import { test } from './budget.ts'
import { CWD, world } from './world.ts'
import type { World } from './world.ts'
import { CONFIG } from '../../hooks/config.ts'
import type { Span } from '../../src/spans.ts'
import type { Dict } from '../../src/py.ts'
import {
  BAND, COLS, INSET, LOCAL, STAMPED, blankClosing, drawnRows, encoder,
  expected, lastDoc, logOf, sessionFile, settle, tagDrawn, text,
} from './band_helpers.ts'
import type { Drawn } from './band_helpers.ts'
import {
  ANSWER, ASKED, ASKED_MS, COMPLETE, KID, PARENT, RESUMED, askLive, closing,
  compactWrites, grow, receiptOf, resumed, stamped, until,
} from './receipt_helpers.ts'
import * as spec from '../../src/spec.ts'

// ════════════════════════════════════════════════════════════════════════════
// A resumed session, and the events a live one sends in another order.
// ════════════════════════════════════════════════════════════════════════════

test('a turn whose records land after turn.complete gets its receipt drawn as its closing line',
  async ($, on) => {
    const w = world(on)
    resumed(w)
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    // The band draws first, and the receipt is laid out at its width.
    await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
      component: 'AbovePrompt', props: BAND })
    await askLive($, w, true)
    await until(w, 5_000)
    const want = await receiptOf(w, w.clock.now() / 1000)
    // 🎮, 🧵 and 🎤 as the band's tree stacks them, 🎤's row `🎤 🏁 turn`
    // and the prompt, a blank row, then the 🔺🔖 tag line, drawn as the
    // start line is.
    expect(want.length).toBe(5)
    expect(text(want[0]).trimStart().startsWith(spec.E_SESSION)).toBe(true)
    expect(text(want[1]).trimStart()).toMatch(
      new RegExp('^' + spec.E_TREE_LAST + spec.E_TREE_DASH + ' ' +
        spec.E_THREAD, 'u'))
    expect(text(want[2]).trimStart()).toContain(spec.E_TURN + ' ' +
      spec.E_PHASE_DONE + ' turn  ' + ASKED.slice(0, 8))
    expect(text(want[3])).toBe(' ')
    expect(text(want[4])).toContain('p-resume'.slice(0, 8))
    expect(text(want[4]).startsWith(spec.E_TURN_PAST)).toBe(true)
    expect(text(want[4])).toContain(spec.E_DATE)
    // The account's limits as the receipt was stamped, 🪫 alone under the
    // user file's `*.plan.five_hour`.
    expect(text(want[4])).toContain('  ' + spec.E_ACCT + ' ' + spec.E_WEEK)
    expect(text(want[4])).not.toContain(spec.E_SESS)
    // The closing line draws it, on the band's columns, and nothing goes
    // to the transcript as a notice.
    expect(await closing($, ASKED_MS)).toEqual(expected(want))
    // A blank row above it, apart from the answer, and one under it.
    const drawn = await (await $.ui.mount({ plugin: 'agentree-statusline',
      surface: 'terminal', component: 'TurnDuration',
      props: { word: 'Worked', durationMs: ASKED_MS },
      viewport: { columns: COLS, rows: 40 } })).drawn() as Drawn
    expect(drawn.props?.marginTop).toBe(1)
    expect(drawn.props?.marginBottom).toBe(1)
    expect(w.logged).toEqual([])
    // turn.complete again over the same turn: the same receipt, once.
    await $.turn.complete(COMPLETE)
    await settle()
    await w.clock.advance(5_000)
    expect(await closing($, ASKED_MS)).toEqual(expected(want))
    expect(logOf(w)).not.toContain('no receipt')
  })

test('a turn that ran subagents stamps the ended ones under 🧵 on its ' +
  'receipt, with 🎤 first and nothing to press, and owes the rest',
async ($, on) => {
  const w = world(on)
  on('agent.list', () => ({ value: [
    PARENT, { ...KID, status: 'completed' }] }))
  resumed(w)
  await $.session.start({ cwd: CWD, surface: 'terminal',
    isInteractive: true })
  await settle()
  await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
    component: 'AbovePrompt', props: BAND })
  await askLive($, w, true)
  await until(w, 5_000)
  expect(stamped(w)).toBe(true)
  const want = await receiptOf(w, w.clock.now() / 1000)
  // 🎮 where the options stamp it, the tree's root; 🧵 under it, 🎤 🏁
  // first under 🧵, then the kid that ended, 🏁, under 🧵, its parent
  // still running and left for a later receipt; then the blank row and
  // the 🔺🔖 tag line.
  const rows = want.map((l) => text(l).slice(INSET))
  const root = STAMPED.includes('session') ? 1 : 0
  const pad = ' '.repeat(3 * root)
  expect(rows.length).toBe(5 + root)
  if (root) expect(rows[0].startsWith(spec.E_SESSION)).toBe(true)
  // The circles stand a blank past the deepest kind glyph, 🎤's and the
  // kid's, so 🧵's stands four columns further out from its own.
  expect(rows[root].startsWith((root ? '╰─ ' : '') + spec.E_THREAD +
    '    ' + spec.E_PHASE_END + ' main  Done.')).toBe(true)
  expect(rows[root + 1].startsWith(pad + '├─ ' + spec.E_TURN + ' ' +
    spec.E_PHASE_DONE + ' turn  ' + ASKED)).toBe(true)
  expect(rows[root + 2].startsWith(pad + '╰─ 🔍 ' + spec.E_PHASE_DONE +
    ' Kid')).toBe(true)
  expect(rows[root + 3]).toBe('')
  // The parent, still at work, is owed a row on a later receipt.
  const owed = [...w.store].filter(([k]) => k.startsWith('receipt-owed:'))
  expect(owed.map(([, v]) => v)).toEqual([['p1']])
  expect(await closing($, ASKED_MS)).toEqual(expected(want))
  const receipt = await $.ui.mount({ plugin: 'agentree-statusline',
    surface: 'terminal', component: 'TurnDuration',
    props: { word: 'Worked', durationMs: ASKED_MS },
    viewport: { columns: COLS, rows: 40 } })
  expect(await receipt.findAll({ type: 'Button' })).toEqual([])
  await w.clock.advance(5_000)
  expect(logOf(w)).not.toContain('no receipt')
})

test('a turn a task notification follows still gets its receipt and tag',
  async ($, on) => {
    const w = world(on)
    resumed(w)
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
      component: 'AbovePrompt', props: BAND })
    await askLive($, w, true)
    // Delivered as the turn ends, after its answer, and written as a turn
    // of its own that never runs (seen live 2026-10-20).
    grow(w, { message: { content: '<task-notification>\n<task-id>a1' +
      '</task-id>\n<status>completed</status>\n</task-notification>' },
    origin: { kind: 'task-notification' }, promptId: 'p-notice',
    promptSource: 'system', timestamp: '2026-08-16T02:20:06Z',
    type: 'user', userType: 'external' })
    await until(w, 5_000)
    expect(stamped(w)).toBe(true)
    const want = await receiptOf(w, w.clock.now() / 1000)
    expect(text(want.at(-1)!)).toContain('p-resume'.slice(0, 8))
    expect(text(want.at(-1)!).startsWith(spec.E_TURN_PAST)).toBe(true)
    expect(await closing($, ASKED_MS)).toEqual(expected(want))
    // On past the band's hold, which the stamp's handler sleeps through.
    await w.clock.advance(5_000)
    expect(logOf(w)).not.toContain('no receipt')
  })

/** The receipt an answer block of `text` draws under itself: the rows of
 * the column Box under the engine's row, none where it draws none. */
async function underAnswerRows($: any, text: string) {
  const tree = await (await $.ui.mount({ plugin: 'agentree-statusline',
    surface: 'terminal', component: 'AssistantMessage',
    props: { text, isFirstOfReply: true },
    viewport: { columns: COLS, rows: 40 } })).drawn() as Drawn
  const box = (tree?.children ?? []).find((c): c is Drawn =>
    typeof c !== 'string' && c.type === 'Box' && c.props?.marginTop === 1)
  return box ? drawnRows({ drawn: async () => box }) : []
}

// How long the turn wokeWhileRunning runs took.
const WAKE_MS = 7_000

/** A turn a task notification opens while an agent still runs, which
 * Claude Code closes with no line, run to its receipt's stamp. */
async function wokeWhileRunning($: any, w: World) {
  resumed(w)
  await $.session.start({ cwd: CWD, surface: 'terminal',
    isInteractive: true })
  await settle()
  await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
    component: 'AbovePrompt', props: BAND })
  // The turn before ended waiting on one background agent, and the
  // notification opens the next with that agent still running: Claude
  // Code drops the second turn_duration, `Waiting for 1 background
  // agent` again, and draws no TurnDuration for it.
  const NOTICE = '<task-notification>\n<task-id>a1</task-id>\n' +
    '<status>completed</status>\n</task-notification>'
  grow(w, { durationMs: 9_000, isSidechain: false,
    pendingBackgroundAgentCount: 1, subtype: 'turn_duration',
    timestamp: '2026-08-16T02:19:00Z', type: 'system' },
  { message: { content: NOTICE }, origin: { kind: 'task-notification' },
    promptId: 'p-wake', promptSource: 'system',
    timestamp: '2026-08-16T02:20:00Z', type: 'user',
    userType: 'external' })
  await $.turn.start({ text: NOTICE, turnId: 't-wake' })
  await settle()
  await $.turn.complete({ answer: 'Still running.', durationMs: WAKE_MS,
    isAborted: false, turnId: 't-wake', reason: 'answer' })
  await settle()
  await w.clock.settle()
  grow(w, { ...ANSWER, message: { ...ANSWER.message, id: 'req-w1',
    content: [{ text: 'Still running.', type: 'text' }] },
  requestId: 'req-w1', timestamp: '2026-08-16T02:20:06Z' },
  { durationMs: WAKE_MS, isSidechain: false,
    pendingBackgroundAgentCount: 1, subtype: 'turn_duration',
    timestamp: '2026-08-16T02:20:07Z', type: 'system' })
}

test('a turn a task notification opens while an agent still runs, which ' +
  'Claude Code closes with no line, gets its receipt under its answer',
  async ($, on) => {
    const w = world(on)
    await wokeWhileRunning($, w)
    await until(w, 5_000)
    expect(stamped(w)).toBe(true)
    await w.clock.advance(1_000)
    const filed = w.store.get('receipt-at:' + WAKE_MS) as
      { rows: { spans: Span[] }[]; under?: string }
    expect(filed.under).toBe('answer')
    const want = filed.rows.map((r) => r.spans)
    expect(text(want.at(-1)!)).toContain('p-wake')
    // Under the answer's last block, whitespace as the row draws it.
    expect(await underAnswerRows($, '  Still   running. ')).toEqual(
      expected(want))
    expect(await underAnswerRows($, 'Done.')).toEqual([])
    // A closing line drawn after all, as the ctrl+o transcript draws one,
    // leaves the receipt to the answer.
    await blankClosing($, 'Worked', WAKE_MS)
    await w.clock.advance(5_000)
    expect(logOf(w)).not.toContain('no receipt')
  })

test('under starts-kept 1 a receipt under its answer keeps its rows there',
  async ($, on) => {
    const w = world(on)
    w.files.set(LOCAL, encoder.encode('starts-kept: 1\n'))
    await wokeWhileRunning($, w)
    // The key the answer draws is the one kept, the closing line's pushed
    // out.
    const kept = () => (w.store.get('receipts') as string[] | undefined) ?? []
    for (let t = 0; t < 6_000 && !kept()[0]?.startsWith('receipt-answer:');
      t += 500) {
      await w.clock.advance(500)
    }
    expect(kept().length).toBe(1)
    expect(kept()[0].startsWith('receipt-answer:')).toBe(true)
    expect(stamped(w)).toBe(false)
    const filed = w.store.get(kept()[0]) as { rows: { spans: Span[] }[] }
    const want = filed.rows.map((r) => r.spans)
    expect(text(want.at(-1)!)).toContain('p-wake')
    expect(await underAnswerRows($, '  Still   running. ')).toEqual(
      expected(want))
  })

test('a turn whose closing line Claude Code draws keeps its receipt there, ' +
  'not under its answer', async ($, on) => {
    const w = world(on)
    resumed(w)
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
      component: 'AbovePrompt', props: BAND })
    await askLive($, w, true)
    grow(w, { durationMs: ASKED_MS, isSidechain: false,
      subtype: 'turn_duration', timestamp: '2026-08-16T02:20:06Z',
      type: 'system' })
    await until(w, 5_000)
    expect(stamped(w)).toBe(true)
    const want = await receiptOf(w, w.clock.now() / 1000)
    await w.clock.advance(1_000)
    expect(await closing($, ASKED_MS)).toEqual(expected(want))
    expect(await underAnswerRows($, 'Done.')).toEqual([])
    expect([...w.store.keys()].some((k) => k.startsWith('receipt-answer:')))
      .toBe(false)
  })

test('a task notification written before turn.complete does not take the receipt',
  async ($, on) => {
    const w = world(on)
    resumed(w)
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
      component: 'AbovePrompt', props: BAND })
    grow(w, { message: { content: ASKED }, promptId: 'p-resume',
      promptSource: 'typed', timestamp: '2026-08-16T02:20:00Z', type: 'user',
      userType: 'external' })
    await $.turn.start({ text: ASKED, turnId: 't-resume' })
    await settle()
    // The answer, and the notification 17 ms after the turn's end, both
    // in the transcript by the time the refresh after turn.complete reads
    // it (seen live 2026-10-20), so the newest prompt is the
    // notification's, a turn that never runs.
    grow(w, ANSWER, { message: { content: '<task-notification>\n' +
      '<task-id>a1</task-id>\n<status>completed</status>\n' +
      '</task-notification>' }, origin: { kind: 'task-notification' },
    promptId: 'p-notice', promptSource: 'system',
    timestamp: '2026-08-16T02:20:06Z', type: 'user', userType: 'external' })
    await $.turn.complete(COMPLETE)
    await settle()
    await until(w, 5_000)
    expect(stamped(w)).toBe(true)
    const want = await receiptOf(w, w.clock.now() / 1000)
    expect(text(want.at(-1)!)).toContain('p-resume'.slice(0, 8))
    expect(await closing($, ASKED_MS)).toEqual(expected(want))
    await w.clock.advance(5_000)
    expect(logOf(w)).not.toContain('no receipt')
  })

test('a transcript moved while its turn is billed still gets the receipt',
  async ($, on) => {
    const w = world(on)
    resumed(w)
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
      component: 'AbovePrompt', props: BAND })
    await askLive($, w, true)
    // As leaving a worktree moves the session's transcript to the main
    // checkout's projects folder, between two of the stamp's reads.
    const moved = sessionFile('-main')
    w.files.set(moved, w.files.get(RESUMED)!)
    w.files.delete(RESUMED)
    await until(w, 5_000)
    expect(stamped(w)).toBe(true)
    // On past the band's hold, which the stamp's handler sleeps through.
    await w.clock.advance(5_000)
    expect(logOf(w)).toContain('transcript moved: "' + RESUMED + '" -> "' +
      moved + '"')
    expect(logOf(w)).not.toContain('no receipt')
  })

test('a notification written just before the prompt takes neither its tag nor its receipt',
  async ($, on) => {
    const w = world(on)
    resumed(w)
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
      component: 'AbovePrompt', props: BAND })
    // A task notification queued while idle, written with no turnPosition
    // before the prompt that opens the turn, which a read sees first (seen
    // live 2026-10-21, 1f2a3772 then abfeacea #366).
    grow(w, { message: { content: '<task-notification>\n' +
      '<task-id>a1</task-id>\n<status>completed</status>\n' +
      '</task-notification>' }, origin: { kind: 'task-notification' },
    promptId: 'p-notice', promptSource: 'system',
    timestamp: '2026-08-16T02:19:58Z', type: 'user', userType: 'external' })
    await $.turn.start({ text: ASKED, turnId: 't-resume' })
    await settle()
    expect((lastDoc(w).transcript as Dict).prompt_id).toBe('p-notice')
    grow(w, { message: { content: ASKED }, promptId: 'p-resume',
      promptSource: 'typed', timestamp: '2026-08-16T02:20:00Z',
      turnPosition: { promptIndex: 278, turnIndex: 366 }, type: 'user',
      userType: 'external' })
    await w.clock.advance(10_000)
    await settle()
    expect((lastDoc(w).transcript as Dict).prompt_id).toBe('p-resume')
    const typed = await $.ui.mount({ plugin: 'agentree-statusline',
      surface: 'terminal', component: 'UserMessage',
      props: { text: ASKED, isExpanded: false, origin: { kind: 'composer' } } })
    expect((await tagDrawn(typed)).text).toContain('#366')
    grow(w, ANSWER)
    await $.turn.complete(COMPLETE)
    await settle()
    await until(w, 5_000)
    expect(stamped(w)).toBe(true)
    const want = await receiptOf(w, w.clock.now() / 1000)
    expect(text(want.at(-1)!)).toContain('p-resume'.slice(0, 8))
    await w.clock.advance(5_000)
    expect(logOf(w)).not.toContain('no receipt')
  })

test('a turn the context was compacted in gets its receipt and tag, the ' +
  'compaction billed in it and no receipt of its own', async ($, on) => {
    const w = world(on)
    resumed(w)
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
      component: 'AbovePrompt', props: BAND })
    grow(w, { message: { content: ASKED }, promptId: 'p-resume',
      promptSource: 'typed', timestamp: '2026-08-16T02:20:00Z', type: 'user',
      userType: 'external' })
    await $.turn.start({ text: ASKED, turnId: 't-resume' })
    await settle()
    // The context compacted as the turn opened, its summary written under
    // the turn's prompt (seen live 2026-10-20): the fold gives the
    // compaction a turn of its own, and the answer lands in it.
    grow(w, { compactMetadata: { durationMs: 26, preTokens: 366000,
      trigger: 'auto' }, subtype: 'compact_boundary',
    timestamp: '2026-08-16T02:20:01Z', type: 'system' },
    { isCompactSummary: true, isVisibleInTranscriptOnly: true,
      message: { content: 'This session is being continued from a ' +
        'previous conversation.' }, promptId: 'p-resume',
      timestamp: '2026-08-16T02:19:00Z', type: 'user',
      userType: 'external' })
    await $.turn.complete(COMPLETE)
    await settle()
    await w.clock.settle()
    grow(w, ANSWER)
    await until(w, 5_000)
    expect(stamped(w)).toBe(true)
    const want = await receiptOf(w, w.clock.now() / 1000)
    // 🎤 is the turn, by its tag, the compaction billed in it.
    expect(text(want.find((l) => /🎤 *🏁/u.test(text(l)))!)).toContain(
      ' turn  ' + ASKED.slice(0, 8))
    expect(text(want.at(-1)!)).toContain('p-resume'.slice(0, 8))
    expect(await closing($, ASKED_MS)).toEqual(expected(want))
    await w.clock.advance(5_000)
    expect(logOf(w)).not.toContain('no receipt')
    // An automatic compaction is no typed /compact: the refreshes file it
    // no receipt of its own.
    await w.clock.advance(CONFIG.tickMs)
    expect(compactWrites(w)).toBe(0)
    expect(logOf(w)).not.toContain('/compact receipt')
  })

test('a turn whose records never land logs why and stamps nothing',
  async ($, on) => {
    const w = world(on)
    resumed(w)
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    await askLive($, w, false)
    await until(w, 31_000)
    expect(stamped(w)).toBe(false)
    await blankClosing($, 'Worked', ASKED_MS)
    expect(logOf(w)).toContain('no receipt: the turn was not billed ' +
      'within 30s')
  })
