// The plugin's read of the configuration files, in the engine's test harness:
// what a session's start reads through `$.fs` and says in the plugin's log.
// test/config.test.ts holds the reading itself to the shared cases; this
// holds the edges (hooks/configuration.ts, readConfig) to it.
//
// Hermetic: the harness has nothing beneath the plugin, and this world
// answers `$.fs`, `$.env` and `$.session` from memory.  Every path the
// plugin asks for, the configuration's and the figures' alike, must lie
// under the world's own directories, so no developer's config file, state
// directory or ~/.claude.json can reach a result.
import { expect, mock } from 'claude-code/testing'
import { test } from './budget.ts'
import type { On, RenderElement } from 'claude-code'

import { LOG_NAME } from '../../hooks/log.ts'
import { optionsTable, unconfigured } from '../../hooks/configuration.ts'
import { PLUGIN_LAYER, merge as mergeConfig, optionsOf } from '../../src/config.ts'
import { DEFAULTS, DEFAULTS_TEXT, isDefaults } from './defaults.ts'

const HOME = '/home/fixture'
const STATE = '/state'
const CLAUDE = '/claude'
const PROJECT = '/work/p'
const D = '/.config/agentree-statusline/'
const USER_FILE = HOME + D + 'config.yaml'
const PROJECT_FILE = PROJECT + D + 'config.yaml'
// The only places a path the plugin asks for may be.
const PLACES = [HOME, STATE, CLAUDE, PROJECT]
const ENV: { [name: string]: string } = {
  HOME, AGENTREE_STATUSLINE_STATE_DIR: STATE, CLAUDE_CONFIG_DIR: CLAUDE,
}

type World = { files: Map<string, string>; asked: string[]; names: string[];
  logged: string[]; mtimes: Map<string, number> }

/** The engine beneath the plugin: a user file with a value of the wrong
 * type, a project file with a source the plugin does not know, the project's
 * `.git`, and the defaults file where the plugin looks for it, `defaults` its
 * text. */
function world(on: On, defaults = DEFAULTS_TEXT): World {
  const files = new Map<string, string>([
    [USER_FILE, 'mark-spacing: no\naccount: u\n'],
    [PROJECT_FILE, 'hide: []\nusage-source: bogus\n'],
  ])
  const dirs = new Set([PROJECT + '/.git'])
  const asked: string[] = []
  const names: string[] = []
  // A file's modification time, 1 where none is set.
  const mtimes = new Map<string, number>()
  const fileAt = (p: string) => files.get(p) ??
    (isDefaults(p) ? defaults : undefined)
  const isDir = (p: string) => dirs.has(p) ||
    [...files.keys(), ...dirs].some((f) => f.startsWith(p + '/'))
  mock.clock(on, { now: 1_800_000_000_000 })
  on('env.get', ($, e) => {
    names.push(e.name)
    return { value: ENV[e.name] }
  })
  on('fs.stat', ($, e) => {
    asked.push(e.path)
    const f = fileAt(e.path)
    if (f === undefined && !isDir(e.path)) {
      return { deny: 'no such file: ' + e.path }
    }
    return { value: { kind: f === undefined ? 'dir' as const : 'file' as const,
      size: f === undefined ? 0 : new TextEncoder().encode(f).length,
      mtimeMs: mtimes.get(e.path) ?? 1, isLink: false, realPath: e.path } }
  })
  on('fs.read', ($, e) => {
    asked.push(e.path)
    const f = fileAt(e.path)
    if (f === undefined) return { deny: 'no such file: ' + e.path }
    if (e.as === 'bytes') {
      let s = ''
      for (const b of new TextEncoder().encode(f)) s += String.fromCharCode(b)
      return { value: { base64: btoa(s) } }
    }
    return { value: f }
  })
  on('fs.write', ($, e) => {
    asked.push(e.path)
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('fs.list', ($, e) => {
    asked.push(e.path)
    return { deny: 'no such directory: ' + e.path }
  })
  const store = new Map<string, unknown>()
  on('store.get', ($, e) => ({ value: store.get(e.key) }))
  on('store.set', ($, e) => {
    store.set(e.key, e.value)
    return { value: undefined }
  })
  on('store.delete', ($, e) => {
    store.delete(e.key)
    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...store.keys()] }))
  on('process.run', () => ({ value: { exitCode: 128, stdout: '',
    stderr: 'not a git repository', isStdoutTruncated: false,
    isStderrTruncated: false } }))
  on('session.cwd', () => ({ value: PROJECT + '/sub' }))
  on('session.root', () => ({ value: PROJECT }))
  on('session.id', () => ({ value: 'config-session' }))
  // No credential and no network: the usage endpoint is never asked.
  on('session.authorize', () => ({ value: null }))
  on('http.fetch', () => ({ deny: 'no network in tests' }) as any)
  on('session.model', () => ({ value: 'claude-opus-5' }))
  on('session.usage', () => ({ deny: 'usage unavailable' }) as any)
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  // Claude Code's own drawing of a row, beneath the plugin.
  on('ui.render', () => h('Box', null) as RenderElement)
  // The lines the plugin writes into the transcript.
  const logged: string[] = []
  on('ui.log', ($, e) => {
    if (e.to !== 'debug') logged.push(e.text)
    return { value: undefined }
  })
  return { files, asked, names, logged, mtimes }
}

