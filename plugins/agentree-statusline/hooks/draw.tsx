// Drawing primitives for the band, pressable lines, the shell log band, and
// tracking what each surface's band shows for agent-panel deduplication.
import type { EngineInterface, RenderElement } from 'claude-code'

import type { Settings } from '../src/formatting.ts'
import { hexOf } from '../src/spans.ts'
import type { Press, Span } from '../src/spans.ts'
import { bgPath, foldShut, heldFolds } from '../src/band_tree.ts'
import { LOG_TAIL_BYTES, logFile, logRows, tailLines } from '../src/shell_log.ts'
import {
  accountHide, accountLine, bandScoped, drawnIn, rootDrawn, treeAgentIds,
} from '../src/band.ts'
import { docResourceGate, resourceGateLine } from '../src/resource_gate.ts'
import { agentRunsLines, docAgentRuns } from '../src/agent_runs.ts'
import type { BandOpts } from '../src/band.ts'
import type { Options, Place } from '../src/options_spec.ts'
import type { Dict } from '../src/py.ts'
import { quote } from '../src/yaml.ts'
import { CONFIG } from './config.ts'
import { placesFor } from './engine.ts'
import { options, optionsFor } from './configuration.ts'
import { log } from './log.ts'
import {
  at, bandColsOf, closeShellLog, heldNow, keepFolds, liveOf, readClockNow,
  readConfigured, readFolds, readRate, readShellLog, readStatus, rowPlacesOf,
  settingsOf, toggleShellLog, truecolorOf, updateFolds,
} from './session.ts'

type $ = EngineInterface

/** A row of spans as Text: each span a nested Text in its own colour,
 * named in spec and drawn as its hex. */
export function line(Text: any, spans: readonly Span[], key: string,
  dim = false): RenderElement {
  const outer: Record<string, string | boolean> = { wrap: 'truncate-end' }
  if (dim) outer.dimColor = true
  return (
    <Text key={key} {...outer}>
      {spans.map((s, i) => (
        <Text key={key + '.' + i} {...spanStyle(s)}>{s.text}</Text>
      ))}
    </Text>
  )
}

/** A span's Text props: only the ones it sets, since a Text's props are
 * plain values, and an undefined one is not.  The true set where Claude
 * Code draws true colour: given the 256 set there, chalk would draw it as
 * given, and the softer true colours are the ones chosen to be seen.
 * Given the true set at 256, chalk would round it onto entries nobody
 * chose (see spec.ts). */
function spanStyle(s: Span): Record<string, string | boolean> {
  const truecolor = truecolorOf()
  const p: Record<string, string | boolean> = {}
  if (s.colour) p.color = hexOf(s.colour, truecolor)
  if (s.bg) p.backgroundColor = hexOf(s.bg, truecolor)
  if (s.dim) p.dimColor = true
  if (s.bold) p.bold = true
  return p
}

/** `s` as the parts its press's `at` makes of it, in order, the part that
 * presses alone keeping the press; a press with no `at`, or none, keeps
 * the span whole. */
export function partsOf(s: Span): Span[] {
  const at = s.press?.at
  if (!at) return [s]
  const { press: _, ...bare } = s
  const cps = Array.from(s.text)
  const [from, to] = [Math.min(at[0], cps.length), Math.min(at[1], cps.length)]
  return [
    { ...bare, text: cps.slice(0, from).join('') },
    { ...s, text: cps.slice(from, to).join('') },
    { ...bare, text: cps.slice(to).join('') },
  ].filter((p) => p.text)
}

/** Each run of spans of a row that press one thing, in order: the spans of
 * a run share their press, or all have none. */
function runsOf(spans: readonly Span[]): { press?: Press; spans: Span[] }[] {
  const out: { press?: Press; spans: Span[] }[] = []
  for (const s of spans.flatMap(partsOf)) {
    const last = out.at(-1)
    if (last && pressKey(last.press) === pressKey(s.press)) {
      last.spans.push(s)
    } else {
      out.push({ press: s.press, spans: [s] })
    }
  }
  return out
}

/** A press as one string, so runs pressing the same thing join, and the
 * key its Button is found by. */
