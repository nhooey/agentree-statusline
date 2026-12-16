// The usage source: the Claude Usage Tracker's store, the OAuth usage
// answer and the dollar credits asked of it, each prepared into its
// reading.
import type { EngineInterface } from 'claude-code'

import {
  joinPath, parseJson, stableJson, toFloat, valueText,
} from '../src/exact.ts'
import {
  cacheName, commandInput, commandOutput, identity, isCacheName,
  claudeOauthReading, credits, CREDITS_DRAWN_FOR, creditsReading,
  CREDITS_PERIOD, CREDITS_SOURCE, CREDITS_TTL, normalise, trackerV1,
} from '../src/sources.ts'
import type { Env, Fetch, Reading, Store } from '../src/sources.ts'
import {
  configAccountOf, plistLoads, prepareClaudeReading, statusSourceContext,
  trackerReading,
} from '../src/claude_sources.ts'
import type { PreparedClaudeReading } from '../src/claude_sources.ts'
import { isDict, pyGet } from '../src/py.ts'
import type { Dict } from '../src/py.ts'
import {
  encoder, fileSize, found, fromBase64, listDir, readBytesVia, readText,
  readTextVia, runVia, writeText,
} from './engine.ts'
import type { Places } from './engine.ts'
import { defaultsFault, options } from './configuration.ts'
import { log } from './log.ts'
import {
  nativeWeek, planUsageVia, PLAN_USAGE_EVERY, recentAnswer,
} from './plan_usage.ts'

type $ = EngineInterface

const TRACKER_DOMAIN = 'HamedElfayome.Claude-Usage'

/** The line logged, once a load, for a tracker store with no
 * `profiles_v3`: the app keeps its profiles in the Keychain from 3.3 on,
 * which the plugin does not read, so the source has no reading. */
export const TRACKER_NO_PROFILES = 'tracker: Claude Usage.app\'s settings ' +
  'have no profiles_v3, so it gives no reading (it keeps its profiles in ' +
  'the Keychain, which the plugin does not read)'

let trackerNoProfilesLogged = false

/** trackerReading of `store`, logging TRACKER_NO_PROFILES the first time
 * a store lacks `profiles_v3` this load. */
async function trackerOf($: $, store: unknown): Promise<Dict> {
  if (!trackerNoProfilesLogged && isDict(store) &&
    pyGet(store, 'profiles_v3') === null) {
    trackerNoProfilesLogged = true
    await log($, TRACKER_NO_PROFILES)
  }
  return trackerReading(store)
}

/** The Claude Usage Tracker's store, as readTracker reads it: the override
 * file through `$.fs`, else `defaults export`, since the app's own .plist
 * is binary and a running app's preferences reach it late. */
async function readTracker($: $, home: string): Promise<Dict | null> {
  const override =
    await $.env.get('AGENTREE_STATUSLINE_CLAUDE_TRACKER_PLIST')
  if (override) {
    const path = override.startsWith('~/') ? home + override.slice(1)
      : override
    const got = await readBytesVia($, path)
    return trackerOf($, plistLoads(fromBase64(got.base64)))
  }
  const plist = home + '/Library/Preferences/' + TRACKER_DOMAIN + '.plist'
  if (await fileSize($, plist) === null) return null
  try {
    const r = await runVia($, ['defaults', 'export', TRACKER_DOMAIN, '-'],
      { timeoutMs: 15_000 })
    return trackerOf($, r.stdout ? plistLoads(encoder.encode(r.stdout))
      : {})
  } catch {
    return {}
  }
}

/** One collector, as fetchSource runs it; the others are no reading. */
async function fetchOne($: $, home: string, selected: string,
  context: Dict): Promise<unknown> {
  if (selected.startsWith('cmd:')) {
    // Exactly one path, or bash over it, passing only the scope fields.
    try {
      const r = await runVia($, ['/bin/sh', '-c',
        'if [ -x "$1" ]; then exec "$1"; else exec bash "$1"; fi', 'sh',
        selected.slice(4)], { stdin: commandInput(context),
        timeoutMs: 5_000 })
      return r.exitCode === 0 ? commandOutput(encoder.encode(r.stdout)) : {}
    } catch {
      return {}
    }
  }
  if (selected === 'claude-usage-tracker') {
    try {
      const raw = await readTracker($, home)
      return raw === null ? {} : trackerV1(raw)
    } catch {
      return {}
    }
  }
  if (selected === 'experimental-claude-oauth') {
    // With the session's own credential, which the engine sets and sends
    // only to a first-party host; none under a third-party provider.
    try {
      const auth = await $.session.authorize()
      if (!auth) return {}
      const r = await $.http.fetch(OAUTH_USAGE_URL, { auth: auth.handle,
        headers: { 'anthropic-beta': 'oauth-2025-04-20' } })
      if (!r.ok) return {}
      return claudeOauthReading(parseJson(r.text),
        (await $.clock.now()) / 1000)
    } catch {
      return {}
    }
  }
  return {}
}

