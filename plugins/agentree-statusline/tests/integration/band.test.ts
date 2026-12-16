// The plugin in the engine's test harness: each place it draws, from fixture
// transcripts, against the pure functions it draws with.
//
//   bash plugins/agentree-statusline/scripts/plugin-test.sh
//
// The harness runs the plugin in its own runtime with nothing beneath it, so
// these tests stand for the engine, through `world` (tests/integration/world.ts).
// Each test then works out what the plugin should have drawn from the same
// bytes, with the src/ functions alone and no `$`: the records parsed
// straight off the fixture, the reading straight off the tracker store,
// and the document, rows and spans from those.  The drawn text and each
// span's colour must match.  That proves the edges (that `$.fs` was read
// as the bytes are), the filing (the start line's trip through `$.store`)
// and the drawing (spans to Text); the documents themselves are proven
// against the committed ones by test/claude.test.ts.  The receipt, which the plugin
// writes rather than draws, is checked as the `$.ui.log` lines it sends,
// against receiptLines over the same bytes.
import { expect } from 'claude-code/testing'
import { BUDGET_MS, test } from './budget.ts'
import type {
  AgentInfo, On, RenderElement, RenderPropsOf,
} from 'claude-code'

import { CALIB, NOW, TRACKER } from './fixtures.gen.ts'
import { partOf, partOfRun } from '../../hooks/engine.ts'
import { merge as mergeConfig, optionsOf } from '../../src/config.ts'
import { yamlFlow, yamlOption } from '../../src/yaml.ts'
import type { Flowable } from '../../src/yaml.ts'
import { DEFAULTS } from './defaults.ts'
import {
  CWD, HOME, MODEL, NO_GIT_HERE, SESSION, STATE, USER_FILE, USER_SETTINGS,
  WINDOW, world,
} from './world.ts'
import type { Ran, Run, World } from './world.ts'
import { orderRows, startKey } from '../../hooks/session.ts'
import {
  agentRunsKey, receiptCompactsKey, receiptKey,
} from '../../hooks/receipts.ts'
import { partsOf } from '../../hooks/draw.tsx'
import { drawingNote, ioText } from '../../hooks/profile.ts'
import { LOG_NAME } from '../../hooks/log.ts'
import { CONFIG } from '../../hooks/config.ts'

import {
  _readAgentBytes, _recordsOf, agentLabelOf, agentRecordsOf, foldAgentBytes,
  newAgentFold, readPayload, transcriptOf, turnsOf,
} from '../../src/claude_records.ts'
import {
  agentFoldText, FOLD_CHECK_BYTES as AGENT_CHECK_BYTES, foldDir, slotNames,
  tailDigest,
} from '../../src/agent_fold.ts'
import type { AgentEta, AgentReading } from '../../src/claude_records.ts'
import {
  foldLoad, foldMain, foldMeta, foldSave, newMainFold, partName,
} from '../../src/main_fold.ts'
import type { FoldMeta, MainFold } from '../../src/main_fold.ts'
import { INBOX_SLOTS, inboxFoldDir, inboxFoldLoad } from '../../src/inbox_fold.ts'
import { statePath } from '../../src/state.ts'
import {
  _windowCostsFiles, _windowCostsText, seedLimitsSnapshot,
} from '../../src/claude_calib.ts'
import {
  configAccountOf, plistLoads, prepareClaudeReading, statusSourceContext,
  trackerReading,
} from '../../src/claude_sources.ts'
import { cacheName, trackerV1 } from '../../src/sources.ts'
import type { Store } from '../../src/sources.ts'
import {
  baseLimits, costFigures, statusFigures, windowFor,
} from '../../src/claude.ts'
import { NO_GIT, P_CR, P_OUT } from '../../src/claude_records.ts'
import { settings, visWidth } from '../../src/formatting.ts'
import {
  ROW_NAMES, accountLine, bandLines, bandRows, rootDrawn,
} from '../../src/band.ts'
import {
  agentRunLines, agentRunRecords, agentRunRow, agentRunWindow, compactRow,
  inTurns, receiptLines, receiptTurn, rowLines, stampedOf, startLine,
  turnKey, withEngineDuration,
} from '../../src/receipt.ts'
import type { Span } from '../../src/spans.ts'
import * as spec from '../../src/spec.ts'
import type { Dict } from '../../src/py.ts'
import {
  backoffAfter, nativeWeek, PLAN_USAGE_RECHECK_GAP, readingWeek, recheckDue,
  retryAfter, weekKey, weeksDisagree,
} from '../../hooks/plan_usage.ts'
import { claudeOauthReading } from '../../src/sources.ts'
import { TRACKER_NO_PROFILES } from '../../hooks/usage.ts'
import { credentialOf } from '../../hooks/edges.ts'

const COLS = 150
// The options the plugin draws with here: the user file over the defaults.
const OPTIONS = optionsOf(mergeConfig([{ name: 'user', path: USER_FILE,
  mtimeMs: 0, values: USER_SETTINGS }], [], DEFAULTS))
const HIDE = OPTIONS.hide
// When the band draws each row, and the rows the receipt stamps.
const LIVE = { turn: OPTIONS.rows.turn.live, agent: OPTIONS.rows.agent.live,
  session: OPTIONS.rows.session.live }
const STAMPED = ROW_NAMES.filter((r) => OPTIONS.rows[r].transcript)
// Where the band draws each row.
const PLACES = { turn: OPTIONS.rows.turn.place,
  agent: OPTIONS.rows.agent.place, session: OPTIONS.rows.session.place }
// When the band's tree draws the subagents, and how long a finished one
// stays.
const AGENTS = { agents: OPTIONS.rows.subagents.live,
  linger: OPTIONS.finishedWithin }
// How far in every row starts, above the prompt, under the footer line and
// in the receipt.
const INSET = OPTIONS.hintInset
// The settings the band is drawn under: its right edge, right-edge,
// derived from rows.*.place, and the receipt's, which stacks on the band.
const BAND_ST = settings({}, OPTIONS.markSpacing, OPTIONS.subscriptDecimals,
  OPTIONS.rightEdge)
const encoder = new TextEncoder()

/** The band's rows as mountBand draws them: those rows.<row>.place puts
 * above the prompt, indented hint-inset columns, then those it puts under
 * the footer line, drawn hint-inset columns narrower there. */
function bandWant(st: ReturnType<typeof settings>, fig: Dict,
  opts: { rate: number | null; phase: 'running' | 'done';
    live: typeof LIVE }): Span[][] {
  return [
    ...bandLines(st, fig, COLS, HIDE, { ...opts, ...AGENTS, place: 'above',
      places: PLACES, indent: INSET }),
    ...bandLines(st, fig, COLS, HIDE, { ...opts, ...AGENTS, place: 'footer',
      places: PLACES, inset: INSET }),
  ]
}

/** The band in both its places, mounted: above the prompt, then under the
 * footer line, whose mount the band's own sets the width of first, as
 * Claude Code draws the two; drawn as one Box of the rows of both.  Under
 * the footer, the drawing leaves out Claude Code's own line, which comes
 * first, and the 💳 account's row under it, where it has one there. */
async function mountBand($: any, surface: 'terminal' | 'desktop',
  props: RenderPropsOf['AbovePrompt']) {
  const above = await $.ui.mount({ plugin: 'agentree-statusline', surface,
    component: 'AbovePrompt', props })
  const hint = await $.ui.mount({ plugin: 'agentree-statusline', surface,
    component: 'PromptHint', props: { isDraft: false,
      isWorking: props.isWorking, hint: '-- INSERT --' } })
  const rowsOf = (tree: Drawn | null, skip: number) => tree?.type === 'Box'
    ? (tree.children ?? []).slice(skip) : []
  // Claude Code's line, the blank row under it, then the 💳 row.
  const skip = OPTIONS.accountPlace === 'row' &&
    OPTIONS.rows.account.place === 'footer' ? 3 : 1
  // Above the prompt, the rule over the tree, which bandLines does not
  // draw (the rule's own tests are under "the band above the prompt opens
  // on a rule").
  const tree = (rows: (Drawn | string)[]) => rows.length && isRule(rows[0])
    ? rows.slice(1) : rows
  return { above, hint, drawn: async () => ({ type: 'Box',
    children: [...tree(rowsOf(await drawnOf(above), 0)),
      ...rowsOf(await drawnOf(hint), skip)] }) }
}

/** Whether `el` is the rule `band-rule` draws over the band's tree: a
 * Text of `─` alone. */
function isRule(el: Drawn | string): boolean {
  return typeof el !== 'string' && el.type === 'Text' &&
    /^─+$/u.test((el.children ?? []).join(''))
}

/** The rows of the band above the prompt mounted in `ui`, as drawnRows
 * gives them, without the rule over its tree: the rows bandLines draws. */
async function treeRowsOf(ui: { drawn: () => Promise<unknown> }) {
  const rows = await drawnRows(ui)
  return rows.length && /^─+$/u.test(rows[0].text) ? rows.slice(1) : rows
}

const BAND: RenderPropsOf['AbovePrompt'] = {
  hasSurvey: false,
  isCollapsed: false,
  isWorking: false,
  maxRows: 10,
  bodyColumns: COLS - 5,
  scroll: { offset: 0, bodyRows: 10 },
  view: {},
}


// ════════════════════════════════════════════════════════════════════════════
// What the plugin should draw, worked out without it.
// ════════════════════════════════════════════════════════════════════════════

function bytesOf(w: World, p: string): Uint8Array {
  return w.files.get(p)!
}

/** The agents beside a fixture transcript, read straight off its bytes. */
function readingsOf(w: World, transcript: string):
  [string, AgentReading][] {
  const dir = transcript.slice(0, -'.jsonl'.length) + '/'
  return [...w.files.keys()].filter((p) => p.startsWith(dir) &&
    /\/agent-[^/]*\.jsonl$/.test(p)).sort()
    .map((p) => [p, _readAgentBytes(bytesOf(w, p))])
}

function labelIn(w: World) {
  return (p: string): [string, string] => agentLabelOf(p,
    w.files.get(p.slice(0, -'.jsonl'.length) + '.meta.json') ?? null)
}

/** The tracker's reading as the plugin's collector should come to it. */
async function preparedOf(now: number) {
  const store: Store = { load: () => ({}), save: () => {},
    findCompatible: () => ({}) }
  const spec = 'claude-usage-tracker'
  return prepareClaudeReading(spec, 'default', 'day',
    statusSourceContext(spec, SESSION, MODEL, now, {}), now, {}, store,
    async () => trackerV1(trackerReading(plistLoads(encoder.encode(TRACKER)))))
}

/** The status document from the fixture's bytes and the world's session. */
async function statusOf(w: World, transcript: string, rate: number | null) {
  const records = _recordsOf(bytesOf(w, transcript))
  const readings = readingsOf(w, transcript)
  const etas: AgentEta[] = []
  const tr = transcriptOf(records, agentRecordsOf(readings, null, etas), etas,
    NOW)
  const turns = turnsOf(records, (s) => agentRecordsOf(readings, s, null),
    null, new Map(), labelIn(w))
  const prepared = await preparedOf(NOW)
  const snap = seedLimitsSnapshot(baseLimits(prepared), prepared.reading)
  const payload = readPayload(JSON.stringify({ session_id: SESSION,
    transcript_path: transcript, cwd: CWD,
    workspace: { current_dir: CWD, project_dir: CWD },
    model: { id: MODEL, display_name: MODEL },
    context_window: { context_window_size: WINDOW } }))
  return statusFigures({ payload, transcript: tr, turns,
    git: { ...NO_GIT, in_git: false }, prepared, snap, calib: CALIB, now: NOW,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone, rate })
}

const text = (spans: readonly Span[]) => spans.map((s) => s.text).join('')

type Drawn = { type: string; props?: Record<string, unknown>;
  children?: (Drawn | string)[] }

/** What the plugin drew in `ui`: Claude Code may hold the plugin's drawing in a
 * Box of its own, beside empty Boxes, which is stepped through. */
async function drawnOf(ui: { drawn: () => Promise<unknown> }): Promise<Drawn> {
  let tree = await ui.drawn() as Drawn
  for (;;) {
    const kids = (tree?.type === 'Box' ? tree.children ?? [] : []).filter(
      (c) => typeof c === 'string' || c.type !== 'Box' || c.children?.length)
    const only = kids.length === 1 ? kids[0] : null
    if (only === null || typeof only === 'string' || only.type !== 'Box' ||
      only.props?.flexDirection === 'row') {
      return tree
    }
    tree = only
  }
}

/** Each row the plugin drew, as its text and its spans' colours: the Texts
 * directly in the drawing's column, each of whose children is one span,
 * and the row Boxes of the band's tree, whose spans are the Texts of
 * strings in them (pressLine), in order: a span pressed in part is drawn
 * as the parts its press makes, as `expected` counts it. */
async function drawnRows(ui: { drawn: () => Promise<unknown> }) {
  const tree = await drawnOf(ui)
  if (tree.type !== 'Box') return []
  return (tree.children ?? []).filter((c): c is Drawn =>
    typeof c !== 'string' && (c?.type === 'Text' ||
      (c?.type === 'Box' && c.props?.flexDirection === 'row')))
    .map((row) => {
      const spans = leaves(row)
      return { text: spans.map((c) => (c.children ?? []).join('')).join(''),
        colours: spans.map((c) => c.props?.color ?? null) }
    })
}

/** The Texts of strings alone under `el`, in document order: a drawn
 * row's spans. */
function leaves(el: Drawn): Drawn[] {
  const kids = (el.children ?? []).filter((c): c is Drawn =>
    typeof c !== 'string')
  if (el.type === 'Text' && !kids.length) return [el]
  return kids.flatMap(leaves)
}

/** Where a prompt's turn tag was drawn: `beside` it on its row, or under
 * it on a line of its own, and the tag's text with its leading blanks. */
async function tagDrawn(ui: { drawn: () => Promise<unknown> }) {
  const tree = await drawnOf(ui)
  const spans = (row: Drawn) => ((row.children ?? []) as Drawn[])
    .map((c) => (c.children ?? []).join('')).join('')
  if (tree.props?.flexDirection === 'row') {
    const box = (tree.children ?? []).at(-1) as Drawn
    return { beside: true, text: spans((box.children ?? [])[0] as Drawn) }
  }
  const rows = await drawnRows(ui)
  return { beside: false, text: rows[rows.length - 1]?.text }
}

function expected(lines: readonly (readonly Span[])[], truecolor = false) {
  const named = truecolor ? spec.TRUE_COLOURS
    : spec as unknown as Record<string, string>
  return lines.map((l) => ({ text: text(l),
    colours: l.flatMap(partsOf).map((s) => s.colour ? named[s.colour]
      : null) }))
}

/** The status document the band draws: the last one filed. */
function lastDoc(w: World): Dict {
  expect(w.docs.length).toBeGreaterThan(0)
  return w.docs[w.docs.length - 1]
}

// ════════════════════════════════════════════════════════════════════════════
// The tests.
// ════════════════════════════════════════════════════════════════════════════

const STATUS = '/fixtures/transcripts/status/agents.jsonl'
const COST = '/fixtures/transcripts/cost/09-agents.jsonl'
const MAIN = '/fixtures/transcripts/status/main.jsonl'

/** The session's transcript where a live one is: named for the session's
 * id in `dir`, a folder of the projects directory, where the plugin looks for
 * it.  A folder of a test's own keeps a path no other test reads. */