function pressKey(p: Press | undefined): string {
  if (!p) return ''
  if (p.kind === 'fold') return 'fold:' + p.key
  if (p.kind === 'view') return 'view:' + (p.row ?? p.agent ?? 'main')
  if (p.kind === 'task') return 'task:' + p.row
  if (p.kind === 'log') return 'log:' + p.row
  return 'link:' + p.href
}

/** What a press on a run does, in a Button's onPress: a fold toggles the
 * fold kept under its key, against its row's default where none is kept
 * (the update reads it, so two presses before a redraw both land), and
 * keeps the folds in the store (keepFolds); a view
 * switches the transcript, and logs why where it would not; a task shows
 * its text as a toast, for CONFIG.taskToastMs; a log opens its shell's
 * log band, moving it from another shell's, or closes it where it is that
 * shell's (shellBand). */
function onPressOf($: $, p: Press): () => Promise<void> {
  if (p.kind === 'fold') {
    return async () => {
      await updateFolds($, (v) => {
        const h = heldFolds(v)
        return { ...h, folds: { ...h.folds,
          [p.key]: !foldShut(h.folds, p.key, p.shut) } }
      })
      await keepFolds($).catch((err) => log($, 'the folds were not kept', err))
    }
  }
  if (p.kind === 'view') {
    return async () => {
      const r = await $.ui.view(p.agent === null ? {} : { agentId: p.agent })
      if (r.deny) {
        await log($, 'view ' + (p.agent === null ? 'main' : quote(p.agent)) +
          ': ' + r.deny)
      }
    }
  }
  if (p.kind === 'task') {
    return async () => {
      $.ui.toast(p.text, { timeoutMs: CONFIG.taskToastMs })
    }
  }
  if (p.kind === 'log') {
    return async () => {
      await toggleShellLog($, p.row)
    }
  }
  return async () => {}
}

/** A row of the band's tree as `line` draws it, where any of its spans
 * presses something: a row Box of its runs, each run of spans as line's
 * nested Texts, a fold's, a view's or a task's in a plain Button keyed
 * by its press, which draws its children alone, and a link's in a Link
 * inside a Text.
 * The Box adds no column: each run is as wide as its spans, so every
 * figure stands where line would draw it.  A row that presses nothing is
 * line's. */
export function pressLine(ui: any, $: $, spans: readonly Span[], key: string):
  RenderElement {
  const runs = runsOf(spans)
  if (!runs.some((r) => r.press)) return line(ui.Text, spans, key)
  const { Box, Button, Link, Text } = ui
  return (
    <Box key={key} flexDirection="row">
      {runs.map((r, i) => {
        const k = key + '.' + i
        const texts = r.spans.map((s, j) => (
          <Text key={k + '.' + j} {...spanStyle(s)}>{s.text}</Text>))
        if (!r.press) {
          return <Text key={k} wrap="truncate-end">{texts}</Text>
        }
        if (r.press.kind === 'link') {
          return (
            <Text key={k} wrap="truncate-end">
              <Link href={r.press.href}>{texts}</Link>
            </Text>
          )
        }
        return (
          <Button key={pressKey(r.press)} plain
            onPress={onPressOf($, r.press)}>{texts}</Button>
        )
      })}
    </Box>
  )
}

/** The rows of `place` as they stand, at bandCols, each with its scope, in
 * the one order, 💳 then 🎤, 🤖 and 🎮: the 💳 account where it is drawn
 * now as a row of its own (account-place "row") and rows.account.place
 * puts it here, then of 🎤, 🤖 and 🎮 those rows.<row>.place puts here
 * and rows.<row>.live draws while a turn runs, or keeps once it ends;
 * none without a status document.  Every row starts hint-inset columns
 * in, wherever it is drawn: under the footer line Claude Code's container
 * stands that far in, so the rows are drawn that much narrower; above the
 * prompt, where the band starts at the terminal's left edge, they are
 * indented that much.  So every mark stands on one column. */
