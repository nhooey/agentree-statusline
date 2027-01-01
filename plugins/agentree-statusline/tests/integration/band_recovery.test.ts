// Integration tests: missed receipt recovery on load, rewound/replaced
// prompts, live project-local config reload, and read timeout/throw recovery.
import { expect } from 'claude-code/testing'
import { test } from './budget.ts'
import { NOW } from './fixtures.gen.ts'
import { yamlOption } from '../../src/yaml.ts'
import { CWD, SESSION, USER_FILE, world } from './world.ts'
import type { World } from './world.ts'
import { startKey } from '../../hooks/session.ts'
import { receiptKey } from '../../hooks/receipts.ts'
import { CONFIG } from '../../hooks/config.ts'
import {
  _recordsOf, agentRecordsOf, turnsOf,
} from '../../src/claude_records.ts'
import { startLine, turnKey } from '../../src/receipt.ts'
import type { Dict } from '../../src/py.ts'
import {
  BAND, BAND_ST, HIDE, LIVE, LOCAL, bandWant, bytesOf, drawnRows, encoder,
  expected, labelIn, lastDoc, listRow, logOf, mountBand, mountList,
  readingsOf, settle, stackedRows, statusOf, tagDrawn, text,
} from './band_helpers.ts'
import {
  ANSWER, ASKED, ASKED_MS, COMPLETE, RESUMED, askAndAnswer, askLive, closing,
  grow, resumed, stamped, until,
} from './receipt_helpers.ts'

/** The records Claude Code writes once a turn's answer is done: its Stop
 * hooks' summary, then the turn's clock, which its closing line is drawn
 * with. */
const TURN_DONE = [
  { isSidechain: false, subtype: 'stop_hook_summary', type: 'system',
    timestamp: '2026-08-16T02:20:05.100Z' },
  { durationMs: ASKED_MS, isSidechain: false, subtype: 'turn_duration',
    type: 'system', timestamp: '2026-08-16T02:20:05.200Z' },
]

/** The turn askAndAnswer runs, written whole to the transcript before the
 * plugin's load sees it, as a reload just after its end finds it. */
function answered(w: World) {
  resumed(w)
  grow(w, { message: { content: ASKED }, promptId: 'p-resume',
    promptSource: 'typed', timestamp: '2026-08-16T02:20:00Z', type: 'user',
    userType: 'external' }, ANSWER, ...TURN_DONE)
}

/** How many times the plugin filed a receipt for a closing line. */
function filedCount(w: World): number {
  return w.stored.filter((k) => k.startsWith('receipt-at:')).length
}

test('a load stamps the last finished turn its turn.complete never stamped',
  async ($, on) => {
    const w = world(on)
    answered(w)
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    await until(w, 5_000)
    expect(w.store.has('receipt-at:' + ASKED_MS)).toBe(true)
    expect(logOf(w)).toContain('receipt stamped on load: "' +
      'p-resume'.slice(0, 8) + '"')
    expect(logOf(w)).not.toContain('no receipt')
    await w.clock.advance(5_000)
    expect(filedCount(w)).toBe(1)
  })

test('a load that stamps a missed receipt holds the turn\'s rows until ' +
  'it is stamped, and a second more', async ($, on) => {
    const w = world(on)
    answered(w)
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    const mount = () => mountBand($, 'terminal', BAND)
    expect((await drawnRows(await mount())).length).toBeGreaterThan(0)
    await until(w, 5_000)
    expect(stamped(w)).toBe(true)
    // Stamped, the rows stay a second more.
    expect((await drawnRows(await mount())).length).toBeGreaterThan(0)
    await w.clock.advance(CONFIG.receiptHoldMs)
    await settle()
    expect(await drawnRows(await mount())).toEqual([])
  })

test('a load stamps nothing for a last turn already stamped',
  async ($, on) => {
    const w = world(on)
    answered(w)
    const records = _recordsOf(bytesOf(w, RESUMED))
    const readings = readingsOf(w, RESUMED)
    const turns = turnsOf(records, (s) => agentRecordsOf(readings, s, null),
      null, new Map(), labelIn(w))
    w.store.set(receiptKey(SESSION, turnKey(turns)), true)
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    await until(w, 5_000)
    expect(stamped(w)).toBe(false)
    expect(logOf(w)).not.toContain('receipt stamped on load')
  })

