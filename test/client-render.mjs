/**
 * Execute the shipped browser half without a browser.
 *
 * The client half cannot be unit-tested by reading it: what matters is what it
 * puts on screen. This harness loads `lib/client.js` exactly as the loader does,
 * hands it a small React stub, captures the five components it registers, feeds
 * them the v2 contract's own shapes, and asserts on the resulting element tree.
 *
 * It exists because a plugin can pass every host-side test and still render a
 * blank panel — the failure this project already hit once (a `Math.random()` in
 * render took the whole tree down).
 *
 *   node test/client-render.mjs
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const CLIENT = join(here, '..', 'lib', 'client.js')

// ---------------------------------------------------------------------------
// A React stub: just enough to build a tree and walk it
// ---------------------------------------------------------------------------

const React = {
  createElement: (type, props, ...children) => ({
    type,
    props: { ...(props || {}), children: children.length === 0 ? undefined : children.length === 1 ? children[0] : children },
  }),
  Fragment: 'Fragment',
  // Effects run immediately in this stub: there is no commit phase, and the
  // side effect under test is the HTTP call a component makes on mount.
  useEffect: fn => { try { fn() } catch { /* no DOM to touch */ } },
  useLayoutEffect: () => {},
  useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
  useReducer: (_reducer, initial) => [initial, () => {}],
  useCallback: fn => fn,
  useMemo: fn => fn(),
  useRef: value => ({ current: value }),
  useSyncExternalStore: (subscribe, get) => get(),
  Component: class Component {
    constructor(props) {
      this.props = props || {}
      this.state = {}
    }

    setState(patch) {
      this.state = { ...this.state, ...(typeof patch === 'function' ? patch(this.state) : patch) }
    }
  },
}

// ---------------------------------------------------------------------------
// The loader + DOM the client half expects
// ---------------------------------------------------------------------------

const created = []

/** Synthetic payloads, shaped exactly like docs/CONTRACT.md. */
const MODELS = [
  {
    id: 'auto/alpha', wireId: 'auto/alpha', name: 'Alpha · routing group', baseName: 'Alpha',
    owner: 'lane-one', routingGroup: true, visible: true, order: 0,
    image: true, reasoning: true, efforts: ['low', 'high'], contextWindow: 131072, maxTokens: 8192, fromGateway: true,
  },
  {
    id: 'auto/beta', wireId: 'auto/beta', name: 'Beta · routing group', baseName: 'Beta',
    owner: 'lane-two', routingGroup: true, visible: false, order: 1,
    image: false, reasoning: false, efforts: [], contextWindow: 65536, maxTokens: 4096, fromGateway: true,
  },
  {
    id: 'corecode/charlie', wireId: 'corecode/charlie', name: 'Charlie · corecode', baseName: 'Charlie',
    owner: 'corecode', routingGroup: false, visible: true, order: 2,
    image: false, reasoning: false, efforts: [], contextWindow: 32768, maxTokens: 2048, fromGateway: true,
  },
]

const STATUS = {
  configured: true,
  refreshSeconds: 300,
  quotaSeconds: 120,
  gateways: [
    {
      id: 'gw-1', name: 'Starss', providerId: 'dsh-magpie-gw-1', displayName: 'Magpie-Starss',
      baseUrl: 'https://gw.example/v1', adminBaseUrl: '', adminKeyConfigured: false, enabled: true,
      keyConfigured: true, keyName: 'Starss', version: '0.1.3728', lastError: '', refreshing: false, loadedAt: 1,
      counts: { total: 3, routingGroups: 2, visible: 2 },
      channels: { routingGroups: 2, channels: [{ name: 'corecode', count: 1 }] },
      models: MODELS, hidden: ['auto/beta'], order: [],
    },
  ],
  skillSync: {
    enabled: true,
    gatewayId: 'gw-1',
    gatewayName: 'Starss',
    libraryCount: 6,
    eligibleCount: 4,
    skillCount: 2,
    enabledCount: 2,
    disabledCount: 0,
    skippedCount: 3,
    loadedAt: 1794386700000,
    checkedAt: 1794386700000,
    syncing: false,
    lastError: '',
    conflicts: [
      { name: 'shared-skill', localProvider: 'filesystem', localSource: 'user-dsh', choice: 'local-first' },
    ],
    activeAgentScopes: 1,
  },
}

const QUOTA = {
  gateways: [
    {
      id: 'gw-1', name: 'Starss', providerId: 'dsh-magpie-gw-1', displayName: 'Magpie-Starss',
      fetchedAt: 1794386708001, lastError: '', cardsHidden: false,
      usage: {
        today: { calls: 1011, cost: 0.0066807, credits: 0.46 },
        '7d': { calls: 4022, cost: 0.026, credits: 0.46 },
        '30d': { calls: 9000, cost: 0.06, credits: 0.46 },
      },
      topModels: [{ model: 'Alpha', calls: 812 }],
      speeds: [{ model: 'Alpha', tps: 62.1, ttftMs: 780 }],
      alerts: [{ level: 'warn', text: 'OpenCode Go 已用 86%' }],
      cards: [
        {
          provider: 'kiro', name: 'Kiro', kind: 'subscription', plan: 'Kiro Free', accountCount: 2,
          accounts: [
            {
              user: 'a@example.test (Google)', plan: 'Kiro Free',
              windows: [{
                name: '积分', used: 0, limit: 100, remaining: 100,
                usedPercent: 0, remainingPercent: 100, display: '100 / 100', unit: 'credits',
                resetsAt: '2999-12-01T00:00:00Z', resetsIn: '20 天后',
              }],
            },
            {
              user: 'b@example.test (Google)', plan: 'Kiro Free',
              windows: [{
                name: '积分', used: 92, limit: 100, remaining: 8,
                usedPercent: 92, remainingPercent: 8, display: '92 / 100', unit: 'credits',
                resetsAt: '2999-12-01T00:00:00Z', resetsIn: '20 天后', holdsWhy: 'low',
              }],
            },
          ],
        },
        {
          provider: 'corecode', name: 'CoreCode', kind: 'subscription', plan: '', accountCount: 1,
          accounts: [{
            user: 'c@example.test', plan: '',
            windows: [{ name: 'Credits', used: 3, limit: 100, remaining: 97, usedPercent: 3, remainingPercent: 97, display: '3 / 100' }],
          }],
        },
      ],
    },
  ],
}

