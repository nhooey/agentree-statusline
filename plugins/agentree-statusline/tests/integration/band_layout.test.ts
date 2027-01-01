// Integration tests: running turn clocks, row placement, background shells
// and Monitors, column alignment, truecolour, surveys, band-rule, and band-order.
import { expect } from 'claude-code/testing'
import { test } from './budget.ts'
import type { RenderElement, RenderPropsOf } from 'claude-code'
import { NOW } from './fixtures.gen.ts'
import { CWD, HOME, SESSION, world } from './world.ts'
import type { World } from './world.ts'
import { orderRows } from '../../hooks/session.ts'
import { CONFIG } from '../../hooks/config.ts'
import { settings, visWidth } from '../../src/formatting.ts'
import { accountLine, bandLines, rootDrawn } from '../../src/band.ts'
import type { Dict } from '../../src/py.ts'
import {
  AGENTS, BAND, BAND_ST, COLS, COST, HIDE, INSET, LIVE, OPTIONS, PLACES,
  SHELL_OUTPUT, STATUS, append, bandOrder, bandWant, blankClosing,
  drawPrompt, drawnOf, drawnRows, encoder, expected, footer, lastDoc,
  listRow, logOf, mountBand, mountList, promptTagged, settle, stackedRows,
  start, tagDrawn, text, treeRowsOf, withShell,
} from './band_helpers.ts'
import * as spec from '../../src/spec.ts'

test('a turn running draws the running phase', async ($, on) => {
  const w = world(on)
  await start($, w, 'terminal', STATUS)
  const doc = lastDoc(w)
  const ui = await mountBand($, 'terminal', { ...BAND, isWorking: true })
  const lines = bandWant(BAND_ST, doc, {
    rate: null, phase: 'running', live: LIVE })
  expect(await drawnRows(ui)).toEqual(expected(lines))
  // No blank top row, where Claude Code's `[-]` would stand alone.
  expect((await drawnOf(ui.above)).props?.marginTop).toBeUndefined()
})

test('a running turn\'s ⌛ counts on while no record is written',
  async ($, on) => {
    const w = world(on)
    await start($, w, 'terminal', STATUS)
    const turnClock = async () => {
      const ui = await mountBand($, 'terminal', { ...BAND, isWorking: true })
      const row = (await drawnRows(ui)).find((r) => r.text.includes('🎤'))
      return row?.text.match(/⌛ *(\S+)/)?.[1]
    }
    const before = await turnClock()
    await w.clock.advance(300_000)
    await settle()
    const after = await turnClock()
    expect(before).toBeDefined()
    expect(after).toBeDefined()
    expect(after).not.toBe(before)
  })

test('each row is drawn in its place: the tree of 🎮, 🧵 and 🎤 above ' +
  'the prompt, 💳 alone under the footer line', async ($, on) => {
  const w = world(on)
  await start($, w, 'terminal', STATUS)
  const doc = lastDoc(w)
  const ui = await mountBand($, 'terminal', { ...BAND, isWorking: true })
  const opts = { rate: null, phase: 'running' as const, live: LIVE,
    places: PLACES, ...AGENTS }
  const above = bandLines(BAND_ST, doc, COLS, HIDE,
    { ...opts, place: 'above', indent: INSET })
  const below = bandLines(BAND_ST, doc, COLS, HIDE,
    { ...opts, place: 'footer', inset: INSET })
  // 🎮, then 🧵, and under it 🎤; the fixture's fork ended past
  // finished-within, so it is gone.
  expect([above.length, below.length]).toEqual([3, 0])
  expect(text(above[0])).toMatch(/^ *⊟ 🎮 +📦/u)
  expect(text(above[1])).toMatch(/^ *╰⊟ 🧵/u)
  expect(text(above[2])).toMatch(/^ *   ╰─ 🎤/u)
  expect(await treeRowsOf(ui.above)).toEqual(expected(above))
  // The 💳 row alone under the footer line, a row of its own by default,
  // without the 📦 🌿 🔀 the tree's root draws.
  const rooted = rootDrawn(OPTIONS.rows.session.place,
    OPTIONS.rows.session.live, 'running', HIDE)
  expect(rooted).toBe(true)
  const account = accountLine(BAND_ST, doc, HIDE, COLS - INSET, HOME, 0,
    rooted)
  expect(text(account)).toContain('💳')
  expect(await drawnRows(ui.hint)).toEqual(expected([account]))
  // All of them under the footer line, with every place "footer": the
  // band above the prompt is the engine's.
  w.files.set(CWD + '/.config/agentree-statusline/config.local.yaml',
    encoder.encode('rows:\n  turn: {place: footer}\n' +
      '  agent: {place: footer}\n  session: {place: footer}\n' +
      '  subagents: {live: never}\n'))
  await w.clock.advance(CONFIG.tickMs)
  await settle()
  const footed = await mountBand($, 'terminal', { ...BAND, isWorking: true })
  expect(await footed.above.find({ type: 'Text' })).toBeUndefined()
  expect((await drawnRows(footed)).length).toBe(3)
  expect(logOf(w)).toContain('right-edge 2 (derived)')
})