// The test's environment has timers, which the hooks' types leave out.
declare const setTimeout: (f: () => void, ms: number) => unknown

/** Lets the reads a session's start begins, and does not wait for, end. */
async function settle() {
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(() => r(undefined), 0))
  }
}

test('a session start reads the config files and logs every warning once',
  async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: PROJECT, surface: 'terminal',
      isInteractive: true })
    await settle()
    const log = w.files.get(STATE + '/' + LOG_NAME) ?? ''
    expect(log).toContain(`config from "${PROJECT}": project ` +
      `"${PROJECT_FILE}" (hide); user "${USER_FILE}" (account)`)
    const warnings = [
      `"${USER_FILE}": "mark-spacing" must be true or false; skipped`,
      `"${PROJECT_FILE}": usage-source "bogus" is no usage source; ` +
        'skipped',
    ]
    for (const w of warnings) {
      expect(log.split('config: ' + w).length - 1).toBe(1)
    }
  })

// The options with no file, field by field: the defaults file's
// (plugin/defaults/config.yaml), the plugin's own layer (hooks/config.ts,
// SETTINGS) being empty; right-edge is derived from rows.*.place, 5 with
// 🎤 and 🎮 above the prompt.
test('with no configuration file the options are the defaults', () => {
  expect(unconfigured(DEFAULTS)).toEqual({
    usageSource: 'auto',
    account: 'default',
    accountPeriod: 'day',
    rightEdge: 5,
    hide: [],
    markSpacing: true,
    subscriptDecimals: false,
    rows: {
      turn: { place: 'above', live: 'running', transcript: true },
      agent: { place: 'above', live: 'always', transcript: false },
      session: { place: 'above', live: 'always', transcript: false },
      tag: { place: 'footer', live: 'never', transcript: true },
      account: { place: 'footer', live: 'always', transcript: false },
      subagents: { place: 'above', live: 'always', transcript: true },
      'agent-run': { place: 'footer', live: 'never', transcript: true },
      compact: { place: 'footer', live: 'never', transcript: true },
    },
    finishedWithin: 120,
    bandRule: true,
    bandOrder: ['agentree-statusline'],
    accountPlace: 'row',
    planUsage: true,
    weeklyWindows: { opus: false, sonnet: false, omelette: false,
      oauth_apps: false, cowork: false },
    credits: {
      place: 'account',
      show: {
        cloud: [{ field: 'balance', op: '>', value: 0, unit: 'usd' }],
        promo: [{ field: 'balance', op: '>', value: 0, unit: 'usd' }],
        prepaid: [{ field: 'balance', op: '<=', value: 20, unit: 'usd' },
          { field: 'expiry', op: '<', value: 7, unit: 'days' }],
        extra: [{ field: 'spent', op: '>', value: 0, unit: 'usd' }],
        passes: [],
      },
      amber: [{ field: 'expiry', op: '<', value: 7, unit: 'days' },
        { field: 'balance', op: '<', value: 20, unit: 'percent' }],
      red: [{ field: 'expiry', op: '<', value: 1, unit: 'days' },
        { field: 'balance', op: '=', value: 0, unit: 'usd' }],
      original: false,
      command: null,
    },
    hintTuck: false,
    hintInset: 2,
    footerRuler: false,
    agentMessageRow: true,
    agentPanelDedupe: true,
    slowToast: false,
    startsKept: 400,
  })
})

test('a session start logs the options the files gave',
  async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: PROJECT, surface: 'terminal',
      isInteractive: true })
    await settle()
    const log = w.files.get(STATE + '/' + LOG_NAME) ?? ''
    expect(log).toContain('config options: ' +
      'account "u" (user); right-edge 5 (derived); hide [] (project)\n')
  })