const ADMIN = {
  id: 'gw-1', name: 'Starss', configured: true, period: 'today',
  summary: { period: 'today', calls: 20, errors: 2, retried: 1, canceled: 3, input: 483688, output: 41000, cache_read: 10447360, cache_write: 1200, reasoning: 5947 },
  traffic: { up: 49648139, down: 3106389, requests: 20 },
  heatmap: { from: '2026-10-01', to: '2026-11-11', days: [{ date: '2026-11-10', calls: 5, tokens: 1200, cost: 0 }, { date: '2026-11-11', calls: 9, tokens: 34000, cost: 0 }] },
  requests: { rows: [{ t: '2026-11-11T23:51:00+08:00', agentName: 'DeepSeek Harness', model: 'deepseek-v4.1-flash', providerName: 'CodeArts', in: 2161, out: 896, cache_read: 2100, ms: 13100, ttft_ms: 8000, status: 200, priced: false }], total: 20 },
  sessions: { found: [{ agent: 'DeepSeek Harness', name: 'magpie-a', on: true }] },
  history: { days: [{ day: '2026-11-10', requests: 5 }, { day: '2026-11-11', requests: 9 }] },
  errors: [],
}

const USAGE = {
  id: 'gw-1', name: 'Starss', configured: true, held: false, period: 'today',
  summary: { period: 'today', since: '2026-11-11T00:00:00+08:00', calls: 1131, errors: 3, retried: 5, canceled: 7, input: 9224113, output: 897504 },
  requests: { callerKeys: [], rows: [] },
}

const MCP = {
  gatewayId: 'gw-1',
  servers: [{ name: 'search', title: 'Search', url: 'https://gw.example/mcp/magpie/search', path: '/mcp/magpie/search' }],
  rows: [{ id: 'magpie-mcp-search', name: 'search', disabled: false }],
  lastError: '',
}

const SKILL_DETAIL = {
  ...STATUS.skillSync,
  skills: [
    { name: 'remote-only', enabled: true, description: 'Remote skill description', modelInvocable: true, userInvocable: true, fileCount: 2 },
    { name: 'shared-skill', enabled: true, description: 'Shared skill description', modelInvocable: false, userInvocable: true, fileCount: 1 },
  ],
  skipped: [{ name: 'broken-no-skill', reason: '缺少 SKILL.md' }],
  notModified: false,
}

/** Answer the plugin's own HTTP bridge with the payloads above. */
const seenOps = []
function makeFetch() {
  return async (url, init) => {
    const body = JSON.parse(init?.body || '{}')
    seenOps.push(body.op)
    const value = (() => {
      switch (body.op) {
        case 'status': return JSON.parse(JSON.stringify(STATUS))
        case 'gateways': return { gateways: STATUS.gateways }
        case 'quota': return JSON.parse(JSON.stringify(QUOTA))
        case 'adminData': return ADMIN
        case 'usage': return USAGE
        case 'mcpList': return MCP
        case 'skillList': return SKILL_DETAIL
        case 'skillSync': return SKILL_DETAIL
        case 'probe': return { models: 3, modelError: '', quota: { key: 'Starss', alerts: [], lastError: '' }, mcpServers: 1, mcpError: '', checkedAt: 1 }
        default: return JSON.parse(JSON.stringify(STATUS))
      }
    })()
    return {
      ok: true,
      status: 200,
      // The client half parses with `response.text()`, not `json()` — matching
      // that keeps the stub honest about how it reads a reply.
      async text() { return JSON.stringify({ ok: true, value }) },
      async json() { return { ok: true, value } },
    }
  }
}

// The store's clock alternates: tick() loads status while it has none, then
// quota on every later tick. A real 5s interval would make this test wait for
// nothing, so the interval fires a few times immediately instead — the clock's
// behaviour is what is being exercised, not its period.
const liveTimers = new Set()
function fastInterval(callback) {
  const id = { cancelled: false }
  liveTimers.add(id)
  let remaining = 3
  const step = () => {
    if (id.cancelled || remaining-- <= 0) return
    try { callback() } finally { if (!id.cancelled && remaining > 0) setTimeout(step, 5) }
  }
  setTimeout(step, 5)
  return id
}
function cancelInterval(id) {
  if (id && typeof id === 'object') id.cancelled = true
  else if (id !== undefined && id !== null) clearInterval(id)
}

const storage = new Map()
const localStorage = {
  getItem: key => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key),
}

globalThis.window = {
  __ModuleLoader__: { load: spec => { globalThis.__factory = spec.factory } },
  addEventListener: () => {},
  removeEventListener: () => {},
  open: () => null,
  location: { hash: '' },
  localStorage,
  document: undefined,
  setTimeout: () => 0,
  clearTimeout: () => {},
  setInterval: () => 0,
  clearInterval: () => {},
}

const documentStub = {
  addEventListener: () => {},
  removeEventListener: () => {},
  getElementById: () => null,
  querySelector: () => null,
  createElement: () => {
    const node = {
      style: {}, dataset: {}, textContent: '', className: '',
      appendChild() {}, setAttribute() {}, remove() {},
      set textContent2(v) {},
    }
    created.push(node)
    return node
  },
  head: {
    appendChild: node => { created.push(node) },
    contains: () => true,
  },
  documentElement: { appendChild: () => {} },
  body: { appendChild: () => {} },
}
globalThis.window.document = documentStub
globalThis.document = documentStub
globalThis.localStorage = localStorage
globalThis.MutationObserver = class { observe() {} disconnect() {} takeRecords() { return [] } }
globalThis.fetch = makeFetch()

const source = await readFile(CLIENT, 'utf8')
// The module installs itself onto window.__ModuleLoader__; run it with the stubs
// in scope rather than reaching for globals it may not have.
new Function('window', 'document', 'fetch', 'MutationObserver', 'localStorage', 'console', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', source)(
  globalThis.window, documentStub, globalThis.fetch, globalThis.MutationObserver, localStorage, console,
  fastInterval, cancelInterval, setTimeout, clearTimeout,
)