export async function bandNow($: $, isWorking: boolean, place: Place):
  Promise<{ scope: string; spans: Span[] }[]> {
  const running = isWorking || await heldNow($)
  const b = await bandBasis($, running, place)
  if (b === null) return []
  const { o, st, opts } = b
  const fig = at(b.doc, await readClockNow($))
  const cols = bandColsOf() || 80
  const account = o.accountPlace === 'row' &&
    o.rows.account.place === place && accountedIn(o, running)
    ? accountLine(st, fig, accountHide(o.hide, o.weeklyWindows),
      cols - (opts.inset ?? 0), await home($), opts.indent ?? 0,
      rootedIn(o, running)) : []
  const nowSec = typeof (fig.clock as Dict | undefined)?.now === 'number'
    ? (fig.clock as Dict).now as number : 0
  const gate = o.rows.account.place === place
    ? resourceGateLine(st, docResourceGate(fig), nowSec * 1000, null,
      o.hide, cols - (opts.inset ?? 0), opts.indent ?? 0) : []
  const runs = o.rows.account.place === place
    ? agentRunsLines(st, docAgentRuns(fig), nowSec * 1000,
      o.hide, cols - (opts.inset ?? 0), opts.indent ?? 0) : []
  return [...account.length ? [{ scope: 'account', spans: account }] : [],
    ...gate.length ? [{ scope: 'resource-gate', spans: gate }] : [],
    ...runs.map((spans) => ({ scope: 'agent-runs', spans })),
    ...bandScoped(st, fig, cols, o.hide, opts)]
}

/** What the band's rows of `place` are drawn from as they stand, a turn
 * running or not by `running`: the options, the settings, the last status
 * document as it was read, and the band's options from them; null without
 * a document or options. */
async function bandBasis($: $, running: boolean, place: Place):
  Promise<{ o: Options; st: Settings; doc: Dict; opts: BandOpts } | null> {
  const doc = await readStatus($)
  const o = options()
  if (doc === null || o === null) return null
  return { o, st: await settingsOf($, o), doc: doc as Dict, opts: {
    rate: await readRate($), phase: running ? 'running' : 'done',
    live: liveOf(o), place, places: rowPlacesOf(o),
    inset: place === 'footer' ? o.hintInset : 0,
    indent: place === 'above' ? o.hintInset : 0,
    agents: o.rows.subagents.live,
    linger: o.finishedWithin,
    folds: place === 'above' ? heldFolds(await readFolds($)).folds : {} } }
}

/** What a press on a background shell's row opens its log band with. */
type LogPress = Extract<Press, { kind: 'log' }>

/** The log band of the background shell whose band is open (shellLog),
 * as rows to draw above the tree's `lines`: a dim title naming the file it
 * shows, ⤷ and its path (bgPath), then the file's last lines, as many as
 * logRows leaves in a terminal `rows` high, beside the tree's rows and the
 * `ruleRows` over it (band-rule), each cut to the band's width.
 * Only the file's tail, LOG_TAIL_BYTES of it, is read.  The file is
 * logFile's; where it finds none, or the file is not there yet, the title
 * says so alone.  None while no band is open; and where the shell's row is
 * no longer drawn, none, and the band is closed. */
export async function shellBand($: $, ui: any, lines: { spans: Span[] }[],
  ruleRows: number, rows: number, fullscreen: boolean):
  Promise<RenderElement[]> {
  const open = await readShellLog($)
  if (open === null) return []
  const press = lines.flatMap((l) => l.spans).map((s) => s.press)
    .find((p): p is LogPress => p?.kind === 'log' && p.row === open)
  if (!press) {
    void closeShellLog($, open)
    return []
  }
  const { Text } = ui
  const row = (key: string, text: string, dim: boolean) => (
    <Text key={key} wrap="truncate-end" dimColor={dim}>{text || ' '}</Text>)
  const sizeOf = async (path: string) => {
    const s = await $.fs.stat(path)
    return s.kind === 'file' ? s.size : 0
  }
  // Not `h`, the name JSX compiles against.
  const homeDir = await home($)
  const outSize = press.output
    ? await sizeOf(press.output).catch(() => 0) : 0
  const cwd = await $.session.cwd().catch(() => homeDir)
  const where = logFile(press.output, outSize, press.command, cwd, homeDir)
  if (where.path === null) return [row('log.title', '⤷ ' + where.why, true)]
  const title = '⤷ ' + bgPath(where.path, homeDir)
  try {
    const size = where.path === press.output ? outSize
      : await sizeOf(where.path)
    const offset = Math.max(0, size - LOG_TAIL_BYTES)
    const text = size > 0 ? await $.fs.read(where.path,
      { as: 'text', offset, length: size - offset }) : ''
    const body = tailLines(text, offset > 0, logRows(rows, fullscreen,
      lines.length + ruleRows))
    return [row('log.title', title, true),
      ...body.map((l, i) => row('log.' + i, l, false))]
  } catch {
    return [row('log.title', title + ' · not there yet', true)]
  }
}

