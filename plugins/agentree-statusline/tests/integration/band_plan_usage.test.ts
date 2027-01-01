// Integration tests: session rate limits, weekly windows, plan-usage OAuth
// polling, backoff, Retry-After handling, disagreement rechecks, and locks.
import { expect } from 'claude-code/testing'
import { test } from './budget.ts'
import type { On } from 'claude-code'
import { NOW } from './fixtures.gen.ts'
import { yamlFlow } from '../../src/yaml.ts'
import type { Flowable } from '../../src/yaml.ts'
import { CWD, HOME, STATE, world } from './world.ts'
import type { World } from './world.ts'
import { statePath } from '../../src/state.ts'
import { settings } from '../../src/formatting.ts'
import { accountLine } from '../../src/band.ts'
import type { Dict } from '../../src/py.ts'
import {
  backoffAfter, nativeWeek, PLAN_USAGE_RECHECK_GAP, readingWeek, recheckDue,
  retryAfter, weekKey, weeksDisagree,
} from '../../hooks/plan_usage.ts'
import { claudeOauthReading } from '../../src/sources.ts'
import {
  BAND_ST, HIDE, STATUS, drawnOf, encoder, lastDoc, logOf, settle, start,
  text,
} from './band_helpers.ts'
import * as spec from '../../src/spec.ts'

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