const factory = globalThis.__factory
if (typeof factory !== 'function') {
  console.log('FAIL  客户端没有向 __ModuleLoader__ 注册 factory')
  process.exit(1)
}
const mod = factory(name => (name === 'react' ? React : undefined))

// ---------------------------------------------------------------------------
// Registration capture
// ---------------------------------------------------------------------------

const registrations = new Map()
const localeListeners = new Set()
let localeActive = 'zh'
const localeService = {
  register: () => () => {},
  bind: () => key => key,
  getSnapshot: () => ({ active: localeActive, locales: [{ id: 'zh' }, { id: 'en' }], revision: 0 }),
  subscribe: listener => {
    localeListeners.add(listener)
    return () => { localeListeners.delete(listener) }
  },
}
const ctx = {
  slots: {
    inject: (_name, cb) => { cb(); return () => {} },
    register: (options, component) => {
      const key = options.name + (options.id ? ':' + options.id : '') + (options.key ? ':' + options.key : '')
      registrations.set(key, { options, component })
      return () => {}
    },
  },
  effect: fn => { const c = fn(); return typeof c === 'function' ? c : () => {} },
  locale: localeService,
  logger: { info: () => {}, warn: () => {}, error: () => {} },
}

mod.apply(ctx)

// Let the store's first loads land.
await new Promise(resolve => setTimeout(resolve, 300))
if (process.env.MAGPIE_DEBUG) console.log('[dbg] ops seen:', JSON.stringify(seenOps))

// ---------------------------------------------------------------------------
// A renderer + walker over the element tree
// ---------------------------------------------------------------------------

function render(node, depth = 0) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(child => render(child, depth)).join('')
  if (typeof node !== 'object') return ''
  if (depth > 60) return ''

  const { type, props } = node
  if (typeof type === 'function') {
    // A class component carries render on its prototype.
    if (type.prototype && typeof type.prototype.render === 'function') {
      const instance = new type(props)
      if (typeof instance.componentDidMount === 'function') {
        try { instance.componentDidMount() } catch { /* a stub cannot host side effects */ }
      }
      const rendered = typeof instance.render === 'function' ? instance.render() : null
      return render(rendered, depth + 1)
    }
    return render(type(props), depth + 1)
  }
  return render(props?.children, depth + 1)
}

/** Every element of a rendered tree, so props like `title` can be asserted. */
function walk(node, out = [], depth = 0) {
  if (node === null || node === undefined || depth > 60) return out
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out, depth)
    return out
  }
  if (typeof node === 'string' || typeof node === 'number') {
    out.push({ text: String(node) })
    return out
  }
  if (typeof node !== 'object') return out

  const { type, props } = node
  if (typeof type === 'function') {
    if (type.prototype && typeof type.prototype.render === 'function') {
      const instance = new type(props)
      walk(instance.render(), out, depth + 1)
      return out
    }
    walk(type(props), out, depth + 1)
    return out
  }
  out.push({ type, props })
  walk(props?.children, out, depth + 1)
  return out
}

function componentFor(slot) {
  // A list slot's key ends with `:id`; a keyed slot's with `:key`; a single
  // slot has no suffix at all. All three have to be found.
  for (const [key, entry] of registrations) {
    if (key === slot || key.startsWith(slot + ':')) return entry.component
  }
  return undefined
}

let failures = 0
const check = (name, fn) => {
  try {
    const detail = fn()
    console.log(`PASS  ${name}${detail ? ' -> ' + detail : ''}`)
  } catch (error) {
    failures += 1
    console.log(`FAIL  ${name}: ${error.message}`)
  }
}

/** Render a component and return everything assertable about it. */
function panel(component, props) {
  const tree = component(props)
  const text = render(tree)
  const elements = walk(tree)
  const titles = elements.map(e => e?.props?.title).filter(t => typeof t === 'string')
  return { tree, text, elements, titles }
}

// ---------------------------------------------------------------------------
// The assertions
// ---------------------------------------------------------------------------

check('五个界面位置都注册了', () => {
  const slots = [
    'settings.section:dsh-magpie',
    'conversation.input.model.label',
    'settings.models.provider-card:dsh-magpie',
    'main:dsh-magpie-console',
    'sidebar.panellist:dsh-magpie-console',
  ]
  const missing = slots.filter(slot => ![...registrations.keys()].some(key => key.startsWith(slot)))
  assert.equal(missing.length, 0, '缺少：' + missing.join(', '))
  return `${registrations.size} 个注册`
})

check('模型标签的 priority 是 -1（否则盖不住已占用的 single slot）', () => {
  const entry = [...registrations.values()].find(item => item.options.name === 'conversation.input.model.label')
  assert.ok(entry, '没有注册模型标签')
  assert.equal(entry.options.priority, -1)
  return 'priority -1'
})

const ModelLabel = componentFor('conversation.input.model.label')

check('悬停额度：本插件的模型带卡片文案，且含今日用量与 key 名', () => {
  const view = panel(ModelLabel, {
    provider: { id: 'dsh-magpie-gw-1', name: 'Magpie-Starss' },
    model: { id: 'auto/alpha', name: 'Alpha · routing group' },
    placement: 'trigger',
    selected: true,
  })
  // The text lives on aria-label, and the card itself is mounted on document.body when the
  // label is hovered or focused: drawn inside the label it sat under the composer's own
  // `overflow: hidden` and measured 0×0, so nothing appeared. It is deliberately not on
  // `title`: the browser's native bubble would then appear beside the card (an unstyled box).
  const label = view.elements.find(e => e?.props?.className === 'dsh-magpie-label')
  assert.ok(label, '没有 label 元素')
  const title = String(label.props['aria-label'] || '')
  assert.ok(title !== '', '没有卡片文案，悬停不会显示任何额度')
  assert.match(title, /今日/, '文案里没有「今日」')
  assert.match(title, /Starss/, '文案里没有 key 名')
  assert.match(title, /1011|1,011/, '文案里没有今日调用数')
  assert.ok(label.props.title === undefined, '仍带 title，会出现原生提示气泡')
  assert.equal(typeof label.props.onMouseEnter, 'function', '没有悬停处理器，卡片不会出现')
  assert.equal(typeof label.props.onFocus, 'function', '没有聚焦处理器，键盘用户看不到卡片')
  return title.split('\n')[0]
})

