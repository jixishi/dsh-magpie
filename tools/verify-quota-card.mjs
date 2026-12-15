
/**
 * End-to-end check of the quota card against the live gateway.
 *
 * It boots the plugin's own host half against the real gateway (in a throwaway
 * home, so the reader's own settings are untouched), asks it for the quota and
 * the routing groups, then feeds both into the browser half's own card
 * functions — the same ones the composer's hover card uses — and prints what
 * the card would say.
 *
 *   node tools/verify-quota-card.mjs [gatewayId] [modelId]
 */
import { readFile, mkdtemp, mkdir, writeFile, cp } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'

const HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const SETTINGS = join(HOME, 'storages', 'magpie', 'settings.json')
const gatewayId = process.argv[2] || 'gw-1'
const modelId = process.argv[3] || 'auto/deepseek-v4.1-flash'

if (!existsSync(SETTINGS)) {
  console.log('SKIP: no settings at', SETTINGS)
  process.exit(0)
}
const store = JSON.parse(await readFile(SETTINGS, 'utf8'))
const gateway = (store.gateways || []).find(g => g.id === gatewayId)
if (gateway === undefined) {
  console.log('no gateway', gatewayId)
  process.exit(1)
}

// ---------------------------------------------------------------------------
// 1. The host half, against the real gateway, in a throwaway home
// ---------------------------------------------------------------------------

const home = await mkdtemp(join(tmpdir(), 'dsh-magpie-verify-'))
await mkdir(join(home, 'storages', 'magpie'), { recursive: true })
await mkdir(join(home, 'profiles', 'desktop', 'node_modules'), { recursive: true })
const yamlFrom = [process.env.DSH_PROFILE_DIR, join(HOME, 'profiles', 'desktop'), join(homedir(), '.dsh', 'profiles', 'desktop')]
  .filter(entry => typeof entry === 'string' && entry !== '')
  .find(entry => existsSync(join(entry, 'node_modules', 'yaml')))
if (yamlFrom !== undefined) {
  await cp(join(yamlFrom, 'node_modules', 'yaml'), join(home, 'profiles', 'desktop', 'node_modules', 'yaml'), { recursive: true })
}
await writeFile(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), '[]\n', 'utf8')
await writeFile(join(home, 'storages', 'magpie', 'settings.json'), JSON.stringify({ ...store, gateways: [gateway] }), 'utf8')

process.env.DSH_HOME = home
process.env.DSH_PROFILE_DIR = join(home, 'profiles', 'desktop')

const captured = { routes: new Map(), settings: { value: {} }, credentials: { set() {}, peek() { return '' } } }
const noop = () => {}
const { apply } = await import('../lib/index.js?verify=' + Math.random())
apply({
  logger: { info: noop, warn: noop, error: noop },
  get: name => (name === 'settings' ? captured.settings : name === 'credentials' ? captured.credentials : undefined),
  emit: noop,
  effect: fn => { const c = fn(); return typeof c === 'function' ? c : noop },
  inject: (names, fn) => {
    if (!Array.isArray(names) || !names.includes('webServer')) return
    fn({
      get: name => (name === 'webServer' ? { register: spec => captured.routes.set(spec.path, spec) } : undefined),
      effect: inner => { const c = inner(); return typeof c === 'function' ? c : noop },
    })
  },
  llm: { registerAdapter: () => noop, registerConfigurableProviders: () => noop },
}, {})
await new Promise(resolve => setTimeout(resolve, 5000))

const spec = captured.routes.get('/dsh-magpie/api')
if (spec === undefined) {
  console.log('the plugin did not register its route')
  process.exit(1)
}
const callOp = async (op, args = {}) => {
  const body = JSON.stringify({ op, ...args })
  const req = {
    method: 'POST',
    headers: { 'x-dsh-plugin': 'dsh-magpie' },
    async *[Symbol.asyncIterator]() { yield Buffer.from(body) },
  }
  let status = 0
  let payload = ''
  const res = { writeHead(code) { status = code }, end(text) { payload = text } }
  await spec.handler(req, res)
  const parsed = JSON.parse(payload)
  if (parsed.ok !== true) throw new Error(parsed.error)
  return parsed.value
}

const quota = await callOp('quota')
const gw = quota.gateways.find(g => g.id === gatewayId)
const groups = await callOp('routeGroups', { gatewayId })

// ---------------------------------------------------------------------------
// 2. The browser half, loaded the way the loader loads it
// ---------------------------------------------------------------------------

