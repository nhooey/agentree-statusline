// Integration tests: interactive tree presses, agent-panel deduplication,
// Monitor toasts, shell log bands, persisted folds, inbox badges, and GitHub links.
import { expect } from 'claude-code/testing'
import { test } from './budget.ts'
import type { AgentInfo, On } from 'claude-code'
import { NOW } from './fixtures.gen.ts'
import { CWD, NO_GIT_HERE, SESSION, STATE, world } from './world.ts'
import type { Ran, Run, World } from './world.ts'
import { CONFIG } from '../../hooks/config.ts'
import {
  INBOX_SLOTS, inboxFoldDir, inboxFoldLoad,
} from '../../src/inbox_fold.ts'
import { bandLines } from '../../src/band.ts'
import type { Dict } from '../../src/py.ts'
import {
  AGENTS, BAND, BAND_ST, COLS, HIDE, INSET, LIVE, PLACES, SHELL_OUTPUT,
  STATUS, encoder, expected, lastDoc, place, sessionFile, settle, start,
  text, treeRowsOf, withShell,
} from './band_helpers.ts'
import { KID, LISTED, PARENT, resumed } from './receipt_helpers.ts'

// ════════════════════════════════════════════════════════════════════════════
// The tree's presses.
// ════════════════════════════════════════════════════════════════════════════

/** A world whose `$.agent.list()` answers `listed`, as it stands at each
 * ask, and whose `$.ui.view` calls are kept in `views`, each answered as
 * shown. */
function clicking(on: On, listed: AgentInfo[]) {
  const w = world(on)
  const views: Dict[] = []
  on('agent.list', () => ({ value: listed }))
  on('ui.view', ($, e) => {
    views.push({ ...e })
    return { value: {} }
  })
  return { w, views }
}

/** The band above the prompt while a turn runs, mounted, and the rows it
 * should draw under `folds` off the last document. */
async function clickBand($: any, w: World) {
  const band = await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
    component: 'AbovePrompt', props: { ...BAND, isWorking: true } })
  const want = (folds: { [key: string]: boolean }) => expected(
    bandLines(BAND_ST, lastDoc(w), COLS, HIDE, { rate: null,
      phase: 'running', live: LIVE, places: PLACES, ...AGENTS,
      place: 'above', indent: INSET, folds }))
  return { band, want }
}

test('a press on a fold mark folds its row and opens it again', async ($,
  on) => {
  const { w } = clicking(on, [PARENT, KID])
  await start($, w, 'terminal', STATUS)
  const { band, want } = await clickBand($, w)
  const opened = await treeRowsOf(band)
  expect(opened).toEqual(want({}))
  expect(opened.some((r) => /⊟ 🔍 +🟢 Parent/u.test(r.text))).toBe(true)
  expect(opened.some((r) => r.text.includes('Kid'))).toBe(true)
  // Folded: 👶🏻 counts the agent hidden under it, and the band is drawn
  // again at once.
  await band.press({ key: 'fold:p1' })
  const folded = await treeRowsOf(band)
  expect(folded).toEqual(want({ p1: true }))
  expect(folded.some((r) => /⊞ 🔍 +🟢 👶🏻1 Parent/u.test(r.text))).toBe(true)
  expect(folded.some((r) => r.text.includes('Kid'))).toBe(false)
  await band.press({ key: 'fold:p1' })
  expect(await treeRowsOf(band)).toEqual(want({ p1: false }))
  // 🎮 folds the whole tree under it.
  await band.press({ key: 'fold:session' })
  const root = await treeRowsOf(band)
  expect(root.length).toBe(1)
  expect(root[0].text).toMatch(/^ *⊞ 🎮/u)
})

test('a press on a label switches the transcript to its agent, and 🧵 ' +
  'main\'s and 🎤 turn\'s back to the main conversation', async ($, on) => {
  const { w, views } = clicking(on, [PARENT, KID])
  await start($, w, 'terminal', STATUS)
  const { band } = await clickBand($, w)
  const keys: string[] = (await band.findAll({ type: 'Button' }))
    .map((b: { key?: string }) => b.key ?? '')
  // 🎮 has no label to press.
  expect(keys.filter((k) => k.startsWith('view:')).sort())
    .toEqual(['view:c1', 'view:main', 'view:p1', 'view:turn'])
  await band.press({ key: 'view:c1' })
  await band.press({ key: 'view:main' })
  await band.press({ key: 'view:p1' })
  await band.press({ key: 'view:turn' })
  expect(views).toEqual([{ agentId: 'c1' }, {}, { agentId: 'p1' }, {}])
})

