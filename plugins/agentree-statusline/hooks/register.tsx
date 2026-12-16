// The usage band: the usage line's grid drawn in Claude Code's own screen.
//
// docs/layout.md has what is drawn.  This module is the event-handler table;
// session state and the refresh loop live in session.ts, receipt stamping in
// receipts.ts, and drawing primitives in draw.tsx.
import type { Register } from 'claude-code'

import type { Span } from '../src/spans.ts'
import {
  accountHide, bandRule, footerRuler, footerTail, ruleDrawn,
} from '../src/band.ts'
import { notifiedRun } from '../src/receipt.ts'
import { messageBlock, messageSpans, taskOf } from '../src/agent_message.ts'
import type { Dict } from '../src/py.ts'
import { quote } from '../src/yaml.ts'
import { CONFIG } from './config.ts'
import { drawEnd, drawNext, drawStart } from './profile.ts'
import { agentsChanged, agentsNow, senderOf } from './senders.ts'
import { defaultsError, options, optionsFor } from './configuration.ts'
import { pruneSessions, seen } from './edges.ts'
import { log } from './log.ts'
import { instructEta } from './eta_instruction.ts'
import {
  askStart, at, bandColsOf, heldNow, move, noteBandLayout, noteFooter,
  noteHintMode, orderRows, readAgentRunsFiled, readAnswered, readClockNow,
  readConfigured, readFiled, readStatus, reconfigure, refresh, resetSettings,
  settingsOf, showHold, start, startKey, tagsShown, trial,
} from './session.ts'
import {
  agentRunsKey, agentRunsOf, answerKey, fileAgentRun, holdWhile,
  noteAgentRunMatch, receiptAt, stamp,
} from './receipts.ts'
import type { FiledReceipt } from './receipts.ts'
import {
  accountedIn, agentRowHidden, bandNow, home, line, noteBand, pressLine,
  rootedIn, shellBand,
} from './draw.tsx'

