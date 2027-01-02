// Shared integration test constants, fixture projections, and UI mount/row
// assertion builders for the agentree-statusline harness suites.
import { expect } from 'claude-code/testing'
import type { On, RenderElement, RenderPropsOf } from 'claude-code'
import { CALIB, NOW, TRACKER } from './fixtures.gen.ts'
import { merge as mergeConfig, optionsOf } from '../../src/config.ts'
import { yamlFlow } from '../../src/yaml.ts'
import type { Flowable } from '../../src/yaml.ts'
import { DEFAULTS } from './defaults.ts'
import {
  CWD, HOME, MODEL, SESSION, STATE, USER_FILE, USER_SETTINGS, WINDOW,
} from './world.ts'
import type { World } from './world.ts'
import { partsOf } from '../../hooks/draw.tsx'
import { LOG_NAME } from '../../hooks/log.ts'
import {
  _readAgentBytes, _recordsOf, agentLabelOf, agentRecordsOf, readPayload,
  transcriptOf, turnsOf, NO_GIT,
} from '../../src/claude_records.ts'
import type { AgentEta, AgentReading } from '../../src/claude_records.ts'
import { seedLimitsSnapshot } from '../../src/claude_calib.ts'
import {
  plistLoads, prepareClaudeReading, statusSourceContext, trackerReading,
} from '../../src/claude_sources.ts'
import { trackerV1 } from '../../src/sources.ts'
import type { Store } from '../../src/sources.ts'
import { baseLimits, statusFigures } from '../../src/claude.ts'
import { settings } from '../../src/formatting.ts'
import { ROW_NAMES, bandLines } from '../../src/band.ts'
import { startLine } from '../../src/receipt.ts'
import type { Span } from '../../src/spans.ts'
import type { Dict } from '../../src/py.ts'
import * as spec from '../../src/spec.ts'

export const COLS = 150
// The options the plugin draws with here: the user file over the defaults.
export const OPTIONS = optionsOf(mergeConfig([{ name: 'user', path: USER_FILE,
  mtimeMs: 0, values: USER_SETTINGS }], [], DEFAULTS))
export const HIDE = OPTIONS.hide
// When the band draws each row, and the rows the receipt stamps.
export const LIVE = { turn: OPTIONS.rows.turn.live, agent: OPTIONS.rows.agent.live,
  session: OPTIONS.rows.session.live }
export const STAMPED = ROW_NAMES.filter((r) => OPTIONS.rows[r].transcript)
// Where the band draws each row.
export const PLACES = { turn: OPTIONS.rows.turn.place,
  agent: OPTIONS.rows.agent.place, session: OPTIONS.rows.session.place }
// When the band's tree draws the subagents, and how long a finished one
// stays.
export const AGENTS = { agents: OPTIONS.rows.subagents.live,
  linger: OPTIONS.finishedWithin }
// How far in every row starts, above the prompt, under the footer line and
// in the receipt.
export const INSET = OPTIONS.hintInset
// The settings the band is drawn under: its right edge, right-edge,
// derived from rows.*.place, and the receipt's, which stacks on the band.
export const BAND_ST = settings({}, OPTIONS.markSpacing, OPTIONS.subscriptDecimals,
  OPTIONS.rightEdge)
export const encoder = new TextEncoder()

/** The band's rows as mountBand draws them: those rows.<row>.place puts
 * above the prompt, indented hint-inset columns, then those it puts under
 * the footer line, drawn hint-inset columns narrower there. */