// ════════════════════════════════════════════════════════════════════════════
// The agent panel's rows of the agents the band draws.
// ════════════════════════════════════════════════════════════════════════════

/** Whether each agent's row in Claude Code's agent panel reaches core
 * hidden, by the agent's id, as last asked: a hook beneath every
 * plugin's, registered before `world`, whose own hook draws every
 * component and would answer first. */
function panelRows(on: On): Map<string, boolean> {
  const seen = new Map<string, boolean>()
  on('ui.render', { component: 'AgentRow' }, async ($, e, next) => {
    seen.set(e.requestId, e.props.isHidden)
    return next(e)
  })
  return seen
}

/** The agent panel's row of `a` on `surface`, mounted as Claude Code asks
 * for it: shown, among the rows of `PANEL_IDS`. */
const PANEL_IDS = ['p1', 'c1', 'x1']
const mountPanelRow = ($: any,
  a: Pick<AgentInfo, 'id' | 'type' | 'description' | 'status'>,
  surface: 'terminal' | 'desktop' = 'terminal') =>
  $.ui.mount({ plugin: 'agentree-statusline', surface,
    component: 'AgentRow', requestId: a.id,
    props: { ...LISTED, ...a, tokenSamples: [], rowIds: PANEL_IDS,
      isHidden: false } })

// In the panel but in no document the band has read, as an agent started
// since the last read is: not in the band's tree.
const STRAY: AgentInfo = { ...LISTED, tokenSamples: [], id: 'x1',
  type: 'Explore', name: 'Stray', description: 'Not in the tree',
  status: 'running' }

test('the agent panel\'s row of an agent the band\'s tree draws is hidden, ' +
  'and comes back once the tree no longer draws it', async ($, on) => {
    const seen = panelRows(on)
    const { w } = clicking(on, [PARENT, KID])
    await start($, w, 'terminal', STATUS)
    const { band } = await clickBand($, w)
    for (const a of [PARENT, KID, STRAY]) await mountPanelRow($, a)
    expect(Object.fromEntries(seen))
      .toEqual({ p1: true, c1: true, x1: false })
    // Folded under its parent, the kid is no longer drawn: its own row
    // comes back, and goes again once the parent is opened.
    await band.press({ key: 'fold:p1' })
    expect(Object.fromEntries(seen))
      .toEqual({ p1: true, c1: false, x1: false })
    await band.press({ key: 'fold:p1' })
    expect(seen.get('c1')).toBe(true)
  })

test('the agent panel keeps every row while the band is collapsed, under ' +
  'a survey, or left out of the band, and hides them again after',
  async ($, on) => {
    const seen = panelRows(on)
    const { w } = clicking(on, [PARENT, KID])
    await start($, w, 'terminal', STATUS)
    const { band } = await clickBand($, w)
    const rows: { drawn: () => Promise<unknown> }[] = []
    for (const a of [PARENT, KID]) rows.push(await mountPanelRow($, a))
    // The kit draws again what the plugin invalidated as a drawing is
    // next read.
    const now = async () => {
      for (const r of rows) await r.drawn()
      return Object.fromEntries(seen)
    }
    expect(await now()).toEqual({ p1: true, c1: true })
    const drawing = { ...BAND, isWorking: true }
    for (const props of [{ isCollapsed: true }, { hasSurvey: true }]) {
      await band.redraw({ ...drawing, ...props })
      expect(await now()).toEqual({ p1: false, c1: false })
      await band.redraw(drawing)
      expect(await now()).toEqual({ p1: true, c1: true })
    }
  })