const sessionFile = (dir: string) => `/claude/projects/${dir}/${SESSION}.jsonl`

/** Copies the fixture transcript `from`, and the agents' files in the
 * folder beside it, to the transcript `to` and the folder beside that. */
function place(w: World, from: string, to: string) {
  const [a, b] = [from, to].map((p) => p.slice(0, -'.jsonl'.length) + '/')
  w.files.set(to, w.files.get(from)!)
  for (const [p, bytes] of [...w.files]) {
    if (p.startsWith(a)) w.files.set(b + p.slice(a.length), bytes)
  }
}

/** Starts the session on `transcript`, and gives the path the plugin reads
 * it at: a fixture is first placed where the session's id puts it
 * (sessionFile), since the plugin finds the transcript only there; a
 * transcript already there is read where it is. */
async function start($: any, w: World, surface: 'terminal' | 'desktop',
  transcript: string): Promise<string> {
  let path = transcript
  if (!transcript.startsWith('/claude/projects/')) {
    path = sessionFile('-work')
    place(w, transcript, path)
  }
  await $.session.start({ cwd: CWD, surface, isInteractive: true })
  await settle()
  return path
}

// The test's environment has timers, which the hooks' types leave out.
declare const setTimeout: (f: () => void, ms: number) => unknown

/** Lets the reads the session's and turns' hooks start, and do not wait
 * for, run to their end. */
async function settle() {
  for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(() => r(undefined), 0))
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`the band is bandLines over the status document (${surface})`,
    async ($, on) => {
      const w = world(on)
      const path = await start($, w, surface, STATUS)
      const doc = lastDoc(w)
      // The edges read the fixture as its bytes are: the document is the
      // one made straight from them, and the plugin's own `agents` beside it,
      // the subagents the band's tree draws.
      const want = await statusOf(w, path, doc.rate as number | null)
      const { agents, ...figures } = doc
      expect(JSON.parse(JSON.stringify(figures)))
        .toEqual(JSON.parse(JSON.stringify(want)))
      expect(Array.isArray((agents as Dict).tasks)).toBe(true)
      const ui = await mountBand($, surface, BAND)
      // Between turns the band draws nothing: the receipt has the rows.
      const lines = bandWant(BAND_ST, doc, {
        rate: null, phase: 'done', live: LIVE })
      expect(lines).toEqual([])
      expect(await drawnRows(ui)).toEqual([])
    })
}

test('a /resume in the running process starts the tick again for the ' +
  'resumed session', async ($, on) => {
    const w = world(on)
    await start($, w, 'terminal', STATUS)
    // The process switches sessions, with no session.start: the next
    // drawing of the band is the first the plugin hears of it.
    const resumed = '/claude/projects/-work/resumed-session.jsonl'
    place(w, sessionFile('-work'), resumed)
    w.session.id = 'resumed-session'
    await mountBand($, 'terminal', BAND)
    await settle()
    expect(logOf(w)).toContain('started by ui.render')
    expect(JSON.stringify(lastDoc(w))).toContain(resumed)
    // And the tick reads on for it.
    const read = w.docs.length
    await w.clock.advance(31_000)
    await settle()
    expect(w.docs.length).toBeGreaterThan(read)
    expect(JSON.stringify(lastDoc(w))).toContain(resumed)
  })

/** `$.state`'s generation kept per session, as Claude Code keeps every
 * value (World.generation): a session never started reads none, at
 * version 0. */
function generationPerSession(on: any, w: World) {
  w.generation.perSession = true
  on('state.get', ($: any, e: any, next: any) =>
    e.plugin === 'agentree-statusline' && e.key === 'generation'
      ? { value: w.generation.held.get(w.session.id) ??
        { value: undefined, version: 0 } }
      : next(e))
}

test('a /resume to a session never started, with $.state kept per ' +
  'session, ends the loops of the one before: one clock runs', async ($, on) => {
    const w = world(on)
    generationPerSession(on, w)
    await start($, w, 'terminal', STATUS)
    place(w, sessionFile('-work'), '/claude/projects/-work/resumed-session.jsonl')
    w.session.id = 'resumed-session'
    await mountBand($, 'terminal', BAND)
    await settle()
    expect(logOf(w)).toContain('resumed- started by ui.render')
    w.writes.now = 0
    for (let i = 0; i < 10; i++) {
      await w.clock.advance(CONFIG.clockMs)
      await settle()
    }
    expect(w.writes.now).toBe(10)
  })

test('a /resume the tick wakes to before any drawing, with $.state kept ' +
  'per session, is started by the tick', async ($, on) => {
    const w = world(on)
    generationPerSession(on, w)
    await start($, w, 'terminal', STATUS)
    const resumed = '/claude/projects/-work/resumed-session.jsonl'
    place(w, sessionFile('-work'), resumed)
    w.session.id = 'resumed-session'
    await w.clock.advance(CONFIG.clockMs)
    await settle()
    expect(logOf(w)).toContain('resumed- started by tick')
    expect(JSON.stringify(lastDoc(w))).toContain(resumed)
  })

test('a start whose write fails is logged once and tried again later and ' +
  'later, and the tick runs once it lands', async ($, on) => {
    const w = world(on)
    generationPerSession(on, w)
    await start($, w, 'terminal', STATUS)
    const resumed = '/claude/projects/-work/resumed-session.jsonl'
    place(w, sessionFile('-work'), resumed)
    w.session.id = 'resumed-session'
    w.generation.refused = true
    for (let i = 0; i < 30; i++) {
      await w.clock.advance(CONFIG.clockMs)
      await settle()
    }
    expect(logOf(w).split('resumed- no tick: ').length - 1).toBe(1)
    // One try a round, the tick and the clock between them, each round
    // twice as late as the last: at 1s, 3s, 7s and 15s.
    expect(w.generation.tries).toBe(4)
    w.generation.refused = false
    for (let t = 0; t < CONFIG.startRetryMaxMs; t += CONFIG.clockMs) {
      await w.clock.advance(CONFIG.clockMs)
      await settle()
    }
    expect(logOf(w)).toMatch(/resumed- started by tick in "\/work", after \d+ failed starts/)
    expect(JSON.stringify(lastDoc(w))).toContain(resumed)
  })

test('a start that keeps failing under a band drawn again and again ' +
  'does not wake the loops before its wait: the clock writes once a ' +
  'second', async ($, on) => {
    const w = world(on)
    generationPerSession(on, w)
    await start($, w, 'terminal', STATUS)
    place(w, sessionFile('-work'),
      '/claude/projects/-work/resumed-session.jsonl')
    w.session.id = 'resumed-session'
    w.generation.refused = true
    await w.clock.advance(CONFIG.clockMs)
    await settle()
    w.writes.now = 0
    for (let i = 0; i < 10; i++) {
      // Each drawing asks for the start.
      for (let k = 0; k < 3; k++) await mountBand($, 'terminal', BAND)
      await settle()
      await w.clock.advance(CONFIG.clockMs)
      await settle()
    }
    expect(w.writes.now).toBeLessThanOrEqual(10 + 2)
  })

test('an event starts the tick and the clock again once both have ended',
  async ($, on) => {
    const w = world(on)
    generationPerSession(on, w)
    await start($, w, 'terminal', STATUS)
    // The generation moved on, as a later load moves it: both loops end.
    w.generation.held.set(w.session.id, { value: 99, version: 99 })
    await w.clock.advance(CONFIG.clockMs)
    await settle()
    w.writes.now = 0
    for (let i = 0; i < 3; i++) await w.clock.advance(CONFIG.clockMs)
    await settle()
    expect(w.writes.now).toBe(0)
    await $.session.start({ cwd: CWD, surface: 'terminal',
      isInteractive: true })
    await settle()
    expect(logOf(w).split('started by session.start').length - 1).toBe(2)
    for (let i = 0; i < 3; i++) {
      await w.clock.advance(CONFIG.clockMs)
      await settle()
    }
    expect(w.writes.now).toBe(3)
  })

test('a switch back to a session already started starts it again, and ' +
  'the loops of the session between stop', async ($, on) => {
    const w = world(on)
    generationPerSession(on, w)
    const first = await start($, w, 'terminal', STATUS)
    const resumed = '/claude/projects/-work/resumed-session.jsonl'
    place(w, first, resumed)
    w.session.id = 'resumed-session'
    await mountBand($, 'terminal', BAND)
    await settle()
    expect(JSON.stringify(lastDoc(w))).toContain(resumed)
    w.session.id = SESSION
    await mountBand($, 'terminal', BAND)
    await settle()
    expect(logOf(w).split('started by ui.render').length - 1).toBe(2)
    expect(JSON.stringify(lastDoc(w))).toContain(first)
    w.writes.now = 0
    for (let i = 0; i < 10; i++) {
      await w.clock.advance(CONFIG.clockMs)
      await settle()
    }
    expect(w.writes.now).toBe(10)
  })

test('the session\'s rate limits reach the 💳 row, the Fable window ' +
  'among them, and their kinds are logged once, then as they change',
  async ($, on) => {
    const w = world(on)
    w.files.set(CWD + '/.config/agentree-statusline/config.local.yaml',
      encoder.encode('usage-source: native\n'))
    w.usage.rateLimits = [
      { kind: 'five_hour', percentUsed: 15,
        resetsAt: '2026-08-16T05:00:00+00:00' },
      { kind: 'seven_day', percentUsed: 87,
        resetsAt: '2026-08-18T01:00:00+00:00' },
      { kind: 'seven_day_overage_included', percentUsed: 12.5,
        resetsAt: '2026-08-19T01:00:00+00:00' }]
    await start($, w, 'terminal', STATUS)
    const limits = lastDoc(w).limits as Dict
    expect(String(limits.weekly_pct)).toMatch(/^87/)
    expect(String(limits.fable_pct)).toMatch(/^12\.5/)
    expect(limits.fable_reset).toBe(Date.parse('2026-08-19T01:00:00Z') / 1000)
    const line = 'rate limits: "five_hour" "seven_day" ' +
      '"seven_day_overage_included"'
    await w.clock.advance(31_000)
    await settle()
    expect(logOf(w).split(line).length - 1).toBe(1)
    // The Fable window gone: logged again, and no longer in the document.
    w.usage.rateLimits = w.usage.rateLimits.slice(0, 2)
    await w.clock.advance(31_000)
    await settle()
    expect(logOf(w)).toContain('rate limits: "five_hour" "seven_day"\n')
    expect((lastDoc(w).limits as Dict).fable_pct).toBe(null)
  })

/** The 💳 row under the footer line, as JSON, of a session whose usage
 * names the plan's week and the weekly Opus window, under the file
 * `config`; and the Opus window's share in its document. */
async function weeklyOpus($: any, on: On, config: string) {
  const w = world(on)
  w.files.set(CWD + '/.config/agentree-statusline/config.local.yaml',
    encoder.encode(config))
  w.usage.rateLimits = [
    { kind: 'seven_day', percentUsed: 87,
      resetsAt: '2026-08-18T01:00:00+00:00' },
    { kind: 'seven_day_opus', percentUsed: 30,
      resetsAt: '2026-08-18T01:00:00+00:00' }]
  await start($, w, 'terminal', STATUS)
  const drawn = JSON.stringify(await drawnOf(await $.ui.mount({
    plugin: 'agentree-statusline', surface: 'terminal', component: 'PromptHint',
    props: { isDraft: false, isWorking: false, hint: '-- INSERT --' } })))
  return { drawn, opus: (lastDoc(w).limits as Dict).opus_pct }
}

test('the other weekly windows reach the document but not the 💳 row, ' +
  'a file\'s own hide replacing the defaults\' list', async ($, on) => {
    const got = await weeklyOpus($, on, 'usage-source: native\n' +
      'hide: ["*.plan.five_hour"]\n')
    expect(String(got.opus)).toMatch(/^30/)
    expect(got.drawn).toContain(spec.E_WEEK)
    expect(got.drawn).not.toContain(spec.E_OPUS)
  })

test('weekly-windows turns one weekly window on beside a file\'s hide, ' +
  'under 🪫\'s 🔜 where they reset together', async ($, on) => {
    const got = await weeklyOpus($, on, 'usage-source: native\n' +
      'hide: ["*.plan.five_hour"]\nweekly-windows:\n  opus: true\n')
    expect(got.drawn).toContain(spec.E_OPUS)
    expect(got.drawn.split(spec.E_RESET).length - 1).toBe(1)
  })

test('under auto, with no native reading, the plan comes from the usage ' +
  'endpoint, asked as the session, once per 5 minutes for every session ' +
  'on the account, with plan-usage off', async ($, on) => {
    const w = world(on)
    w.files.set(CWD + '/.config/agentree-statusline/config.local.yaml',
      encoder.encode('usage-source: auto\nplan-usage: false\n'))
    w.files.set('/claude/.claude.json', encoder.encode(
      '{"oauthAccount": {"accountUuid": "0f0f0f0f-test-account"}}'))
    w.oauth.body = JSON.stringify({
      five_hour: { utilization: 18.0, resets_at: '2026-08-16T05:00:00+00:00' },
      seven_day: { utilization: 24.0, resets_at: '2026-08-18T01:00:00+00:00' },
      seven_day_overage_included: { utilization: 6.0,
        resets_at: '2026-08-19T01:00:00+00:00' },
      seven_day_opus: null })
    await start($, w, 'terminal', STATUS)
    expect(w.oauth.asked[0]).toEqual({
      url: 'https://api.anthropic.com/api/oauth/usage', auth: 'test-handle',
      headers: { 'anthropic-beta': 'oauth-2025-04-20' } })
    expect(String((lastDoc(w).limits as Dict).weekly_pct)).toMatch(/^24/)
    expect(String((lastDoc(w).limits as Dict).fable_pct)).toMatch(/^6/)
    // Read again within the 5 minutes: the cached reading, nothing asked.
    const asked = w.oauth.asked.length
    await w.clock.advance(31_000)
    await settle()
    expect(w.oauth.asked.length).toBe(asked)
    // Saved under the account, not the session.
    const saved = [...w.files.values()].map((b) => new TextDecoder().decode(b))
      .filter((t) => t.includes('"experimental-claude-oauth"'))
    expect(saved.length).toBe(1)
    expect(saved[0]).toContain('"account_name":"account:')
    // Another session on the account: the same reading, nothing asked.
    w.session.id = 'f1xture0-0000-4000-8000-00000000beef'
    await w.clock.advance(1_000)
    await settle()
    expect(w.oauth.asked.length).toBe(asked)
    expect(String((lastDoc(w).limits as Dict).weekly_pct)).toMatch(/^24/)
  })

/** A world under auto whose session names only the plan's week, at 87٪,
 * as Claude Code's does, with the usage endpoint answering `answer`. */
function planWorld(on: On, answer: Dict | null,
  settings: { [option: string]: Flowable } = {}): World {
  const w = world(on)
  w.files.set(CWD + '/.config/agentree-statusline/config.local.yaml',
    encoder.encode(yamlFlow({ 'usage-source': 'auto', ...settings }) + '\n'))
  w.usage.rateLimits = [{ kind: 'seven_day', percentUsed: 87,
    resetsAt: '2026-08-18T01:00:00+00:00' }]
  w.oauth.body = answer === null ? null : JSON.stringify(answer)
  return w
}