check('悬停额度：别的 provider 的模型不会被annotate成本插件额度', () => {
  const view = panel(ModelLabel, {
    provider: { id: 'some-other', name: 'Other' },
    model: { id: 'gpt-x', name: 'GPT X' },
    placement: 'trigger',
    selected: false,
  })
  const title = view.titles.join(' ')
  assert.ok(!/今日/.test(title), '对别的 provider 也显示了额度：' + title)
  return title === '' ? '（无 title，符合预期）' : title.slice(0, 40)
})

const Panel = componentFor('main:dsh-magpie-console')

check('网关管理面板把用量交给移植的官方页面', () => {
  const view = panel(Panel, {})
  assert.ok(view.text.length > 0, '面板渲染为空')
  assert.match(view.text, /网关管理/)
  assert.match(view.text, /Starss/, '没有网关名')
  // The usage surfaces are the console's own page now; React only provides the host
  // element it mounts into, so the old hand-drawn supplier cards must be gone.
  assert.ok(
    view.elements.some(e => e?.props?.className && String(e.props.className).includes('dsh-magpie-usage')),
    '没有给官方页面留宿主容器',
  )
  assert.ok(!/Kiro/.test(view.text), '面板自己又画了供应商卡')
  return view.text.replace(/\s+/g, ' ').slice(0, 60)
})

check('网关管理面板不再包含 MCP 区块', () => {
  const view = panel(Panel, {})
  assert.ok(!/MCP/.test(view.text), '面板里仍在渲染 MCP')
  return '无 MCP'
})

const Settings = componentFor('settings.section:dsh-magpie')

check('设置页渲染网关列表并给出最终注册名', () => {
  const view = panel(Settings, {})
  assert.ok(view.text.length > 0, '设置页渲染为空')
  assert.match(view.text, /Magpie-Starss/, '没有显示最终注册名')
  assert.match(view.text, /网关/, '没有网关相关文案')
  return view.text.replace(/\s+/g, ' ').slice(0, 80)
})

check('设置页提供原生搜索桥接模式切换', () => {
  const view = panel(Settings, {})
  assert.match(view.text, /原生搜索桥接/, '设置页没有搜索桥接标签')
  assert.match(view.text, /替换原生搜索/, '设置页没有替换模式选项')
  assert.match(view.text, /仅注册 provider/, '设置页没有注册模式选项')
  return 'replace / register 可选'
})

check('设置页提供 Skill 虚拟同步开关与逐同名冲突选择', () => {
  // Fold sections start collapsed; open only the conflict fold for this check.
  storage.set('dsh-magpie-skill-conflicts-open', '1')
  try {
    const view = panel(Settings, {})
    assert.match(view.text, /Magpie Skill 虚拟同步/, '缺少 Skill 虚拟同步卡片')
    assert.match(view.text, /纯虚拟/, '缺少纯虚拟说明')
    assert.match(view.text, /已启用虚拟 Skill 同步/, '缺少启用状态')
    assert.match(view.text, /Library 条目 6/, '缺少 Library 统计')
    assert.match(view.text, /已启用 2 \/ 已停用 0/, '缺少 Skill 启用/停用计数')
    assert.match(view.text, /同名冲突（1）/, '缺少同名冲突计数')
    assert.match(view.text, /shared-skill/, '缺少同名冲突项')
    assert.match(view.text, /本地来源：user-dsh/, '缺少本地来源')
    assert.match(view.text, /本地优先/, '缺少本地优先文案')
    assert.match(view.text, /远程优先（网关覆盖本地）/, '缺少远程优先文案')
    const select = view.elements.find(e => e?.type === 'select' && String(e?.props?.['aria-label'] || '').includes('shared-skill'))
    assert.ok(select, '缺少逐项冲突下拉框')
    assert.equal(select.props.value, 'local-first')
    const optionValues = view.elements.filter(e => e?.type === 'option').map(e => e?.props?.value)
    assert.ok(optionValues.includes('local-first'), '缺少本地优先选项')
    assert.ok(optionValues.includes('gateway-first'), '缺少远程优先选项')
  } finally {
    storage.delete('dsh-magpie-skill-conflicts-open')
  }
  return '逐项 local-first / gateway-first'
})

check('设置页不渲染额度卡片', () => {
  // The settings page is where a gateway is configured; the allowance cards and
  // bars belong to the 网关管理 panel. The word 额度 itself is fine — there is a
  // setting that chooses how a routing group's allowance is shown — so this pins
  // the markup, not the vocabulary.
  const view = panel(Settings, {})
  assert.ok(!/刷新额度/.test(view.text), '设置页仍有刷新额度按钮')
  const hasCards = view.elements.some(entry => {
    const cls = entry && entry.props ? String(entry.props.className || '') : ''
    return /quota-(bar|track|window)|subscription-card/.test(cls)
  })
  assert.ok(!hasCards, '设置页仍在渲染额度卡片')
  return '无额度卡片'
})

check('已配置的网关卡默认折叠，表单不可见', () => {
  const view = panel(Settings, {})
  assert.ok(view.elements.some(e => e?.props?.className && String(e.props.className).includes('dsh-magpie-folded')), '没有折叠的容器')
  assert.ok(/展开/.test(view.text), '没有展开按钮')
  return '折叠 + 展开按钮'
})

check('面板不再自己拉 adminData（数据由官方页面自己取）', () => {
  // The ported page calls api() through the host bridge, so the panel itself must not
  // request adminData any more. The page's own data path is covered by the isolated
  // instance check (tools/cdp-panel2.mjs) and by test/host.test.mjs for the bridge.
  seenOps.length = 0
  panel(Panel, {})
  assert.ok(!seenOps.includes('adminData'), '面板仍在自己拉 adminData')
  return '无 adminData'
})