test('the main thread\'s open background shell is in the document and ' +
  'drawn under 🧵, labelled by its call', async ($, on) => {
  const w = world(on)
  const stamp = '2026-08-16T01:44:00Z'
  const path = withShell(w, stamp)
  await start($, w, 'terminal', path)
  expect((lastDoc(w).agents as Dict).main_background).toEqual([
    { id: 'bsh1', kind: 'bash', label: 'Build the docs',
      start: Date.parse(stamp) / 1000, command: 'make docs ⏎ && open site',
      output: SHELL_OUTPUT }])
  const ui = await mountBand($, 'terminal', { ...BAND, isWorking: true })
  const rows = (await treeRowsOf(ui.above)).map((r) => r.text)
  expect(rows.some((r) => /^ *   [├╰]─ 💻 +🟢 Build the docs /u.test(r)))
    .toBe(true)
})

test('a shell\'s and a Monitor\'s rows draw an agent row\'s columns: the ' +
  'folder and the command short in the names\' column, the last line of ' +
  'their output after it, and ⌛ in its own', async ($, on) => {
  const w = world(on)
  const stamp = '2026-08-16T01:44:00Z'
  const path = withShell(w, stamp, '2026-08-16T01:50:00Z',
    'cd ' + CWD + '/docs && make html 2>&1 | tail -20', '')
  // Its log: the last line with text, a progress line as its carriage
  // returns left it, colour and all, after a blank line.
  w.files.set(SHELL_OUTPUT, encoder.encode('reading sources\n' +
    '\x1b[33mwriting\x1b[0m 10%\rwriting 100%\n\n'))
  await start($, w, 'terminal', path)
  const doc = lastDoc(w).agents as Dict
  expect(doc.cwd).toBe(CWD)
  expect((doc.main_background as Dict[]).map((b) => b.last))
    .toEqual(['writing 100%', 'green'])
  const ui = await mountBand($, 'terminal', { ...BAND, isWorking: true })
  const rows = (await treeRowsOf(ui.above)).map((r) => r.text.trimEnd())
  const shell = rows.find((r) => r.includes('💻'))!
  const monitor = rows.find((r) => r.includes('📡'))!
  expect(shell).toMatch(/💻 +🟢 📂docs make html  writing 100% +⌛ +\S+$/u)
  expect(monitor).toMatch(/📡 +🟢 Watch the CI checks  green +⌛ +\S+$/u)
  // The names and the ⌛ stand in the columns the threads' do.
  const main = rows.find((r) => r.includes('🧵'))!
  const col = (r: string, s: string) => visWidth(r.slice(0, r.indexOf(s)),
    BAND_ST.widths)
  expect(col(shell, '📂')).toBe(col(main, 'main'))
  expect(col(monitor, 'Watch')).toBe(col(main, 'main'))
  expect(col(shell, '⌛')).toBe(col(main, '⌛'))
  expect(col(monitor, '⌛')).toBe(col(main, '⌛'))
})