test('a load stamps nothing while the last turn is still running',
  async ($, on) => {
    const w = world(on)
    // A turn before it finished, then a prompt with no clock after it.
    answered(w)
    grow(w, { message: { content: 'And again.' }, promptId: 'p-running',
      promptSource: 'typed', timestamp: '2026-08-16T02:21:00Z',
      type: 'user', userType: 'external' })
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    await until(w, 5_000)
    expect(stamped(w)).toBe(false)
    expect(logOf(w)).not.toContain('receipt stamped on load')
  })

test('a load moves receipt-owed: keys out of the receipts index into receipt-owed',
  async ($, on) => {
    const w = world(on)
    w.store.set('receipts', ['receipt:aaa', 'receipt-owed:sess0',
      'receipt-owed:sess1', 'receipt-at:1000', 'receipt-owed:sess2',
      'receipt-owed:sess1'])
    w.store.set('receipt-owed', ['receipt-owed:sess0'])
    w.store.set('receipt-owed:sess1', ['agent-1'])
    w.store.set('receipt-owed:sess2', ['agent-2'])
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    expect(w.store.get('receipts')).toEqual(['receipt:aaa', 'receipt-at:1000'])
    expect(w.store.get('receipt-owed')).toEqual([
      'receipt-owed:sess0', 'receipt-owed:sess1', 'receipt-owed:sess2',
    ])
    expect(w.store.get('receipt-owed:sess1')).toEqual(['agent-1'])
    expect(w.store.get('receipt-owed:sess2')).toEqual(['agent-2'])
  })

test('a turn.complete arriving with the load stamps its turn once',
  async ($, on) => {
    const w = world(on)
    answered(w)
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await $.turn.complete(COMPLETE)
    await settle()
    await until(w, 5_000)
    expect(w.store.has('receipt-at:' + ASKED_MS)).toBe(true)
    await w.clock.advance(5_000)
    await settle()
    expect(filedCount(w)).toBe(1)
    expect(logOf(w)).not.toContain('no receipt')
  })

/** A prompt sent before it was finished, as the transcript held it live
 * (session 4b531313, 2026-10-20, prompt 8d8ad942): the prompt in turn slot
 * 320, its attachment, two requests and no reply; then, `replaced`, the
 * full prompt in the same slot under the same parent. */
function rewound(w: World, replaced: boolean) {
  const at = { promptIndex: 250, turnIndex: 320 }
  if (!replaced) {
    grow(w, { message: { content: 'Blocked:' }, parentUuid: 'u-before',
      promptId: 'p-cut', promptSource: 'typed',
      timestamp: '2026-08-16T02:20:00Z', turnPosition: at, type: 'user',
      userType: 'external', uuid: 'u-cut' },
    { attachment: { type: 'total_tokens_reminder' }, parentUuid: 'u-cut',
      timestamp: '2026-08-16T02:20:00Z', type: 'attachment',
      uuid: 'u-cut-att' },
    { querySource: 'repl_main_thread', timestamp: '2026-08-16T02:20:00Z',
      type: 'api-request' },
    { lastPrompt: 'Blocked:', leafUuid: 'u-cut-att', type: 'last-prompt' },
    { querySource: 'repl_main_thread', timestamp: '2026-08-16T02:20:01Z',
      type: 'api-request' })
    return
  }
  grow(w, { message: { content: 'Blocked:\n1. Y' }, parentUuid: 'u-before',
    promptId: 'p-full', promptSource: 'typed',
    timestamp: '2026-08-16T02:22:00Z', turnPosition: at, type: 'user',
    userType: 'external', uuid: 'u-full' })
}