check('面板不再自绘模型用量表', () => {
  const view = panel(Panel, {})
  assert.ok(!view.text.includes('模型用量'), '面板仍自绘模型用量表')
  return '无自绘表'
})

check('面板是主从两栏：左网关栏 + 右详情', () => {
  const view = panel(Panel, {})
  assert.ok(view.elements.some(e => e?.props?.className === 'dsh-magpie-rail'), '没有左侧网关栏')
  assert.ok(view.elements.some(e => e?.props?.className === 'dsh-magpie-detail'), '没有右侧详情容器')
  return 'rail + detail'
})

check('页签由官方页面提供，React 层不再自绘 tab 条', () => {
  const view = panel(Panel, {})
  const strip = view.elements.find(e => e?.props?.role === 'tablist')
  assert.ok(!strip, 'React 层仍在画 tab 条，会与页面自己的页签重复')
  return '无自绘 tab'
})

check('MCP 两个列表默认折叠', () => {
  const view = panel(Settings, {})
  // Collapsed means the list body is not in the tree: the server titles must not
  // appear until a person opens the section.
  const foldedByDefault =
    !/Magpie Web Search/.test(view.text) &&
    !/magpie-mcp-search/.test(view.text)
  assert.ok(foldedByDefault, '默认就是展开的')
  return '默认折叠'
})

const ProviderCard = componentFor('settings.models.provider-card:dsh-magpie')

check('模型页卡片能认领自己的网关行', () => {
  const view = panel(ProviderCard, {
    provider: { id: 'dsh-magpie-gw-1', name: 'Magpie-Starss', settingsNs: 'dsh-magpie' },
    configured: true,
    keyConfigured: true,
  })
  assert.ok(view.text.length > 0, '模型页卡片渲染为空')
  return view.text.replace(/\s+/g, ' ').slice(0, 70)
})

const Icon = componentFor('sidebar.panellist:dsh-magpie-console')

check('侧栏图标接收 size/active 并渲染出 SVG', () => {
  const view = panel(Icon, { size: 18, active: true })
  assert.ok(view.elements.some(e => e?.type === 'svg'), '没有渲染 svg')
  return 'svg 已渲染'
})

// ---------------------------------------------------------------------------
// The card's own numbers, on the gateway's own wording
// ---------------------------------------------------------------------------

/**
 * The card's inputs in the shape the host sends them: the host has already
 * turned the gateway's windows into shares, and a wallet stays a wallet.
 *
 * These are the live gateway's own figures: WorkBuddy AI's token window
 * (1,158,330 of 100,000,000 tokens), its spent credits, L·smallbearrr's
 * $5001.80 balance, and a QwenWork wallet reported as a window.
 */
const CARD_QUOTA = {
  cards: [
    {
      provider: 'workbuddy-ai', name: 'WorkBuddy AI', kind: 'subscription', plan: 'Free plan', accountCount: 1,
      accounts: [{
        user: 'jixieshibe6@gmail.com', plan: 'Free plan',
        windows: [
          { name: 'Credits', kind: 'capped', used: 100, amount: 100, limit: 100, unit: 'credits', hasShare: true, usedPercent: 100, remainingPercent: 0, display: '100 / 100', count: '100 / 100' },
          { name: 'deepseek-v4.1-flash tokens (est.)', kind: 'capped', used: 1.15833, amount: 1158330, limit: 100000000, hasShare: true, usedPercent: 1.15833, remainingPercent: 98.84167, display: '1.2M / ~100M', count: '1,158,330 / 100,000,000' },
        ],
      }],
    },
    {
      provider: 'l-smallbearrr', name: 'L·smallbearrr', kind: 'subscription', plan: '', accountCount: 1,
      accounts: [{ user: '', plan: '', balance: '$5001.80', windows: [] }],
    },
    {
      provider: 'qwenwork', name: 'QwenWork', kind: 'subscription', plan: 'Free plan', accountCount: 1,
      accounts: [{
        user: 'dingtalk_08b52605', plan: 'Free plan',
        windows: [{ name: 'Credits', kind: 'balance', used: 0, balance: 99.8822, unit: 'credits', hasShare: false, display: '' }],
      }],
    },
    {
      provider: 'grok', name: 'Grok', kind: 'subscription', plan: '', accountCount: 1,
      accounts: [{
        user: 'a@x', plan: '',
        windows: [{ name: '7 days', kind: 'capped', used: 100, amount: 100, limit: 100, hasShare: true, usedPercent: 100, remainingPercent: 0, display: '100 / 100' }],
      }],
    },
  ],
}

/** The live routing group of auto/deepseek-v4.1-flash, as the host reports it. */
const CARD_GROUP = {
  id: 'auto-deepseek-v4-1-flash',
  name: 'DeepSeek V4.1 Flash',
  members: [
    { provider: 'l-smallbearrr', model: 'deepseek-4.1-flash-1017', name: 'L·smallbearrr', accounts: 1, ready: true },
    { provider: 'workbuddy-ai', model: 'deepseek-v4.1-flash-sg', name: 'WorkBuddy AI', accounts: 3, ready: true },
    { provider: 'cursor', model: 'deepseek-v4.1-flash', name: 'Cursor', accounts: 1, ready: true },
  ],
}

const seam = globalThis.window.__dshMagpieQuota

check('卡片计算暴露了测试接缝', () => {
  assert.ok(seam, '没有 window.__dshMagpieQuota')
  return 'seam'
})

check('路由组按模型 id 的 slug 认领，不受 owned_by 影响', () => {
  // The catalogue names the upstream that answered last; that upstream's own
  // model id is not the model's, so matching on it found nothing.
  const group = seam.groupForModel([CARD_GROUP], 'l-smallbearrr', 'auto/deepseek-v4.1-flash')
  assert.ok(group, '没有认领到路由组')
  assert.equal(group.id, 'auto-deepseek-v4-1-flash')
  return group.id
})

