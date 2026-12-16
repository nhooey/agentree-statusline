// The engine beneath the plugin in its tests, answered from memory: `$.fs`
// from the fixture files (fixtures.gen.ts), `$.env`, `$.session`,
// `$.clock` and `$.store` from memory, and `$.process.run` as a directory
// with no git unless a test answers it.  `world` mounts it, and gives back
// what the plugin read, wrote, listed, ran and logged, for a test to check.
import { mock } from 'claude-code/testing'
import type { MockClock } from 'claude-code/testing'
import type { On, RenderElement } from 'claude-code'

import { CALIB, FILES, NOW, TRACKER } from './fixtures.gen.ts'
import { DEFAULTS_TEXT, isDefaults } from './defaults.ts'
import { ATOMIC_WRITE_SH, fromBase64 } from '../../hooks/engine.ts'
import type { Dict } from '../../src/py.ts'
import { yamlFlow } from '../../src/yaml.ts'

export const HOME = '/home/fixture'
export const STATE = '/state'
export const CWD = '/work'
export const SESSION = 'fixture-session'
export const MODEL = 'claude-opus-5[1m]'
export const WINDOW = 1_000_000

// The world's user file (world): the look these tests draw, the
// tracker's store, five figures hidden, and 🎤, 🧵 and 🎮 drawn while a
// turn runs and stamped into the transcript.
export const USER_FILE = HOME + '/.config/agentree-statusline/config.yaml'
export const USER_SETTINGS = {
  'usage-source': 'claude-usage-tracker',
  'hide': ['*.plan.five_hour', '*.context.share', '*.tokens.cache',
    'account.workspace.project', 'account.workspace.branch'],
  'rows': {
    turn: { live: 'running', transcript: true },
    agent: { live: 'running', transcript: true },
    session: { live: 'running', transcript: true },
  },
}

const encoder = new TextEncoder()

export type World = {
  files: Map<string, Uint8Array>
  store: Map<string, unknown>
  // Each key the plugin set in `$.store`, oldest first, once per set.
  stored: string[]
  // Keys whose next `$.store.set` fails, once each, as a write cut short;
  // a failed set stores nothing and is not in `stored`.
  failSet: Set<string>
  // Run as each `$.store.set` and `$.store.get` begins, where a test sets
  // them, before the store answers: one that waits holds the call, and
  // one that throws fails it.
  storeCalls: { set?: (key: string, value: unknown) => Promise<void> | void;
    get?: (key: string) => Promise<void> | void }
  // Each status document the plugin filed in `$.state`, oldest first.
  docs: Dict[]
  // Each `spending` value the plugin wrote in `$.state`, oldest first.
  spending: unknown[]
  // Whether `$.session.usage` is refused, and, while `hung` holds a list,
  // each ask held unanswered until its function is called; `rateLimits`
  // is what it answers for them, none by default.
  usage: { down: boolean; hung?: (() => void)[];
    rateLimits?: { kind: string; percentUsed: number; resetsAt?: string }[] }
  // Each line the plugin sent the debug log.
  debug: string[]
  // Each line the plugin wrote into the transcript, `$.ui.log`'s default.
  logged: string[]
  clock: MockClock
  // The session `$.session.id` answers, which a /resume switches.
  session: { id: string }
  // The usage endpoint's answer, its status (200 by default), the kind of
  // credential `$.session.authorize` answers (a bearer one by default), and
  // the requests made of it; with no answer there is no credential, and
  // nothing is asked.
  oauth: { body: string | null; status?: number;
    headers?: Record<string, string>;
    kind?: 'bearer' | 'api-key';
    asked: { url: string; auth?: string;
      headers?: Record<string, string> }[];
    hang?: boolean }
  // The path of each `$.fs.read` and each `$.fs.list`, and the argv of
  // each `$.process.run`, in order.
  reads: string[]
  lists: string[]
  runs: (readonly string[])[]
  // Each directory `mkdir` made, by path, with when, in ms; `rmdir`
  // removes it.  A test may seed one, as another session's lock.
  made: Map<string, number>
  // Each file's mtime in ms where a test set one; NOW otherwise.
  mtimes: Map<string, number>
  // Files of the plugin's own folder, by their path under it: the
  // harness loads the plugin from a folder named anew each run.
  plugin: Map<string, Uint8Array>
  // While `perSession`, the plugin's writes of its generation are kept in
  // `held` by session id, as Claude Code keeps every `$.state` value; the
  // kit keeps one for all, so a test reads them back with a `state.get`
  // hook of its own.  While `refused`, such a write is refused, and
  // counted in `tries`.
  generation: { perSession: boolean; refused: boolean; tries: number;
    held: Map<string, { value: unknown; version: number }> }
  // How many times the plugin wrote the band's clock (`now`).
  writes: { now: number }
}

export type Run = { argv: readonly string[]; init?: { stdin?: string } }
export type Ran = { exitCode: number; stdout: string; stderr: string;
  isStdoutTruncated: boolean; isStderrTruncated: boolean }