test('a shell that closed stays drawn, ended, for finished-within, and ' +
  'goes when it runs out with no read in between', async ($, on) => {
  const w = world(on)
  const path = withShell(w, '2026-08-16T01:44:00Z')
  // Its closing notification, 2 s before the clock's now.
  const close = JSON.stringify({ type: 'user',
    timestamp: new Date((NOW - 2) * 1000).toISOString(),
    message: { content: '<task-notification><task-id>bsh1</task-id>' +
      '<status>completed</status></task-notification>' } }) + '\n'
  const was = w.files.get(path)!
  const extra = encoder.encode(close)
  const bytes = new Uint8Array(was.length + extra.length)
  bytes.set(was)
  bytes.set(extra, was.length)
  w.files.set(path, bytes)
  // A window short enough that no tick reads a document before it ends.
  w.files.set(CWD + '/.config/agentree-statusline/config.local.yaml',
    encoder.encode('finished-within: 5\n'))
  await start($, w, 'terminal', path)
  const agents = lastDoc(w).agents as Dict
  expect(agents.main_background).toEqual([])
  expect(agents.main_background_ended).toEqual([{ id: 'bsh1', kind: 'bash',
    label: 'Build the docs', start: Date.parse('2026-08-16T01:44:00Z') / 1000,
    command: 'make docs ⏎ && open site', output: SHELL_OUTPUT,
    end: NOW - 2 }])
  const ui = await mountBand($, 'terminal', { ...BAND, isWorking: true })
  const shell = async () => (await treeRowsOf(ui.above))
    .some((r) => /💻 +⚫ Build the docs/u.test(r.text))
  expect(await shell()).toBe(true)
  // The clock alone moves it on: no document is read before it goes.
  const docs = w.docs.length
  await w.clock.advance(4_000)
  await settle()
  expect(w.docs.length).toBe(docs)
  expect(await shell()).toBe(false)
})

/** Each mark in `row`, a drawn row standing `from` columns in from the
 * terminal's left edge, by the terminal column it starts on; a mark drawn
 * twice is left out. */
function markColumns(row: string, from: number): Map<string, number> {
  const out = new Map<string, number>()
  const twice = new Set<string>()
  let col = from
  for (const ch of Array.from(row)) {
    if (/\p{Extended_Pictographic}/u.test(ch)) {
      if (out.has(ch)) twice.add(ch)
      out.set(ch, col)
    }
    col += visWidth(ch, BAND_ST.widths)
  }
  for (const ch of twice) out.delete(ch)
  return out
}

for (const cols of [80, 120, 160]) {
  test(`🎮 and 🧵 in the tree above the prompt put each cell on one ` +
    `column (${cols} columns)`, async ($, on) => {
    const w = world(on)
    await start($, w, 'terminal', STATUS)
    const ui = await mountBand($, 'terminal',
      { ...BAND, isWorking: true, bodyColumns: cols - 5 })
    const above = await treeRowsOf(ui.above)
    const session = above.find((r) => r.text.includes('🎮'))
    const main = above.find((r) => r.text.includes('🧵'))
    expect(session).toBeDefined()
    expect(main).toBeDefined()
    // The tree's lines are in the labels, so every cell keeps its column
    // at every depth.
    const up = markColumns(session!.text, 0)
    const down = markColumns(main!.text, 0)
    const shared = [...up.keys()].filter((m) => down.has(m) &&
      !['🎮', '🧵', '📨', '📦', '🌿', '🟢'].includes(m))
    expect(shared.length).toBeGreaterThan(1)
    for (const m of shared) expect([m, up.get(m)]).toEqual([m, down.get(m)])
    // Both rows end on one column, the grid's right end.
    expect(visWidth(session!.text.trimEnd(), BAND_ST.widths))
      .toBe(visWidth(main!.text.trimEnd(), BAND_ST.widths))
  })
}