check('路由组模型只算组内上游，组外的额度不混进来', () => {
  const scope = seam.tipWindows(CARD_QUOTA, '', { group: CARD_GROUP, view: 'whole' })
  const names = scope.rows.map(row => row.name)
  assert.ok(!names.includes('限流窗口'), '组外上游（grok）的窗口混进了卡片：' + names.join(','))
  // The gateway calls this window an estimate, and the row says so: it is
  // the tokens an account has spent today against a soft daily cap, not money
  // left to spend.
  assert.ok(names.includes('额度(token·估算)'), '没有 token 维度：' + names.join(','))
  const token = scope.rows.find(row => row.name === '额度(token·估算)')
  assert.match(token.state, /98\.8/, 'token 维度不是 98.8%：' + token.state)
  return names.join(' / ')
})

check('有余额的部分显示成余额行，不被算成用尽', () => {
  const scope = seam.tipWindows(CARD_QUOTA, '', { group: CARD_GROUP, view: 'whole' })
  const names = scope.rows.map(row => row.name)
  assert.ok(names.includes('余额'), '没有余额行：' + names.join(','))
  const money = scope.rows.find(row => row.name === '余额')
  assert.match(money.state, /5001\.80/, '余额行没有金额：' + money.state)
  assert.equal(money.left, null, '余额行不该有百分比条')
  assert.ok(!/L·smallbearrr/.test(money.state), '汇总视图余额行不该出现供应商名称：' + money.state)
  assert.ok(!/L·smallbearrr/.test(money.title), '汇总视图余额行 title 不该出现供应商名称：' + money.title)
  // The wallet reported as a window (QwenWork, 99.88 credits) is money too,
  // and it must not be counted as a spent credits window.
  const credits = scope.rows.find(row => row.name === '积分')
  assert.ok(!/2 项用尽/.test(credits.state), '钱包被算成了用尽：' + credits.state)
  return money.state
})

check('路由组卡片说明还有几家上游能接单', () => {
  const scope = seam.tipWindows(CARD_QUOTA, '', { group: CARD_GROUP, view: 'whole' })
  assert.ok(scope.status, '没有路由组状态')
  assert.equal(scope.status.total, 3)
  // L·smallbearrr still has money; WorkBuddy AI's credits are spent (one spent
  // window gates the account, exactly as the console gates it); Cursor says
  // nothing at all.
  assert.equal(scope.status.usable, 1, `可用 ${scope.status.usable}`)
  assert.equal(scope.status.spent, 1, `用尽 ${scope.status.spent}`)
  assert.equal(scope.status.unknown, 1, `无数据 ${scope.status.unknown}`)
  return `${scope.status.usable}/${scope.status.total} 可用`
})

check('同一家上游有多个成员型号时，组状态按上游去重', () => {
  const group = {
    ...CARD_GROUP,
    members: [
      ...CARD_GROUP.members,
      { provider: 'l-smallbearrr', model: 'deepseek-4.1-flash-alt', name: 'L·smallbearrr', accounts: 1, ready: true },
    ],
  }
  const scope = seam.tipWindows(CARD_QUOTA, '', { group, view: 'whole' })
  assert.equal(scope.status.total, 3, '上游数：' + scope.status.total)
  assert.equal(scope.status.usable, 1, '可用：' + scope.status.usable)
  assert.equal(scope.status.spent, 1, '用尽：' + scope.status.spent)
  assert.equal(scope.status.unknown, 1, '无数据：' + scope.status.unknown)
  return scope.status.rows.map(row => row.provider).join(' / ')
})

check('没有路由组时退回整网关汇总（与路由组口径不同）', () => {
  const scope = seam.tipWindows(CARD_QUOTA, '', { group: null, view: 'whole' })
  const names = scope.rows.map(row => row.name)
  assert.ok(names.includes('限流窗口'), '整网关口径里没有 grok 的窗口：' + names.join(','))
  return names.join(' / ')
})

/**
 * The live routing group auto-deepseek-v4-1-flash-1017, whose first member
 * happens to carry the same provider/model pair as the direct model
 * l-smallbearrr/deepseek-v4.1-flash-1017. Matching the group on membership
 * alone claimed the direct model as a three-upstream routing group.
 */
const DIRECT_GROUP = {
  id: 'auto-deepseek-v4-1-flash-1017',
  name: 'DeepSeek V4.1 Flash 1017',
  members: [
    { provider: 'l-smallbearrr', model: 'deepseek-v4.1-flash-1017', name: 'L·smallbearrr', accounts: 1, ready: true },
    { provider: 'l-metainsight', model: 'deepseek-v4.1-flash-1017', name: 'L·metainsight', accounts: 1, ready: true },
    { provider: 'codearts', model: 'deepseek-v4.1-flash-1017', name: 'CodeArts', accounts: 1, ready: true },
  ],
}

check('直连单供应商模型不被同名路由组认领', () => {
  // The host's authoritative flag: routingGroup === false is a direct model,
  // even when a group lists the same provider/model pair as a member.
  const flagged = seam.groupForModel([DIRECT_GROUP], 'l-smallbearrr', 'l-smallbearrr/deepseek-v4.1-flash-1017', false)
  assert.equal(flagged, null, 'routingGroup:false 的直连模型被认成了路由组：' + String(flagged && flagged.id))
  // Without the flag (older host), the id prefix equals the owner: still direct.
  const prefix = seam.groupForModel([DIRECT_GROUP], 'l-smallbearrr', 'l-smallbearrr/deepseek-v4.1-flash-1017')
  assert.equal(prefix, null, '直连前缀模型被认成了路由组：' + String(prefix && prefix.id))
  // The group model itself is still claimed, by slug and by the host flag.
  const group = seam.groupForModel([DIRECT_GROUP], 'l-smallbearrr', 'auto/deepseek-v4.1-flash-1017', true)
  assert.ok(group, '路由组模型没有认领到组')
  assert.equal(group.id, 'auto-deepseek-v4-1-flash-1017')
  return '直连 null / 路由组 ' + group.id
})