const PLAN_ANSWER: Dict = {
  five_hour: { utilization: 18.0, resets_at: '2026-08-16T05:00:00+00:00' },
  seven_day: { utilization: 24.0, resets_at: '2026-08-18T01:00:00+00:00' },
  seven_day_overage_included: { utilization: 6.0,
    resets_at: '2026-08-19T01:00:00+00:00' },
  seven_day_omelette: { utilization: 3.0,
    resets_at: '2026-08-19T01:00:00+00:00' },
  seven_day_opus: null,
  seven_day_sonnet: { utilization: null },
}

const PLAN_URL = 'https://api.anthropic.com/api/oauth/usage'

/** The plan-usage file in the state directory, which every session and
 * every install of the plugin on the world's account shares. */
const PLAN_FILE = statePath(STATE, 'plan-usage', 'plan-usage:default')

/** What the plan-usage file keeps, undefined with no file. */
function keptOf(w: World): Dict | undefined {
  const f = w.files.get(PLAN_FILE)
  return f ? JSON.parse(new TextDecoder().decode(f)) as Dict : undefined
}

/** `kept` written to the plan-usage file, as another session, or another
 * install with its own `$.store`, writes it. */
function keep(w: World, kept: Dict): void {
  w.files.set(PLAN_FILE, encoder.encode(JSON.stringify(kept)))
}

test('the plan-usage reading, its schedule and its failures\' wait are ' +
  'kept in one file in the state directory, which every install of the ' +
  'plugin shares, and not in $.store, which each install has its own of',
  async ($, on) => {
    const w = planWorld(on, PLAN_ANSWER)
    await start($, w, 'terminal', STATUS)
    expect(w.oauth.asked.length).toBe(1)
    const first = keptOf(w)!
    expect(typeof first.fetched_at).toBe('number')
    expect(first.reading).toBeDefined()
    expect([...w.store.keys()].filter((k) => k.startsWith('plan-usage')))
      .toEqual([])
    // Another install's session asks before this one's minute is up, and
    // its answer, the Fable week at 9٪, is taken without asking again.
    const at = w.clock.now() / 1000 + 50
    keep(w, { reading: claudeOauthReading({ ...PLAN_ANSWER,
      seven_day_overage_included: { utilization: 9.0,
        resets_at: '2026-08-19T01:00:00+00:00' } }, at), fetched_at: at })
    await w.clock.advance(61_000)
    await settle()
    expect(w.oauth.asked.length).toBe(1)
    await w.clock.advance(31_000)
    await settle()
    expect(String((lastDoc(w).limits as Dict).fable_pct)).toMatch(/^9/)
    // Its next ask was refused with a 429: this session waits it out too.
    const now = w.clock.now() / 1000
    keep(w, { ...keptOf(w), retry_at: now + 900, failures: 1 })
    for (let i = 0; i < 14; i++) {
      await w.clock.advance(61_000)
      await settle()
    }
    expect(w.oauth.asked.length).toBe(1)
    // A document comes every 30 seconds: the first past the wait asks.
    await w.clock.advance(91_000)
    await settle()
    expect(w.oauth.asked.length).toBe(2)
    expect(keptOf(w)!.failures).toBeUndefined()
  })

test('past seven minutes of failed asks, Claude Code\'s own week is drawn, ' +
  'and the Fable week the last answer gave with its age until its own ' +
  'reset; a fresh answer then stands over both', async ($, on) => {
    const fableReset = NOW + 15 * 60
    const w = planWorld(on, { ...PLAN_ANSWER,
      seven_day_overage_included: { utilization: 6.0,
        resets_at: new Date(fableReset * 1000).toISOString() } })
    await start($, w, 'terminal', STATUS)
    expect(w.oauth.asked.length).toBe(1)
    w.oauth.status = 429
    w.oauth.headers = { 'retry-after': '120' }
    // Eleven minutes of 429s.
    for (let i = 0; i < 11; i++) {
      await w.clock.advance(60_000)
      await settle()
    }
    expect(Number(keptOf(w)!.failures)).toBeGreaterThan(1)
    const limits = lastDoc(w).limits as Dict
    expect(String(limits.weekly_pct)).toMatch(/^87/)
    expect(String(limits.fable_pct)).toMatch(/^6/)
    expect(String(limits.omelette_pct)).toMatch(/^3/)
    // The five-hour window is not Claude Code's either, but is the plan's
    // own: not carried past the seven minutes.
    expect(limits.session_pct).toBeNull()
    // 🦊 drawn with its age; 🪫, Claude Code's own, without.
    const row = text(accountLine(BAND_ST, lastDoc(w), HIDE, 200, HOME))
    expect(row).toMatch(new RegExp(spec.E_FABLE + ' +6٪ ' + spec.E_STALE +
      '\\S+'))
    expect(row).toMatch(new RegExp(spec.E_WEEK + ' +87٪(?! ' +
      spec.E_STALE + ')'))
    // Past the Fable week's own reset, it is dropped.
    while (w.clock.now() / 1000 <= fableReset) {
      await w.clock.advance(60_000)
      await settle()
    }
    await w.clock.advance(31_000)
    await settle()
    expect((lastDoc(w).limits as Dict).fable_pct).toBeNull()
    // An answer again: its windows stand over Claude Code's and the old
    // ones, with no age.
    w.oauth.status = 200
    w.oauth.body = JSON.stringify({ ...PLAN_ANSWER,
      seven_day_overage_included: { utilization: 11.0,
        resets_at: '2026-08-22T01:00:00+00:00' } })
    for (let i = 0; i < 40 && keptOf(w)!.failures !== undefined; i++) {
      await w.clock.advance(60_000)
      await settle()
    }
    expect(keptOf(w)!.failures).toBeUndefined()
    await w.clock.advance(31_000)
    await settle()
    const after = lastDoc(w).limits as Dict
    expect(String(after.weekly_pct)).toMatch(/^24/)
    expect(String(after.fable_pct)).toMatch(/^11/)
    expect(text(accountLine(BAND_ST, lastDoc(w), HIDE, 200, HOME)))
      .not.toContain(spec.E_STALE)
  })

test('under plan-usage, the plan\'s windows are asked of the usage ' +
  'endpoint as the session once a minute, the Fable week among them, and ' +
  'drawn over Claude Code\'s own; their keys are logged once, then as ' +
  'they change', async ($, on) => {
    const w = planWorld(on, PLAN_ANSWER)
    await start($, w, 'terminal', STATUS)
    expect(w.oauth.asked).toEqual([{ url: PLAN_URL, auth: 'test-handle',
      headers: { 'anthropic-beta': 'oauth-2025-04-20' } }])
    await w.clock.advance(31_000)
    await settle()
    const limits = lastDoc(w).limits as Dict
    expect(String(limits.weekly_pct)).toMatch(/^24/)
    expect(String(limits.session_pct)).toMatch(/^18/)
    expect(String(limits.fable_pct)).toMatch(/^6/)
    // Every seven_day_* window with a utilization is kept, by its key.
    const kept = keptOf(w) as Dict
    const ids = (((kept.reading as Dict).buckets as Dict[])[0]
      .windows as Dict[]).map((x) => x.id)
    expect(ids).toEqual(['five_hour', 'seven_day',
      'seven_day_overage_included', 'seven_day_omelette'])
    // Within the minute, nothing asked; after it, asked again.
    expect(w.oauth.asked.length).toBe(1)
    await w.clock.advance(31_000)
    await settle()
    expect(w.oauth.asked.length).toBe(2)
    const line = 'plan usage: "five_hour" "seven_day" "seven_day_omelette" ' +
      '"seven_day_overage_included" · no reading: "seven_day_opus" ' +
      '"seven_day_sonnet"\n'
    expect(logOf(w).split(line).length - 1).toBe(1)
    // The keys alone, never a figure.
    expect(logOf(w)).not.toContain('utilization')
    // The Fable window gone from the answer: logged again.
    const { seven_day_overage_included: _, ...noFable } = PLAN_ANSWER
    w.oauth.body = JSON.stringify(noFable)
    await w.clock.advance(61_000)
    await settle()
    expect(logOf(w)).toContain(
      'plan usage: "five_hour" "seven_day" "seven_day_omelette" · ' +
      'no reading: "seven_day_opus" "seven_day_sonnet"\n')
  })

// The live answer: the per-model keys null, the weeks in `limits`.
const LIMITS_ANSWER: Dict = {
  five_hour: null,
  seven_day: { utilization: 24.0, resets_at: '2026-08-18T01:00:00+00:00' },
  seven_day_opus: null,
  seven_day_sonnet: null,
  limits: [
    { kind: 'weekly_all', group: 'weekly', percent: 24,
      resets_at: '2026-08-18T01:00:00+00:00', scope: null },
    { kind: 'weekly_scoped', group: 'weekly', percent: 6,
      resets_at: '2026-08-19T01:00:00+00:00',
      scope: { model: { id: null, display_name: 'Fable' }, surface: null } },
    { kind: 'weekly_scoped', group: 'weekly', percent: 11,
      resets_at: '2026-08-19T01:00:00+00:00',
      scope: { model: { id: 'claude-opus-5', display_name: null } } },
  ],
}

test('under plan-usage, the Fable week of the answer\'s limits list is ' +
  'drawn as the seven_day_overage_included one is, and the log names the ' +
  'list\'s weeks', async ($, on) => {
    const w = planWorld(on, LIMITS_ANSWER)
    await start($, w, 'terminal', STATUS)
    await w.clock.advance(31_000)
    await settle()
    const limits = lastDoc(w).limits as Dict
    expect(String(limits.weekly_pct)).toMatch(/^24/)
    expect(String(limits.fable_pct)).toMatch(/^6/)
    expect(String(limits.opus_pct)).toMatch(/^11/)
    const kept = keptOf(w) as Dict
    const ids = (((kept.reading as Dict).buckets as Dict[])[0]
      .windows as Dict[]).map((x) => x.id)
    expect(ids).toEqual(['seven_day', 'seven_day_overage_included',
      'seven_day_opus'])
    expect(logOf(w)).toContain('plan usage: "seven_day" · limits: "fable" ' +
      '"opus" · no reading: "five_hour" "seven_day_opus" ' +
      '"seven_day_sonnet"\n')
  })

for (const kind of ['none', 'api-key'] as const) {
  test(`plan-usage asks nothing of a session with ${kind === 'none'
    ? 'no first-party credential' : 'an API key'}`, async ($, on) => {
      const w = planWorld(on, kind === 'none' ? null : PLAN_ANSWER)
      if (kind === 'api-key') w.oauth.kind = 'api-key'
      await start($, w, 'terminal', STATUS)
      await w.clock.advance(61_000)
      await settle()
      expect(w.oauth.asked).toEqual([])
      expect(String((lastDoc(w).limits as Dict).weekly_pct)).toMatch(/^87/)
      expect(logOf(w)).not.toContain('plan usage')
    })
}

test('plan-usage off asks nothing, and draws Claude Code\'s own',
  async ($, on) => {
    const w = planWorld(on, PLAN_ANSWER, { 'plan-usage': false })
    await start($, w, 'terminal', STATUS)
    await w.clock.advance(61_000)
    await settle()
    expect(w.oauth.asked).toEqual([])
    expect(String((lastDoc(w).limits as Dict).weekly_pct)).toMatch(/^87/)
  })

test('a failed plan-usage ask is logged once and waited out, the wait ' +
  'doubling with each failure in a row up to an hour, the last reading ' +
  'kept meanwhile', async ($, on) => {
    const w = planWorld(on, PLAN_ANSWER)
    await start($, w, 'terminal', STATUS)
    expect(w.oauth.asked.length).toBe(1)
    w.oauth.status = 503
    await w.clock.advance(61_000)
    await settle()
    expect(w.oauth.asked.length).toBe(2)
    const line = 'plan usage failed: HTTP 503\n'
    expect(logOf(w).split(line).length - 1).toBe(1)
    // The last reading, still fresh, is still drawn.
    expect(String((lastDoc(w).limits as Dict).fable_pct)).toMatch(/^6/)
    // Each failure in a row counted in the store, its wait not asked in.
    const runs: number[] = []
    for (let i = 0; i < 7; i++) {
      const kept = keptOf(w) as Dict
      const asked = w.oauth.asked.length
      runs.push(Number(kept.failures))
      await w.clock.advance(Number(kept.retry_at) * 1000 - w.clock.now() -
        1_000)
      await settle()
      expect(w.oauth.asked.length).toBe(asked)
      await w.clock.advance(62_000)
      await settle()
      expect(w.oauth.asked.length).toBe(asked + 1)
    }
    expect(runs).toEqual([1, 2, 3, 4, 5, 6, 7])
    // 2, 4, 8, ... minutes, held to an hour.
    expect([1, 2, 3, 4, 5, 6, 7].map(backoffAfter))
      .toEqual([120, 240, 480, 960, 1920, 3600, 3600])
    // The same failure is not logged again.
    expect(logOf(w).split(line).length - 1).toBe(1)
    // An answer ends the run: the next failure waits 2 minutes again.
    w.oauth.status = 200
    const kept = keptOf(w) as Dict
    await w.clock.advance(Number(kept.retry_at) * 1000 - w.clock.now() +
      1_000)
    await settle()
    expect((keptOf(w) as Dict).failures)
      .toBeUndefined()
    w.oauth.status = 503
    await w.clock.advance(61_000)
    await settle()
    const after = keptOf(w) as Dict
    expect(after.failures).toBe(1)
    expect(Math.round((Number(after.retry_at) - w.clock.now() / 1000) / 60))
      .toBe(2)
  })

test('a plan-usage ask that never answers counts as failed after 20 ' +
  'seconds, so the next waits out the failure\'s wait', async ($, on) => {
    const w = planWorld(on, PLAN_ANSWER)
    await start($, w, 'terminal', STATUS)
    w.oauth.hang = true
    await w.clock.advance(61_000)
    await settle()
    expect(w.oauth.asked.length).toBe(2)
    await w.clock.advance(21_000)
    await settle()
    expect(logOf(w)).toContain('plan usage failed: no answer in 20 s\n')
    const kept = keptOf(w) as Dict
    expect(kept.failures).toBe(1)
    // The lock is let go, and the next ask waits the 2 minutes out.
    expect(w.made.size).toBe(0)
    await w.clock.advance(90_000)
    await settle()
    expect(w.oauth.asked.length).toBe(2)
    await w.clock.advance(61_000)
    await settle()
    expect(w.oauth.asked.length).toBe(3)
  })

test('a 429 is waited out for its Retry-After, kept in the plan-usage ' +
  'file for every session on the account', async ($, on) => {
    const w = planWorld(on, PLAN_ANSWER)
    await start($, w, 'terminal', STATUS)
    expect(w.oauth.asked.length).toBe(1)
    w.oauth.status = 429
    w.oauth.headers = { 'retry-after': '900' }
    await w.clock.advance(61_000)
    await settle()
    expect(w.oauth.asked.length).toBe(2)
    const kept = keptOf(w) as Dict
    // Waited from the failed ask, a minute after the reading kept.
    const waited = Number(kept.retry_at) - Number(kept.fetched_at) - 900
    expect(waited >= 60 && waited <= 61).toBe(true)
    // Nothing asked for the 15 minutes the answer named.
    for (let i = 0; i < 14; i++) {
      await w.clock.advance(61_000)
      await settle()
    }
    expect(w.oauth.asked.length).toBe(2)
    await w.clock.advance(61_000)
    await settle()
    expect(w.oauth.asked.length).toBe(3)
  })