export function bandWant(st: ReturnType<typeof settings>, fig: Dict,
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
export async function mountBand($: any, surface: 'terminal' | 'desktop',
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
export function isRule(el: Drawn | string): boolean {
  return typeof el !== 'string' && el.type === 'Text' &&
    /^─+$/u.test((el.children ?? []).join(''))
}

/** The rows of the band above the prompt mounted in `ui`, as drawnRows
 * gives them, without the rule over its tree: the rows bandLines draws. */
export async function treeRowsOf(ui: { drawn: () => Promise<unknown> }) {
  const rows = await drawnRows(ui)
  return rows.length && /^─+$/u.test(rows[0].text) ? rows.slice(1) : rows
}

export const BAND: RenderPropsOf['AbovePrompt'] = {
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

export function bytesOf(w: World, p: string): Uint8Array {
  return w.files.get(p)!
}

/** The agents beside a fixture transcript, read straight off its bytes. */
export function readingsOf(w: World, transcript: string):
  [string, AgentReading][] {
  const dir = transcript.slice(0, -'.jsonl'.length) + '/'
  return [...w.files.keys()].filter((p) => p.startsWith(dir) &&
    /\/agent-[^/]*\.jsonl$/.test(p)).sort()
    .map((p) => [p, _readAgentBytes(bytesOf(w, p))])
}

export function labelIn(w: World) {
  return (p: string): [string, string] => agentLabelOf(p,
    w.files.get(p.slice(0, -'.jsonl'.length) + '.meta.json') ?? null)
}

/** The tracker's reading as the plugin's collector should come to it. */
export async function preparedOf(now: number) {
  const store: Store = { load: () => ({}), save: () => {},
    findCompatible: () => ({}) }
  const spec = 'claude-usage-tracker'
  return prepareClaudeReading(spec, 'default', 'day',
    statusSourceContext(spec, SESSION, MODEL, now, {}), now, {}, store,
    async () => trackerV1(trackerReading(plistLoads(encoder.encode(TRACKER)))))
}

/** The status document from the fixture's bytes and the world's session. */
export async function statusOf(w: World, transcript: string, rate: number | null) {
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

export const text = (spans: readonly Span[]) => spans.map((s) => s.text).join('')

export type Drawn = { type: string; props?: Record<string, unknown>;
  children?: (Drawn | string)[] }

/** What the plugin drew in `ui`: Claude Code may hold the plugin's drawing in a
 * Box of its own, beside empty Boxes, which is stepped through. */
export async function drawnOf(ui: { drawn: () => Promise<unknown> }): Promise<Drawn> {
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
export async function drawnRows(ui: { drawn: () => Promise<unknown> }) {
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
export function leaves(el: Drawn): Drawn[] {
  const kids = (el.children ?? []).filter((c): c is Drawn =>
    typeof c !== 'string')
  if (el.type === 'Text' && !kids.length) return [el]
  return kids.flatMap(leaves)
}

/** Where a prompt's turn tag was drawn: `beside` it on its row, or under
 * it on a line of its own, and the tag's text with its leading blanks. */
export async function tagDrawn(ui: { drawn: () => Promise<unknown> }) {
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

export function expected(lines: readonly (readonly Span[])[], truecolor = false) {
  const named = truecolor ? spec.TRUE_COLOURS
    : spec as unknown as Record<string, string>
  return lines.map((l) => ({ text: text(l),
    colours: l.flatMap(partsOf).map((s) => s.colour ? named[s.colour]
      : null) }))
}

/** The status document the band draws: the last one filed. */
export function lastDoc(w: World): Dict {
  expect(w.docs.length).toBeGreaterThan(0)
  return w.docs[w.docs.length - 1]
}

export const STATUS = '/fixtures/transcripts/status/agents.jsonl'
export const COST = '/fixtures/transcripts/cost/09-agents.jsonl'
export const MAIN = '/fixtures/transcripts/status/main.jsonl'

/** The session's transcript where a live one is: named for the session's
 * id in `dir`, a folder of the projects directory, where the plugin looks for
 * it.  A folder of a test's own keeps a path no other test reads. */
export const sessionFile = (dir: string) => `/claude/projects/${dir}/${SESSION}.jsonl`

/** Copies the fixture transcript `from`, and the agents' files in the
 * folder beside it, to the transcript `to` and the folder beside that. */
export function place(w: World, from: string, to: string) {
  const [a, b] = [from, to].map((p) => p.slice(0, -'.jsonl'.length) + '/')
  w.files.set(to, w.files.get(from)!)
  for (const [p, bytes] of Array.from(w.files)) {
    if (p.startsWith(a)) w.files.set(b + p.slice(a.length), bytes)
  }
}

/** Starts the session on `transcript`, and gives the path the plugin reads
 * it at: a fixture is first placed where the session's id puts it
 * (sessionFile), since the plugin finds the transcript only there; a
 * transcript already there is read where it is. */
export async function start($: any, w: World, surface: 'terminal' | 'desktop',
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
export async function settle() {
  for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(() => r(undefined), 0))
}

/** Where withShell's shell writes its output. */
export const SHELL_OUTPUT = '/private/tmp/claude-501/p/tasks/bsh1.output'

/** The session file with a background shell the main thread opened,
 * `bsh1` labelled `Build the docs` and started at `stamp`, its call's
 * result naming SHELL_OUTPUT, and with `monitor` a Monitor after it,
 * `mon1`, labelled `Watch the CI checks` and started at `monitor`, an
 * event's notification naming its output file under HOME, placed as the
 * status line's; its path.  `command` is the shell's, and `description`
 * its call's, none where "". */
export function withShell(w: World, stamp: string, monitor?: string,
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

/** The closing line as the plugin draws it: one row high, a space and no
 * more, with no `✻ <word> for` and no tag. */
export async function blankClosing($: any, word: string, durationMs: number) {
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

/** A composer prompt's row drawn, as its instance `requestId`. */
export async function drawPrompt($: any, text: string, requestId: string) {
  await $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
    component: 'UserMessage', requestId, props: { text,
      isExpanded: false, origin: { kind: 'composer' } } })
}

/** The footer line as drawn while a turn runs. */
export async function footer($: any) {
  return $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
    component: 'PromptHint', props: { isDraft: false, isWorking: true,
      hint: '-- INSERT --' } })
}

/** Starts the session on STATUS and opens a turn with the prompt "Go on.",
 * its record in the transcript as the turn opens: the status document
 * read then, the start line drawn from it, and the prompt's row as the
 * composer's UserMessage draws it. */
export async function promptTagged($: any, w: World) {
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

/** Appends `records` to the transcript at `path`, a line each. */
export function append(w: World, path: string, records: readonly Dict[]) {
  const more = encoder.encode(records.map((r) => JSON.stringify(r) + '\n')
    .join(''))
  const before = w.files.get(path)!
  const grown = new Uint8Array(before.length + more.length)
  grown.set(before)
  grown.set(more, before.length)
  w.files.set(path, grown)
}

/** A band row as AbovePromptList hands it, of `plugin`, a Text of its
 * name. */
export const listRow = (plugin: string) =>
  ({ plugin, tree: h('Text', null, plugin) as RenderElement })

/** Each arrangement of the band's rows as it reaches core, by plugin,
 * oldest first: a hook beneath every plugin's, registered before the
 * test's first call on `$`.  The engine hands it copies of the rows, so
 * whether a row is passed on itself is orderRows' test's to say. */
export function stackedRows(on: On): string[][] {
  const seen: string[][] = []
  on('ui.render', { component: 'AbovePromptList' }, async ($, e, next) => {
    seen.push(e.props.rows.map((r) => r.plugin))
    return next(e)
  })
  return seen
}

/** The band's rows `rows` (hand-built, in that order), mounted as the
 * engine hands them to AbovePromptList. */
export const mountList = ($: any, rows: { plugin: string }[]) =>
  $.ui.mount({ plugin: 'agentree-statusline', surface: 'terminal',
    component: 'AbovePromptList', props: { ...BAND, isCollapsed: false,
      rows } })

/** `w`'s project-local file setting band-order to `order`. */
export const bandOrder = (w: World, order: Flowable) =>
  w.files.set(CWD + '/.config/agentree-statusline/config.local.yaml',
    encoder.encode(yamlFlow({ 'band-order': order }) + '\n'))

/** The plugin's log file, as the world holds it. */
export function logOf(w: World): string {
  const f = w.files.get(STATE + '/' + LOG_NAME)
  return f ? new TextDecoder().decode(f) : ''
}

// The project's local configuration file written by integration tests.
export const LOCAL = CWD + '/.config/agentree-statusline/config.local.yaml'