test('where Claude Code draws true colour the band draws the true set',
  async ($, on) => {
    const w = world(on, undefined, false, true,
      { TERM: 'xterm-256color', COLORTERM: 'truecolor' })
    await start($, w, 'terminal', STATUS)
    const doc = lastDoc(w)
    const ui = await mountBand($, 'terminal', { ...BAND, isWorking: true })
    const lines = bandWant(BAND_ST, doc, {
      rate: null, phase: 'running', live: LIVE })
    const rows = await drawnRows(ui)
    expect(rows).toEqual(expected(lines, true))
    expect(rows).not.toEqual(expected(lines))
  })

for (const tmux of [
  { TMUX: '/tmp/t,1,0', TERM: 'screen-256color' } as Record<string, string>,
  { TMUX: '/tmp/t,1,0', TERM: 'tmux-256color', COLORTERM: 'truecolor' },
]) test('under tmux the band draws the 256 set: ' + tmux.TERM,
  async ($, on) => {
    const w = world(on, undefined, false, true, tmux)
    await start($, w, 'terminal', STATUS)
    const doc = lastDoc(w)
    const ui = await mountBand($, 'terminal', { ...BAND, isWorking: true })
    // tmux's own profile, which pads its marks.
    const st = settings(tmux, OPTIONS.markSpacing, OPTIONS.subscriptDecimals,
      OPTIONS.rightEdge)
    expect(st.truecolor).toBe(false)
    const lines = bandWant(st, doc, {
      rate: null, phase: 'running', live: LIVE })
    expect(await drawnRows(ui)).toEqual(expected(lines))
  })

test('a survey above the prompt leaves the band to the engine',
  async ($, on) => {
    const w = world(on)
    await start($, w, 'terminal', STATUS)
    const ui = await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
      component: 'AbovePrompt', props: { ...BAND, hasSurvey: true } })
    expect(await ui.find({ type: 'Text' })).toBeUndefined()
  })

test('a turn ends on a blank closing line', async ($, on) => {
  const w = world(on)
  await start($, w, 'terminal', COST)
  await $.turn.complete({ answer: '', durationMs: 65_000,
    isAborted: false, turnId: 't1', reason: 'answer' })
  await settle()
  await blankClosing($, 'Worked', 65_000)
})

test('above the prompt the rows are plain, and the band logs its widths ' +
  'and its survey', async ($, on) => {
    const w = world(on)
    await start($, w, 'terminal', STATUS)
    await drawPrompt($, 'Go on.', 'prompt-1')
    await $.turn.start({ text: 'Go on.', turnId: 't3' })
    await settle()
    const viewport = { columns: COLS, rows: 40, isFullscreen: false }
    const band = await $.ui.mount({ plugin: 'agentree-statusline',
      surface: 'terminal', component: 'AbovePrompt', viewport,
      props: { ...BAND, isWorking: true } })
    // Above the prompt the tree's fold marks and 🧵's and 🎤's labels
    // take a press, each a plain Button with no hotkey; no row under the
    // footer line takes one.
    const buttons = await band.findAll({ type: 'Button' })
    expect(buttons.map((b) => b.key).sort()).toEqual(['fold:main',
      'fold:session', 'view:main', 'view:turn'])
    expect(buttons.every((b) => b.props?.plain === true &&
      b.props?.hotkey === undefined)).toBe(true)
    expect(await (await footer($)).findAll({ type: 'Button' })).toEqual([])
    expect(logOf(w)).toContain('band: {"bodyColumns":' + (COLS - 5) +
      ',"viewportColumns":' + COLS + ',"isFullscreen":false,' +
      '"hasSurvey":false}')
    // A survey: the band is the engine's, the log says so once, and the
    // footer drawn under it says so too.
    for (let i = 0; i < 2; i++) {
      const held = await $.ui.mount({ plugin: 'agentree-statusline',
        surface: 'terminal', component: 'AbovePrompt', viewport,
        props: { ...BAND, isWorking: true, hasSurvey: true } })
      expect(await held.find({ type: 'Text' })).toBeUndefined()
    }
    expect(logOf(w).split('"hasSurvey":true}').length).toBe(2)
    await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
      component: 'PromptHint', viewport, props: { isDraft: false,
        isWorking: true, hint: '-- INSERT --' } })
    expect(logOf(w)).toMatch(/footer: \[.*,false,true\]/)
  })