test('a Retry-After is read as seconds or an HTTP date, held to between ' +
  'a minute and an hour', async () => {
    expect(retryAfter('120', 0)).toBe(120)
    expect(retryAfter('5', 0)).toBe(60)
    expect(retryAfter('99999', 0)).toBe(3600)
    const now = 1_800_000_000
    expect(retryAfter(new Date((now + 600) * 1000).toUTCString(), now))
      .toBe(600)
    expect(retryAfter('soon', 0)).toBe(null)
    expect(retryAfter(undefined, 0)).toBe(null)
  })

test('Claude Code\'s own week disagrees with the kept one by its percent ' +
  'rounded to a whole one, or by its reset\'s minute', async () => {
    const reset = Date.parse('2026-08-18T01:00:00+00:00') / 1000
    const kept = readingWeek(claudeOauthReading(PLAN_ANSWER, 0))!
    expect(kept).toEqual({ pct: 24, reset })
    const native = (pct: number, at: number | undefined = reset) =>
      nativeWeek({ rate_limits: { seven_day: { used_percentage: pct,
        resets_at: at } } })!
    expect(native(24.3)).toEqual({ pct: 24.3, reset })
    expect(nativeWeek({ rate_limits: {} })).toBe(null)
    expect(nativeWeek({ rate_limits: { seven_day: undefined } })).toBe(null)
    // Equal once rounded: no disagreement, and one key.
    expect(weeksDisagree(native(24.3), kept)).toBe(false)
    expect(weeksDisagree(native(23.5), kept)).toBe(false)
    expect(weekKey(native(23.5))).toBe(weekKey(native(24.4)))
    // A reset a fraction of a second apart is the same reset, either side
    // of a half minute too.
    expect(weeksDisagree(native(24, reset + 0.4), kept)).toBe(false)
    expect(weeksDisagree(native(24, reset + 29.6),
      { pct: 24, reset: reset + 30 })).toBe(false)
    // Another percent, or another reset, as after a reset of the limit.
    expect(weeksDisagree(native(25), kept)).toBe(true)
    expect(weeksDisagree(native(24, reset + 7 * 86400), kept)).toBe(true)
    // A reset not known on one side is not compared.
    const unknown = nativeWeek({ rate_limits: { seven_day: {
      used_percentage: 24 } } })!
    expect(unknown).toEqual({ pct: 24, reset: null })
    expect(weeksDisagree(unknown, { pct: 24, reset: reset + 7 * 86400 }))
      .toBe(false)
  })

test('a disagreeing week asks again ahead of the minute, but not while an ' +
  'ask is under way, a failure\'s wait is not over, the same week was ' +
  'already answered, or within the gap of the last such ask', async () => {
    const reset = Date.parse('2026-08-18T01:00:00+00:00') / 1000
    const kept = { reading: claudeOauthReading(PLAN_ANSWER, 0),
      fetched_at: 0 }
    const at = (pct: number, r = reset) => ({ pct, reset: r })
    const idle = { answered: null, recheckedAt: null, asking: false }
    const now = 100
    // Equal after rounding: no ask.
    expect(recheckDue(at(24.4), kept, idle, now)).toBe(false)
    // Another percent, or another reset: an ask.
    expect(recheckDue(at(31), kept, idle, now)).toBe(true)
    expect(recheckDue(at(24, reset + 7 * 86400), kept, idle, now)).toBe(true)
    // Nothing to compare: no ask.
    expect(recheckDue(null, kept, idle, now)).toBe(false)
    expect(recheckDue(at(31), {}, idle, now)).toBe(false)
    // An ask under way: no second.
    expect(recheckDue(at(31), kept, { ...idle, asking: true }, now))
      .toBe(false)
    // Inside a failure's wait, a 429's Retry-After among them: no ask.
    expect(recheckDue(at(31), { ...kept, retry_at: now + 1 }, idle, now))
      .toBe(false)
    expect(recheckDue(at(31), { ...kept, retry_at: now }, idle, now))
      .toBe(true)
    // The same week an ask since it changed already answered: no ask.
    expect(recheckDue(at(31), kept, { ...idle, answered: weekKey(at(31)) },
      now)).toBe(false)
    expect(recheckDue(at(32), kept, { ...idle, answered: weekKey(at(31)) },
      now)).toBe(true)
    // Within the gap of the last such ask: no ask; after it, one.
    const last = now - PLAN_USAGE_RECHECK_GAP
    expect(recheckDue(at(31), kept, { ...idle, recheckedAt: last + 1 }, now))
      .toBe(false)
    expect(recheckDue(at(31), kept, { ...idle, recheckedAt: last }, now))
      .toBe(true)
  })

test('under plan-usage, Claude Code\'s own week disagreeing with the kept ' +
  'one, as after the limit is reset, is asked for again ahead of the ' +
  'minute, the Fable week with it, and a disagreement the answer leaves ' +
  'standing is not asked again', async ($, on) => {
    const w = planWorld(on, PLAN_ANSWER)
    await start($, w, 'terminal', STATUS)
    expect(w.oauth.asked.length).toBe(1)
    // The session's 87٪ was there when the endpoint answered 24٪: no ask
    // for it until the minute's own, at 60 s.
    await w.clock.advance(31_000)
    await settle()
    expect(w.oauth.asked.length).toBe(1)
    await w.clock.advance(30_000)
    await settle()
    expect(w.oauth.asked.length).toBe(2)
    // The limit reset: Claude Code's next response names the new week.
    const week = '2026-08-25T01:00:00+00:00'
    w.usage.rateLimits = [{ kind: 'seven_day', percentUsed: 1.4,
      resetsAt: week }]
    w.oauth.body = JSON.stringify({ ...PLAN_ANSWER,
      seven_day: { utilization: 1.0, resets_at: week },
      seven_day_overage_included: { utilization: 0.0, resets_at: week } })
    // The next document, at 90 s, asks, half a minute before the minute's.
    await w.clock.advance(30_000)
    await settle()
    expect(w.oauth.asked.length).toBe(3)
    // Claude Code moves on to 3٪ while the endpoint still says 1٪: the
    // document at 120 s draws the answer's weeks, the Fable one with them,
    // and asks once more, the gap since the last such ask over.
    w.usage.rateLimits = [{ kind: 'seven_day', percentUsed: 3,
      resetsAt: week }]
    await w.clock.advance(30_000)
    await settle()
    const limits = lastDoc(w).limits as Dict
    expect(String(limits.weekly_pct)).toMatch(/^1(\.|$)/)
    expect(String(limits.fable_pct)).toMatch(/^0(\.|$)/)
    expect(w.oauth.asked.length).toBe(4)
    // That answer left the 3٪ disagreeing: not asked for again, and the
    // next ask is the minute's own, at 180 s.
    await w.clock.advance(30_000)
    await settle()
    expect(w.oauth.asked.length).toBe(4)
    await w.clock.advance(30_000)
    await settle()
    expect(w.oauth.asked.length).toBe(5)
  })

test('under plan-usage, a disagreeing week takes another session\'s ' +
  'answer that already agrees with it, and asks nothing', async ($, on) => {
    const w = planWorld(on, PLAN_ANSWER)
    await start($, w, 'terminal', STATUS)
    await w.clock.advance(61_000)
    await settle()
    expect(w.oauth.asked.length).toBe(2)
    // The limit reset, and another session's recheck has asked for the
    // new week already, before this one sees it at 90 s.
    const week = '2026-08-25T01:00:00+00:00'
    const answer = { ...PLAN_ANSWER,
      seven_day: { utilization: 1.0, resets_at: week },
      seven_day_overage_included: { utilization: 0.0, resets_at: week } }
    const at = w.clock.now() / 1000
    keep(w, {
      reading: claudeOauthReading(answer, at), fetched_at: at })
    w.usage.rateLimits = [{ kind: 'seven_day', percentUsed: 1.4,
      resetsAt: week }]
    await w.clock.advance(30_000)
    await settle()
    expect(w.oauth.asked.length).toBe(2)
    // The document after draws that answer's weeks.
    await w.clock.advance(30_000)
    await settle()
    const limits = lastDoc(w).limits as Dict
    expect(String(limits.weekly_pct)).toMatch(/^1(\.|$)/)
    expect(String(limits.fable_pct)).toMatch(/^0(\.|$)/)
    expect(w.oauth.asked.length).toBe(2)
  })

test('the plan-usage ask is taken under a lock directory, left alone ' +
  'while another session holds it and taken over once abandoned',
  async ($, on) => {
    const w = planWorld(on, PLAN_ANSWER)
    await start($, w, 'terminal', STATUS)
    expect(w.oauth.asked.length).toBe(1)
    const mk = w.runs.find((a) => a[0] === '/bin/mkdir')!
    const dir = mk[mk.length - 1]
    expect(dir).toMatch(/\/plan-usage-[0-9a-f]{16}\.lock$/)
    // Removed once the ask is answered.
    expect(w.made.has(dir)).toBe(false)
    // Another session takes it just before this one's minute is up.
    await w.clock.advance(59_000)
    await settle()
    w.made.set(dir, w.clock.now())
    await w.clock.advance(2_000)
    await settle()
    expect(w.oauth.asked.length).toBe(1)
    expect(w.made.has(dir)).toBe(true)
    // Held past 30 seconds, it is taken as abandoned and the ask made.
    await w.clock.advance(61_000)
    await settle()
    expect(w.oauth.asked.length).toBe(2)
    expect(w.made.has(dir)).toBe(false)
  })

test('the credits are asked of the usage endpoint once per 5 minutes, ' +
  'kept under the signed-in account for the status line, and kept on a ' +
  'failed ask', async ($, on) => {
    const w = world(on)
    w.files.set('/claude/.claude.json', encoder.encode(
      '{"oauthAccount": {"accountUuid": "0f0f0f0f-test-account"}}'))
    const answer = (remaining: number) => JSON.stringify({
      cloud_credit: { limit_dollars: 250, used_dollars: 250 - remaining,
        remaining_dollars: remaining, resets_at: '2026-11-05T07:59:00Z' },
      extra_usage: { is_enabled: false, monthly_limit: null } })
    w.oauth.body = answer(4.5)
    await start($, w, 'terminal', STATUS)
    const kept = () => [...w.files.values()]
      .map((b) => new TextDecoder().decode(b))
      .filter((t) => t.includes('"source":"credits"'))
    const asks = () => w.oauth.asked.length
    expect(kept().length).toBe(1)
    expect(kept()[0]).toContain('"account_name":"account:')
    expect(kept()[0]).toContain('"period_start":"credits"')
    expect(kept()[0]).toContain('"kind":"cloud"')
    expect(kept()[0]).toContain('"remaining":4.5')
    expect(kept()[0]).not.toContain('extra_usage')
    // Drawn on the 💳 row by the default `credits`: a balance over $0.
    const drawn = (lastDoc(w).credits as Dict).drawn as Dict[]
    expect(drawn.map((d) => (d.credit as Dict).kind)).toEqual(['cloud'])
    expect(text(accountLine(BAND_ST, lastDoc(w), HIDE, 200, HOME)))
      .toContain('⛅ $4.5')
    // Within the 5 minutes, nothing asked.
    const asked = asks()
    await w.clock.advance(31_000)
    await settle()
    expect(asks()).toBe(asked)
    // After them, asked again, and the new figure kept.
    w.oauth.body = answer(3)
    await w.clock.advance(300_000)
    await settle()
    expect(asks()).toBeGreaterThan(asked)
    expect(kept()[0]).toContain('"remaining":3')
    // A failed ask keeps the last credits.
    w.oauth.body = 'not json'
    await w.clock.advance(301_000)
    await settle()
    expect(kept().length).toBe(1)
    expect(kept()[0]).toContain('"remaining":3')
  })

// The `credits.command` the credits worlds run, and what it prints: its
// stdout, or null for a run that fails; `during`, where set, is called as
// it runs.
const CREDITS_COMMAND = '/opt/credits'
type Printed = { out: string | null; during?: () => void }

/** A promotional credit as the command prints it. */
const promo = (remaining: number, expires = NOW + 30 * 86400) =>
  JSON.stringify({ schema_version: 1, credits: [{ id: 'promo-1',
    kind: 'promo', remaining, granted: 200, currency: 'USD',
    expires_at: expires }] })

/** The usage endpoint's answer: the cloud session credit and extra usage. */
const endpointCredits = (cloud: number) => JSON.stringify({
  cloud_credit: { limit_dollars: 250, used_dollars: 250 - cloud,
    remaining_dollars: cloud, resets_at: '2026-11-05T07:59:00Z' },
  extra_usage: { is_enabled: true, monthly_limit: 50, used_credits: 10,
    currency: 'USD' } })

const PROJECT_FILE = CWD + '/.config/agentree-statusline/config.local.yaml'
const SIGNED_IN = '{"oauthAccount": {"accountUuid": "0f0f0f0f-test-account"}}'

/** A signed-in world with `credits.command` set, the command printing
 * `printed.out`, and the endpoint answering both credits; `terminal` is
 * the world's. */
function creditsWorld(on: On, printed: Printed,
  terminal: Record<string, string> = {}): World {
  const w = world(on, (e) => {
    if (e.argv[e.argv.length - 1] !== CREDITS_COMMAND) return NO_GIT_HERE
    printed.during?.()
    return { exitCode: printed.out === null ? 1 : 0,
      stdout: printed.out ?? '', stderr: '', isStdoutTruncated: false,
      isStderrTruncated: false }
  }, false, true, terminal)
  w.files.set(PROJECT_FILE,
    encoder.encode('credits:\n  command: ' + CREDITS_COMMAND + '\n'))
  w.files.set('/claude/.claude.json', encoder.encode(SIGNED_IN))
  w.oauth.body = endpointCredits(4)
  return w
}

/** The path and value of the one credits file the plugin keeps. */
function creditsFile(w: World): [string, Dict] {
  const files = [...w.files].filter(([, b]) =>
    new TextDecoder().decode(b).includes('"source":"credits"'))
  expect(files.length).toBe(1)
  const [path, bytes] = files[0]!
  return [path, JSON.parse(new TextDecoder().decode(bytes)) as Dict]
}

/** Each kept credit's id and what is left of it, in the kept order. */
const keptFigures = (w: World) => ((creditsFile(w)[1].credits ?? []) as
  Dict[]).map((c) => [c.id, c.remaining])

/** The file's `as_of`, and each kept credit's id with its `read_at`. */
const keptTimes = (w: World) => {
  const [, f] = creditsFile(w)
  return { as_of: f.as_of, read: ((f.credits ?? []) as Dict[])
    .map((c) => [c.id, c.read_at]) }
}

/** The file's `as_of` and `attempted_at`: when the last ask was. */
const askedAt = (w: World) => creditsFile(w)[1].attempted_at as number

/** The next ask, 5 minutes on. */
async function nextAsk(w: World) {
  await w.clock.advance(301_000)
  await settle()
}

const BOTH = [['cloud_credit', 4], ['extra_usage', 40], ['promo-1', 200]]

/** Each of BOTH's ids, read at `endpoint` and `command`. */
const bothAt = (endpoint: number, command: number) => [
  ['cloud_credit', endpoint], ['extra_usage', endpoint], ['promo-1', command]]

