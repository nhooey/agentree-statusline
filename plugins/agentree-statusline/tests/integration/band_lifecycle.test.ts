// Integration tests: surface rendering parity, session start/resume lifecycle,
// tick and clock recovery, and start write-failure retries.
import { expect } from 'claude-code/testing'
import { test } from './budget.ts'
import { CWD, SESSION, world } from './world.ts'
import type { World } from './world.ts'
import { CONFIG } from '../../hooks/config.ts'
import type { Dict } from '../../src/py.ts'
import {
  BAND, BAND_ST, LIVE, STATUS, bandWant, drawnRows, lastDoc, logOf,
  mountBand, place, sessionFile, settle, start, statusOf,
} from './band_helpers.ts'
import { resumed } from './receipt_helpers.ts'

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