test('a prompt from the composer gets its turn tag under it, at no indent',
  async ($, on) => {
    const w = world(on)
    const { tag, typed } = await promptTagged($, w)
    // The account's limits as the turn started, 🪫 alone: the user file
    // hides 🔋 on every scope, `*.plan.five_hour`.
    expect(text(tag)).toContain('p-next  ' + spec.E_ACCT + ' ' +
      spec.E_WEEK + '  63' + spec.E_PCT + '  ' + spec.E_DATE)
    expect(text(tag)).not.toContain(spec.E_SESS)
    // A short prompt has it on a line of its own too, so its 🔻🔖 stacks
    // with the receipt's 🔺🔖, both at no indent.
    expect(await tagDrawn(typed)).toEqual({ beside: false,
      text: text(tag) })
    const other = await $.ui.mount({ plugin: 'agentree-statusline',
      surface: 'terminal', component: 'UserMessage',
      props: { text: 'Go on.', isExpanded: false,
        origin: { kind: 'unclassified' } } as any })
    expect(await drawnRows(other)).toEqual([])
  })

test('🎮 draws the session\'s name off its transcript in its colour, the ' +
  'name /rename wrote last winning', async ($, on) => {
  const w = world(on)
  const path = await start($, w, 'terminal', STATUS)
  const tree = () => bandLines(BAND_ST, lastDoc(w), COLS, HIDE,
    { rate: null, phase: 'running', live: LIVE, places: PLACES, ...AGENTS,
      place: 'above', indent: INSET })
  // No name written yet: 📦 follows 🎮.
  expect(text(tree()[0])).toMatch(/^ *⊟ 🎮 +📦/u)
  append(w, path, [
    { type: 'agent-name', agentName: 'Worker', sessionId: SESSION },
    { type: 'custom-title', customTitle: 'Statusline', sessionId: SESSION },
    { type: 'agent-color', agentColor: 'purple', sessionId: SESSION }])
  await $.turn.start({ text: 'Go on.', turnId: 't3' })
  await settle()
  expect(lastDoc(w).transcript).toMatchObject({ session_name: 'Statusline',
    session_color: 'purple' })
  const root = tree()[0]
  expect(text(root)).toMatch(/^ *⊟ 🎮 +Statusline  📦/u)
  expect(root.find((s) => s.text.includes('Statusline'))!.colour)
    .toBe('F_PUR')
  append(w, path, [
    { type: 'custom-title', customTitle: 'Renamed', sessionId: SESSION }])
  await w.clock.advance(CONFIG.tickMs)
  await settle()
  expect(text(tree()[0])).toMatch(/^ *⊟ 🎮 +Renamed  📦/u)
  expect(text(bandLines(BAND_ST, lastDoc(w), COLS,
    [...HIDE, 'session.workspace.name'], { rate: null, phase: 'running',
      live: LIVE, places: PLACES, ...AGENTS, place: 'above',
      indent: INSET })[0])).not.toContain('Renamed')
})

/** The rule `band-rule` draws as the band's first row above the prompt:
 * `─` across the band's columns, in `colour`, a key of Claude Code's
 * theme. */
const ruleRow = (colour: string) => ({ text: '─'.repeat(BAND.bodyColumns),
  colours: [colour] })

/** The band above the prompt while a turn runs, mounted, with `props`
 * over BAND's. */
async function bandAbove($: any,
  props: Partial<RenderPropsOf['AbovePrompt']> = {}) {
  return $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
    component: 'AbovePrompt', props: { ...BAND, isWorking: true, ...props } })
}

/** The tree's rows the band above the prompt should draw while a turn
 * runs, off the last document. */
function treeWant(w: World) {
  return expected(bandLines(BAND_ST, lastDoc(w), COLS, HIDE, { rate: null,
    phase: 'running', live: LIVE, places: PLACES, ...AGENTS,
    place: 'above', indent: INSET }))
}