test('the agent panel keeps every row while a hook above leaves this ' +
  'plugin\'s row out of the band', {
  // Leaving it out while the world's store holds `left-out`.
  plugins: [{ name: 'other-band', tier: 'prepend', register(on) {
    on('ui.render', { component: 'AbovePromptList' }, async ($, e, next) =>
      next(await $.store.get('left-out') ? { ...e, props: { ...e.props,
        rows: e.props.rows.filter((r) => r.plugin !== 'agentree-statusline') } }
        : e))
  } }],
}, async ($, on) => {
  const seen = panelRows(on)
  const { w } = clicking(on, [PARENT, KID])
  await start($, w, 'terminal', STATUS)
  const { band } = await clickBand($, w)
  const rows: { drawn: () => Promise<unknown> }[] = []
  for (const a of [PARENT, KID]) rows.push(await mountPanelRow($, a))
  const now = async () => {
    for (const r of rows) await r.drawn()
    return Object.fromEntries(seen)
  }
  expect(await now()).toEqual({ p1: true, c1: true })
  w.store.set('left-out', true)
  await band.redraw({ ...BAND, isWorking: true })
  expect(await now()).toEqual({ p1: false, c1: false })
  w.store.delete('left-out')
  await band.redraw({ ...BAND, isWorking: true })
  expect(await now()).toEqual({ p1: true, c1: true })
})

test('between turns the agent panel hides the rows of the agents the band ' +
  'still draws, and of no other', async ($, on) => {
    const seen = panelRows(on)
    const { w } = clicking(on, [PARENT, KID])
    await start($, w, 'terminal', STATUS)
    const { band } = await clickBand($, w)
    await band.redraw({ ...BAND, isWorking: false })
    const rows = await treeRowsOf(band)
    for (const a of [PARENT, KID]) await mountPanelRow($, a)
    expect(seen.get('p1'))
      .toBe(rows.some((r) => r.text.includes('Parent')))
    expect(seen.get('c1')).toBe(rows.some((r) => r.text.includes('Kid')))
  })

test('the agent panel of another surface keeps the rows of the agents ' +
  'this surface\'s band draws', async ($, on) => {
    const seen = panelRows(on)
    const { w } = clicking(on, [PARENT, KID])
    await start($, w, 'terminal', STATUS)
    await clickBand($, w)
    await mountPanelRow($, PARENT, 'desktop')
    expect(seen.get('p1')).toBe(false)
  })

test('agent-panel-dedupe false keeps every row of the agent panel',
  async ($, on) => {
    const seen = panelRows(on)
    const { w } = clicking(on, [PARENT, KID])
    w.files.set(CWD + '/.config/agentree-statusline/config.local.yaml',
      encoder.encode('agent-panel-dedupe: false\n'))
    await start($, w, 'terminal', STATUS)
    const { band } = await clickBand($, w)
    expect((await treeRowsOf(band)).some((r) => r.text.includes('Kid')))
      .toBe(true)
    for (const a of [PARENT, KID]) await mountPanelRow($, a)
    expect(Object.fromEntries(seen)).toEqual({ p1: false, c1: false })
  })

/** The band above the prompt over a session with an open background
 * shell, `bsh1`, and Monitor, `mon1`, mounted; each `$.ui.toast` kept in
 * `toasts`, and each command run in `ran`.  `command` is the shell's,
 * and `viewport` the band's where given. */
async function shellBand($: any, on: On, command?: string,
  viewport?: { columns: number; rows: number; isFullscreen: boolean }) {
  const { w } = clicking(on, [])
  const toasts: Dict[] = []
  const ran: string[] = []
  on('ui.toast', ($, e) => {
    toasts.push({ ...e })
    return { value: undefined }
  })
  on('command.run', ($, e) => {
    ran.push(e.command)
    return {}
  })
  await start($, w, 'terminal',
    withShell(w, '2026-08-16T01:44:00Z', '2026-08-16T01:50:00Z', command))
  const band = viewport === undefined ? (await clickBand($, w)).band
    : await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
      component: 'AbovePrompt', props: { ...BAND, isWorking: true },
      viewport })
  return { w, band, toasts, ran }
}

/** `n` numbered lines, `line 1` on, each ending in a line break. */
const numbered = (n: number) => encoder.encode(Array.from({ length: n },
  (_, i) => 'line ' + (i + 1) + '\n').join(''))

/** The rows of the log band in `rows`: its title, ⤷ first, and the lines
 * after it up to the tree's first row, 🎮's. */