for (const [how, fail] of [
  ['answers 500', (w: World) => { w.oauth.status = 500 }],
  ['answers null', (w: World) => { w.oauth.body = 'null' }],
  ['answers a list', (w: World) => { w.oauth.body = '[]' }],
  ['answers a string', (w: World) => { w.oauth.body = '"x"' }],
] as const) {
  test(`a credits ask whose endpoint ${how} keeps the endpoint's last ` +
    'credits, read when they were, beside the command\'s fresh ones',
    async ($, on) => {
      const printed: Printed = { out: promo(200) }
      const w = creditsWorld(on, printed)
      await start($, w, 'terminal', STATUS)
      expect(keptFigures(w)).toEqual(BOTH)
      const t0 = askedAt(w)
      fail(w)
      printed.out = promo(150)
      await nextAsk(w)
      const t1 = askedAt(w)
      expect(t1).toBeGreaterThan(t0)
      expect(keptFigures(w)).toEqual([['cloud_credit', 4],
        ['extra_usage', 40], ['promo-1', 150]])
      expect(keptTimes(w)).toEqual({ as_of: t1, read: bothAt(t0, t1) })
      await w.clock.advance(31_000)
      await settle()
      const drawn = (lastDoc(w).credits as Dict).drawn as Dict[]
      expect(drawn.map((d) => (d.credit as Dict).kind))
        .toEqual(['cloud', 'extra', 'promo'])
    })
}

for (const [how, credential] of [
  ['no credential', (w: World) => { w.oauth.body = null }],
  ['an API key\'s credential', (w: World) => { w.oauth.kind = 'api-key' }],
] as const) {
  test(`an endpoint with ${how} isn't asked, and its credits clear`,
    async ($, on) => {
      const printed: Printed = { out: promo(200) }
      const w = creditsWorld(on, printed)
      await start($, w, 'terminal', STATUS)
      expect(keptFigures(w)).toEqual(BOTH)
      const asked = w.oauth.asked.length
      credential(w)
      await nextAsk(w)
      expect(w.oauth.asked.length).toBe(asked)
      expect(keptFigures(w)).toEqual([['promo-1', 200]])
    })
}

test('a credits ask whose command fails keeps the command\'s last credits ' +
  'beside the endpoint\'s fresh ones', async ($, on) => {
    const printed: Printed = { out: promo(200) }
    const w = creditsWorld(on, printed)
    await start($, w, 'terminal', STATUS)
    expect(keptFigures(w)).toEqual(BOTH)
    const t0 = askedAt(w)
    printed.out = null
    w.oauth.body = endpointCredits(3)
    await nextAsk(w)
    const t1 = askedAt(w)
    expect(keptFigures(w)).toEqual([['cloud_credit', 3],
      ['extra_usage', 40], ['promo-1', 200]])
    expect(keptTimes(w)).toEqual({ as_of: t1, read: bothAt(t1, t0) })
    // And a command printing what isn't a reading has failed too.
    printed.out = 'not json'
    w.oauth.body = endpointCredits(2)
    await nextAsk(w)
    expect(keptFigures(w)).toEqual([['cloud_credit', 2],
      ['extra_usage', 40], ['promo-1', 200]])
    expect(keptTimes(w).read).toEqual(bothAt(askedAt(w), t0))
    // Neither the status document nor the drawn credits carry the tags.
    for (const doc of w.docs) {
      expect(JSON.stringify(doc)).not.toContain('"from"')
      expect(JSON.stringify(doc)).not.toContain('"read_at"')
    }
    expect(w.docs.some((d) => JSON.stringify(d).includes('promo-1')))
      .toBe(true)
  })

test('a credits ask with both sources failing keeps every last credit, ' +
  'each still of its own source and read when it was', async ($, on) => {
    const printed: Printed = { out: promo(200) }
    const w = creditsWorld(on, printed)
    await start($, w, 'terminal', STATUS)
    const t0 = askedAt(w)
    printed.out = null
    w.oauth.status = 500
    await nextAsk(w)
    expect(askedAt(w)).toBeGreaterThan(t0)
    expect(keptFigures(w)).toEqual(BOTH)
    expect(keptTimes(w)).toEqual({ as_of: t0, read: bothAt(t0, t0) })
    // The next ask, the endpoint answering alone, still keeps the
    // command's.
    w.oauth.status = 200
    w.oauth.body = endpointCredits(3)
    await nextAsk(w)
    const t2 = askedAt(w)
    expect(keptFigures(w)).toEqual([['cloud_credit', 3],
      ['extra_usage', 40], ['promo-1', 200]])
    expect(keptTimes(w)).toEqual({ as_of: t2, read: bothAt(t2, t0) })
  })

test('with no command set, a failed endpoint keeps its credits and the ' +
  'time they were read', async ($, on) => {
    const w = creditsWorld(on, { out: null })
    w.files.delete(PROJECT_FILE)
    await start($, w, 'terminal', STATUS)
    const t0 = askedAt(w)
    expect(keptFigures(w)).toEqual([['cloud_credit', 4],
      ['extra_usage', 40]])
    w.oauth.status = 500
    await nextAsk(w)
    expect(askedAt(w)).toBeGreaterThan(t0)
    expect(keptTimes(w)).toEqual({ as_of: t0,
      read: [['cloud_credit', t0], ['extra_usage', t0]] })
  })

test('a failed source keeps its credits from the file as another session ' +
  'saved it during the ask, not as the ask began', async ($, on) => {
    const printed: Printed = { out: promo(200) }
    const w = creditsWorld(on, printed)
    await start($, w, 'terminal', STATUS)
    const [path, saved] = creditsFile(w)
    const t0 = askedAt(w)
    // Another session saves a fresher cloud credit while the command runs.
    const theirs = t0 + 200
    w.oauth.status = 500
    printed.out = promo(150)
    printed.during = () => w.files.set(path, encoder.encode(JSON.stringify({
      ...saved, as_of: theirs, credits: [{ id: 'cloud_credit',
        kind: 'cloud', remaining: 2, from: 'endpoint', read_at: theirs }] })))
    await nextAsk(w)
    expect(keptFigures(w)).toEqual([['cloud_credit', 2], ['promo-1', 150]])
    expect(keptTimes(w).read[0]).toEqual(['cloud_credit', theirs])
  })

test('a credit kept while its source fails is drawn for an hour after the ' +
  'source last answered, and again once it answers', async ($, on) => {
    const w = creditsWorld(on, { out: promo(200) })
    await start($, w, 'terminal', STATUS)
    const t0 = askedAt(w)
    w.oauth.status = 500
    const kinds = () => (((lastDoc(w).credits as Dict | undefined)?.drawn ??
      []) as Dict[]).map((d) => (d.credit as Dict).kind)
    /** The clock moved on to `s` seconds after t0, and settled. */
    const at = async (s: number) => {
      await w.clock.advance((t0 + s) * 1000 - w.clock.now())
      await settle()
    }
    await at(59 * 60)
    expect(keptTimes(w).read[0]).toEqual(['cloud_credit', t0])
    expect(kinds()).toEqual(['cloud', 'extra', 'promo'])
    await at(61 * 60)
    expect(kinds()).toEqual(['promo'])
    // Kept in the file all the while, and drawn again once the endpoint
    // answers.
    expect(keptFigures(w)).toEqual(BOTH)
    w.oauth.status = 200
    await at(67 * 60)
    expect(kinds()).toEqual(['cloud', 'extra', 'promo'])
  })

test('both sources answering with one id keep the endpoint\'s',
  async ($, on) => {
    const printed: Printed = { out: JSON.stringify({ schema_version: 1,
      credits: [{ id: 'cloud_credit', kind: 'cloud', remaining: 99 }] }) }
    const w = creditsWorld(on, printed)
    await start($, w, 'terminal', STATUS)
    expect(keptFigures(w)).toEqual([['cloud_credit', 4],
      ['extra_usage', 40]])
    expect((creditsFile(w)[1].credits as Dict[])[0]!.from).toBe('endpoint')
  })

test('a command unset after it saved credits clears them', async ($, on) => {
    const w = creditsWorld(on, { out: promo(200) })
    await start($, w, 'terminal', STATUS)
    expect(keptFigures(w)).toEqual(BOTH)
    w.files.set(PROJECT_FILE, encoder.encode('credits:\n  command: null\n'))
    w.mtimes.set(PROJECT_FILE, (NOW + 60) * 1000)
    await nextAsk(w)
    expect(keptFigures(w)).toEqual([['cloud_credit', 4],
      ['extra_usage', 40]])
  })

for (const [how, command] of [
  ['no command set', null],
  ['the command answering', promo(150)],
] as const) {
  test(`a failed endpoint, with ${how}, leaves the paying credit's ` +
    'reading where it was: the 🎮 figure stays the estimate, not a ' +
    'measured $0', async ($, on) => {
      const w = creditsWorld(on, { out: command },
        { CLAUDE_CODE_REMOTE: 'true' })
      if (command === null) w.files.delete(PROJECT_FILE)
      // The cloud credit as an ask long before the session read it.
      const before = 1_600_000_000
      const account = configAccountOf(SIGNED_IN)
      w.files.set(STATE + '/' + cacheName('claude', 'credits', account,
        'credits'), encoder.encode(JSON.stringify({ schema_version: 1,
        as_of: before, attempted_at: before, agent: 'claude',
        source: 'credits', account_name: account, period_start: 'credits',
        credits: [{ id: 'cloud_credit', kind: 'cloud', remaining: 4,
          granted: 250, currency: 'USD', expires_at: NOW + 30 * 86400,
          from: 'endpoint', read_at: before }] })))
      w.oauth.status = 500
      await start($, w, 'terminal', STATUS)
      await w.clock.advance(31_000)
      await settle()
      expect(askedAt(w)).toBeGreaterThan(before)
      expect(keptTimes(w).read[0]).toEqual(['cloud_credit', before])
      const doc = lastDoc(w)
      const start_s = ((doc.accounting as Dict).session as Dict)
        .start_s as number
      expect(start_s).toBeGreaterThan(before)
      const spending = doc.spending as Dict
      expect(spending.kind).toBe('cloud')
      expect(spending.session).toBeGreaterThan(0)
    })
}

test('a source that answers with no credits clears its own, and keeps the ' +
  'failed one\'s', async ($, on) => {
    const printed: Printed = { out: promo(200) }
    const w = creditsWorld(on, printed)
    await start($, w, 'terminal', STATUS)
    // The endpoint answers with none; the command fails.
    w.oauth.body = '{}'
    printed.out = null
    await nextAsk(w)
    expect(keptFigures(w)).toEqual([['promo-1', 200]])
    // The endpoint answers again; the command prints a reading with none.
    w.oauth.body = endpointCredits(4)
    printed.out = '{"schema_version": 1, "credits": []}'
    await nextAsk(w)
    expect(keptFigures(w)).toEqual([['cloud_credit', 4],
      ['extra_usage', 40]])
  })

test('with no sign-in, the command\'s credits are kept under the ' +
  '`account` option, a failed run keeping its last', async ($, on) => {
    const printed: Printed = { out: promo(200) }
    const w = creditsWorld(on, printed)
    w.files.delete('/claude/.claude.json')
    await start($, w, 'terminal', STATUS)
    expect(creditsFile(w)[1].account_name).toBe(OPTIONS.account)
    expect(keptFigures(w)).toEqual([['promo-1', 200]])
    const t0 = askedAt(w)
    printed.out = null
    await nextAsk(w)
    expect(askedAt(w)).toBeGreaterThan(t0)
    expect(keptFigures(w)).toEqual([['promo-1', 200]])
    expect(keptTimes(w)).toEqual({ as_of: t0, read: [['promo-1', t0]] })
    expect(w.oauth.asked.length).toBe(0)
  })

test('with no sign-in, a credits file saved with no source on its credits ' +
  'counts them as the command\'s', async ($, on) => {
    const printed: Printed = { out: promo(200) }
    const w = creditsWorld(on, printed)
    w.files.delete('/claude/.claude.json')
    await start($, w, 'terminal', STATUS)
    const [path, saved] = creditsFile(w)
    w.files.set(path, encoder.encode(JSON.stringify({ ...saved,
      credits: (saved.credits as Dict[]).map((c) => {
        const { from: _, read_at: __, ...rest } = c
        return rest
      }) })))
    printed.out = null
    await nextAsk(w)
    expect(keptFigures(w)).toEqual([['promo-1', 200]])
    expect((creditsFile(w)[1].credits as Dict[])[0]!.from).toBe('command')
  })

test('a kept credit that has expired is not drawn', async ($, on) => {
    const printed: Printed = { out: promo(200, NOW + 400) }
    const w = creditsWorld(on, printed)
    await start($, w, 'terminal', STATUS)
    printed.out = null
    await nextAsk(w)
    expect(keptFigures(w)).toEqual(BOTH)
    // Past the promotional credit's expiry, the next document.
    await nextAsk(w)
    const drawn = (lastDoc(w).credits as Dict).drawn as Dict[]
    expect(drawn.map((d) => (d.credit as Dict).kind))
      .toEqual(['cloud', 'extra'])
  })

test('a credits file saved with no source on its credits counts them as ' +
  'the endpoint\'s, and a fresh credit of the same id replaces one',
  async ($, on) => {
    const printed: Printed = { out: promo(200) }
    const w = creditsWorld(on, printed)
    await start($, w, 'terminal', STATUS)
    const [path, saved] = creditsFile(w)
    const untagged = (saved.credits as Dict[]).map((c) => {
      const { from: _, read_at: __, ...rest } = c
      return rest
    })
    w.files.set(path, encoder.encode(JSON.stringify(
      { ...saved, credits: untagged })))
    // The command fails: every credit is kept, as the endpoint's.
    printed.out = null
    w.oauth.status = 500
    await nextAsk(w)
    expect(keptFigures(w)).toEqual(BOTH)
    // The command answers: its fresh figure replaces the kept one.
    printed.out = promo(150)
    await nextAsk(w)
    expect(keptFigures(w)).toEqual([['cloud_credit', 4],
      ['extra_usage', 40], ['promo-1', 150]])
  })

test('the credential\'s kind: Bedrock or Vertex over the web, the web ' +
  'over a key, a key over the plan; a variable set empty, 0 or false is ' +
  'off', async () => {
    const BEDROCK = { CLAUDE_CODE_USE_BEDROCK: '1' }
    const VERTEX = { CLAUDE_CODE_USE_VERTEX: 'true' }
    const REMOTE = { CLAUDE_CODE_REMOTE: 'true' }
    const KEY = { ANTHROPIC_API_KEY: 'sk-ant-test' }
    const cases = [
      [{}, 'plan'],
      [KEY, 'key'],
      [REMOTE, 'remote'],
      [BEDROCK, 'elsewhere'],
      [VERTEX, 'elsewhere'],
      [{ ...REMOTE, ...KEY }, 'remote'],
      [{ ...BEDROCK, ...KEY }, 'elsewhere'],
      [{ ...VERTEX, ...KEY }, 'elsewhere'],
      [{ ...BEDROCK, ...REMOTE }, 'elsewhere'],
      [{ ...VERTEX, ...REMOTE }, 'elsewhere'],
      [{ ...BEDROCK, ...VERTEX, ...REMOTE, ...KEY }, 'elsewhere'],
      [{ CLAUDE_CODE_USE_BEDROCK: '0', CLAUDE_CODE_REMOTE: 'false',
        ANTHROPIC_API_KEY: 'FALSE' }, 'plan'],
      [{ CLAUDE_CODE_USE_BEDROCK: '', ...KEY }, 'key'],
      [{ CLAUDE_CODE_USE_VERTEX: 'False', CLAUDE_CODE_REMOTE: 'yes' },
        'remote'],
    ] as const
    for (const [env, kind] of cases) expect(credentialOf(env)).toBe(kind)
  })

