// Integration tests: credits endpoint and command collection, failure
// retention, credential kinds, and extra-usage spell persistence.
import { expect } from 'claude-code/testing'
import { test } from './budget.ts'
import type { On } from 'claude-code'
import { NOW } from './fixtures.gen.ts'
import { CWD, HOME, NO_GIT_HERE, SESSION, STATE, world } from './world.ts'
import type { World } from './world.ts'
import { configAccountOf } from '../../src/claude_sources.ts'
import { cacheName } from '../../src/sources.ts'
import { accountLine, bandLines } from '../../src/band.ts'
import type { Dict } from '../../src/py.ts'
import { credentialOf } from '../../hooks/edges.ts'
import {
  AGENTS, BAND_ST, COLS, HIDE, OPTIONS, STATUS, encoder, lastDoc, logOf,
  settle, start, text,
} from './band_helpers.ts'
import * as spec from '../../src/spec.ts'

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