function logBandOf(rows: { text: string }[]): string[] {
  const at = rows.findIndex((r) => r.text.startsWith('⤷'))
  if (at < 0) return []
  const end = rows.findIndex((r, i) => i > at && r.text.includes('🎮'))
  return rows.slice(at, end < 0 ? undefined : end).map((r) => r.text)
}

test('a press on an open Monitor\'s row toasts what the band knows of it, ' +
  'its command and output file too, and runs no command', async ($, on) => {
  const { band, toasts, ran } = await shellBand($, on)
  const keys: string[] = (await band.findAll({ type: 'Button' }))
    .map((b: { key?: string }) => b.key ?? '')
  expect(keys.filter((k) => k.startsWith('task:'))).toEqual(['task:mon1'])
  expect(keys.filter((k) => k.startsWith('log:'))).toEqual(['log:bsh1'])
  await band.press({ key: 'task:mon1' })
  await settle()
  expect(toasts).toEqual([
    { text: '📡 Monitor · 🟢 running · ⌛ 33m · Watch the CI checks · ' +
        '$ make watch · ⤷ ~/tasks/mon1.output',
      timeoutMs: CONFIG.taskToastMs }])
  expect(ran).toEqual([])
})

test('a press on a shell\'s row opens its log band above the tree, its ' +
  'output file\'s last lines under a title naming it, and a second press ' +
  'closes it', async ($, on) => {
  const { w, band, toasts } = await shellBand($, on)
  w.files.set(SHELL_OUTPUT, numbered(30))
  expect(logBandOf(await treeRowsOf(band))).toEqual([])
  await band.press({ key: 'log:bsh1' })
  const rows = await treeRowsOf(band)
  // Half of the 24 rows a band with no viewport takes, the title aside.
  expect(logBandOf(rows)).toEqual(['⤷ ' + SHELL_OUTPUT,
    ...Array.from({ length: 11 }, (_, i) => 'line ' + (20 + i))])
  expect(rows[0].text).toBe('⤷ ' + SHELL_OUTPUT)
  await band.press({ key: 'log:bsh1' })
  expect(logBandOf(await treeRowsOf(band))).toEqual([])
  expect(toasts).toEqual([])
})

test('a shell whose output file is empty shows the file its command\'s ' +
  'last stdout redirect writes to, resolved against the working ' +
  'directory', async ($, on) => {
  const { w, band } = await shellBand($, on,
    'cd build && make docs > some.log 2>&1')
  w.files.set(CWD + '/build/some.log', encoder.encode('one\ntwo\n'))
  await band.press({ key: 'log:bsh1' })
  expect(logBandOf(await treeRowsOf(band)))
    .toEqual(['⤷ ' + CWD + '/build/some.log', 'one', 'two'])
})

test('a shell whose output file is empty and whose command names no file ' +
  'it writes to shows the no-log line', async ($, on) => {
  const { band } = await shellBand($, on)
  await band.press({ key: 'log:bsh1' })
  expect(logBandOf(await treeRowsOf(band))).toEqual(['⤷ no log: its ' +
    'output file is empty and its command names no file it writes to'])
})

test('the log band holds as many of a long log\'s last lines as fit in ' +
  'half the terminal\'s rows, read off its tail alone', async ($, on) => {
  const { w, band } = await shellBand($, on, undefined,
    { columns: COLS, rows: 20, isFullscreen: false })
  w.files.set(SHELL_OUTPUT, numbered(20_000))
  await band.press({ key: 'log:bsh1' })
  expect(logBandOf(await treeRowsOf(band))).toEqual(['⤷ ' + SHELL_OUTPUT,
    ...Array.from({ length: 9 }, (_, i) => 'line ' + (19_992 + i))])
})

/** Whether `rows` draw Parent folded, its kid hidden under it. */
const parentShut = (rows: { text: string }[]) =>
  rows.some((r) => /[├╰]⊞ 🔍.* Parent/u.test(r.text)) &&
  !rows.some((r) => r.text.includes('Kid'))

/** Whether `rows` draw Parent opened, its kid under it. */
const parentOpen = (rows: { text: string }[]) =>
  rows.some((r) => /[├╰]⊟ 🔍.* Parent/u.test(r.text)) &&
  rows.some((r) => r.text.includes('Kid'))