test('the band above the prompt opens on a rule in the session\'s ' +
  '/color as Claude Code draws it, and a new /color recolours it',
  async ($, on) => {
    const w = world(on)
    const path = await start($, w, 'terminal', STATUS)
    append(w, path, [
      { type: 'agent-color', agentColor: 'blue', sessionId: SESSION }])
    await w.clock.advance(CONFIG.tickMs)
    await settle()
    expect((lastDoc(w).transcript as Dict).session_color).toBe('blue')
    // The tree under it is drawn at the plugin's clock, which the tick has
    // moved past the document's, so only its rows are counted here.
    const mounted = await bandAbove($)
    const ruled = await drawnRows(mounted)
    expect(ruled[0]).toEqual(ruleRow('blue_FOR_SUBAGENTS_ONLY'))
    expect(ruled.length).toBe(treeWant(w).length + 1)
    // A /color mid-session: the next draw is in the new colour.
    append(w, path, [
      { type: 'agent-color', agentColor: 'pink', sessionId: SESSION }])
    await w.clock.advance(CONFIG.tickMs)
    await settle()
    expect((await drawnRows(mounted))[0])
      .toEqual(ruleRow('pink_FOR_SUBAGENTS_ONLY'))
    // `/color default` takes the colour away: the prompt box's border's.
    append(w, path, [
      { type: 'agent-color', agentColor: 'default', sessionId: SESSION }])
    await w.clock.advance(CONFIG.tickMs)
    await settle()
    expect((await drawnRows(mounted))[0]).toEqual(ruleRow('promptBorder'))
  })

test('with no /color the rule is the prompt box\'s border colour',
  async ($, on) => {
    const w = world(on)
    await start($, w, 'terminal', STATUS)
    expect((lastDoc(w).transcript as Dict).session_color ?? '').toBe('')
    expect(await drawnRows(await bandAbove($)))
      .toEqual([ruleRow('promptBorder'), ...treeWant(w)])
  })

test('band-rule false draws the band with no rule', async ($, on) => {
  const w = world(on)
  w.files.set(CWD + '/.config/agentree-statusline/config.local.yaml',
    encoder.encode('band-rule: false\n'))
  await start($, w, 'terminal', STATUS)
  const rows = await drawnRows(await bandAbove($))
  expect(rows.length).toBeGreaterThan(0)
  expect(rows).toEqual(treeWant(w))
})

test('the rule is drawn only where the band still fits the rows it may ' +
  'take, and not at all where the band draws nothing', async ($, on) => {
    const w = world(on)
    await start($, w, 'terminal', STATUS)
    const tree = treeWant(w)
    const n = tree.length
    const fit = (rows: number) => bandAbove($, { maxRows: rows,
      scroll: { offset: 0, bodyRows: rows } })
    // A row to spare: the rule takes it.
    expect(await drawnRows(await fit(n + 1)))
      .toEqual([ruleRow('promptBorder'), ...tree])
    // None to spare: the tree alone, which fits as it did.
    const full = await drawnRows(await fit(n))
    expect(full).toEqual(tree)
    expect(full.length).toBe(n)
    // Between turns the band draws no row, so no rule either.
    expect(await drawnRows(await bandAbove($, { isWorking: false })))
      .toEqual([])
  })

test('the band above the prompt has this plugin\'s row first in the ' +
  'defaults, the others after it in their order', async ($, on) => {
    world(on)
    const seen = stackedRows(on)
    await mountList($, ['other-band', 'agentree-statusline', 'third-band']
      .map(listRow))
    expect(seen.at(-1))
      .toEqual(['agentree-statusline', 'other-band', 'third-band'])
  })

test('a band whose first row is this plugin\'s, or with none of its, ' +
  'is stacked as it came', async ($, on) => {
    world(on)
    const seen = stackedRows(on)
    for (const order of [['agentree-statusline', 'other-band'],
      ['other-band', 'third-band']]) {
      await mountList($, order.map(listRow))
      expect(seen.at(-1)).toEqual(order)
    }
  })