check('直连单上游额度卡片只显示余额，不出现三上游和积分', () => {
  const scope = seam.tipWindows(CARD_QUOTA, 'l-smallbearrr', {
    group: null,
    view: 'whole',
    modelId: 'l-smallbearrr/deepseek-v4.1-flash-1017',
  })
  assert.equal(scope.scoped, true, '直连模型没有限定到自己的上游')
  assert.equal(scope.label, 'L·smallbearrr', '卡片范围名称不是该上游：' + scope.label)
  assert.equal(scope.status, undefined, '直连模型不该带路由组上游状态：' + JSON.stringify(scope.status))
  const names = scope.rows.map(row => row.name)
  assert.deepEqual(names, ['余额'], '直连卡片行应为仅余额：' + names.join(','))
  const money = scope.rows[0]
  assert.match(money.state, /5001\.80/, '余额行没有金额：' + money.state)
  assert.equal(money.left, null, '余额行不该有百分比条')
  assert.ok(!names.includes('积分'), '直连卡片出现了积分维度：' + names.join(','))
  assert.ok(!/暂无额度数据|No allowance data/.test(money.state), '余额行被渲染成暂无额度数据：' + money.state)
  return scope.label + ' / ' + money.name + ' ' + money.state
})

check('进度条宽度与“剩余 X%”一致（percent 是剩余不是已用）', () => {
  const whole = seam.tipWindows(CARD_QUOTA, '', { group: CARD_GROUP, view: 'whole' })
  const provider = seam.tipWindows(CARD_QUOTA, '', { group: CARD_GROUP, view: 'provider' })
  const rows = [...whole.rows, ...provider.rows].filter(row => row.left !== null)
  assert.ok(rows.length >= 2, '没有带进度条的行')
  for (const row of rows) {
    assert.equal(row.percent, row.left, row.name + ' 的 percent 不是剩余：' + row.percent + ' vs ' + row.left)
    const shown = Math.round(row.left * 10) / 10
    const text = Number.isInteger(shown) ? shown : shown.toFixed(1)
    assert.ok(
      row.state.includes('剩余 ' + text + '%') || row.state.includes(text + '% left'),
      row.name + ' 状态与 left 不一致：' + row.state + ' / ' + row.left,
    )
  }
  return rows.map(row => row.name + ' ' + row.percent.toFixed(1) + '%').join(' / ')
})

check('路由组只统计启用的上游，停用上游的额度不混入', () => {
  const group = {
    ...CARD_GROUP,
    members: [
      ...CARD_GROUP.members,
      { provider: 'deepseek', model: 'deepseek-flash', name: 'DeepSeek', accounts: 0, ready: false, providerOff: true },
      { provider: 'off-noflag', model: 'deepseek-v4.1-flash', name: 'Off old', accounts: 0, ready: false },
      { provider: 'enabled-flag', model: 'deepseek-v4.1-flash', name: 'Enabled', accounts: 1, ready: true, providerOff: false },
    ],
  }
  const quota = {
    cards: [
      ...CARD_QUOTA.cards,
      { provider: 'deepseek', name: 'DeepSeek', accounts: [{ user: '', plan: '', windows: [{ name: '5 hours', kind: 'capped', hasShare: true, usedPercent: 100, remainingPercent: 0, limit: 100, display: '100 / 100' }] }] },
      { provider: 'off-noflag', name: 'Off old', accounts: [{ user: '', plan: '', windows: [{ name: '7 days', kind: 'capped', hasShare: true, usedPercent: 100, remainingPercent: 0, limit: 100, display: '100 / 100' }] }] },
    ],
  }
  const whole = seam.tipWindows(quota, '', { group, view: 'whole' })
  assert.equal(whole.status.total, 4, '启用的上游数应为 4（原 3 + enabled-flag）：' + whole.status.total)
  assert.ok(!whole.status.rows.some(row => row.provider === 'deepseek' || row.provider === 'off-noflag'), '停用上游出现在状态行：' + whole.status.rows.map(row => row.provider).join(','))
  assert.ok(whole.status.rows.some(row => row.provider === 'enabled-flag'), '启用的上游没有计入')
  const names = whole.rows.map(row => row.name)
  assert.ok(!names.includes('限流窗口'), '停用上游的限流窗口混进了汇总：' + names.join(','))
  const provider = seam.tipWindows(quota, '', { group, view: 'provider' })
  const providers = provider.rows.map(row => row.name)
  assert.ok(!providers.includes('DeepSeek') && !providers.includes('Off old'), '停用上游出现在按供应商视图：' + providers.join(','))
  return '上游 ' + whole.status.total + ' / ' + providers.join(',')
})