test('an agent that completes while the tree still draws it keeps its ' +
  'fold, and loses it once its row is gone', async ($, on) => {
  const listed = [PARENT, KID]
  const { w } = clicking(on, listed)
  await start($, w, 'terminal', STATUS)
  const { band } = await clickBand($, w)
  await band.press({ key: 'fold:p1' })
  expect(parentShut(await treeRowsOf(band))).toBe(true)
  // The parent completes while its kid runs on: it is still drawn, paused
  // on the kid under it, and stays folded through the refreshes after.
  listed[0] = { ...PARENT, status: 'completed' }
  for (let i = 0; i < 2; i++) {
    await w.clock.advance(CONFIG.tickMs)
    await settle()
  }
  expect(parentShut(await treeRowsOf(band))).toBe(true)
  expect((w.store.get('folds:' + SESSION) as Dict).folds)
    .toEqual({ p1: true })
  // The kid completes too, and neither is drawn: the fold goes, from the
  // store with it.
  listed[1] = { ...KID, status: 'completed' }
  await w.clock.advance(CONFIG.tickMs)
  await settle()
  expect((await treeRowsOf(band)).some((r) => r.text.includes('Parent')))
    .toBe(false)
  expect((w.store.get('folds:' + SESSION) as Dict).folds).toEqual({})
})

// What the test below left in its store, for the tests after it: each
// test loads the plugin afresh, with `$.state` empty, as a restart or a
// `--resume` of the conversation does, so only the store is carried.
let foldsLeft: Map<string, unknown> | null = null

test('a press keeps the folds in the store, under the conversation\'s ' +
  'session id', async ($, on) => {
  const { w } = clicking(on, [PARENT, KID])
  await start($, w, 'terminal', STATUS)
  const { band } = await clickBand($, w)
  await band.press({ key: 'fold:p1' })
  for (const key of ['fold:main', 'fold:main', 'fold:session',
    'fold:session']) {
    await band.press({ key })
  }
  expect(w.store.get('folds:' + SESSION)).toEqual({ session: SESSION,
    folds: { p1: true, main: false, session: false }, saved_at: NOW })
  foldsLeft = new Map(w.store)
})

test('a new session of the same conversation draws the folds the store ' +
  'kept for it', async ($, on) => {
  expect(foldsLeft).not.toBe(null)
  const { w } = clicking(on, [PARENT, KID])
  for (const [k, v] of foldsLeft!) w.store.set(k, v)
  await start($, w, 'terminal', STATUS)
  const { band, want } = await clickBand($, w)
  const rows = await treeRowsOf(band)
  expect(rows).toEqual(want({ p1: true, main: false, session: false }))
  expect(parentShut(rows)).toBe(true)
})

test('a restart whose agents are gone draws 🎮\'s and 🧵\'s folds, and ' +
  'the store lets the agents\' go', async ($, on) => {
  const { w } = clicking(on, [])
  w.store.set('folds:' + SESSION, { session: SESSION,
    folds: { main: true, p1: true }, saved_at: NOW - 86400 })
  await start($, w, 'terminal', STATUS)
  const { band, want } = await clickBand($, w)
  const rows = await treeRowsOf(band)
  expect(rows).toEqual(want({ main: true }))
  expect(rows.some((r) => /⊞ 🧵/u.test(r.text))).toBe(true)
  expect(w.store.get('folds:' + SESSION)).toEqual({ session: SESSION,
    folds: { main: true }, saved_at: NOW })
})

test('a reload from a version that kept the folds in $.state alone keeps ' +
  'them, and gives them to the store', async ($, on) => {
  const { w } = clicking(on, [PARENT, KID])
  // `$.state` holds the folds as a plain map, as that version wrote them,
  // until the plugin writes its own.
  on('state.get', async ($, e: any, next) => {
    const got: any = await next(e)
    const r = got && 'version' in got ? got : got?.value
    return e.plugin === 'agentree-statusline' && e.key === 'folds' &&
      r?.version === 0 ? { value: { value: { p1: true }, version: 0 } }
      : got
  })
  await start($, w, 'terminal', STATUS)
  const { band } = await clickBand($, w)
  expect(parentShut(await treeRowsOf(band))).toBe(true)
  expect(w.store.get('folds:' + SESSION)).toEqual({ session: SESSION,
    folds: { p1: true }, saved_at: NOW })
})