test('a prompt rewound before any reply logs that it billed nothing, at once',
  async ($, on) => {
    const w = world(on)
    resumed(w)
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    rewound(w, false)
    await $.turn.start({ text: 'Blocked:', turnId: 't-cut' })
    await settle()
    // Interrupted: nothing counted, so no usage.
    await $.turn.complete({ answer: '', durationMs: 2_000, isAborted: true,
      turnId: 't-cut', reason: 'aborted' })
    await settle()
    await until(w, 2_000)
    expect(stamped(w)).toBe(false)
    expect(logOf(w)).toContain('no receipt: the turn billed nothing ' +
      '(interrupted): "p-cut"')
    await w.clock.advance(31_000)
    expect(logOf(w)).not.toContain('not billed within')
    expect(logOf(w).split('no receipt').length).toBe(2)
  })

test('a prompt replaced in its turn slot logs that it billed nothing',
  async ($, on) => {
    const w = world(on)
    resumed(w)
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    rewound(w, false)
    await $.turn.start({ text: 'Blocked:', turnId: 't-cut' })
    await settle()
    // An end that says nothing of the interrupt: the transcript tells,
    // once the full prompt takes the slot.
    await $.turn.complete({ answer: '', durationMs: 2_000, isAborted: false,
      turnId: 't-cut', reason: 'answer' })
    await settle()
    await until(w, 5_000)
    expect(logOf(w)).not.toContain('no receipt')
    rewound(w, true)
    await until(w, 2_000)
    expect(stamped(w)).toBe(false)
    expect(logOf(w)).toContain('no receipt: the turn billed nothing ' +
      '(replaced): "p-cut"')
    await w.clock.advance(31_000)
    expect(logOf(w)).not.toContain('not billed within')
  })

/** All three places drawn for the turn askAndAnswer ran: the band over
 * the last document and the start line under the prompt, each against the
 * src/ functions over the same bytes, and the blank closing line. */
async function drewAll($: any, w: World) {
  const doc = lastDoc(w)
  expect((doc.transcript as Dict).prompt_id).toBe('p-resume')
  // The transcript as read straight off its bytes.  Not the whole
  // document: by now the usage reading comes from the cache the first
  // refresh wrote, which carries its scope fields, where a fresh reading
  // does not.
  const want = await statusOf(w, RESUMED, doc.rate as number | null)
  expect(JSON.parse(JSON.stringify(doc.transcript)))
    .toEqual(JSON.parse(JSON.stringify(want.transcript)))
  const st = BAND_ST

  const mount = () => mountBand($, 'terminal', BAND)
  // The band drawn as of now, its clocks moved on as the plugin moves them.
  const shown = (phase: 'running' | 'done') => {
    const now = Math.max(Number((doc.clock as Dict).now),
      w.clock.now() / 1000)
    return bandWant(st, { ...doc, clock: { ...(doc.clock as Dict), now } },
      { rate: null, phase, live: LIVE })
  }
  // The turn has ended, but until its receipt is stamped, and a second
  // more, the band keeps its 🎤 and 🎮 rows.
  expect(await drawnRows(await mount())).toEqual(expected(shown('running')))
  await until(w, 5_000)
  expect(stamped(w)).toBe(true)
  await w.clock.advance(1_000)
  // Then nothing: the receipt has stamped 🧵 with 🎤 and 🎮.
  expect(shown('done')).toEqual([])
  expect(await drawnRows(await mount())).toEqual([])

  const tag = startLine(BAND_ST, doc, HIDE)
  expect(tag.length).toBeGreaterThan(0)
  expect(w.store.get(startKey(ASKED))).toBeDefined()
  const typed = await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
    component: 'UserMessage', props: { text: ASKED, isExpanded: false,
      origin: { kind: 'composer' } } })
  expect(await tagDrawn(typed)).toEqual({ beside: false, text: text(tag) })

  // The receipt the hold waited for: its three rows, a blank row and its
  // tag line on the closing line.
  expect((await closing($, ASKED_MS)).length).toBe(5)
}

test('a resumed session whose first turn calls no tool draws all three',
  async ($, on) => {
    const w = world(on)
    resumed(w)
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    await askAndAnswer($, w)
    await drewAll($, w)
    expect(logOf(w)).toContain('started by session.start in "' + CWD + '"')
  })