const React = {
  createElement: (type, props, ...children) => ({
    type,
    props: { ...(props || {}), children: children.length === 0 ? undefined : children.length === 1 ? children[0] : children },
  }),
  Fragment: 'Fragment',
  useEffect: fn => { try { fn() } catch { /* no DOM */ } },
  useLayoutEffect: () => {},
  useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
  useReducer: (_r, initial) => [initial, () => {}],
  useCallback: fn => fn,
  useMemo: fn => fn(),
  useRef: value => ({ current: value }),
  useSyncExternalStore: (_s, get) => get(),
  Component: class Component { constructor(p) { this.props = p || {}; this.state = {} } },
}
const storage = new Map()
const localStorage = {
  getItem: key => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key),
}
const node = () => ({
  style: {}, dataset: {}, textContent: '', className: '',
  appendChild() {}, setAttribute() {}, remove() {},
})
globalThis.window = {
  __ModuleLoader__: { load: spec => { globalThis.__factory = spec.factory } },
  addEventListener: () => {}, removeEventListener: () => {}, open: () => null,
  location: { hash: '' }, localStorage,
  setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
}
globalThis.document = {
  addEventListener: () => {}, removeEventListener: () => {}, getElementById: () => null,
  querySelector: () => null, createElement: node,
  head: { appendChild() {}, contains: () => true },
  documentElement: { appendChild() {} }, body: { appendChild() {} },
}
globalThis.window.document = globalThis.document
globalThis.localStorage = localStorage
globalThis.MutationObserver = class { observe() {} disconnect() {} takeRecords() { return [] } }
const statusPayload = await callOp('status')
globalThis.fetch = async (url, init) => {
  let op = 'status'
  try { op = JSON.parse(init?.body || '{}').op || 'status' } catch { /* not our call */ }
  const value = op === 'quota' ? quota : op === 'status' ? statusPayload : { gateways: [] }
  return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, value }) } }
}
const source = await readFile(join(home, '..', '..', 'verify-noop'), 'utf8').catch(() => null)
const clientSource = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
// The store's clock: a real interval would make this wait for nothing, so it
// fires a few times immediately instead.
const fastInterval = callback => {
  let remaining = 3
  const step = () => {
    if (remaining-- <= 0) return
    try { callback() } finally { if (remaining > 0) setTimeout(step, 5) }
  }
  setTimeout(step, 5)
  return { cancelled: false }
}
new Function('window', 'document', 'fetch', 'MutationObserver', 'localStorage', 'console', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', clientSource)(
  globalThis.window, globalThis.document, globalThis.fetch, globalThis.MutationObserver, localStorage, console,
  fastInterval, () => {}, setTimeout, clearTimeout,
)
const mod = globalThis.__factory(name => (name === 'react' ? React : undefined))
const registrations = new Map()
mod.apply({
  slots: {
    inject: (_name, cb) => { cb(); return () => {} },
    register: (options, component) => { registrations.set(options.name + (options.id ? ':' + options.id : ''), { options, component }); return () => {} },
  },
  effect: fn => { const c = fn(); return typeof c === 'function' ? c : () => {} },
  locale: { register: () => () => {}, bind: () => key => key, getSnapshot: () => ({ id: 'zh' }) },
  logger: { info: () => {}, warn: () => {}, error: () => {} },
})
await new Promise(resolve => setTimeout(resolve, 300))

// Render the label once: that is where the card's functions are handed out.
// Render the label once: that is where the card's functions are handed out.
// The component is wrapped in an error boundary, so the tree has to be walked
// for the inner component to run at all.
const walk = node => {
  if (node === null || node === undefined || typeof node === 'boolean') return
  if (typeof node === 'string' || typeof node === 'number') return
  if (Array.isArray(node)) { node.forEach(walk); return }
  if (typeof node !== 'object') return
  const { type, props } = node
  if (typeof type === 'function') {
    if (type.prototype && typeof type.prototype.render === 'function') {
      const instance = new type(props)
      try { walk(instance.render()) } catch { /* a stub cannot host side effects */ }
      return
    }
    try { walk(type(props)) } catch (error) { console.log('渲染失败：', error && error.message) }
    return
  }
  walk(props && props.children)
}
for (const entry of registrations.values()) {
  if (entry.options.name === 'conversation.input.model.label') {
    walk(entry.component({ provider: { id: 'dsh-magpie-' + gatewayId }, model: { id: modelId, name: modelId }, placement: 'trigger' }))
  }
}
const seam = globalThis.window.__dshMagpieQuota
if (seam === undefined) {
  console.log('the browser half did not hand out its card functions')
  process.exit(1)
}

// ---------------------------------------------------------------------------
// 3. What the card says
// ---------------------------------------------------------------------------

const model = (gw.models || []).find(row => row.id === modelId)
const owner = model ? model.owner : ''
const group = seam.groupForModel(groups.groups || [], owner, modelId)
console.log('=== 网关', gatewayId, gateway.name, '===')
console.log('模型', modelId, '· owned_by =', owner)
console.log('路由组：', group === null ? '（没认领到）' : group.id + ' · ' + group.name + ' · ' + group.members.length + ' 个成员')
console.log('额度来源：', gw.allowanceSource, '| 供应商卡片：', gw.cards.length)

const scope = seam.tipWindows(gw, owner, { group: group, view: 'whole', modelId: modelId })
console.log('\n--- 卡片（整体汇总） ---')
for (const row of scope.rows) {
  console.log('  ' + row.name.padEnd(12) + (row.state === undefined ? '' : row.state))
}
if (scope.status !== undefined) {
  console.log('  上游：' + scope.status.total + ' 家 · 可用 ' + scope.status.usable + ' · 用尽 ' + scope.status.spent + ' · 无数据 ' + scope.status.unknown)
  for (const row of scope.status.rows) {
    console.log('    · ' + row.name.padEnd(18) + row.state + (row.balance === '' ? '' : '  余额 ' + row.balance) + (row.error === '' ? '' : '  ' + row.error))
  }
}

const providerScope = seam.tipWindows(gw, owner, { group: group, view: 'provider', modelId: modelId })
console.log('\n--- 卡片（按供应商） ---')
for (const row of providerScope.rows) {
  console.log('  ' + row.name.padEnd(18) + row.state)
}

// The store's clock and the plugin's timers keep the loop alive; nothing else
// has to run once the card has been computed.
process.exit(0)