test('a plan login under its windows bills its rows to nothing',
  async ($, on) => {
    const w = world(on)
    await start($, w, 'terminal', STATUS)
    expect(lastDoc(w).spending).toBeUndefined()
  })

test('a Claude Code on the web session bills its rows to the cloud credit',
  async ($, on) => {
    const w = world(on, undefined, false, true,
      { CLAUDE_CODE_REMOTE: 'true' })
    await start($, w, 'terminal', STATUS)
    const doc = lastDoc(w)
    const spending = doc.spending as Dict
    expect(spending.kind).toBe('cloud')
    expect(spending.since).toBe(null)
    expect(spending.main).toBeGreaterThan(0)
    const drawn = text(bandLines(BAND_ST, doc, COLS, HIDE,
      { rate: null, phase: 'running', ...AGENTS }).flat())
    expect(drawn).toContain(spec.E_CLOUD)
  })

test('an API key with no promotional credit bills its rows to the ' +
  'prepaid balance', async ($, on) => {
    const w = world(on, undefined, false, true,
      { ANTHROPIC_API_KEY: 'sk-ant-test' })
    await start($, w, 'terminal', STATUS)
    const doc = lastDoc(w)
    const spending = doc.spending as Dict
    expect(spending.kind).toBe('prepaid')
    const drawn = text(bandLines(BAND_ST, doc, COLS, HIDE,
      { rate: null, phase: 'running', ...AGENTS }).flat())
    expect(drawn).toContain(spec.E_PREPAID)
  })

for (const name of ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX']) {
  test(`${name} bills an API key's rows to nothing`, async ($, on) => {
    const w = world(on, undefined, false, true,
      { [name]: '1', ANTHROPIC_API_KEY: 'sk-ant-test' })
    await start($, w, 'terminal', STATUS)
    expect(lastDoc(w).spending).toBeUndefined()
  })
}

/** A world whose plan login has its 5-hour window full and extra usage on,
 * so 💸 pays. */
function extraWorld(on: On): World {
  const w = world(on)
  w.files.set(CWD + '/.config/agentree-statusline/config.local.yaml',
    encoder.encode('usage-source: native\n'))
  w.files.set('/claude/.claude.json', encoder.encode(
    '{"oauthAccount": {"accountUuid": "0f0f0f0f-test-account"}}'))
  w.oauth.body = JSON.stringify({ extra_usage: { is_enabled: true,
    monthly_limit: 50, used_credits: 10, currency: 'USD' } })
  w.usage.rateLimits = [
    { kind: 'five_hour', percentUsed: 100,
      resetsAt: '2026-08-16T05:00:00+00:00' },
    { kind: 'seven_day', percentUsed: 40,
      resetsAt: '2026-08-18T01:00:00+00:00' }]
  return w
}

// Extra usage paying since well before any of the session's records, as
// an earlier load kept it.
const EXTRA_SINCE = NOW - 30 * 86400
const EXTRA_SPELL = { session: SESSION, kind: 'extra', since: EXTRA_SINCE }

/** The band's 💸 counted from EXTRA_SINCE: every record is in, so 💸 is
 * the whole of 💰, where a load counting from itself would have none. */
function countsFromKeptStart(w: World) {
  const doc = lastDoc(w)
  const spending = doc.spending as Dict
  expect(spending.kind).toBe('extra')
  expect(spending.since).toBe(EXTRA_SINCE)
  const acc = doc.accounting as Dict
  const own = (acc.own as Dict).cost_usd as number
  expect(own).toBeGreaterThan(0)
  expect(Math.abs((spending.main as number) - own)).toBeLessThan(1e-9)
  expect(Math.abs((spending.session as number) -
    ((acc.session as Dict).cost_usd as number))).toBeLessThan(1e-9)
  expect(text(bandLines(BAND_ST, doc, COLS, HIDE,
    { rate: null, phase: 'running', ...AGENTS }).flat()))
    .toContain(spec.E_EXTRA)
}

test('when extra usage began paying survives a reload: the 💸 figure ' +
  'counts on from the start an earlier load kept in $.state',
  async ($, on) => {
    const w = extraWorld(on)
    const seed = { spell: EXTRA_SPELL, bracket: null }
    // The seed stands where the plugin reads it until the plugin writes its own.
    on('state.get', ($, e: any, next) =>
      e.plugin === 'agentree-statusline' && e.key === 'spending'
        ? { value: { value: w.spending.at(-1) ?? seed,
          version: w.spending.length + 1 } } : next(e))
    await start($, w, 'terminal', STATUS)
    await w.clock.advance(31_000)
    await settle()
    countsFromKeptStart(w)
    // And kept as it was, not restarted from the reload: what the plugin
    // wrote carries the same start, with the credit's first reading.
    const kept = w.spending.at(-1) as Dict
    expect(kept.spell).toEqual(EXTRA_SPELL)
    expect((kept.bracket as Dict).id).toBe('extra_usage')
  })

test('and a restart: with nothing in $.state, the start is read from the ' +
  'session\'s entry in the store, and kept there', async ($, on) => {
    const w = extraWorld(on)
    w.store.set('spending:' + SESSION, { spell: EXTRA_SPELL, bracket: null,
      saved_at: NOW - 86400 })
    await start($, w, 'terminal', STATUS)
    await w.clock.advance(31_000)
    await settle()
    countsFromKeptStart(w)
    const kept = w.store.get('spending:' + SESSION) as Dict
    expect(kept.spell).toEqual(EXTRA_SPELL)
    expect((kept.bracket as Dict).id).toBe('extra_usage')
    expect(kept.saved_at).toBeGreaterThan(NOW - 86400)
  })

test('another session\'s entry in the store is not this one\'s start',
  async ($, on) => {
    const w = extraWorld(on)
    const other = { spell: { ...EXTRA_SPELL, session: 'another-session' },
      bracket: null, saved_at: NOW - 86400 }
    w.store.set('spending:another-session', other)
    // Under this session's key, but of another session: not read either.
    w.store.set('spending:' + SESSION, other)
    await start($, w, 'terminal', STATUS)
    await w.clock.advance(31_000)
    await settle()
    const spending = lastDoc(w).spending as Dict
    expect(spending.kind).toBe('extra')
    expect(spending.since).toBeGreaterThanOrEqual(NOW)
    expect(w.store.get('spending:another-session')).toEqual(other)
  })

test('a session start drops the store\'s spending entries saved over 31 ' +
  'days ago, and keeps the rest', async ($, on) => {
    const w = world(on)
    const entry = (days: number) => ({ spell: { ...EXTRA_SPELL,
      session: 'old-' + days }, bracket: null, saved_at: NOW - days * 86400 })
    w.store.set('spending:old-40', entry(40))
    w.store.set('spending:old-30', entry(30))
    w.store.set('spending:no-time', { spell: EXTRA_SPELL, bracket: null })
    w.store.set('not-spending', entry(40))
    await start($, w, 'terminal', STATUS)
    expect(w.store.has('spending:old-40')).toBe(false)
    expect(w.store.has('spending:no-time')).toBe(false)
    expect(w.store.get('spending:old-30')).toEqual(entry(30))
    expect(w.store.has('not-spending')).toBe(true)
  })

test('a credits ask that never answers holds no document, and no second ' +
  'ask starts behind it', async ($, on) => {
    const w = world(on)
    w.files.set('/claude/.claude.json', encoder.encode(
      '{"oauthAccount": {"accountUuid": "0f0f0f0f-test-account"}}'))
    w.oauth.body = '{}'
    w.oauth.hang = true
    await start($, w, 'terminal', STATUS)
    const credits = () => w.oauth.asked.filter((a) =>
      a.url === 'https://api.anthropic.com/api/oauth/usage').length
    const first = lastDoc(w)
    expect(first.credits).toBeUndefined()
    const asked = credits()
    expect(asked).toBeGreaterThan(0)
    await w.clock.advance(31_000)
    await settle()
    expect(lastDoc(w)).not.toBe(first)
    await w.clock.advance(300_000)
    await settle()
    expect(credits()).toBe(asked)
    expect(logOf(w)).not.toContain('still running after')
  })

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

/** Where withShell's shell writes its output. */
const SHELL_OUTPUT = '/private/tmp/claude-501/p/tasks/bsh1.output'

/** The session file with a background shell the main thread opened,
 * `bsh1` labelled `Build the docs` and started at `stamp`, its call's
 * result naming SHELL_OUTPUT, and with `monitor` a Monitor after it,
 * `mon1`, labelled `Watch the CI checks` and started at `monitor`, an
 * event's notification naming its output file under HOME, placed as the
 * status line's; its path.  `command` is the shell's, and `description`
 * its call's, none where "". */
function withShell(w: World, stamp: string, monitor?: string,
  command = 'make docs\n  && open site', description = 'Build the docs'):
  string {
  const path = sessionFile('-shell')
  place(w, STATUS, path)
  const call = (ts: string, id: string, name: string, input: Dict) => ({
    type: 'assistant', timestamp: ts, message: { id: 'req-' + id,
      content: [{ type: 'tool_use', id, name, input }] } })
  const result = (ts: string, id: string, res: Dict, content = '') => ({
    type: 'user', timestamp: ts, message: { content: [
      { type: 'tool_result', tool_use_id: id, content }] },
    toolUseResult: res })
  const records = [
    call(stamp, 'tu-bg', 'Bash', { command,
      ...description ? { description } : {}, run_in_background: true }),
    result(stamp, 'tu-bg', { backgroundTaskId: 'bsh1' },
      'Command running in background with ID: bsh1. Output is being ' +
      'written to: ' + SHELL_OUTPUT + '. You will be notified when it ' +
      'completes.'),
    ...(monitor === undefined ? [] : [
      call(monitor, 'tu-mon', 'Monitor', { command: 'make watch',
        description: 'Watch the CI checks' }),
      result(monitor, 'tu-mon', { taskId: 'mon1', timeoutMs: 300_000 },
        'Monitor started (task mon1).'),
      { type: 'user', timestamp: monitor, message: { content:
        '<task-notification><task-id>mon1</task-id><output-file>' + HOME +
        '/tasks/mon1.output</output-file><event>green</event>' +
        '</task-notification>' } }]),
  ]
  const extra = encoder.encode(records
    .map((r) => JSON.stringify(r) + '\n').join(''))
  const was = w.files.get(path)!
  const bytes = new Uint8Array(was.length + extra.length)
  bytes.set(was)
  bytes.set(extra, was.length)
  w.files.set(path, bytes)
  return path
}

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

/** The closing line as the plugin draws it: one row high, a space and no
 * more, with no `✻ <word> for` and no tag. */
async function blankClosing($: any, word: string, durationMs: number) {
  const ui = await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
    component: 'TurnDuration', props: { word, durationMs },
    viewport: { columns: COLS, rows: 40 } })
  const tree = await ui.drawn() as Drawn
  expect(tree.type).toBe('Box')
  expect(tree.props?.height).toBe(1)
  const rows = (tree.children ?? []) as Drawn[]
  expect(rows.length).toBe(1)
  expect(rows[0].type).toBe('Text')
  expect(rows[0].children).toEqual([' '])
}

test('a turn ends on a blank closing line', async ($, on) => {
  const w = world(on)
  await start($, w, 'terminal', COST)
  await $.turn.complete({ answer: '', durationMs: 65_000,
    isAborted: false, turnId: 't1', reason: 'answer' })
  await settle()
  await blankClosing($, 'Worked', 65_000)
})

/** A composer prompt's row drawn, as its instance `requestId`. */
async function drawPrompt($: any, text: string, requestId: string) {
  await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
    component: 'UserMessage', requestId, props: { text,
      isExpanded: false, origin: { kind: 'composer' } } })
}

/** The footer line as drawn while a turn runs. */
async function footer($: any) {
  return $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
    component: 'PromptHint', props: { isDraft: false, isWorking: true,
      hint: '-- INSERT --' } })
}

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

/** Starts the session on STATUS and opens a turn with the prompt "Go on.",
 * its record in the transcript as the turn opens: the status document
 * read then, the start line drawn from it, and the prompt's row as the
 * composer's UserMessage draws it. */
async function promptTagged($: any, w: World) {
  const path = await start($, w, 'terminal', STATUS)
  const prompt = JSON.stringify({ message: { content: 'Go on.' },
    promptId: 'p-next', promptSource: 'typed',
    timestamp: '2026-08-16T08:20:00Z', type: 'user',
    userType: 'external' }) + '\n'
  const before = w.files.get(path)!
  const grown = new Uint8Array(before.length + prompt.length)
  grown.set(before)
  grown.set(encoder.encode(prompt), before.length)
  w.files.set(path, grown)
  await $.turn.start({ text: 'Go on.', turnId: 't3' })
  await settle()
  const doc = lastDoc(w)
  expect((doc.transcript as Dict).prompt_id).toBe('p-next')
  const tag = startLine(BAND_ST, doc, HIDE)
  expect(tag.length).toBeGreaterThan(0)
  const typed = await $.ui.mount({ plugin: 'agentree-statusline',
    surface: 'terminal', component: 'UserMessage',
    props: { text: 'Go on.', isExpanded: false,
      origin: { kind: 'composer' } } })
  return { doc, tag, typed }
}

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

/** Appends `records` to the transcript at `path`, a line each. */
function append(w: World, path: string, records: readonly Dict[]) {
  const more = encoder.encode(records.map((r) => JSON.stringify(r) + '\n')
    .join(''))
  const before = w.files.get(path)!
  const grown = new Uint8Array(before.length + more.length)
  grown.set(before)
  grown.set(more, before.length)
  w.files.set(path, grown)
}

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

/** A band row as AbovePromptList hands it, of `plugin`, a Text of its
 * name. */
const listRow = (plugin: string) =>
  ({ plugin, tree: h('Text', null, plugin) as RenderElement })

/** Each arrangement of the band's rows as it reaches core, by plugin,
 * oldest first: a hook beneath every plugin's, registered before the
 * test's first call on `$`.  The engine hands it copies of the rows, so
 * whether a row is passed on itself is orderRows' test's to say. */
function stackedRows(on: On): string[][] {
  const seen: string[][] = []
  on('ui.render', { component: 'AbovePromptList' }, async ($, e, next) => {
    seen.push(e.props.rows.map((r) => r.plugin))
    return next(e)
  })
  return seen
}

/** The band's rows `rows` (hand-built, in that order), mounted as the
 * engine hands them to AbovePromptList. */
const mountList = ($: any, rows: { plugin: string }[]) =>
  $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
    component: 'AbovePromptList', props: { ...BAND, isCollapsed: false,
      rows } })

/** `w`'s project-local file setting band-order to `order`. */
const bandOrder = (w: World, order: Flowable) =>
  w.files.set(CWD + '/.config/agentree-statusline/config.local.yaml',
    encoder.encode(yamlFlow({ 'band-order': order }) + '\n'))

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