check('嵌入控制台的 consoleApi 调用携带所选网关的 gatewayId', () => {
  assert.match(source, /call\('consoleApi', \{\s*gatewayId: gatewayId,/, 'consoleApi 没有传 gatewayId')
  return 'gatewayId 已传递'
})

check('网关管理面板提供手动刷新按钮', () => {
  const view = panel(Panel, {})
  assert.match(view.text, /刷新/, '面板头部没有刷新按钮')
  return '有刷新按钮'
})

function findElementByType(tree, name, depth = 0) {
  if (tree === null || tree === undefined || typeof tree !== 'object' || depth > 80) return null
  if (Array.isArray(tree)) {
    for (const child of tree) {
      const hit = findElementByType(child, name, depth + 1)
      if (hit !== null) return hit
    }
    return null
  }
  const { type, props } = tree
  if (typeof type === 'function') {
    if (type.name === name) return tree
    if (type.prototype && typeof type.prototype.render === 'function') {
      const instance = new type(props)
      return findElementByType(instance.render(), name, depth + 1)
    }
    return findElementByType(type(props), name, depth + 1)
  }
  const children = props ? props.children : undefined
  return children === undefined ? null : findElementByType(children, name, depth + 1)
}

check('客户端注入 DSH locale 服务', () => {
  assert.ok(Array.isArray(mod.inject) && mod.inject.includes('locale'), 'exports.inject 缺少 locale')
  return mod.inject.join(',')
})

check('嵌入控制台语言跟随 DSH locale，切换时更新', () => {
  const setLocale = active => {
    localeActive = active
    for (const listener of [...localeListeners]) listener()
  }
  setLocale('zh')
  const zhNode = findElementByType(Panel({}), 'MagpieUsagePage')
  assert.ok(zhNode, '没找到 MagpieUsagePage')
  assert.equal(zhNode.props.language, 'zh')
  setLocale('en')
  const enNode = findElementByType(Panel({}), 'MagpieUsagePage')
  assert.equal(enNode.props.language, 'en')
  setLocale('ja')
  assert.equal(findElementByType(Panel({}), 'MagpieUsagePage').props.language, 'ja')
  setLocale('de')
  assert.equal(findElementByType(Panel({}), 'MagpieUsagePage').props.language, 'de')
  setLocale('fr')
  assert.equal(findElementByType(Panel({}), 'MagpieUsagePage').props.language, 'en', '无对应语言表时应回退英文')
  setLocale('zh-TW')
  assert.equal(findElementByType(Panel({}), 'MagpieUsagePage').props.language, 'zh', '中文变体统一用完整中文词表')
  setLocale('zh')
  return 'zh -> en -> ja -> de -> en -> zh'
})

check('runner 不再写死中文，且只把中文扩展词条并入 zh', () => {
  assert.ok(!source.includes('locale = "zh"'), '仍写死 locale = "zh"')
  assert.match(source, /var __mpLang =/, '缺少语言选择变量')
  assert.match(source, /if \(__lang === "zh"\) window\.__magpieStrings\.zh/, '中文扩展词条未限定在 zh')
  assert.ok(!source.includes('window.__magpieStrings[__lang] = Object.assign'), '仍把中文扩展词条并入当前语言')
  return 'runner 语言动态化'
})

const switchLocale = active => {
  localeActive = active
  for (const listener of [...localeListeners]) listener()
}

check('插件自身界面跟随 DSH locale：设置页、网关面板与插槽标签切到英文', () => {
  switchLocale('en')
  const settings = panel(Settings, {})
  assert.match(settings.text, /Magpie Gateway/, '设置页标题未切到英文')
  assert.match(settings.text, /Gateways/, '网关列表卡片未切到英文')
  assert.match(settings.text, /Add gateway/, '新增按钮未切到英文')
  assert.match(settings.text, /Magpie skill virtual sync/, 'Skill 卡片未切到英文')
  assert.match(settings.text, /Virtual skill sync enabled/, 'Skill 状态未切到英文')
  assert.match(settings.text, /Same-name conflicts \(1\)/, '同名冲突标题未切到英文')
  assert.match(settings.text, /enabled 2 \/ disabled 0/, 'Skill 启用/停用计数未切到英文')
  assert.ok(!/虚拟同步|已启用虚拟|同名冲突|本地优先|远程优先|本地来源/.test(settings.text), 'Skill 卡片仍有中文界面文案：' + settings.text.replace(/\s+/g, ' ').slice(0, 200))
  assert.ok(!/网关列表|还没有配置任何网关|新增网关|注册为/.test(settings.text), '设置页仍有中文界面文案：' + settings.text.replace(/\s+/g, ' ').slice(0, 160))
  const consoleView = panel(Panel, {})
  assert.match(consoleView.text, /Gateway Manager/, '网关管理面板标题未切到英文')
  assert.match(consoleView.text, /Refresh/, '刷新按钮未切到英文')
  assert.ok(!/网关管理|还没有配置任何网关|正在读取网关状态/.test(consoleView.text), '面板仍有中文界面文案：' + consoleView.text.replace(/\s+/g, ' ').slice(0, 160))
  const sidebar = [...registrations.values()].find(entry => entry.options.name === 'sidebar.panellist')
  const section = [...registrations.values()].find(entry => entry.options.name === 'settings.section')
  assert.equal(sidebar.options.label(), 'Gateway Manager')
  assert.equal(section.options.label(), 'Magpie Gateway')
  switchLocale('zh')
  const back = panel(Settings, {})
  assert.match(back.text, /网关列表/, '切回中文后没有恢复中文')
  assert.equal(sidebar.options.label(), '网关管理')
  assert.equal(section.options.label(), 'Magpie 网关')
  return 'zh -> en -> zh'
})

check('插件自身界面：悬停额度卡片与模型页卡片切到英文', () => {
  switchLocale('en')
  const view = panel(ModelLabel, {
    provider: { id: 'dsh-magpie-gw-1', name: 'Magpie-Starss' },
    model: { id: 'auto/alpha', name: 'Alpha · routing group' },
    placement: 'trigger',
    selected: true,
  })
  const label = view.elements.find(entry => entry?.props?.className === 'dsh-magpie-label')
  assert.ok(label, '没有 label 元素')
  const title = String(label.props['aria-label'] || '')
  assert.match(title, /Today/, '悬停文案没有英文 Today：' + title)
  assert.match(title, /Quota:/, '悬停文案没有英文 Quota：' + title)
  assert.ok(!/今日|额度：|剩余|重置于/.test(title), '悬停文案仍有中文界面文案：' + title)
  const providerView = panel(ProviderCard, {
    provider: { id: 'dsh-magpie-gw-1', name: 'Magpie-Starss', settingsNs: 'dsh-magpie' },
    configured: true,
    keyConfigured: true,
  })
  assert.match(providerView.text, /Open Magpie Gateway settings/, '模型页卡片按钮未切英文')
  assert.ok(!/已连接|网关模型已注册|供应商/.test(providerView.text), '模型页卡片仍有中文界面文案：' + providerView.text.replace(/\s+/g, ' ').slice(0, 120))
  switchLocale('zh')
  const back = panel(ModelLabel, {
    provider: { id: 'dsh-magpie-gw-1', name: 'Magpie-Starss' },
    model: { id: 'auto/alpha', name: 'Alpha · routing group' },
    placement: 'trigger',
  })
  const backLabel = back.elements.find(entry => entry?.props?.className === 'dsh-magpie-label')
  assert.match(String(backLabel.props['aria-label'] || ''), /今日/, '切回中文后悬停文案未恢复中文')
  return title.split('\n')[0]
})

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} failed`)
process.exit(failures === 0 ? 0 : 1)