test('another conversation does not draw them', async ($, on) => {
  expect(foldsLeft).not.toBe(null)
  const { w } = clicking(on, [PARENT, KID])
  const entry = foldsLeft!.get('folds:' + SESSION) as Dict
  w.store.set('folds:another-session', { ...entry,
    session: 'another-session' })
  // Under this session's key, but of another session: not read either.
  w.store.set('folds:' + SESSION, { ...entry, session: 'another-session' })
  await start($, w, 'terminal', STATUS)
  const { band, want } = await clickBand($, w)
  const rows = await treeRowsOf(band)
  expect(rows).toEqual(want({}))
  expect(parentOpen(rows)).toBe(true)
})

test('a /resume in the running process draws the resumed ' +
  'conversation\'s folds, and back again the first one\'s', async ($,
  on) => {
  const { w } = clicking(on, [PARENT, KID])
  await start($, w, 'terminal', STATUS)
  const { band } = await clickBand($, w)
  await band.press({ key: 'fold:p1' })
  expect(parentShut(await treeRowsOf(band))).toBe(true)
  // The process switches to another conversation, with none kept.
  const resumed = '/claude/projects/-work/resumed-session.jsonl'
  place(w, sessionFile('-work'), resumed)
  w.session.id = 'resumed-session'
  await w.clock.advance(CONFIG.tickMs)
  await settle()
  expect(parentOpen(await treeRowsOf(band))).toBe(true)
  expect(w.store.has('folds:resumed-session')).toBe(false)
  // And back: the first conversation's folds, from the store.
  w.session.id = SESSION
  await w.clock.advance(CONFIG.tickMs)
  await settle()
  expect(parentShut(await treeRowsOf(band))).toBe(true)
})

test('a session start drops the store\'s folds saved over 31 days ago, ' +
  'and keeps the rest', async ($, on) => {
  const w = world(on)
  const entry = (days: number) => ({ session: 'old-' + days,
    folds: { main: true }, saved_at: NOW - days * 86400 })
  w.store.set('folds:old-40', entry(40))
  w.store.set('folds:old-30', entry(30))
  w.store.set('folds:no-time', { session: 'no-time', folds: {} })
  await start($, w, 'terminal', STATUS)
  expect(w.store.has('folds:old-40')).toBe(false)
  expect(w.store.has('folds:no-time')).toBe(false)
  expect(w.store.get('folds:old-30')).toEqual(entry(30))
})

/** A transcript line holding SendMessage's answer that its message waits
 * for agent `id`, at `ts`. */
const queuedFor = (id: string, ts: string) => JSON.stringify({ type: 'user',
  timestamp: ts, message: { content: [{ type: 'tool_result',
    tool_use_id: 'sm-' + id + ts }] },
  toolUseResult: { success: true,
    message: `Message queued for delivery to ${id} at its next tool round.` },
}) + '\n'

/** An agent's file line holding a message from the main thread taken off
 * its inbox, at `ts`. */
const deliveredAt = (ts: string) => JSON.stringify({ type: 'attachment',
  timestamp: ts, attachment: { type: 'queued_command', prompt: 'more',
    origin: { kind: 'coordinator' } } }) + '\n'