/** Whether the band's tree draws its root now, whose label carries 📦 🌿
 * 🔀, which the 💳 account then leaves out (rootDrawn). */
export function rootedIn(o: Options, running: boolean): boolean {
  return rootDrawn(o.rows.session.place, o.rows.session.live,
    running ? 'running' : 'done', o.hide)
}

/** Whether the 💳 account is drawn now, by rows.account.live, as the
 * band's rows are (drawnIn). */
export function accountedIn(o: Options, running: boolean): boolean {
  return drawnIn(o.rows.account.live, running ? 'running' : 'done')
}

export async function home($: $): Promise<string> {
  return (await placesFor($)).home
}

/** What the band above the prompt on a surface showed at its last draw,
 * of what its props alone tell: whether its tree is on screen (options
 * read, no survey holding the band, the band not collapsed), whether a
 * turn was running, and whether the band's rows that fit held this
 * plugin's, as AbovePromptList last handed them (absent, they did). */
type BandView = { shown: boolean; working: boolean; listed?: boolean }

// Each surface's BandView as its band last drew, by surface.  Kept here,
// not in `$.state`: a drawing never writes it, so a change asks every
// drawing again ($.ui.invalidate), the agent panel's rows among them
// (panelHidden).  A surface whose band has not drawn since this load has
// none, and hides no row.
const bandViews = new Map<string, BandView>()
// What each drawing instance last noted, by component and requestId: a
// redraw asks the others again only where its own props have moved, so
// two instances of the band on one surface never ask each other again
// without end.
const bandNoted = new Map<string, string>()
// The surfaces whose agent panel has asked for a row since this load:
// only there does a change of the band ask the drawings again.
const panelSurfaces = new Set<string>()

/** Records `seen`, of the band on `surface` as the instance `e` (an
 * AbovePrompt or AbovePromptList drawing) shows it, over what the surface
 * held, and asks every drawing again where the instance's own `seen` has
 * changed since it last drew, the surface's agent panel has rows and
 * agent-panel-dedupe is on: turned on later, the option's change asks
 * the rows again itself. */
export function noteBand($: $, e: { surface: string; component: string;
  requestId: string }, seen: Partial<BandView>): void {
  bandViews.set(e.surface, { shown: false, working: false,
    ...bandViews.get(e.surface), ...seen })
  const key = e.component + '\0' + e.requestId
  const own = JSON.stringify(seen)
  if (bandNoted.get(key) === own) return
  bandNoted.set(key, own)
  if (panelSurfaces.has(e.surface) && options()?.agentPanelDedupe) {
    $.ui.invalidate('ui.render')
  }
}

/** Whether the agent panel's row of agent `id` is hidden: where `seen`,
 * the band on the row's surface, shows its tree on screen and its rows
 * hold this plugin's, and `drawn`, the ids of the agents its tree draws
 * (treeAgentIds), holds `id`. */
function panelHidden(seen: BandView | undefined,
  drawn: readonly string[], id: string): boolean {
  return seen !== undefined && seen.shown && seen.listed !== false &&
    drawn.includes(id)
}

/** Whether the agent panel's row of `requestId` on `surface` should be
 * hidden when not already `isHidden`.  Registers `surface` synchronously
 * before awaiting configuration so concurrent `noteBand` calls see it. */
export async function agentRowHidden($: $, surface: string, requestId: string,
  isHidden: boolean): Promise<boolean> {
  panelSurfaces.add(surface)
  await readConfigured($)
  const o = await optionsFor($)
  const seen = bandViews.get(surface)
  if (!o?.agentPanelDedupe || isHidden || !seen?.shown) return false
  const b = await bandBasis($, seen.working || await heldNow($), 'above')
  return b !== null && panelHidden(seen,
    treeAgentIds(b.st, b.doc, b.o.hide, b.opts), requestId)
}