export const NO_GIT_HERE: Ran = { exitCode: 128, stdout: '',
  stderr: 'not a git repository', isStdoutTruncated: false,
  isStderrTruncated: false }

/** The engine beneath the plugin, answered from memory; `run` answers
 * `$.process.run`, a directory with no git by default, `$.session.usage`
 * is refused while `usage.down`, which `usageDown` starts it at, and a
 * fresh calibration is planted unless `calib` is false. */
export function world(on: On, run: (e: Run) => Ran = () => NO_GIT_HERE,
  usageDown = false, calib = true,
  terminal: Record<string, string> = {}): World {
  const files = new Map<string, Uint8Array>()
  const mtimes = new Map<string, number>()
  for (const [p, b64] of Object.entries(FILES)) files.set(p, fromBase64(b64))
  files.set('/tracker.plist', encoder.encode(TRACKER))
  files.set(USER_FILE, encoder.encode(yamlFlow(USER_SETTINGS) + '\n'))
  const clock = mock.clock(on, { now: NOW * 1000 })
  const store = new Map<string, unknown>()
  const stored: string[] = []
  const failSet = new Set<string>()
  const storeCalls: World['storeCalls'] = {}
  // Answered at once where no test hook is set, as a store in memory is.
  const after = <T>(held: Promise<void> | void, answer: () => T) =>
    held ? held.then(answer) : answer()
  on('store.get', ($, e) => after(storeCalls.get?.(e.key),
    () => ({ value: store.get(e.key) })))
  on('store.set', ($, e) => after(storeCalls.set?.(e.key, e.value), () => {
    if (failSet.delete(e.key)) throw new Error('store.set failed: ' + e.key)
    store.set(e.key, e.value)
    stored.push(e.key)
    return { value: undefined }
  }))
  on('store.delete', ($, e) => {
    store.delete(e.key)
    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...store.keys()] }))
  // The kit keeps `$.state`; this only watches the documents, and the
  // spending kept for a reload, go by.
  const docs: Dict[] = []
  const spending: unknown[] = []
  const generation: World['generation'] = { perSession: false,
    refused: false, tries: 0, held: new Map() }
  const writes = { now: 0 }
  on('state.set', ($, e: any, next) => {
    if (e.plugin === 'agentree-statusline' && e.key === 'generation' &&
        generation.perSession) {
      if (generation.refused) {
        generation.tries += 1
        return { deny: 'refused' } as any
      }
      const was = generation.held.get(session.id) ??
        { value: undefined, version: 0 }
      if (e.ifVersion !== undefined && e.ifVersion !== was.version) {
        return { value: { isSet: false, version: was.version } }
      }
      generation.held.set(session.id,
        { value: e.value, version: was.version + 1 })
      return { value: { isSet: true, version: was.version + 1 } }
    }
    if (e.plugin === 'agentree-statusline' && e.key === 'now') writes.now += 1
    if (e.plugin === 'agentree-statusline' && e.key === 'status') docs.push(e.value)
    if (e.plugin === 'agentree-statusline' && e.key === 'spending') {
      spending.push(e.value)
    }
    return next(e)
  })
  mock.env(on, {
    HOME, AGENTREE_STATUSLINE_STATE_DIR: STATE,
    CLAUDE_CONFIG_DIR: '/claude',
    AGENTREE_STATUSLINE_CLAUDE_TRACKER_PLIST: '/tracker.plist',
    // The terminal's variables, none by default: Claude Code's colour
    // level is then under true colour, and the 256 set is drawn.
    ...terminal,
  })
  // The calibration the environment plants, under whatever name the
  // snapshot's scope gives it, and fresh.
  const planted = (p: string) => calib &&
    /\/claude-calibration-[0-9a-f]{64}\.cache$/.test(p)
    ? encoder.encode(JSON.stringify(CALIB)) : undefined
  const plugin = new Map<string, Uint8Array>()
  const ofPlugin = (p: string) =>
    [...plugin].find(([rel]) => p.endsWith('/' + rel))?.[1]
  const fileAt = (p: string) => files.get(p) ?? planted(p) ??
    (isDefaults(p) ? encoder.encode(DEFAULTS_TEXT) : ofPlugin(p))
  const isDir = (p: string) => [...files.keys()].some((f) =>
    f.startsWith(p.endsWith('/') ? p : p + '/'))
  on('fs.stat', ($, e) => {
    const lock = made.get(e.path)
    if (lock !== undefined) {
      return { value: { kind: 'dir' as const, size: 0, mtimeMs: lock,
        isLink: false } }
    }
    const f = fileAt(e.path)
    if (f) {
      return { value: { kind: 'file' as const, size: f.length,
        mtimeMs: mtimes.get(e.path) ?? NOW * 1000, isLink: false } }
    }
    if (isDir(e.path)) {
      return { value: { kind: 'dir' as const, size: 0, mtimeMs: NOW * 1000,
        isLink: false } }
    }
    return { deny: 'no such file: ' + e.path }
  })
  const reads: string[] = [], lists: string[] = []
  on('fs.read', ($, e) => {
    reads.push(e.path)
    const whole = fileAt(e.path)
    if (!whole) return { deny: 'no such file: ' + e.path }
    // A range, where asked: from `offset`, `length` bytes at most.
    const from = e.offset ?? 0
    const f = e.offset === undefined && e.length === undefined ? whole
      : whole.subarray(from, e.length === undefined ? undefined
        : from + e.length)
    if (e.as === 'bytes') {
      let s = ''
      for (const b of f) s += String.fromCharCode(b)
      return { value: { base64: btoa(s) } }
    }
    return { value: new TextDecoder().decode(f) }
  })
  on('fs.write', ($, e) => {
    files.set(e.path, encoder.encode(e.text))
    return { value: undefined }
  })
  on('fs.list', ($, e) => {
    lists.push(e.path)
    const dir = e.path.endsWith('/') ? e.path : e.path + '/'
    const names = new Map<string, 'file' | 'dir'>()
    for (const f of files.keys()) {
      if (!f.startsWith(dir)) continue
      const rest = f.slice(dir.length)
      const cut = rest.indexOf('/')
      names.set(cut < 0 ? rest : rest.slice(0, cut), cut < 0 ? 'file' : 'dir')
    }
    if (!names.size) return { deny: 'no such directory: ' + e.path }
    return { value: [...names].map(([name, kind]) => ({ name, kind,
      size: kind === 'file' ? files.get(dir + name)!.length : 0,
      mtimeMs: mtimes.get(dir + name) ?? NOW * 1000, isLink: false })) }
  })
  const runs: (readonly string[])[] = []
  const made = new Map<string, number>()
  on('process.run', ($, e) => {
    runs.push(e.argv)
    const prog = e.argv[0]
    const path = e.argv[e.argv.length - 1]
    if (prog === '/bin/mkdir' && path.endsWith('.lock')) {
      if (made.has(path)) {
        const busy: Ran = { exitCode: 1, stdout: '', stderr: 'File exists',
          isStdoutTruncated: false, isStderrTruncated: false }
        return { value: busy }
      }
      made.set(path, clock.now())
      const ok: Ran = { exitCode: 0, stdout: '', stderr: '',
        isStdoutTruncated: false, isStderrTruncated: false }
      return { value: ok }
    }
    if (prog === '/bin/rmdir' && path.endsWith('.lock')) {
      made.delete(path)
      const ok: Ran = { exitCode: 0, stdout: '', stderr: '',
        isStdoutTruncated: false, isStderrTruncated: false }
      return { value: ok }
    }
    // writeAtomicVia's write of the plan-usage file, the one state file
    // these tests read back through it.
    if (prog === '/bin/sh' && e.argv[2] === ATOMIC_WRITE_SH &&
        /\/claude-plan-usage-[0-9a-f]{64}\.cache$/.test(path)) {
      files.set(path, encoder.encode(e.init?.stdin ?? ''))
      const ok: Ran = { exitCode: 0, stdout: '', stderr: '',
        isStdoutTruncated: false, isStderrTruncated: false }
      return { value: ok }
    }
    return { value: run(e) }
  })
  on('session.cwd', () => ({ value: CWD }))
  on('session.root', () => ({ value: CWD }))
  on('session.model', () => ({ value: MODEL }))
  const session = { id: SESSION }
  on('session.id', () => ({ value: session.id }))
  const oauth: World['oauth'] = { body: null, asked: [] }
  on('session.authorize', () => ({ value: oauth.body === null ? null
    : { handle: 'test-handle', kind: oauth.kind ?? 'bearer' } }))
  on('http.fetch', ($, e: any) => {
    oauth.asked.push({ url: e.url, auth: e.init?.auth,
      headers: e.init?.headers })
    if (oauth.hang) return new Promise(() => {})
    const status = oauth.status ?? 200
    return oauth.body === null ? { deny: 'no network in tests' } as any
      : { value: { status, ok: status >= 200 && status < 300,
        headers: oauth.headers ?? {},
        text: oauth.body } }
  })
  const usage: World['usage'] = { down: usageDown }
  const reading = () => ({ value: { startedAt: NOW * 1000,
    context: { tokens: 1000, window: WINDOW },
    rateLimits: usage.rateLimits ?? [] } })
  on('session.usage', () => usage.hung
    ? new Promise((r) => usage.hung!.push(() => r(reading())))
    : usage.down
    ? { deny: 'usage unavailable' } as any
    : reading())
  // The engine's own drawings, and the events beneath the plugin.
  on('ui.render', () => h('Box', null) as RenderElement)
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  // The lines `$.ui.log` sends: the debug log's, `{ to: 'debug' }`, and
  // the transcript's.
  const debug: string[] = []
  const logged: string[] = []
  on('ui.log', ($, e) => {
    ;(e.to === 'debug' ? debug : logged).push(e.text)
    return { value: undefined }
  })
  return { files, store, stored, failSet, storeCalls, docs, spending, usage, debug, logged, clock, session,
    oauth, reads, lists, runs, made, mtimes, plugin, generation, writes }
}