for (const indexed of [true, false]) {
  test('a turn that completes before any read sees its prompt files its ' +
    'start line from a read during the hold, through refresh (record ' +
    (indexed ? 'with' : 'without') + ' a turn index)', async ($, on) => {
    const w = world(on)
    resumed(w)
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    // askAndAnswer's turn, and the read turn.start begins held open until
    // the turn has ended.
    grow(w, { message: { content: ASKED }, promptId: 'p-resume',
      promptSource: 'typed', timestamp: '2026-08-16T02:20:00Z', type: 'user',
      userType: 'external',
      ...(indexed ? { turnPosition: { turnIndex: 7 } } : {}) }, ANSWER)
    w.usage.hung = []
    await $.turn.start({ text: ASKED, turnId: 't-resume' })
    await settle()
    expect(w.usage.hung.length).toBeGreaterThan(0)
    await $.turn.complete(COMPLETE)
    await settle()
    expect(w.store.get(startKey(ASKED))).toBeUndefined()
    const held = w.usage.hung
    w.usage.hung = undefined
    for (const answer of held) answer()
    await settle()
    await until(w, 5_000)
    expect(stamped(w)).toBe(true)
    expect((lastDoc(w).transcript as Dict).prompt_id).toBe('p-resume')
    expect(w.store.get(startKey(ASKED))).toBeDefined()
    const tag = startLine(BAND_ST, lastDoc(w), HIDE)
    const typed = await $.ui.mount({ plugin: 'agentree-statusline',
      surface: 'terminal', component: 'UserMessage', props: { text: ASKED,
        isExpanded: false, origin: { kind: 'composer' } } })
    expect(await tagDrawn(typed)).toEqual({ beside: false, text: text(tag) })
  })
}

// The project's local file the acceptance check writes
// (config-merge.md, "Acceptance"): 🎤, 🤖 and 🎮 kept under the footer
// line between turns, and stamped into the transcript too.
const KEPT_AND_STAMPED = 'rows:\n' +
  '  turn:    {live: always, transcript: true}\n' +
  '  agent:   {live: always, transcript: true}\n' +
  '  session: {live: always, transcript: true}\n'

test('a project file found on the tick keeps the rows and stamps them, ' +
  'with no reload', async ($, on) => {
  const w = world(on)
  resumed(w)
  await $.session.start({ cwd: CWD, surface: 'terminal',
    isInteractive: true })
  await settle()
  await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
    component: 'AbovePrompt', props: BAND })
  expect(logOf(w)).toContain(`config from "${CWD}": user "${USER_FILE}"` +
    ' (usage-source, hide, rows)')
  // The file comes after the session's start; the tick's next look at the
  // files reads it.
  w.files.set(LOCAL, encoder.encode(KEPT_AND_STAMPED))
  await w.clock.advance(CONFIG.tickMs)
  await settle()
  expect(logOf(w)).toContain(`config from "${CWD}": project-local ` +
    `"${LOCAL}" (rows); user "${USER_FILE}" (usage-source, hide, rows)`)
  expect(logOf(w)).toContain('config options: ' +
    'usage-source "claude-usage-tracker" (user); right-edge 5 (derived); ' +
    'hide ' + yamlOption(HIDE) + ' (user); rows.turn.live "always" (project-local); ' +
    'rows.turn.transcript true (project-local); ' +
    'rows.agent.live "always" (project-local); ' +
    'rows.agent.transcript true (project-local); ' +
    'rows.session.live "always" (project-local); ' +
    'rows.session.transcript true (project-local)')
  await askLive($, w, true)
  await until(w, 5_000)
  expect(stamped(w)).toBe(true)
  await w.clock.advance(1_000)
  // The turn is done, and the band keeps all three rows.
  const doc = lastDoc(w)
  const now = Math.max(Number((doc.clock as Dict).now), w.clock.now() / 1000)
  const kept = bandWant(BAND_ST, { ...doc, clock: { ...(doc.clock as Dict),
    now } }, { rate: null, phase: 'done',
    live: { turn: 'always', agent: 'always', session: 'always' } })
  expect(kept.length).toBe(3)
  expect(await drawnRows(await mountBand($, 'terminal', BAND)))
    .toEqual(expected(kept))
  // And the receipt stamps all three too: three rows, a blank row and the
  // tag line.
  expect((await closing($, ASKED_MS)).length).toBe(5)
  // A good file: no notice in the transcript.
  expect(w.logged.filter((l) => l.includes('config'))).toEqual([])
})