// The plugin's own layer, were SETTINGS to hold any: under every file, over
// the defaults, per field in a table, and named "plugin" in the log's table.
test('a non-empty plugin layer merges under the files and is named in the log',
  () => {
    const m = mergeConfig([
      { name: 'user', path: USER_FILE, mtimeMs: 1,
        values: { 'hide': [], 'rows': { agent: { live: 'never' } } } },
      { name: PLUGIN_LAYER, path: 'plugin/hooks/config.ts', mtimeMs: 0,
        values: { 'usage-source': 'claude-usage-tracker',
          'hide': ['*.context.share'],
          'rows': { agent: { live: 'running', transcript: true } } } },
    ], [], DEFAULTS)
    const o = optionsOf(m)
    expect(o.usageSource).toBe('claude-usage-tracker')
    expect(o.hide).toEqual([])
    expect(o.rows.agent).toEqual({ place: 'above', live: 'never',
      transcript: true })
    expect(optionsTable(m)).toBe(
      'usage-source "claude-usage-tracker" (plugin); right-edge 5 (derived); ' +
      'hide [] (user); rows.agent.live "never" (user); ' +
      'rows.agent.transcript true (plugin)')
  })

test('the plugin asks for no path outside the world it is handed',
  async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: PROJECT, surface: 'terminal',
      isInteractive: true })
    await settle()
    // The walk's and the figures' reads both ran.
    expect(w.asked).toContain(PROJECT_FILE)
    expect(w.asked).toContain(USER_FILE)
    for (const name of ['HOME', 'XDG_CONFIG_HOME',
      'AGENTREE_STATUSLINE_CONFIG_DIR']) {
      expect(w.names).toContain(name)
    }
    // And the defaults file, in the plugin's own folder.
    expect(w.asked.filter(isDefaults).length).toBeGreaterThan(0)
    const outside = w.asked.filter((p) => !isDefaults(p) &&
      !PLACES.some((d) => p === d || p.startsWith(d + '/')))
    expect(outside).toEqual([])
  })

// A defaults file with a key left out: no options, so nothing is drawn
// from it, and the footer draws the error, which the log and the
// transcript say once.
test('a wrong defaults file is drawn in the footer and logged once',
  async ($, on) => {
    const w = world(on, DEFAULTS_TEXT.replace('account: default\n', ''))
    await $.session.start({ cwd: PROJECT, surface: 'terminal',
      isInteractive: true })
    await settle()
    const log = w.files.get(STATE + '/' + LOG_NAME) ?? ''
    expect(log).toContain('config: the defaults file is wrong: ')
    expect(log).toContain('"account" is missing')
    expect(log).not.toContain('config options: ')
    expect(w.logged.filter((n) => n.includes('"account" is missing')).length)
      .toBe(1)
    const hint = await $.ui.mount({ plugin: 'agentree-statusline',
      surface: 'terminal', component: 'PromptHint', props: { isDraft: false,
        isWorking: false, hint: '-- INSERT --' } })
    const drawn = JSON.stringify(await hint.drawn())
    expect(drawn).toContain('⚠ agentree-statusline:the defaults file is wrong: ')
    expect(drawn).toContain('\\"account\\" is missing')
  })

// The defaults file reshaped on disk under a running plugin, as a merge on
// master does to a session started in this repository: the plugin keeps the
// file it loaded, draws with it, and says once that a reload is waiting.
test('a defaults file changed on disk waits for the next load of the plugin',
  async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: PROJECT, surface: 'terminal',
      isInteractive: true })
    await settle()
    const path = w.asked.find(isDefaults)!
    w.files.set(path, DEFAULTS_TEXT.replace('account: default\n', ''))
    w.mtimes.set(path, 2)
    for (let i = 0; i < 2; i++) {
      await $.session.start({ cwd: PROJECT, surface: 'terminal',
        isInteractive: true })
      await settle()
    }
    const log = w.files.get(STATE + '/' + LOG_NAME) ?? ''
    expect(log).not.toContain('the defaults file is wrong')
    expect(log.split('the defaults file changed on disk').length - 1)
      .toBe(1)
    const hint = await $.ui.mount({ plugin: 'agentree-statusline',
      surface: 'terminal', component: 'PromptHint', props: { isDraft: false,
        isWorking: false, hint: '-- INSERT --' } })
    expect(JSON.stringify(await hint.drawn())).not.toContain(
      'the defaults file is wrong')
  })