test('a second plugin\'s row drawn above this plugin\'s in the chain is ' +
  'stacked under it', {
  plugins: [{ name: 'other-band', tier: 'prepend', register(on) {
    on('ui.render', { component: 'AbovePrompt' }, async ($, e) => {
      const { Text } = $.ui.resolve(e)
      return h(Text, { key: 'other' }, 'the other row') as RenderElement
    })
  } }],
}, async ($, on) => {
  const w = world(on)
  const seen = stackedRows(on)
  await start($, w, 'terminal', STATUS)
  await bandAbove($)
  // The kit's own row, the test's, is stacked after them.
  expect(seen.at(-1)?.slice(0, 2)).toEqual(['agentree-statusline',
    'other-band'])
})

test('band-order stacks the rows of the plugins it names first, in its ' +
  'order, and every other row after them in the order it came',
  async ($, on) => {
    const w = world(on)
    bandOrder(w, ['other-band', 'agentree-statusline'])
    const seen = stackedRows(on)
    await mountList($, ['third-band', 'agentree-statusline', 'other-band',
      'fourth-band'].map(listRow))
    expect(seen.at(-1)).toEqual(['other-band', 'agentree-statusline',
      'third-band', 'fourth-band'])
  })

test('band-order passes over a plugin that draws no row, and stacks a ' +
  'second plugin\'s row in the chain over this plugin\'s', {
  plugins: [{ name: 'other-band', tier: 'prepend', register(on) {
    on('ui.render', { component: 'AbovePrompt' }, async ($, e) => {
      const { Text } = $.ui.resolve(e)
      return h(Text, { key: 'other' }, 'the other row') as RenderElement
    })
  } }],
}, async ($, on) => {
  const w = world(on)
  bandOrder(w, ['no-such-band', 'other-band', 'agentree-statusline'])
  const seen = stackedRows(on)
  await start($, w, 'terminal', STATUS)
  await bandAbove($)
  expect(seen.at(-1)?.slice(0, 2)).toEqual(['other-band',
    'agentree-statusline'])
})

test('an empty band-order hands the band\'s rows on as they came',
  async ($, on) => {
    const w = world(on)
    bandOrder(w, [])
    const seen = stackedRows(on)
    await mountList($, ['other-band', 'agentree-statusline', 'third-band']
      .map(listRow))
    expect(seen.at(-1))
      .toEqual(['other-band', 'agentree-statusline', 'third-band'])
  })

test('orderRows moves the named plugins\' rows to the front in the ' +
  'order\'s order, each row the same one once, and hands back the rows ' +
  'themselves where nothing moves', async () => {
    const [a, ours, b, ours2] =
      ['a', 'agentree-statusline', 'b', 'agentree-statusline'].map(listRow)
    const moved = orderRows([a, ours, b, ours2], ['b', 'agentree-statusline'])
    expect(moved.length).toBe(4)
    expect(moved[0] === b && moved[1] === ours && moved[2] === ours2 &&
      moved[3] === a).toBe(true)
    // A name with no row is passed over, and a name given twice moves its
    // rows once.
    const twice = orderRows([a, ours], ['none', 'agentree-statusline',
      'agentree-statusline'])
    expect(twice.length === 2 && twice[0] === ours && twice[1] === a)
      .toBe(true)
    for (const [rows, order] of [[[ours, a, b], ['agentree-statusline']],
      [[a, b], ['agentree-statusline']], [[], ['a']], [[b, a], []],
      [[a, b], ['a', 'b']], [[a, b], ['none', 'a']]] as const) {
      expect(orderRows(rows, order) === rows).toBe(true)
    }
  })

test('a turn started with no plan reading has no 💳 on its tag',
  async ($, on) => {
    const w = world(on)
    // The tracker's store gone: the usage source has no reading.
    w.files.delete('/tracker.plist')
    const { doc, tag, typed } = await promptTagged($, w)
    expect((doc.limits as Dict).weekly_pct ?? null).toBe(null)
    expect(text(tag)).toContain('p-next  ' + spec.E_DATE)
    expect(text(tag)).not.toContain(spec.E_ACCT)
    expect(await tagDrawn(typed)).toEqual({ beside: false,
      text: text(tag) })
  })