test('a bad value in a file is logged, noticed once, and its default kept',
  async ($, on) => {
    const w = world(on)
    resumed(w)
    w.files.set(LOCAL, encoder.encode('rows:\n  turn:\n    live: allways\n'))
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    const warning = `"${LOCAL}": "rows.turn.live" must be one of "never", ` +
      '"running", "always" (did you mean "always"?); skipped'
    expect(logOf(w)).toContain('config: ' + warning)
    expect(w.logged).toEqual(['config ' + warning])
    // Another session's start, and a tick: the file is as it was, so no
    // second read and no second notice.
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await w.clock.advance(CONFIG.tickMs)
    await settle()
    expect(w.logged.length).toBe(1)
    expect(logOf(w).split('config: ' + warning).length - 1).toBe(1)
    // 🎤 as the layer under the file has it, "running": gone once the
    // turn ends.
    await askLive($, w, true)
    await until(w, 5_000)
    await w.clock.advance(1_000)
    expect(await drawnRows(await mountBand($, 'terminal', BAND)))
      .toEqual([])
  })

test('a band-order with an entry not a string, or a name given twice, is ' +
  'logged and the defaults\' order kept', async ($, on) => {
    const w = world(on)
    const seen = stackedRows(on)
    const bad: [string, string][] = [
      ['band-order: [other-band, 1]\n', 'must be a list of strings'],
      ['band-order:\n  - other-band\n  - agentree-statusline\n' +
        '  - other-band\n', 'names "other-band" more than once'],
    ]
    for (const [i, [text, why]] of bad.entries()) {
      w.files.set(LOCAL, encoder.encode(text))
      // A new modification time, so the next start reads the file again.
      w.mtimes.set(LOCAL, NOW * 1000 + i + 1)
      await $.session.start({ cwd: CWD, surface: 'terminal',
        isInteractive: true })
      await settle()
      expect(logOf(w))
        .toContain(`config: "${LOCAL}": "band-order" ${why}; skipped`)
      await mountList($, ['other-band', 'agentree-statusline'].map(listRow))
      expect(seen.at(-1)).toEqual(['agentree-statusline', 'other-band'])
    }
  })

test('a turn before any session.start still draws all three',
  async ($, on) => {
    const w = world(on)
    resumed(w)
    await askAndAnswer($, w)
    await drewAll($, w)
    // The first event started the load's tick, and said so.
    expect(logOf(w)).toContain('started by turn.start')
  })

test('a read that never ends is dropped and logged after its limit, and ' +
  'the next one draws', async ($, on) => {
    const w = world(on)
    resumed(w)
    w.usage.hung = []
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    expect(w.docs.length).toBe(0)
    await w.clock.advance(CONFIG.readLimitMs)
    await settle()
    expect(logOf(w)).toMatch(new RegExp('refresh: no status document: ' +
      '.*the status document still running after ' +
      CONFIG.readLimitMs / 1000 + 's, dropped'))
    expect(w.docs.length).toBe(0)
    // The asks held are answered, and the next read draws.
    const late = w.usage.hung!
    w.usage.hung = undefined
    for (const answer of late) answer()
    await settle()
    await askAndAnswer($, w)
    expect((lastDoc(w).transcript as Dict).prompt_id).toBe('p-resume')
  })

test('a refresh that throws is logged, and the next one draws',
  async ($, on) => {
    const w = world(on, undefined, true)
    resumed(w)
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    // The start's reads failed: nothing filed, and the log says why, in
    // its file and in the debug log.
    expect(w.docs.length).toBe(0)
    const why = /refresh: no status document: .*usage unavailable/
    expect(logOf(w)).toMatch(why)
    expect(w.debug.some((l) => why.test(l))).toBe(true)
    w.usage.down = false
    await askAndAnswer($, w)
    await drewAll($, w)
  })