// Claude's plan windows, as the account's own usage page reads them.
const OAUTH_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'

let configAccount: { path: string; stamp: string; id: string } | null = null

/** configAccountId through `$`: Claude Code's signed-in account, hashed,
 * from its global config, kept against the file's mtime and size, since
 * the file is a quarter of a megabyte and rewritten often. */
async function configAccountVia($: $, home: string): Promise<string> {
  const dir = await $.env.get('CLAUDE_CONFIG_DIR')
  const path = dir ? (dir.startsWith('~/') ? home + dir.slice(1) : dir) +
    '/.claude.json' : home + '/.claude.json'
  try {
    const st = await $.fs.stat(path)
    const stamp = st.mtimeMs + '/' + st.size
    if (configAccount?.path === path && configAccount.stamp === stamp) {
      return configAccount.id
    }
    const id = configAccountOf(await readTextVia($, path))
    configAccount = { path, stamp, id }
    return id
  } catch {
    return ''
  }
}

/** A cache file of the shared store, or {} where there is none. */
async function readJson($: $, path: string): Promise<Dict> {
  const text = await readText($, path)
  if (text === null) return {}
  try {
    const v = parseJson(text)
    return isDict(v) ? v : {}
  } catch {
    return {}
  }
}

/** fileStore's load. */
async function storeLoad($: $, dir: string, agent: string, source: string,
  account: string, periodStart: string): Promise<Dict> {
  const value = await readJson($, joinPath(dir,
    cacheName(agent, source, account, periodStart)))
  const want = identity([agent, source, account, periodStart])
  const have = identity([value.agent, value.source, value.account_name,
    value.period_start])
  return want.join('\0') === have.join('\0') ? value : {}
}

/** fileStore's save. */
async function storeSave($: $, dir: string, agent: string, source: string,
  account: string, periodStart: string, value: Dict): Promise<void> {
  await writeText($, joinPath(dir, cacheName(agent, source, account,
    periodStart)), stableJson({ ...value, agent: String(agent),
    source: String(source), account_name: String(account),
    period_start: String(periodStart) }, { sortKeys: true }))
}

/** fileStore's findCompatible: the newest reading for this account and
 * period from any source. */
async function storeFind($: $, dir: string, agent: string, account: string,
  periodStart: string): Promise<Dict> {
  let newest: Dict = {}
  for (const e of await listDir($, dir)) {
    if (!isCacheName(e.name)) continue
    const value = await readJson($, joinPath(dir, e.name))
    if (value.agent !== agent || value.account_name !== account ||
        valueText(pyGet(value, 'period_start')) !== valueText(periodStart)) {
      continue
    }
    const mine = toFloat(pyGet(value, 'as_of'))
    const theirs = toFloat(pyGet(newest, 'as_of', -1))
    const newer = mine === null || theirs === null
      ? Object.keys(newest).length === 0 : mine > theirs
    if (newer) newest = value
  }
  return newest
}

/** prepareClaudeReading through `$`, with the plugin's configuration and
 * the status line's shared cache, so the two read one reading. */
export async function preparedVia($: $, places: Places, raw: Dict,
  sessionId: string, model: string, now: number):
  Promise<PreparedClaudeReading> {
  const o = options()
  if (o === null) throw new Error('no options: ' + (defaultsFault ?? 'unread'))
  const { usageSource: spec, account, accountPeriod } = o
  const context = statusSourceContext(spec, sessionId, model, now, raw)
  const dir = places.stateDir
  const store: Store = {
    load: (a, s, c, p) => storeLoad($, dir, a, s, c, p),
    save: (a, s, c, p, v) => storeSave($, dir, a, s, c, p, v),
    findCompatible: (a, c, p) => storeFind($, dir, a, c, p),
  }
  // Under plan-usage, the plan's windows the plugin asks for itself once a
  // minute (plan_usage.ts), which auto takes over Claude Code's own while
  // fresh, and past that the windows Claude Code's own lacks, drawn beside
  // it; and the fallback below then asks nothing, the endpoint being
  // plan_usage's.
  const planOn = o.planUsage && (spec || 'auto') === 'auto'
  const plan = planOn
    ? planUsageVia($, await configAccountVia($, places.home), now,
      nativeWeek(raw)) : { reading: null, side: null }
  const fetch: Fetch = (selected, ctx) =>
    planOn && selected === 'experimental-claude-oauth' ? Promise.resolve({})
      : fetchOne($, places.home, selected, ctx)
  const env: Env = {}
  // Under auto, the account's own usage endpoint in place of the tracker
  // app, which need not be running: the plugin can ask it as the session.
  return prepareClaudeReading(spec, account, accountPeriod, context,
    now, env, store, fetch, () => configAccountVia($, places.home),
    'experimental-claude-oauth', plan.reading, plan.side)
}