test('an agent with messages waiting draws 📨N, and one whose messages ' +
  'were delivered draws none, the counts saved for a reload', async ($, on) => {
  const { w } = clicking(on, [PARENT, KID])
  const path = sessionFile('-inbox')
  place(w, STATUS, path)
  const dir = path.slice(0, -'.jsonl'.length) + '/subagents/'
  const agent = w.files.get(
    '/fixtures/transcripts/status/agents/subagents/agent-fork1.jsonl')!
  const join = (...parts: (Uint8Array | string)[]) => {
    const bytes = parts.map((p) => typeof p === 'string'
      ? encoder.encode(p) : p)
    const out = new Uint8Array(bytes.reduce((n, b) => n + b.length, 0))
    let at = 0
    for (const b of bytes) {
      out.set(b, at)
      at += b.length
    }
    return out
  }
  // Two sends to the parent, neither delivered; one to the kid, taken
  // off its inbox after.
  w.files.set(path, join(w.files.get(path)!,
    queuedFor('p1', '2026-08-16T01:40:00Z'),
    queuedFor('p1', '2026-08-16T01:40:10Z'),
    queuedFor('c1', '2026-08-16T01:40:20Z')))
  w.files.set(dir + 'agent-p1.jsonl', agent)
  w.files.set(dir + 'agent-c1.jsonl',
    join(agent, deliveredAt('2026-08-16T01:41:00Z')))
  await start($, w, 'terminal', path)
  const { band } = await clickBand($, w)
  const rows = await treeRowsOf(band)
  expect(rows.some((r) => /🔍 +🟢 📨2 Parent/u.test(r.text))).toBe(true)
  const kid = rows.find((r) => r.text.includes('Kid'))
  expect(kid?.text.includes('📨')).toBe(false)
  // Saved as inbox_fold writes it, so a reload reads on from the save.
  const saved = inboxFoldLoad(INBOX_SLOTS.map((n) => {
    const b = w.files.get(inboxFoldDir(STATE, path) + '/' + n)
    return b ? new TextDecoder().decode(b) : null
  }))[0]
  expect(saved.get(path)?.sends.map(([, id]) => id))
    .toEqual(['p1', 'p1', 'c1'])
  expect(saved.get(dir + 'agent-c1.jsonl')?.got.length).toBe(1)
})

/** `$.process.run` in a git repository at CWD on the branch `feat/x`,
 * clean, whose `origin` is `remote`, or none for null. */
function inRepo(remote: string | null) {
  const out = (stdout: string): Ran => ({ ...NO_GIT_HERE, exitCode: 0,
    stdout, stderr: '' })
  return (e: Run): Ran => {
    const a = e.argv.slice(2).join(' ')
    if (a.startsWith('rev-parse --show-toplevel')) {
      return out(CWD + '\n' + CWD + '/.git\nabc1234\n')
    }
    if (a === 'symbolic-ref --short HEAD') return out('feat/x\n')
    if (a === 'diff --quiet HEAD') return out('')
    if (a === 'remote get-url origin' && remote !== null) {
      return out(remote + '\n')
    }
    return NO_GIT_HERE
  }
}

/** The Links the band above the prompt draws while a turn runs, as their
 * addresses and texts, in the world `w`. */
async function linksDrawn($: any, w: World) {
  await start($, w, 'terminal', STATUS)
  const band = await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
    component: 'AbovePrompt', props: { ...BAND, isWorking: true } })
  // A Link's found text leads with its address, the prop it draws as
  // text; what follows is its children's.
  return {
    links: (await band.findAll({ type: 'Link' })).map((l: any) =>
      [l.props.href, l.text.slice(String(l.props.href).length)]),
    rows: await treeRowsOf(band),
    want: expected(bandLines(BAND_ST, lastDoc(w), COLS, HIDE, { rate: null,
      phase: 'running', live: LIVE, places: PLACES, ...AGENTS,
      place: 'above', indent: INSET })),
  }
}

test('🎮\'s 📦 and 🌿 link to the repository on GitHub its origin names, ' +
  'and its branch there', async ($, on) => {
  const w = world(on, inRepo('git@github.com:o/r.git'))
  const { links, rows, want } = await linksDrawn($, w)
  expect(lastDoc(w).github).toBe('https://github.com/o/r')
  expect(links).toEqual([['https://github.com/o/r', '📦work'],
    ['https://github.com/o/r/tree/feat/x', '🌿feat/x']])
  expect(rows).toEqual(want)
  // The origin is asked once a load, not on every refresh.
  await w.clock.advance(CONFIG.tickMs)
  await settle()
  expect(w.runs.filter((a) => a.includes('remote')).length).toBe(1)
})

test('🎮\'s 📦 and 🌿 stay plain for a remote on another host, or none',
  async ($, on) => {
    const w = world(on, inRepo('git@gitlab.com:o/r.git'))
    const { links, rows, want } = await linksDrawn($, w)
    expect(lastDoc(w).github).toBeUndefined()
    expect(links).toEqual([])
    expect(rows).toEqual(want)
    expect(rows[0].text).toMatch(/📦work 🌿feat\/x/u)
  })