export const register: Register = on => {
  instructEta(on)

  // The main thread's effort, which the payload carries and `$.session`
  // does not: off each of its model requests.
  on('turn.step', async function* ($, e, next) {
    if (!e.agentId && e.effort !== undefined) {
      seen.effort = String(e.effort)
    }
    return yield* next(e)
  })

  // Each event below starts this load's tick if no event has yet (start).
  // The reads are not awaited: a session with many agents can read for 34s
  // after a reload, its parsing the hook's own time,
  // past the engine's 10s budget for a hook.
  // A session's start may be in another project: its configuration files
  // are looked at again (reconfigure), as the tick looks at them.
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    // The terminal's variables are read again, the colour level's with
    // them: settingsOf otherwise keeps what it read until an option moves.
    resetSettings()
    await start($, 'session.start')
    void reconfigure($).catch((err) => log($, 'config', err))
    void refresh($).catch((err) => log($, 'refresh', err))
    // The spending and the folds kept for sessions long ended go.
    void (async () => pruneSessions($, (await $.clock.now()) / 1000))()
      .catch((err) => log($, 'session entries not pruned', err))
    return result
  })

  on('tool.call', async ($, e, next) => {
    const result = await next(e)
    await start($, 'tool.call')
    void refresh($).catch((err) => log($, 'refresh', err))
    return result
  })

  // A turn opens: the band again, and the start line for its prompt once
  // a document shows the prompt's record, this one or a later one.
  on('turn.start', async ($, e, next) => {
    const result = await next(e)
    await start($, 'turn.start')
    if (e.agentId) {
      agentsChanged()
      return result
    }
    const tr = (await readStatus($))?.transcript as Dict | undefined
    move({ kind: 'start', text: e.text,
      before: typeof tr?.prompt_id === 'string' ? tr.prompt_id : '' })
    await showHold($)
    void refresh($).catch((err) => log($, 'refresh', err))
    return result
  })

  // A turn ends: the band again, its 🎤 row now the turn just done, and
  // the receipt stamped once the transcript bills the turn.  Neither the
  // read nor the stamp is awaited: the stamp waits on Claude Code's own write, which comes after
  // this event, for longer than a handler's budget, whose clock runs on
  // through a sleep; it goes on after the handler returns, as the tick
  // does.  The stamp bills the prompt the turn opened with and no later
  // one: as a document showed it while the turn ran, else as the refresh
  // reads it, for a turn too short for any read to have seen it.
  on('turn.complete', async ($, e, next) => {
    // When the run ended, before anything else hears of it: a subagent's
    // receipt bills the records stamped up to here.
    const endMs = e.agentId ? await $.clock.now() : 0
    const result = await next(e)
    await start($, 'turn.complete')
    void trial($, 'turn.complete', { agent: e.agentId ? 'yes' : 'no',
      reason: e.reason ?? null, aborted: e.isAborted ?? null,
      usage: e.usage !== undefined, durationMs: e.durationMs ?? null })
      .catch(() => {})
    if (e.agentId) {
      agentsChanged()
      void refresh($).catch((err) => log($, 'refresh', err))
      // The run's own receipt, under its task notification: not awaited,
      // as the turn's stamp is not, since it waits on the agent's file.
      void fileAgentRun($, e.agentId, e.turnId, endMs, e.durationMs,
        e.usage).catch((err) => log($, 'no agent receipt', err))
      return result
    }
    // The band keeps the turn's 🎤 and 🎮 until its receipt is stamped
    // (holdWhile).  The hold ends only by this turn's timer, never an
    // earlier turn's.  The stamp and its timer start before the hold is
    // drawn, so a write that fails leaves neither undone.
    for (const f of move({ kind: 'complete' })) {
      if (f.kind !== 'stamp') continue
      holdWhile($, f.hold, async () => {
        await refresh($)
        const tr = (await readStatus($))?.transcript as Dict | undefined
        const prompt = f.prompt ||
          (typeof tr?.prompt_id === 'string' ? tr.prompt_id : '')
        await stamp($, e.durationMs, prompt,
          { reason: e.isAborted ? 'aborted' : e.reason,
            usage: e.usage !== undefined })
      })
    }
    await showHold($)
    return result
  })

  // The receipts trial: the shapes Claude Code draws a subagent's end and
  // a /compact with, logged once each, nothing drawn differently.
  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    const draw = drawStart('ToolResult')
    try {
      const row = await drawNext(draw, () => next(e))
      if (e.props.tool === 'Agent' || e.props.tool === 'Task') {
        const out = (e.props.output ?? {}) as Dict
        void trial($, 'ToolResult', { tool: e.props.tool,
          keys: Object.keys(out).sort(), status: out.status ?? null,
          agentId: typeof out.agentId === 'string' ? 'yes' : 'no',
          errored: e.props.isErrored }).catch(() => {})
      }
      return row
    } finally {
      drawEnd(draw)
    }
  })
  on('ui.render', { component: 'UserMessage' }, async ($, e, next) => {
    const draw = drawStart('UserMessage')
    try {
      const row = await drawNext(draw, () => next(e))
      if (e.props.origin.kind !== 'composer') {
        const t = e.props.task
        void trial($, 'UserMessage', { origin: e.props.origin.kind,
          task: t ? { id: t.id ? 'yes' : 'no', status: t.status ?? null,
            type: t.type ?? null, toolUseId: t.toolUseId ? 'yes' : 'no',
            durationMs: typeof t.durationMs === 'number' } : null,
          text: e.props.text.slice(0, 40) }).catch(() => {})
      }
      return row
    } finally {
      drawEnd(draw)
    }
  })
  on('ui.render', { component: 'CommandOutput' }, async ($, e, next) => {
    const draw = drawStart('CommandOutput')
    try {
      const row = await drawNext(draw, () => next(e))
      void trial($, 'CommandOutput', { command: e.props.command,
        text: String(e.props.text ?? '').slice(0, 60) }).catch(() => {})
      return row
    } finally {
      drawEnd(draw)
    }
  })

  // Each drawing below reads `configured`, so a change of the options
  // draws it again.

  // The band above the prompt: the rows whose rows.<row>.place is
  // "above".  Its width is taken either way: the footer and the receipt
  // are laid out at it.  Whether its tree is on screen on this surface,
  // and whether a turn runs, is noted for the agent panel's rows
  // (noteBand): not under a survey, nor while the band is collapsed, its
  // tree then drawn and off screen.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const draw = drawStart('AbovePrompt')
    try {
      void askStart($, 'ui.render').catch((err) => log($, 'no start', err))
      noteBandLayout($, e.props.bodyColumns, e.props.hasSurvey, e.viewport)
      await readConfigured($)
      const drawing = await optionsFor($) !== null && !e.props.hasSurvey
      noteBand($, e, { shown: drawing && !e.props.isCollapsed,
        working: e.props.isWorking })
      if (!drawing) return await drawNext(draw, () => next(e))
      const lines = await bandNow($, e.props.isWorking, 'above')
      // Between turns the receipt carries the rows, and the band has none.
      if (!lines.length) return await drawNext(draw, () => next(e))
      const ui = $.ui.resolve(e)
      const { Box, Text } = ui
      // No margin: Claude Code draws its `[-]` on the band's first row, and
      // on a blank top row it stood alone.  A bottom margin of -1, into the
      // blank row above the prompt's border, hid the band's last row under
      // the border instead.
      const ruled = options()?.bandRule ?? false
      const logBand = await shellBand($, ui, lines, ruled ? 1 : 0,
        e.viewport?.rows ?? 24, e.viewport?.isFullscreen ?? false)
      const doc = await readStatus($)
      const rule = doc !== null &&
        ruleDrawn(ruled, logBand.length + lines.length, e.props.maxRows)
        ? bandRule(doc as Dict, e.props.bodyColumns) : null
      return (
        <Box flexDirection="column">
          {rule ? [<Text key="rule" color={rule.colour}
            wrap="truncate-end">{rule.text}</Text>] : []}
          {logBand}
          {lines.map((l, i) => pressLine(ui, $, l.spans, 'band' + i))}
        </Box>
      )
    } finally {
      drawEnd(draw)
    }
  })

  // The band's rows in band-order's order (orderRows), this plugin's first
  // in the defaults, so band-rule's rule over it is the band's top edge.
  on('ui.render', { component: 'AbovePromptList' }, async ($, e, next) => {
    noteBand($, e,
      { listed: e.props.rows.some((r) => r.plugin === $.plugin.name) })
    await readConfigured($)
    const o = await optionsFor($)
    const rows = orderRows(e.props.rows, o?.bandOrder ?? [])
    return next(rows === e.props.rows ? e
      : { ...e, props: { ...e.props, rows } })
  })

  // Claude Code's agent panel under the prompt: the row of each agent the
  // band's tree draws on this surface is hidden (agentRowHidden), so no
  // agent is drawn twice, under the option agent-panel-dedupe.  The
  // document is taken as it was read, not moved on to the band's clock, so
  // the row is not asked every second.
  on('ui.render', { component: 'AgentRow' }, async ($, e, next) => {
    const draw = drawStart('AgentRow')
    try {
      const hide = await agentRowHidden($, e.surface, e.requestId,
        e.props.isHidden)
      return await drawNext(draw, () => hide
        ? next({ ...e, props: { ...e.props, isHidden: true } }) : next(e))
    } finally {
      drawEnd(draw)
    }
  })

  // Claude Code's closing line, `✻ <word> for <duration>`, drawn as the
  // turn's receipt: 🔺🔖 its tag beside 🎤, then 📅 🕐 beside 🎮, dim, on
  // the band's columns, once stamped.  Until then one blank row: a Box one
  // row high around a space, rather than an empty Text, which Ink measures
  // as no row at all.
  on('ui.render', { component: 'TurnDuration' }, async ($, e) => {
    const draw = drawStart('TurnDuration')
    try {
      const { Box, Text } = $.ui.resolve(e)
      await readFiled($)
      await readConfigured($)
      const got = (await $.store.get(receiptAt(e.props.durationMs))) as
        FiledReceipt | Span[][] | undefined
      const rows = Array.isArray(got)
        ? got.map((spans) => ({ scope: '', spans }))
        : got?.under === 'answer' ? [] : got?.rows ?? []
      if (rows.length) {
        return (
          <Box flexDirection="column" marginTop={1}
            marginBottom={tagsShown(options()) ? 1 : 0}>
            {rows.map((l, i) => line(Text, l.spans, 'receipt' + i))}
          </Box>
        )
      }
      return (
        <Box height={1}>
          <Text> </Text>
        </Box>
      )
    } finally {
      drawEnd(draw)
    }
  })

  // A turn the engine closes with no line (underAnswer): its receipt under
  // its answer's last block, as the closing line would draw it there, a
  // blank row above it and one under its tag line.
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const draw = drawStart('AssistantMessage')
    try {
      const row = await drawNext(draw, () => next(e))
      if (e.props.isSummary || !e.props.text.trim()) return row
      await readAnswered($)
      await readConfigured($)
      const got = (await $.store.get(answerKey(e.props.text))) as
        FiledReceipt | undefined
      if (!got?.rows?.length) return row
      const { Box, Text } = $.ui.resolve(e)
      return (
        <Box flexDirection="column">
          {row}
          <Box flexDirection="column" marginTop={1}
            marginBottom={tagsShown(options()) ? 1 : 0}>
            {got.rows.map((l, i) => line(Text, l.spans, 'receipt' + i))}
          </Box>
        </Box>
      )
    } finally {
      drawEnd(draw)
    }
  })

  // The footer under the prompt, `-- INSERT -- ⏵⏵ auto mode on …`:
  // Claude Code's own line, which keeps its pills live, then the rows
  // placed under it, the 💳 row first under account-place "row"; under
  // "tail" the 💳 account is a dim tail at the line's right end
  // (footerTail).
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    const draw = drawStart('PromptHint')
    try {
      void askStart($, 'ui.render').catch((err) => log($, 'no start', err))
      const mode = noteHintMode(e.props.hint)
      await readConfigured($)
      const o = await optionsFor($)
      // A wrong defaults file: Claude Code's own line, and the error in red
      // under it in place of every row, so it cannot be missed.
      const fault = defaultsError()
      if (fault !== null) {
        const row = await drawNext(draw, () => next(e))
        const { Box, Text } = $.ui.resolve(e)
        return (
          <Box flexDirection="column">
            {row}
            <Text color="#ff5f5f" wrap="truncate-end">
              {`⚠ agentree-statusline:the defaults file is wrong: ${fault}`}
            </Text>
          </Box>
        )
      }
      const doc = await readStatus($)
      if (doc === null || o === null) return await drawNext(draw, () => next(e))
      const st = await settingsOf($, o)
      // The band's width before the viewport's: the viewport can read 10
      // columns wider than the terminal draws, pushing the 🕐 off the row,
      // and the band's is where its rows end.
      const cols = bandColsOf() || (e.viewport?.columns ?? 80)
      const fig = at(doc as Dict, await readClockNow($))
      const running = e.props.isWorking || await heldNow($)
      const accounted = accountedIn(o, running)
      const text = accounted && o.accountPlace === 'tail' ? footerTail(st, fig,
        accountHide(o.hide, o.weeklyWindows), e.props.hint, cols, mode,
        await home($), rootedIn(o, running)) : ''
      const tail = o.footerRuler && text ? footerRuler(st, text, cols)
        : text
      noteFooter($, e.props.hint, mode, e.viewport, tail.length)
      const row = await drawNext(draw, () => tail
        ? next({ ...e, props: { ...e.props, tail } }) : next(e))
      // Claude Code draws the footer's container hint-inset columns in, so
      // footer rows are drawn that much narrower to align with the band.
      const lines = await bandNow($, e.props.isWorking, 'footer')
      if (!lines.length) return row
      const { Box, Text } = $.ui.resolve(e)
      return (
        <Box flexDirection="column" marginBottom={o.hintTuck ? -1 : 0}>
          {row}
          <Box height={1}><Text> </Text></Box>
          {lines.map((l, i) => line(Text, l.spans, 'band' + i))}
        </Box>
      )
    } finally {
      drawEnd(draw)
    }
  })

  on('ui.render', { component: 'UserMessage' }, async ($, e, next) => {
    const draw = drawStart('UserMessage')
    try {
      const row = await drawNext(draw, () => next(e))
      if (e.props.origin.kind !== 'composer') return row
      await readConfigured($)
      if (!tagsShown(options())) return row
      await readFiled($)
      const tag = (await $.store.get(startKey(e.props.text))) as
        Span[] | undefined
      if (!tag) return row
      const { Box, Text } = $.ui.resolve(e)
      return (
        <Box flexDirection="column">
          {row}
          {line(Text, tag, 'tag', true)}
        </Box>
      )
    } finally {
      drawEnd(draw)
    }
  })

  // A subagent's task notification: under Claude Code's row, the receipt
  // of the run it reports on (fileAgentRun), the run its task's time ends
  // (notifiedRun), on the band's columns as the turn's receipt is.
  on('ui.render', { component: 'UserMessage' }, async ($, e, next) => {
    const draw = drawStart('UserMessage')
    try {
      const row = await drawNext(draw, () => next(e))
      const task = e.props.task
      if (e.props.origin.kind !== 'task-notification' || !task?.id ||
        (task.type !== undefined && task.type !== 'local_agent')) {
        return row
      }
      await readConfigured($)
      const o = await optionsFor($)
      if (!o?.rows['agent-run'].transcript) return row
      await readAgentRunsFiled($)
      const runs = await agentRunsOf($,
        agentRunsKey(await $.session.id(), task.id))
      const at = notifiedRun(runs, task.durationMs, CONFIG.agentRunMatchMs,
        CONFIG.agentRunApartMs)
      const run = at < 0 ? undefined : runs[at]
      const noted = typeof task.durationMs !== 'number'
        ? 'notification has no duration'
        : 'notification of ' + quote(task.durationMs) + 'ms ' + (run
          ? 'is run ' + quote(at + 1) + ' of ' + quote(run.durationMs) + 'ms'
          : 'fits none of ' + quote(runs.length) + ' runs filed')
      if (runs.length) noteAgentRunMatch($, task.id, noted)
      const lines = run?.rows ?? []
      if (!lines.length) return row
      const { Box, Text } = $.ui.resolve(e)
      return (
        <Box flexDirection="column">
          {row}
          {lines.map((l, i) => line(Text, l.spans, 'agentRun' + i))}
        </Box>
      )
    } finally {
      drawEnd(draw)
    }
  })

  // A message another agent sent, folded: Claude Code's `› Message from
  // @general-purpose (ctrl+o to expand)` drawn as the agent's task and the
  // message's first line, the task bold and the rest at normal strength.
  // Plain Text, not a Button: a click on the row is Claude Code's own
  // expand/collapse, and `isExpanded` is read-only.
  on('ui.render', { component: 'UserMessage' }, async ($, e, next) => {
    const draw = drawStart('UserMessage')
    try {
      const from = e.props.from
      if (!from) return await drawNext(draw, () => next(e))
      await readConfigured($)
      const o = await optionsFor($)
      if (!o?.agentMessageRow) return await drawNext(draw, () => next(e))
      const sender = await senderOf($, from.name, e.props.text,
        await agentsNow($))
      const label = taskOf(sender, from.name)
      const cols = (bandColsOf() || (e.viewport?.columns ?? 80)) - o.rightEdge
      const st = await settingsOf($, o)
      const { Box, Text } = $.ui.resolve(e)
      if (e.props.isExpanded) {
        return (
          <Box flexDirection="column">
            {messageBlock(st, label, e.props.text, cols).map((l, i) =>
              line(Text, l, 'agentMessage' + i))}
          </Box>
        )
      }
      return line(Text, messageSpans(st, label, e.props.text, cols),
        'agentMessage')
    } finally {
      drawEnd(draw)
    }
  })
}