/** Whether an ask for the credits is under way, so a document doesn't
 * start a second. */
let creditsAsking = false

/** The account's credits, refreshed once CREDITS_TTL has passed since the
 * last ask, behind the document as calibrationVia scans: a document takes
 * the kept credits, and an ask that is due starts after it, whose answer
 * the next document takes, so a slow or refused endpoint never holds the
 * status document.  The ask is of the OAuth usage answer and then
 * `command`, a program printing the credits[] JSON (the `credits`
 * option's), the first of a credit's id kept; and the answer is kept for
 * the status line in the shared store
 * under the signed-in account.  With none, the usage endpoint isn't
 * asked, and only the command's credits are kept, under `account`.  A
 * source whose ask fails keeps its last credits, and the next ask waits
 * out the same pace.  The reading carries `read_at`, when each credit's
 * source last answered, by id (creditReadAt). */
export async function creditsVia($: $, places: Places, now: number,
  account: string, command: string | null = null): Promise<Reading> {
  const signedIn = await configAccountVia($, places.home)
  const who = signedIn || (command ? account : '')
  if (!who) return {}
  const dir = places.stateDir
  const kept = await storeLoad($, dir, 'claude', CREDITS_SOURCE, who,
    CREDITS_PERIOD)
  const asked = toFloat(pyGet(kept, 'attempted_at'))
  const due = asked === null || now - asked >= CREDITS_TTL || now < asked
  if (due && !creditsAsking) {
    creditsAsking = true
    void askCredits($, places, who, signedIn, command, now)
      .catch(() => {})
      .finally(() => {
        creditsAsking = false
      })
  }
  return keptReading(kept)
}

/** Where a kept credit came from: the usage endpoint or `credits.command`.
 * The credits file tags each credit with it in `from`, and with when that
 * source last answered in `read_at`; `credits` leaves both out of the
 * reading a document takes. */
type CreditFrom = 'endpoint' | 'command'

/** One source on an ask: the credits of its answer, 'failed' where it was
 * asked and gave no answer, or 'unasked' where it can't be asked (the
 * endpoint with no sign-in or no first-party credential, the command
 * where none is set), which gives none. */
type Answer = unknown[] | 'failed' | 'unasked'

/** The credits[] of a reading `r`, as given, or none. */
function creditsOf(r: unknown): unknown[] {
  const list = pyGet(r, 'credits')
  return Array.isArray(list) ? list : []
}

/** The credits of the kept file `kept` that came from `from`, each valid,
 * tagged and with its `read_at`.  A credit with no `from` counts as
 * `untagged`'s, and one with no `read_at` was read at the file's `as_of`. */
function keptFrom(kept: unknown, from: CreditFrom, untagged: CreditFrom):
  Dict[] {
  const asOf = toFloat(pyGet(kept, 'as_of'))
  return creditsOf(kept).flatMap((raw) => {
    const [c] = isDict(raw) && (pyGet(raw, 'from') ?? untagged) === from
      ? credits([raw]) : []
    if (c === undefined) return []
    const at = toFloat(pyGet(raw, 'read_at')) ?? asOf
    return [{ ...c, from, ...at === null ? {} : { read_at: at } }]
  })
}

/** The credits to keep at `now` from the endpoint's answer `endpoint` and
 * the command's `command`, each tagged with its source and read time:
 * a source that answered gives its credits read at `now`, one that wasn't
 * asked none, and one that failed keeps its credits from `kept`, less any
 * id the other gave afresh.  The first of an id wins, the endpoint's
 * before the command's. */
function mergedCredits(endpoint: Answer, command: Answer, kept: unknown,
  untagged: CreditFrom, now: number): Dict[] {
  const fresh = (a: Answer) => Array.isArray(a) ? credits(a) : []
  const gave = new Set([...fresh(endpoint), ...fresh(command)]
    .map((c) => c.id))
  const part = (a: Answer, from: CreditFrom): Dict[] =>
    a === 'unasked' ? []
      : a === 'failed'
        ? keptFrom(kept, from, untagged).filter((c) => !gave.has(c.id))
        : credits(a).map((c) => ({ ...c, from, read_at: now }))
  const seen = new Set<unknown>()
  return [...part(endpoint, 'endpoint'), ...part(command, 'command')]
    .filter((c) => {
      const first = !seen.has(c.id)
      seen.add(c.id)
      return first
    })
}