test('a tracker store with no profiles_v3 is logged once a load, and ' +
  'gives no reading', async ($, on) => {
    const w = world(on)
    w.files.set('/tracker.plist', encoder.encode(
      '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>' +
      '<key>activeProfileId</key><string>golden</string></dict></plist>\n'))
    const { doc } = await promptTagged($, w)
    expect((doc.limits as Dict).weekly_pct ?? null).toBe(null)
    await promptTagged($, w)
    expect(logOf(w).split(TRACKER_NO_PROFILES).length - 1).toBe(1)
  })

test('a transcript over 4 MiB is read in pieces through the shell',
  async ($, on) => {
    // The shell's `tail -c +N | head -c L | base64`, over the world's
    // files: what readRange asks for a file `$.fs.read` will not take.
    const ranged: string[] = []
    const w: World = world(on, (e) => {
      const [cmd, , script, , from, file, want] = e.argv
      if (cmd !== '/bin/sh' || !script.includes('base64')) return NO_GIT_HERE
      ranged.push(from)
      const f = w.files.get(file)!
      const piece = f.subarray(Number(from) - 1,
        Number(from) - 1 + Number(want))
      let s = ''
      for (const b of piece) s += String.fromCharCode(b)
      return { ...NO_GIT_HERE, exitCode: 0, stdout: btoa(s) + '\n',
        stderr: '' }
    })
    // main.jsonl's records again and again past the limit: the requests
    // repeat, so the reading is the one copy's, read through every piece.
    const one = w.files.get(MAIN)!
    const copies = Math.ceil((4.5 * 1024 * 1024) / one.length)
    const big = new Uint8Array(one.length * copies)
    for (let i = 0; i < copies; i++) big.set(one, i * one.length)
    w.files.set(MAIN, big)
    const path = await start($, w, 'terminal', MAIN)
    expect(ranged.length).toBeGreaterThan(1)
    const { agents: _, ...doc } = lastDoc(w)
    const want = await statusOf(w, path, doc.rate as number | null)
    expect(JSON.parse(JSON.stringify(doc)))
      .toEqual(JSON.parse(JSON.stringify(want)))
  })

// With no calibration yet, a document starts the scan behind it, which
// writes the shared window-cost cache, in _windowCostsText's bytes,
// through the shell: a temporary file renamed over it, never
// `$.fs.write`, which a reader can see torn.
test('a scan writes the shared window-cost cache through a rename',
  async ($, on) => {
    const costs = statePath(STATE, 'window-costs')
    const viaShell: string[] = []
    const w: World = world(on, (e) => {
      const [cmd, , script, , path] = e.argv
      if (cmd !== '/bin/sh' || !script.includes('mv -f')) return NO_GIT_HERE
      viaShell.push(path)
      w.files.set(path, encoder.encode(e.init?.stdin ?? ''))
      return { ...NO_GIT_HERE, exitCode: 0, stderr: '' }
    }, false, false)
    const path = '/claude/projects/-work/scanned.jsonl'
    const bytes = w.files.get(MAIN)!
    w.files.set(path, bytes)
    await start($, w, 'terminal', MAIN)
    for (let i = 0; i < 20 && !w.files.has(costs); i++) await settle()
    expect(viaShell).toEqual([costs])
    const text = new TextDecoder().decode(w.files.get(costs)!)
    const files = _windowCostsFiles(text)!
    expect(_windowCostsText(files)).toBe(text)
    expect(files[path].off).toBe(bytes.lastIndexOf(10) + 1)
    expect(files[path].recs.length).toBeGreaterThan(0)
  })

// A scan reads each transcript once, its kept digest checked from the same
// read; a later scan reads no transcript whose size and mtime are as they
// were, and one appended to once, from before its kept offset.
test('a scan reads a transcript once, and a rescan only one that changed',
  async ($, on) => {
    const costs = statePath(STATE, 'window-costs')
    const w: World = world(on, (e) => {
      const [cmd, , script, , path] = e.argv
      if (cmd !== '/bin/sh' || !script.includes('mv -f')) return NO_GIT_HERE
      w.files.set(path, encoder.encode(e.init?.stdin ?? ''))
      return { ...NO_GIT_HERE, exitCode: 0, stderr: '' }
    }, false, false)
    const path = '/claude/projects/-work/rescanned.jsonl'
    const bytes = w.files.get(MAIN)!
    w.files.set(path, bytes)
    const of = (p: string) => w.reads.filter((r) => r === p).length
    const scans = () => w.lists.filter((p) => p === '/claude/projects').length
    const rescan = async () => {
      const was = scans()
      await w.clock.advance(301_000)
      for (let i = 0; i < 20 && scans() === was; i++) await settle()
      await settle()
      expect(scans()).toBeGreaterThan(was)
    }
    await start($, w, 'terminal', MAIN)
    for (let i = 0; i < 20 && !w.files.has(costs); i++) await settle()
    expect(of(path)).toBe(1)
    await rescan()
    expect(of(path)).toBe(1)
    // Appended to: read once more, and its records read on from the end.
    const more = new Uint8Array(bytes.length * 2)
    more.set(bytes)
    more.set(bytes, bytes.length)
    w.files.set(path, more)
    await rescan()
    expect(of(path)).toBe(2)
    const files = _windowCostsFiles(new TextDecoder()
      .decode(w.files.get(costs)!))!
    expect(files[path].off).toBe(more.lastIndexOf(10) + 1)
  })

// A load's first scan, with the shared window-cost cache on disk: a file
// the cache holds to its end, last written before the cache was, is not
// read; one written since is, as is one the cache holds only part of.
test('a load\'s first scan reads no file the cost cache holds whole',
  async ($, on) => {
    const costs = statePath(STATE, 'window-costs')
    const w: World = world(on, (e) => {
      const [cmd, , script, , path] = e.argv
      if (cmd !== '/bin/sh' || !script.includes('mv -f')) return NO_GIT_HERE
      w.files.set(path, encoder.encode(e.init?.stdin ?? ''))
      return { ...NO_GIT_HERE, exitCode: 0, stderr: '' }
    }, false, false)
    const main = w.files.get(MAIN)!
    const bytes = main.subarray(0, main.lastIndexOf(10) + 1)
    const held = '/claude/projects/-work/held-whole.jsonl'
    const since = '/claude/projects/-work/written-since.jsonl'
    const part = '/claude/projects/-work/held-in-part.jsonl'
    for (const p of [held, since, part]) w.files.set(p, bytes)
    const kept = { off: bytes.length, tail: null, recs: [] }
    w.files.set(costs, encoder.encode(_windowCostsText({ [held]: kept,
      [since]: kept, [part]: { ...kept, off: bytes.length - 1 } })))
    w.mtimes.set(costs, NOW * 1000)
    w.mtimes.set(held, NOW * 1000 - 60_000)
    w.mtimes.set(part, NOW * 1000 - 60_000)
    w.mtimes.set(since, NOW * 1000 + 1)
    const of = (p: string) => w.reads.filter((r) => r === p).length
    await start($, w, 'terminal', MAIN)
    for (let i = 0; i < 20 && of(since) === 0; i++) await settle()
    await settle()
    expect(of(held)).toBe(0)
    expect(of(since)).toBe(1)
    expect(of(part)).toBe(1)
  })

// What an idle refresh, with nothing written since the last, asks of the
// engine: no transcript, agent file or project file read, no process
// started, and a handful of small reads; a calibration scan due behind
// it lists the projects and reads none of their unchanged files.  The
// budget is the count of each, so a new idle cost fails here rather than
// being found on a CPU meter.
test('an idle refresh reads no transcript and starts no process',
  async ($, on) => {
    const w: World = world(on)
    const scanned = '/claude/projects/-work/idle-scanned.jsonl'
    w.files.set(scanned, w.files.get(MAIN)!)
    const path = await start($, w, 'terminal', STATUS)
    // Two refreshes in, so the first reads of everything are done, and
    // the calibration due once its 5 minutes are up has run once.
    for (const ms of [31_000, 301_000]) {
      await w.clock.advance(ms)
      await settle()
    }
    const idle = async (ms: number) => {
      const at = { reads: w.reads.length, lists: w.lists.length,
        runs: w.runs.length, docs: w.docs.length }
      await w.clock.advance(ms)
      await settle()
      expect(w.docs.length).toBeGreaterThan(at.docs)
      return { reads: w.reads.slice(at.reads), lists: w.lists.slice(at.lists),
        runs: w.runs.slice(at.runs).map((a) => a[0] === 'git' ? 'git'
          : a.join(' ')) }
    }
    const notGit = (runs: string[]) => runs.filter((r) => r !== 'git')
    // An idle refresh: the session's git, and nothing else started.
    const plain = await idle(31_000)
    expect(plain.reads.filter((p) => p.endsWith('.jsonl'))).toEqual([])
    expect(notGit(plain.runs)).toEqual([])
    expect(plain.runs.length).toBeLessThanOrEqual(2)
    // The state files the document is made from, each a few KiB: 6 today.
    expect(plain.reads.every((p) => p.startsWith('/state/') ||
      p === '/tracker.plist')).toBe(true)
    expect(plain.reads.length).toBeLessThanOrEqual(8)
    expect(plain.lists.length).toBeLessThanOrEqual(6)
    expect(path).toContain('/claude/projects/')
    // One with a calibration scan due: the projects listed, none of their
    // unchanged files read, and the shared cost cache, unchanged, not
    // written again.
    const scan = await idle(301_000)
    expect(scan.reads.filter((p) => p.endsWith('.jsonl'))).toEqual([])
    expect(scan.lists).toContain('/claude/projects')
    expect(notGit(scan.runs)).toEqual([])
  })

// The heavy lines name what cost what: each read and process counted under
// the part its path serves, the parts listed costliest first, and a
// minute's drawing logged only past CONFIG.drawNoteMs, its components
// costliest first.
test('the heavy lines split the cost by part and by component', () => {
  expect(partOf('/p/-work/s/subagents/agent-a.jsonl')).toBe('agents')
  expect(partOf('/p/-other/other-session.jsonl')).toBe('scan')
  expect(partOf('/state/claude-window-costs-x.cache')).toBe('files')
  expect(partOfRun(['/bin/sh', '-c', 'tail', 'sh', '1',
    '/p/-other/big.jsonl', '4096'])).toBe('scan')
  expect(partOfRun(['git', 'rev-parse'])).toBe('git')
  expect(partOfRun(['/bin/rm', '-f', '--', '/state/old'])).toBe('sweep')
  const c = (reads: number, mib: number, spawns: number) =>
    ({ reads, readBytes: mib * 1048576, lists: 0, spawns })
  expect(ioText({ ...c(150, 180, 273), parts: { files: c(3, 0, 0),
    scan: c(147, 180, 273) } })).toBe('since the last refresh: 150 reads, ' +
    '180.0 MiB, 0 listings, 273 processes; scan: 147 reads, 180.0 MiB, ' +
    '0 listings, 273 processes; files: 3 reads, 0.0 MiB, 0 listings, ' +
    '0 processes')
  const cheap = CONFIG.drawNoteMs / 2
  expect(drawingNote([['AbovePrompt', { draws: 60, ms: cheap }]], 1))
    .toBeNull()
  expect(drawingNote([['UserMessage', { draws: 900, ms: 300 }],
    ['AbovePrompt', { draws: 60, ms: CONFIG.drawNoteMs }]], 1))
    .toBe(`heavy drawing: ${CONFIG.drawNoteMs + 300}ms in 1.0 min ` +
      `(AbovePrompt 60 draws ${CONFIG.drawNoteMs}ms, ` +
      'UserMessage 900 draws 300ms)')
})

// ════════════════════════════════════════════════════════════════════════════
// The folds saved, and a reload reading on from them.
// ════════════════════════════════════════════════════════════════════════════

/** A transcript of main.jsonl's bytes at a path no other test reads, so no
 * fold is kept for it yet; and the line end halfway through. */
function savedWorld(on: On, path: string) {
  const w = world(on)
  const bytes = w.files.get(MAIN)!
  w.files.set(path, bytes)
  const half = bytes.indexOf(10, bytes.length >> 1) + 1
  return { w, bytes, half, dir: statePath(STATE, 'main-fold', path) }
}

/** `fold` saved for a transcript, with `meta`, into `dir`, as a first save
 * writes it. */
function plant(w: World, dir: string, fold: MainFold, meta: FoldMeta) {
  const save = foldSave(fold, meta)!
  for (const [i, t] of save.parts) {
    w.files.set(dir + '/' + partName(i), encoder.encode(t))
  }
  w.files.set(dir + '/' + save.slot, encoder.encode(save.head))
}

/** A status document's figures, as JSON, without the plugin's own `agents`,
 * which statusOf does not make. */
function figuresOf(doc: Dict): Dict {
  const { agents: _, ...figures } = doc
  return JSON.parse(JSON.stringify(figures)) as Dict
}

/** The status document over `bytes` in place of `path`'s own. */
async function statusOver(w: World, path: string, bytes: Uint8Array,
  rate: number | null) {
  const was = w.files.get(path)!
  w.files.set(path, bytes)
  try {
    return JSON.parse(JSON.stringify(await statusOf(w, path, rate)))
  } finally {
    w.files.set(path, was)
  }
}

// The saved fold planted empty, at the halfway line: a reload that reads
// on from it folds only the lines after it, which the document shows.
test('a reload reads on from the saved fold, not the whole transcript',
  async ($, on) => {
    const path = sessionFile('-saved-fold')
    const { w, bytes, half, dir } = savedWorld(on, path)
    plant(w, dir, newMainFold(), foldMeta(bytes, half))
    await start($, w, 'terminal', path)
    const doc = figuresOf(lastDoc(w))
    const rate = doc.rate as number | null
    expect(doc).toEqual(await statusOver(w, path, bytes.subarray(half), rate))
    expect(doc).not.toEqual(await statusOver(w, path, bytes, rate))
  })

// One whose transcript's bytes are not the ones it was folded from is
// passed over, the transcript folded from the start, and saved afresh.
test('a saved fold of other bytes is not read, and is saved over',
  async ($, on) => {
    const path = sessionFile('-saved-other')
    const { w, bytes, half, dir } = savedWorld(on, path)
    const other = bytes.slice()
    other[0] = 0x20
    plant(w, dir, newMainFold(), foldMeta(other, half))
    await start($, w, 'terminal', path)
    const doc = figuresOf(lastDoc(w))
    expect(doc).toEqual(await statusOver(w, path, bytes,
      doc.rate as number | null))
    const whole = newMainFold()
    for (const r of _recordsOf(bytes)) foldMain(whole, r)
    const back = foldLoad((n) => {
      const f = w.files.get(dir + '/' + n)
      return f ? new TextDecoder().decode(f) : null
    })
    expect(back?.meta).toEqual(foldMeta(bytes, bytes.lastIndexOf(10) + 1))
    expect(JSON.stringify(foldSave(back!.fold, back!.meta)))
      .toBe(JSON.stringify(foldSave(whole, back!.meta)))
  })

/** A world whose shell reads (`tail -c +N | head -c L | base64`) are
 * recorded: the widest asked for, and where each read over the check
 * digests' 4 KiB starts.  Read whole, every one of those is a multiple of
 * its 2 MiB; read in pieces, each piece after the first starts at a line's
 * end, off that grid. */
function shellWorld(on: On) {
  const seen = { widest: 0, froms: [] as number[] }
  const w: World = world(on, (e) => {
    const [cmd, , script, , from, file, want] = e.argv
    if (cmd !== '/bin/sh' || !script.includes('base64')) return NO_GIT_HERE
    seen.widest = Math.max(seen.widest, Number(want))
    if (Number(want) > 4096) seen.froms.push(Number(from) - 1)
    const f = w.files.get(file)!
    const piece = f.subarray(Number(from) - 1,
      Number(from) - 1 + Number(want))
    const s: string[] = []
    for (let i = 0; i < piece.length; i += 8192) {
      s.push(String.fromCharCode(...piece.subarray(i, i + 8192)))
    }
    return { ...NO_GIT_HERE, exitCode: 0, stdout: btoa(s.join('')) + '\n',
      stderr: '' }
  })
  return { w, seen }
}

/** `one` repeated past `mib` MiB. */
function repeated(one: Uint8Array, mib: number): Uint8Array {
  const copies = Math.ceil((mib * 1024 * 1024) / one.length)
  const bytes = new Uint8Array(one.length * copies)
  for (let i = 0; i < copies; i++) bytes.set(one, i * one.length)
  return bytes
}

/** The shell reads `seen` recorded within 2 MiB each, and at least two of
 * them starting at a line's end of `bytes` off the 2 MiB grid. */
function readInPieces(seen: { widest: number; froms: number[] },
  bytes: Uint8Array) {
  expect(seen.widest).toBeLessThanOrEqual(2 * 1024 * 1024)
  const starts = seen.froms.filter((at) => at % (2 * 1024 * 1024) !== 0 &&
    bytes[at - 1] === 10)
  expect(starts.length).toBeGreaterThanOrEqual(2)
}

// A long stretch past the fold, as on the first read of a long session,
// is folded a piece at a time, so no more than a piece of it is held at
// once, and the fold saved.  The copies of main.jsonl's records past two
// pieces' length put piece ends mid-record.  It folds 17 MiB twice, some
// 11 s on an idle machine: three budgets.
test('a long transcript is folded in pieces, and saved',
  { timeoutMs: 3 * BUDGET_MS }, async ($, on) => {
    const path = sessionFile('-pieces')
    const { w, seen } = shellWorld(on)
    const bytes = repeated(w.files.get(MAIN)!, 17)
    w.files.set(path, bytes)
    await start($, w, 'terminal', path)
    readInPieces(seen, bytes)
    const doc = figuresOf(lastDoc(w))
    expect(doc).toEqual(await statusOver(w, path, bytes,
      doc.rate as number | null))
    const whole = newMainFold()
    for (const r of _recordsOf(bytes)) foldMain(whole, r)
    const dir = statePath(STATE, 'main-fold', path)
    const back = foldLoad((n) => {
      const f = w.files.get(dir + '/' + n)
      return f ? new TextDecoder().decode(f) : null
    })
    expect(back?.meta).toEqual(foldMeta(bytes, bytes.length))
    expect(JSON.stringify(foldSave(back!.fold, back!.meta)))
      .toBe(JSON.stringify(foldSave(whole, back!.meta)))
  })

// A long agent file is folded a piece at a time too, and the fold it saves
// is the whole file's.  Its records repeated past three pieces' length put
// piece ends mid-record.
test('a long agent file is folded in pieces, and saved',
  { timeoutMs: 3 * BUDGET_MS }, async ($, on) => {
    const { w, seen } = shellWorld(on)
    const path = sessionFile('-agent-pieces')
    const agent = path.slice(0, -'.jsonl'.length) +
      '/subagents/agent-fork1.jsonl'
    w.files.set(path, w.files.get(STATUS)!)
    const bytes = repeated(w.files.get(
      '/fixtures/transcripts/status/agents/subagents/agent-fork1.jsonl')!, 25)
    w.files.set(agent, bytes)
    await start($, w, 'terminal', path)
    readInPieces(seen, bytes)
    const slot = foldDir(STATE, path) + '/' + slotNames(agent)[1]
    const end = bytes.lastIndexOf(10) + 1
    expect(new TextDecoder().decode(w.files.get(slot)!)).toBe(
      agentFoldText(readOn(bytes, 0), 1, tailAt(bytes, end)))
  })

// The saved cuts the plugin once kept are removed on its first read: `rm`
// is handed only the names a cut was saved under, and `rmdir` each
// directory, so one that holds anything else stays.
test('the old saved cuts are removed, by their names alone', async ($, on) => {
  const ran: (readonly string[])[] = []
  const w = world(on, (e) => {
    if (e.argv[0] === '/bin/rm' || e.argv[0] === '/bin/rmdir') {
      ran.push(e.argv)
      return { ...NO_GIT_HERE, exitCode: 0, stderr: '' }
    }
    return NO_GIT_HERE
  })
  const cuts = STATE + '/claude-main-cuts-mod'
  const a = cuts + '/' + '0123456789abcdef'.repeat(2)
  const b = cuts + '/' + 'fedcba9876543210'.repeat(2)
  for (const p of [a + '/head.json', a + '/part-0.jsonl', a + '/part-12.jsonl',
    b + '/head.json', b + '/notes.txt', cuts + '/keep/head.json',
    cuts + '/stray.json']) {
    w.files.set(p, encoder.encode('{}'))
  }
  await start($, w, 'terminal', MAIN)
  expect(ran).toEqual([
    ['/bin/rm', '-f', '--', a + '/head.json', a + '/part-0.jsonl',
      a + '/part-12.jsonl', b + '/head.json'],
    ['/bin/rmdir', '--', a, b, cuts],
  ])
})

// ════════════════════════════════════════════════════════════════════════════
// The agents' folds saved, and a reload reading on from them.
// ════════════════════════════════════════════════════════════════════════════

/** The status fixture and its agent at paths no other test reads, so no
 * fold is kept for them yet: the transcript, the agent's path and bytes,
 * the line end halfway through those, and the agent's two slots. */
function agentWorld(on: On, name: string) {
  const w = world(on)
  const path = sessionFile('-' + name)
  const agent = path.slice(0, -'.jsonl'.length) +
    '/subagents/agent-fork1.jsonl'
  w.files.set(path, w.files.get(STATUS)!)
  const bytes = w.files.get(
    '/fixtures/transcripts/status/agents/subagents/agent-fork1.jsonl')!
  w.files.set(agent, bytes)
  const half = bytes.indexOf(10, bytes.length >> 1) + 1
  const dir = foldDir(STATE, path)
  const slots = slotNames(agent).map((n) => dir + '/' + n)
  return { w, path, agent, bytes, half, slots }
}

/** The check digest of `bytes` at `pos`. */
function tailAt(bytes: Uint8Array, pos: number) {
  return tailDigest(bytes.subarray(Math.max(0, pos - AGENT_CHECK_BYTES), pos))
}

/** An empty fold at `pos`, read on over `bytes` from there. */
function readOn(bytes: Uint8Array, pos: number) {
  const f = newAgentFold()
  f.pos = pos
  foldAgentBytes(f, bytes.subarray(pos))
  return f
}

// An agent's fold planted empty at its halfway line, as a first save
// writes it, to the second slot: a reload reads on from it, so the fold
// the plugin saves, to the first slot, holds only the second half.
test('a reload reads an agent on from its saved fold, and saves it to ' +
  'the other slot', async ($, on) => {
  const { w, path, bytes, half, slots } = agentWorld(on, 'agent-saved')
  const empty = newAgentFold()
  empty.pos = half
  w.files.set(slots[1], encoder.encode(
    agentFoldText(empty, 1, tailAt(bytes, half))))
  await start($, w, 'terminal', path)
  const end = bytes.lastIndexOf(10) + 1
  expect(new TextDecoder().decode(w.files.get(slots[0])!)).toBe(
    agentFoldText(readOn(bytes, half), 2, tailAt(bytes, end)))
})

// The newer slot torn, as $.fs.write can leave it to a reader, and the
// older one sound: the older is read on from, and saved over.
test('a torn agent fold falls back to the other slot', async ($, on) => {
  const { w, path, bytes, half, slots } = agentWorld(on, 'agent-torn')
  const sound = readOn(bytes.subarray(0, half), 0)
  w.files.set(slots[1], encoder.encode(
    agentFoldText(sound, 3, tailAt(bytes, half))))
  const torn = agentFoldText(sound, 4, tailAt(bytes, half))
  w.files.set(slots[0], encoder.encode(torn.slice(0, torn.length >> 1)))
  await start($, w, 'terminal', path)
  const end = bytes.lastIndexOf(10) + 1
  expect(new TextDecoder().decode(w.files.get(slots[0])!)).toBe(
    agentFoldText(readOn(bytes, 0), 4, tailAt(bytes, end)))
})

// A fold saved against other bytes is passed over, and the file folded
// from its start, saved after the highest seq either slot holds.
test('an agent fold of other bytes is not read', async ($, on) => {
  const { w, path, bytes, half, slots } = agentWorld(on, 'agent-other')
  w.files.set(slots[0], encoder.encode(
    agentFoldText(readOn(bytes.subarray(0, half), 0), 6, 'f'.repeat(64))))
  await start($, w, 'terminal', path)
  const end = bytes.lastIndexOf(10) + 1
  expect(new TextDecoder().decode(w.files.get(slots[1])!)).toBe(
    agentFoldText(readOn(bytes, 0), 7, tailAt(bytes, end)))
  expect(w.files.get(slots[0])!.length).toBeGreaterThan(0)
})

test('the old agent folds are removed, by their names alone',
  async ($, on) => {
    const ran: (readonly string[])[] = []
    const w = world(on, (e) => {
      if (e.argv[0] === '/bin/rm' || e.argv[0] === '/bin/rmdir') {
        ran.push(e.argv)
        return { ...NO_GIT_HERE, exitCode: 0, stderr: '' }
      }
      return NO_GIT_HERE
    })
    const old = STATE + '/claude-agent-folds-mod'
    const a = old + '/' + '0123456789abcdef'.repeat(2)
    const f = '89abcdef01234567'.repeat(2) + '.json'
    for (const p of [a + '/' + f, a + '/notes.txt', old + '/stray.json']) {
      w.files.set(p, encoder.encode('{}'))
    }
    await start($, w, 'terminal', STATUS)
    expect(ran.filter((r) => r.some((x) => x.startsWith(old)))).toEqual([
      ['/bin/rm', '-f', '--', a + '/' + f],
      ['/bin/rmdir', '--', a, old],
    ])
  })

// ════════════════════════════════════════════════════════════════════════════
// A resumed session, and the events a live one sends in another order.
// ════════════════════════════════════════════════════════════════════════════

const RESUMED = sessionFile('-work')
const ASKED = 'Say done.'
const ASKED_MS = 5_000

/** The history a resume opens on: the status fixture, where the session's
 * id would put it. */
function resumed(w: World) {
  w.files.set(RESUMED, w.files.get(STATUS)!)
}

/** The transcript grown by `recs`, one line each, as the engine appends. */
function grow(w: World, ...recs: object[]) {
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
async function askAndAnswer($: any, w: World) {
  grow(w, { message: { content: ASKED }, promptId: 'p-resume',
    promptSource: 'typed', timestamp: '2026-08-16T02:20:00Z', type: 'user',
    userType: 'external' })
  await $.turn.start({ text: ASKED, turnId: 't-resume' })
  await settle()
  grow(w, ANSWER)
  await $.turn.complete(COMPLETE)
  await settle()
}

const ANSWER = { isSidechain: false, message: { content: [{ text: 'Done.',
  type: 'text' }], id: 'req-r1', usage: { cache_creation_input_tokens: 500,
  cache_read_input_tokens: 41000, input_tokens: 3, output_tokens: 40 } },
requestId: 'req-r1', timestamp: '2026-08-16T02:20:05Z', type: 'assistant' }
const COMPLETE = { answer: 'Done.', durationMs: ASKED_MS, isAborted: false,
  turnId: 't-resume', reason: 'answer' } as const

/** A turn as Claude Code runs one live: the prompt's record as it opens,
 * and turn.complete before the answer's record, which Claude Code writes
 * only after its Stop hooks; `land` says whether it is written at all. */
async function askLive($: any, w: World, land: boolean) {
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
function stamped(w: World): boolean {
  return [...w.store.keys()].some((k) => k.startsWith('receipt-at:'))
}

/** Moves the clock on in the plugin's polling steps until it has stamped, or
 * `ms` have passed. */
async function until(w: World, ms: number) {
  for (let t = 0; t < ms && !stamped(w); t += 500) {
    await w.clock.advance(500)
  }
}

/** The receipt's lines as the closing line should draw them at `now`,
 * worked out from the transcript's bytes: receiptLines over the cost
 * document, at the band's width with the band's indent, for a turn that
 * took `durationMs`. */
async function receiptOf(w: World, now: number,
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
async function closing($: any, durationMs: number) {
  return drawnRows(await $.ui.mount({ plugin: 'agentree-statusline',
    surface: 'terminal', component: 'TurnDuration',
    props: { word: 'Worked', durationMs },
    viewport: { columns: COLS, rows: 40 } }))
}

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

// ════════════════════════════════════════════════════════════════════════════
// A subagent's run, and its receipt under its task notification.
// ════════════════════════════════════════════════════════════════════════════

const AGENT = 'a1'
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

/** The clock `ago` ms back, as a transcript stamps it. */
const stampAgo = (w: World, ago: number) =>
  new Date(w.clock.now() - ago).toISOString()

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

/** turn.complete of the agent's run, as agentEnds raises it. */
function agentEnd(turn: string, durationMs: number, requests = 1,
  agent = AGENT) {
  const n = (v: number) => v * requests
  return { agentId: agent, answer: 'Done.', durationMs,
    isAborted: false, turnId: turn, reason: 'answer' as const,
    ...(requests ? { usage: { input_tokens: n(12), output_tokens: n(400),
      cache_creation_input_tokens: n(1500),
      cache_read_input_tokens: n(30000), model: 'claude-opus-5' } } : {}) }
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

/** A resumed session, its band drawn, so the receipt is laid out at its
 * width. */
async function agentSession($: any, w: World) {
  resumed(w)
  await $.session.start({ cwd: CWD, surface: 'terminal',
    isInteractive: true })
  await settle()
  await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
    component: 'AbovePrompt', props: BAND })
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

/** How many times the plugin wrote the /compacts owed. */
const compactWrites = (w: World) =>
  w.stored.filter((k) => k === receiptCompactsKey(SESSION)).length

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

/** The plugin's log file, as the world holds it. */
function logOf(w: World): string {
  const f = w.files.get(STATE + '/' + LOG_NAME)
  return f ? new TextDecoder().decode(f) : ''
}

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
const LOCAL = CWD + '/.config/agentree-statusline/config.local.yaml'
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

/** What an agent of the list carries beyond what PARENT and KID give. */
const LISTED: Omit<AgentInfo, 'id' | 'type' | 'description' | 'status'> = {
  kind: 'local_agent', taskStatus: 'running', label: '',
  startTime: NOW * 1000, cwd: CWD, tokenCount: 0, tokenSamples: [],
  hasRow: true }

const PARENT: AgentInfo = { ...LISTED, id: 'p1', type: 'Explore', name: 'Parent',
  description: 'Look about', status: 'running' }
const KID: AgentInfo = { ...LISTED, id: 'c1', type: 'Explore', name: 'Kid',
  description: 'Look closer', status: 'running', parentId: 'p1' }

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