/** The time `credit` of the credits reading `reading` (creditsVia's) was
 * last read: its source's last answer, else the reading's `as_of`; null
 * for no credit or no time. */
export function creditReadAt(reading: Dict, credit: Dict | null):
  number | null {
  const asOf = toFloat(pyGet(reading, 'as_of'))
  if (credit === null) return asOf
  const at = pyGet(pyGet(reading, 'read_at'), String(credit.id))
  return typeof at === 'number' ? at : asOf
}

/** The credits of the credits reading `reading` whose source last answered
 * within CREDITS_DRAWN_FOR of `now` (creditReadAt): the ones the 💳 row
 * may draw. */
export function recentCredits(reading: Dict, now: number): Dict[] {
  return creditsOf(reading).filter((c): c is Dict => isDict(c) &&
    (creditReadAt(reading, c) ?? now) > now - CREDITS_DRAWN_FOR)
}

/** The credits reading of the kept file `kept`, with `read_at` the time
 * each credit was read, by id, where the file has one. */
function keptReading(kept: Dict): Reading {
  const reading = normalise(kept, CREDITS_SOURCE)
  const readAt: Dict = {}
  for (const c of creditsOf(kept)) {
    const id = pyGet(c, 'id'), at = toFloat(pyGet(c, 'read_at'))
    if (typeof id === 'string' && at !== null && !(id in readAt)) {
      readAt[id] = at
    }
  }
  return Object.keys(reading).length && Object.keys(readAt).length
    ? { ...reading, read_at: readAt } : reading
}

/** The endpoint's credits on an ask at `now` while signed in: the answer
 * plan_usage.ts had within the minute, else its own ask; 'unasked' with
 * no first-party credential, which can't ask it, as plan_usage.ts's. */
async function askEndpoint($: $, now: number): Promise<Answer> {
  const recent = recentAnswer(now, PLAN_USAGE_EVERY)
  if (recent !== null) return creditsOf(creditsReading(recent, now))
  const auth = await $.session.authorize().catch(() => null)
  if (!auth || auth.kind !== 'bearer') return 'unasked'
  try {
    const r = await $.http.fetch(OAUTH_USAGE_URL, { auth: auth.handle,
      headers: { 'anthropic-beta': 'oauth-2025-04-20' } })
    if (!r.ok) return 'failed'
    const raw = parseJson(r.text)
    // A body that isn't an object is no answer, as plan_usage.ts takes it.
    return isDict(raw) ? creditsOf(creditsReading(raw, now)) : 'failed'
  } catch {
    return 'failed'
  }
}

/** The command's credits on an ask: 'failed' for a run that fails or
 * prints no reading. */
async function askCommand($: $, places: Places, command: string):
  Promise<Answer> {
  const got = await fetchOne($, places.home, 'cmd:' + command, {})
  return isDict(got) && Object.keys(got).length ? creditsOf(got) : 'failed'
}

/** creditsVia's ask: the usage endpoint's credits and then the command's,
 * merged (mergedCredits) against the file as it stands once both have
 * answered, since another session may have saved since it was read, and
 * saved with attempted_at.  `as_of` is when a source last answered: `now`
 * where one did, else the file's own. */
async function askCredits($: $, places: Places, who: string,
  signedIn: string, command: string | null, now: number): Promise<void> {
  const endpoint = signedIn ? await askEndpoint($, now) : 'unasked'
  const fromCommand = command ? await askCommand($, places, command)
    : 'unasked'
  const dir = places.stateDir
  const kept = await storeLoad($, dir, 'claude', CREDITS_SOURCE, who,
    CREDITS_PERIOD)
  // A file saved under `account`, with no sign-in, held only the
  // command's credits.
  const merged = mergedCredits(endpoint, fromCommand, kept,
    signedIn ? 'endpoint' : 'command', now)
  const answered = Array.isArray(endpoint) || Array.isArray(fromCommand)
  const reading = normalise({ schema_version: 1,
    as_of: answered ? now : pyGet(kept, 'as_of'), credits: merged },
    CREDITS_SOURCE)
  // The reading with its credits tagged, which normalise leaves out.
  await storeSave($, dir, 'claude', CREDITS_SOURCE, who, CREDITS_PERIOD,
    { ...reading, ...merged.length ? { credits: merged } : {},
      attempted_at: now })
}
