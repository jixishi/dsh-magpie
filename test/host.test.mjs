/**
 * Host-half regression suite for the multi-gateway contract.
 *
 * Everything here drives the plugin the way the harness and the browser half do:
 * through `apply`, the captured `webServer` route, and the registered adapter.
 * Nothing reaches into module internals, so a refactor that keeps the contract
 * keeps these tests green — and a change that breaks the contract cannot pass by
 * agreeing with itself.
 *
 *   node test/host.test.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, writeFile, cp, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { createPiAiSettings, createCredentialStore } from './fake-llm-pi-ai.mjs'

// ---------------------------------------------------------------------------
// A gateway, faked closely enough to be worth arguing with
// ---------------------------------------------------------------------------

const MODELS = [
  {
    id: 'auto/alpha', display_name: 'Alpha', magpie_label: 'Alpha', owned_by: 'lane-one',
    context_window: 131072, max_output_tokens: 8192, reasoning: true,
    supported_reasoning_levels: ['low', 'high'], tool_call: true,
    modalities: { input: ['text', 'image'] },
  },
  {
    // The gateway itself marks this one as routing-grouped.
    id: 'auto/beta', display_name: 'Beta', magpie_label: 'Beta · routing group', owned_by: 'lane-two',
    context_window: 65536, max_output_tokens: 4096, modalities: { input: ['text'] },
  },
  {
    // Served directly by a channel whose name equals the id prefix.
    id: 'direct/charlie', display_name: 'Charlie', magpie_label: 'Charlie', owned_by: 'direct',
    context_window: 32768, max_output_tokens: 2048, modalities: { input: ['text'] },
  },
  {
    id: 'direct/delta', display_name: 'Delta', magpie_label: 'Delta', owned_by: 'direct',
    context_window: 32768, max_output_tokens: 2048, modalities: { input: ['text'] },
  },
]

const QUOTA_CARDS = [
  // One provider, two accounts, windows split across entries — exactly the shape
  // that produced a screen of rows all titled 窗口 before grouping.
  {
    provider: 'kiro', name: 'Kiro', kind: 'subscription', plan: 'Kiro Free', user: 'a@x (Google)',
    windows: [{ name: 'Credits', used: 0, limit: 100, remaining: 100, display: '100 / 100', unit: 'credits', resetsAt: '2999-12-01T00:00:00Z' }],
  },
  {
    provider: 'kiro', name: 'Kiro', kind: 'subscription', plan: 'Kiro Free', user: 'b@x (Google)',
    windows: [{ name: 'Credits', used: 0, limit: 50, remaining: 100, display: '50 / 50', unit: 'credits', resetsAt: '2999-12-01T00:00:00Z' }],
  },
  {
    provider: 'zcode', name: 'ZCode', kind: 'subscription', plan: 'Start', user: 'c@x',
    windows: [{ name: 'GLM-5.3', used: 3, limit: 100, remaining: 97, display: '3 / 100', unit: 'credits' }],
  },
]

/**
 * The console's own allowance list, in the gateway's own wording.
 *
 * Two things the key's list cannot say: a provider with a wallet and no
 * window at all (L·smallbearrr's $5001.80), and a window whose `used` is the
 * share already used (1.15833% of a 100,000,000-token window).
 */
const CONSOLE_CARDS = [
  {
    provider: 'l-smallbearrr', name: 'L·smallbearrr', icon: '', windows: [],
    balance: '$5001.80', readAt: '2026-12-11T15:49:27.059163957+08:00',
  },
  {
    provider: 'workbuddy-ai', name: 'WorkBuddy AI', plan: 'Free plan', user: 'jixieshibe6@gmail.com',
    windows: [
      { name: 'Credits', used: 100, display: '100 / 100', amount: 100, limit: 100, unit: 'credits' },
      { name: 'deepseek-v4.1-flash tokens (est.)', used: 1.15833, display: '1.2M / ~100M', amount: 1158330, limit: 100000000 },
    ],
    readAt: '2026-12-11T15:44:44.741548318+08:00',
  },
]

const SEARCH_TEXT = [
  '1. Example One — https://example.com/one',
  'First snippet line.',
  '',
  '2. Example Two — https://example.com/two',
  'Second snippet.',
].join('\n')

/** The gateway Library fixture used by the pure virtual skill sync tests. */
function defaultLibrarySkills() {
  const b64 = text => Buffer.from(text, 'utf8').toString('base64')
  const remoteOnly = [
    '---',
    'name: remote-only',
    'description: >',
    '  Remote skill line one',
    '  remote skill line two',
    'whenToUse: 当需要远程示例时',
    'metadata:',
    '  source: magpie',
    '---',
    '# Remote Only',
    '',
    'Gateway body here.',
    '',
  ].join('\n')
  const shared = [
    '---',
    'name: shared-skill',
    'description: Shared skill description',
    'disable-model-invocation: true',
    '---',
    '# Shared Skill',
    '',
    'Gateway body.',
    '',
  ].join('\n')
  const otherAgent = [
    '---',
    'name: other-agent',
    'description: Only offered to another agent',
    '---',
    '# Other Agent',
    '',
  ].join('\n')
  return [
    { name: 'remote-only', agents: ['dsh'], files: { 'SKILL.md': b64(remoteOnly), 'README.md': b64('readme') } },
    { name: 'shared-skill', agents: ['dsh', 'claude'], files: { 'SKILL.md': b64(shared) } },
    { name: 'other-agent', agents: ['claude'], files: { 'SKILL.md': b64(otherAgent) } },
    { name: 'broken-no-skill', agents: ['dsh'], files: { 'README.md': b64('no skill here') } },
    { name: 'broken-frontmatter', agents: ['dsh'], files: { 'SKILL.md': b64('# Missing frontmatter\n') } },
    null,
  ]
}

function startGateway() {
  const state = { calls: 0, lastAuth: '', modelAuth: '', meCalls: 0, adminSignins: 0, hubEnabled: false, libraryCalls: 0, hubProbes: 0, mcpSearchCalls: [], lastSearchSession: '', mcpSearchAuth: '', mcpOnlySearch: false, libraryRequests: 0, libraryIfNoneMatch: '', libraryAuth: '', libraryEtag: '"lib-1"', librarySkills: null }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    state.calls += 1
    state.lastAuth = String(req.headers.authorization || '')
    if (url.pathname.endsWith('/models')) state.modelAuth = state.lastAuth
    if (url.pathname.endsWith('/magpie/me')) state.meCalls += 1
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    // The console's sign-in: the same exchange a browser makes, answered with
    // the session cookie every API route reads.
    if (url.pathname === '/' && url.searchParams.get('k') === 'admin-key') {
      state.adminSignins += 1
      res.writeHead(303, { 'set-cookie': 'magpie_session=admin-key; Path=/' })
      res.end()
      return
    }
    if (url.pathname.endsWith('/api/usage/quotas')) {
      send(200, CONSOLE_CARDS)
      return
    }
    if (url.pathname.endsWith('/models')) {
      send(200, { object: 'list', data: MODELS })
      return
    }
    if (url.pathname.endsWith('/magpie/me')) {
      send(200, {
        name: 'TestKey',
        version: '9.9.9',
        usage: { today: { calls: 7, cost: 0.01 }, '7d': { calls: 40, cost: 0.2 }, '30d': { calls: 90, cost: 0.9 } },
        topModels: [{ model: 'Alpha', calls: 5 }],
        models: MODELS.map(m => ({ id: m.id, label: m.display_name })),
      })
      return
    }
    if (url.pathname.endsWith('/magpie/limit')) {
      send(200, { key: 'TestKey', limited: false, heldTo: [] })
      return
    }
    if (url.pathname.endsWith('/magpie/quotas')) {
      send(200, { object: 'list', data: QUOTA_CARDS })
      return
    }
    if (url.pathname.endsWith('/magpie/mcp')) {
      const servers = [
        { name: 'search', title: 'Search', path: '/mcp/magpie/search' },
        { name: 'magpie-web-search', title: 'Magpie Web Search', path: '/mcp/magpie/web-search' },
      ]
      send(200, { servers: state.mcpOnlySearch ? servers.filter(server => server.name === 'magpie-web-search') : servers })
      return
    }
    if (url.pathname.endsWith('/api/groups')) {
      send(200, {
        groups: [{
          id: 'auto/alpha',
          name: 'Alpha',
          memberInfo: [
            { id: 'lane-one/alpha', provider: 'lane-one', model: 'alpha', name: 'Lane One', on: 2, ready: true },
            { id: 'off/alpha', provider: 'off', model: 'alpha', name: 'Off', on: 0, ready: false, providerOff: true },
          ],
        }],
      })
      return
    }
    if (req.method === 'POST' && url.pathname.endsWith('/mcp/magpie/web-search')) {
      state.mcpSearchAuth = state.lastAuth
      let raw = ''
      for await (const chunk of req) raw += chunk
      let body = {}
      try { body = JSON.parse(raw) } catch { body = {} }
      state.mcpSearchCalls.push(body)
      const sendRpc = (result, extraHeaders = {}) => {
        res.writeHead(200, { 'content-type': 'application/json', ...extraHeaders })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }))
      }
      if (body.method === 'initialize') {
        sendRpc({
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'magpie-web-search', version: '9.9.9' },
        }, { 'mcp-session-id': 'test-session' })
        return
      }
      if (body.method === 'tools/call') {
        state.lastSearchSession = String(req.headers['mcp-session-id'] || '')
        const name = body.params && body.params.name
        const args = body.params && body.params.arguments ? body.params.arguments : {}
        if (name === 'web_search' && String(args.query).includes('fail')) {
          sendRpc({ content: [{ type: 'text', text: 'search backend failed' }], isError: true })
          return
        }
        if (name === 'web_search' && String(args.query).includes('sse')) {
          const doc = { jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: SEARCH_TEXT }], isError: false } }
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.end('event: message\ndata: ' + JSON.stringify(doc) + '\n\n')
          return
        }
        if (name === 'web_search') {
          sendRpc({ content: [{ type: 'text', text: SEARCH_TEXT }], isError: false })
          return
        }
        if (name === 'web_fetch') {
          const target = String(args.url || '')
          const text = target.includes('truncated')
            ? 'URL: ' + target + '\nTitle: Example Page\n\nBody text\n\n[5 more characters: call web_fetch with offset=22 to read on]'
            : 'URL: ' + target + '\nTitle: Example Page\n\nBody text'
          sendRpc({ content: [{ type: 'text', text }], isError: false })
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'unknown tool ' + name } }))
        return
      }
      sendRpc({})
      return
    }
    if (url.pathname.endsWith('/magpie/library')) {
      state.libraryRequests += 1
      state.libraryAuth = String(req.headers.authorization || '')
      state.libraryIfNoneMatch = String(req.headers['if-none-match'] || '')
      if (state.libraryIfNoneMatch !== '' && state.libraryIfNoneMatch === state.libraryEtag) {
        res.writeHead(304, { etag: state.libraryEtag })
        res.end()
        return
      }
      const skills = state.librarySkills === null ? defaultLibrarySkills() : state.librarySkills
      res.writeHead(200, { 'content-type': 'application/json', etag: state.libraryEtag })
      res.end(JSON.stringify({ instructions: '', mcp: [], skills }))
      return
    }
    if (url.pathname.endsWith('/api/library')) {
      state.libraryCalls += 1
      send(200, state.hubEnabled
        ? { mcpHub: true, hubPath: '/mcp/magpie/hub/', hubName: 'Test Hub' }
        : { mcpHub: false })
      return
    }
    if (req.method === 'POST' && url.pathname.endsWith('/mcp/magpie/hub')) {
      state.hubProbes += 1
      send(200, {
        jsonrpc: '2.0',
        id: 1,
        result: {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'magpie', title: 'Magpie MCP hub', version: '9.9.9' },
          instructions: state.hubEnabled
            ? 'The tools of every MCP server in magpie\'s Library, each named <server>__<tool>. Add servers in magpie\'s Library → MCP.'
            : 'magpie\'s MCP hub is off, so it runs no server\'s tools: turn it on in magpie\'s Library → MCP',
        },
      })
      return
    }
    if (url.pathname.endsWith('/api/whoami')) {
      send(200, { cookie: String(req.headers.cookie || ''), path: url.pathname })
      return
    }
    send(404, { error: 'no route' })
  })
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({ server, state, port: server.address().port }))
  })
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let failures = 0
const check = async (name, fn) => {
  try {
    const detail = await fn()
    console.log(`PASS  ${name}${detail ? ' -> ' + detail : ''}`)
  } catch (error) {
    failures += 1
    console.log(`FAIL  ${name}: ${error.message}`)
  }
}

/** A real profile to borrow `yaml` from, discovered at run time — never a literal path. */
function profileCandidates() {
  return [
    process.env.DSH_PROFILE_DIR,
    process.env.DSH_HOME === undefined ? undefined : join(process.env.DSH_HOME, 'profiles', 'desktop'),
    join(homedir(), '.dsh', 'profiles', 'desktop'),
  ].filter(entry => typeof entry === 'string' && entry !== '')
}
const YAML_FROM = profileCandidates().find(entry => existsSync(join(entry, 'node_modules', 'yaml')))

async function makeHome(settings) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-magpie-host-'))
  await mkdir(join(home, 'storages', 'magpie'), { recursive: true })
  await mkdir(join(home, 'profiles', 'desktop', 'node_modules'), { recursive: true })
  if (YAML_FROM !== undefined) {
    await cp(join(YAML_FROM, 'node_modules', 'yaml'), join(home, 'profiles', 'desktop', 'node_modules', 'yaml'), { recursive: true })
  }
  // The profile patch layer is a YAML *sequence* of groups; an empty one is [].
  await writeFile(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), '[]\n', 'utf8')
  await writeFile(join(home, 'storages', 'magpie', 'settings.json'), JSON.stringify(settings), 'utf8')
  return home
}

/** Minimal ctx.web stand-in: registries plus the disposer each registration returns. */
function createFakeWeb() {
  const searchProviders = new Map()
  const fetchProviders = new Map()
  return {
    searchProviders,
    fetchProviders,
    registerSearchProvider(provider) {
      if (searchProviders.has(provider.id)) throw new Error('duplicate web search provider ' + provider.id)
      searchProviders.set(provider.id, provider)
      return () => { searchProviders.delete(provider.id) }
    },
    registerFetchProvider(provider) {
      if (fetchProviders.has(provider.id)) throw new Error('duplicate web fetch provider ' + provider.id)
      fetchProviders.set(provider.id, provider)
      return () => { fetchProviders.delete(provider.id) }
    },
  }
}

/** A DSH skill provider layer stand-in keyed like ctx.skills. */
function createFakeSkillLayer() {
  const providers = new Map()
  const layer = {
    providers,
    listRows: [],
    invalidations: 0,
    listCalls: [],
    registerProvider(factory) {
      const controller = new AbortController()
      const control = {
        signal: controller.signal,
        invalidate: () => { layer.invalidations += 1 },
      }
      const provider = typeof factory === 'function' ? factory(control) : factory
      const key = provider && provider.name ? provider.name : 'provider-' + providers.size
      providers.set(key, provider)
      return () => {
        providers.delete(key)
        controller.abort()
      }
    },
    async list(options = {}) {
      layer.listCalls.push(options)
      return layer.listRows
    },
  }
  return layer
}

/** Boot the plugin against a home and capture what it registered. */
async function boot(home, config = {}, options = {}) {
  process.env.DSH_HOME = home
  process.env.DSH_PROFILE_DIR = join(home, 'profiles', 'desktop')

  const fiber = { tag: 'dsh-magpie-fiber' }
  const skills = createFakeSkillLayer()
  const agentItems = []
  const listeners = new Map()
  const on = (name, handler) => {
    const list = listeners.get(name) || []
    list.push(handler)
    listeners.set(name, list)
    return () => {
      const at = list.indexOf(handler)
      if (at >= 0) list.splice(at, 1)
    }
  }
  const agents = {
    items: agentItems,
    list: () => agentItems,
    get: id => agentItems.find(agent => agent.id === id),
  }
  const emit = (name, payload) => {
    for (const handler of [...(listeners.get(name) || [])]) handler(payload)
  }
  const addAgent = id => {
    const layer = createFakeSkillLayer()
    const agent = { id, layer, ctx: { get: name => (name === 'skills' ? layer : undefined), skills: layer } }
    agentItems.push(agent)
    return agent
  }
  const captured = { providers: [], routes: new Map(), settings: createPiAiSettings({ providers: {} }, options.web), credentials: createCredentialStore(), web: createFakeWeb(), dshGo: { panels: new Map(), strips: new Map() }, fiber, skills, agents, addAgent, emit, listeners }
  const noop = () => {}
  const { apply } = await import(`../lib/index.js?host=${Math.random()}`)

  apply({
    logger: { info: noop, warn: noop, error: noop },
    fiber,
    // The plugin resolves its host seams through `ctx.get(name)`.
    get: name => {
      if (name === 'settings') return captured.settings
      if (name === 'credentials') return captured.credentials
      if (name === 'llm') return captured.llm
      if (name === 'web') return captured.web
      if (name === 'skills') return captured.skills
      if (name === 'agents') return captured.agents
      if (name === 'attachments') return undefined
      return undefined
    },
    emit: noop,
    on,
    effect: fn => { const c = fn(); return typeof c === 'function' ? c : noop },
    inject: (names, fn) => {
      const hub = captured.dshGo
      const services = {
        webServer: { register: spec => captured.routes.set(spec.path, spec) },
        settings: captured.settings,
        web: captured.web,
        skills: captured.skills,
        agents: captured.agents,
        dshGo: {
          panel: (id, spec) => { hub.panels.set(id, spec) },
          strip: (id, dataFn) => { hub.strips.set(id, dataFn) },
        },
      }
      const child = {
        get: name => services[name],
        settings: services.settings,
        web: services.web,
        skills: services.skills,
        agents: services.agents,
        dshGo: services.dshGo,
        on,
        effect: inner => { const c = inner(); return typeof c === 'function' ? c : noop },
      }
      if (Array.isArray(names) && names.some(name => name === 'webServer' || name === 'dshGo' || name === 'settings' || name === 'web' || name === 'skills' || name === 'agents')) fn(child)
    },
    llm: {
      registerAdapter: (ids, instance) => { captured.providers = ids; return noop },
      registerConfigurableProviders: () => noop,
    },
  }, config)
  await new Promise(resolve => setTimeout(resolve, 1500))
  return captured
}

/** The models the plugin published for one gateway route, as the picker sees them. */
function routeModels(captured, providerId) {
  const route = captured.settings.value.providers?.[providerId]
  return route === undefined ? [] : route.models ?? []
}

/** Call an op through the plugin's own HTTP handler. */
async function callOp(captured, op, args = {}) {
  const spec = captured.routes.get('/dsh-magpie/api')
  assert.ok(spec, '插件没有注册 HTTP 路由（插件未激活）')
  const body = JSON.stringify({ op, ...args })
  const req = {
    method: 'POST',
    headers: { 'x-dsh-plugin': 'dsh-magpie' },
    async *[Symbol.asyncIterator]() { yield Buffer.from(body) },
  }
  let status = 0
  let payload = ''
  const res = {
    writeHead(code) { status = code },
    end(text) { payload = text },
  }
  await spec.handler(req, res)
  const parsed = JSON.parse(payload)
  if (parsed.ok !== true) throw new Error(parsed.error)
  assert.equal(status, 200)
  return parsed.value
}

// ---------------------------------------------------------------------------
// The suite
// ---------------------------------------------------------------------------

const gateway = await startGateway()
const baseUrl = `http://127.0.0.1:${gateway.port}/v1`
const consoleUrl = 'https://console.test/?k=1'

const home = await makeHome({
  gateways: [
    { id: 'gw-1', name: 'Starss', baseUrl, apiKey: 'test-key', adminUrl: consoleUrl, enabled: true },
    { id: 'gw-2', name: 'Off', baseUrl, apiKey: 'other-key', adminUrl: '', enabled: false },
    // A gateway with an admin key: its cards come from the console's own
    // allowance list, which is the wider one.
    {
      id: 'gw-3', name: 'Console', baseUrl, apiKey: 'console-key',
      adminKey: 'admin-key', adminBaseUrl: `http://127.0.0.1:${gateway.port}`, enabled: true,
    },
  ],
  gatewayState: {},
  refreshSeconds: 300,
  quotaSeconds: 120,
})
const plugin = await boot(home)

await check('只有启用的网吧写成 llm-pi-ai 路由', () => {
  assert.deepEqual(Object.keys(plugin.settings.value.providers), ['dsh-magpie-gw-1', 'dsh-magpie-gw-3'])
  return Object.keys(plugin.settings.value.providers).join(', ')
})

await check('路由显示名是「插件名-网关名」，协议为 OpenAI Chat Completions', () => {
  const route = plugin.settings.value.providers['dsh-magpie-gw-1']
  assert.equal(route.displayName, 'Magpie-Starss')
  assert.equal(route.api, 'openai-completions')
  assert.equal(route.baseURL, baseUrl)
  return `${route.displayName} / ${route.api}`
})

const models = routeModels(plugin, 'dsh-magpie-gw-1')

await check('注册 id 保留网关前缀，不做 auto/ 剥离', () => {
  assert.deepEqual(models.map(m => m.id), ['auto/alpha', 'auto/beta', 'direct/charlie', 'direct/delta'])
  return models.map(m => m.id).join(', ')
})

await check('模型名沿用网关标注（路由组/直连的区分来自网关自身）', () => {
  const byId = new Map(models.map(m => [m.id, m.name]))
  assert.equal(byId.get('auto/alpha'), 'Alpha · routing group')
  assert.equal(byId.get('auto/beta'), 'Beta · routing group')
  assert.equal(byId.get('direct/charlie'), 'Charlie · direct')
  return `${byId.get('auto/alpha')} / ${byId.get('direct/charlie')}`
})

await check('模型容量与输入模态写进路由（上下文/输出/图片）', () => {
  const byId = new Map(models.map(m => [m.id, m]))
  assert.equal(byId.get('auto/alpha').contextWindow, 131072)
  assert.equal(byId.get('auto/alpha').maxTokens, 8192)
  assert.deepEqual(byId.get('auto/alpha').input, ['text', 'image'])
  assert.deepEqual(byId.get('direct/charlie').input, ['text'])
  return 'alpha 131072/8192/图片'
})

await check('网关密钥写进凭据存储，路由只引用引用名', () => {
  const route = plugin.settings.value.providers['dsh-magpie-gw-1']
  assert.equal(route.apiKeyEnv, 'MAGPIE_GW_1_API_KEY')
  assert.equal(plugin.credentials.peek('MAGPIE_GW_1_API_KEY'), 'test-key')
  // The document must never carry the secret itself.
  assert.ok(!JSON.stringify(plugin.settings.value).includes('test-key'), '密钥泄漏进了设置文档')
  return 'key 在凭据存储，文档只有引用'
})

await check('status 给出两个网关，且不回显密钥', async () => {
  const status = await callOp(plugin, 'status')
  assert.equal(status.gateways.length, 3)
  for (const row of status.gateways) {
    assert.equal(row.apiKey, undefined, 'status 回显了密钥')
    assert.equal(typeof row.keyConfigured, 'boolean')
  }
  const first = status.gateways.find(row => row.id === 'gw-1')
  assert.equal(first.displayName, 'Magpie-Starss')
  assert.equal(first.adminUrl, undefined, 'status 不应回传管理界面 URL')
  assert.equal(first.keyConfigured, true)
  const serialized = JSON.stringify(status)
  assert.ok(!serialized.includes('test-key'), 'status 泄漏了网关密钥')
  assert.ok(!serialized.includes('admin-key'), 'status 泄漏了管理密钥')
  return `configured=${status.configured}`
})

await check('每个网关的分类计数可用于分 tab', async () => {
  const status = await callOp(plugin, 'status')
  const row = status.gateways.find(g => g.id === 'gw-1')
  assert.equal(row.counts.total, 4)
  assert.equal(row.counts.routingGroups, 2)
  assert.deepEqual(row.channels.channels.map(c => c.name), ['direct'])
  assert.equal(row.channels.channels[0].count, 2)
  return '路由组 2 / direct 2'
})

await check('默认配置把网关搜索 MCP 注册为 DSH 原生 web provider 并替代选择', async () => {
  const search = plugin.web.searchProviders.get('magpie-web-search')
  const fetchProvider = plugin.web.fetchProviders.get('magpie-web-search')
  assert.ok(search, '没有注册 search provider')
  assert.ok(fetchProvider, '没有注册 fetch provider')
  assert.equal(search.title, 'Magpie Web Search')
  assert.equal(search.available(), true)
  assert.equal(await search.ready(), true)
  const webDescriptor = plugin.settings.describe().find(row => row.ns === 'web')
  assert.ok(webDescriptor, '宿主没有 web 设置命名空间')
  assert.equal(webDescriptor.user.searchProvider, 'magpie-web-search')
  assert.equal(webDescriptor.user.fetchProvider, 'magpie-web-search')
  assert.equal(webDescriptor.value.searchProvider, 'magpie-web-search')
  assert.equal(webDescriptor.value.fetchProvider, 'magpie-web-search')
  const saved = JSON.parse(await readFile(join(home, 'storages', 'magpie', 'settings.json'), 'utf8'))
  assert.equal(saved.webSearchMode, '')
  assert.equal(saved.webSearchBridge.pinned, true)
  assert.deepEqual(saved.webSearchBridge.previous, {})
  const status = await callOp(plugin, 'status')
  assert.equal(status.webSearchMode, 'replace')
  return 'search+fetch → magpie-web-search'
})

await check('原生 provider 调用网关 magpie-web-search MCP 并解析结果', async () => {
  const search = plugin.web.searchProviders.get('magpie-web-search')
  const fetchProvider = plugin.web.fetchProviders.get('magpie-web-search')
  gateway.state.mcpSearchCalls.length = 0
  const found = await search.search({ query: 'hello', maxResults: 3 }, new AbortController().signal)
  assert.deepEqual(found.sources.map(source => source.url), ['https://example.com/one', 'https://example.com/two'])
  assert.equal(found.sources[0].title, 'Example One')
  assert.equal(found.sources[0].snippet, 'First snippet line.')
  assert.equal(found.truncated, false)
  const searchCall = gateway.state.mcpSearchCalls.find(row => row.method === 'tools/call')
  assert.ok(searchCall, '没有发 tools/call')
  assert.equal(searchCall.params.name, 'web_search')
  assert.deepEqual(searchCall.params.arguments, { query: 'hello', count: 3 })
  assert.equal(gateway.state.mcpSearchAuth, 'Bearer test-key')
  assert.equal(gateway.state.lastSearchSession, 'test-session')
  const sse = await search.search({ query: 'sse query', maxResults: 2 })
  assert.equal(sse.sources.length, 2)
  const page = await fetchProvider.fetch({ url: 'https://example.com/truncated-page' })
  assert.equal(page.url, 'https://example.com/truncated-page')
  assert.equal(page.statusCode, 200)
  assert.equal(page.body.kind, 'text')
  assert.match(page.body.content, /^# Example Page/)
  assert.match(page.body.content, /Body text/)
  assert.equal(page.truncated, true)
  const full = await fetchProvider.fetch({ url: 'https://example.com/full' })
  assert.equal(full.truncated, false)
  const fetchCall = gateway.state.mcpSearchCalls.filter(row => row.method === 'tools/call').find(row => row.params.name === 'web_fetch')
  assert.equal(fetchCall.params.arguments.max_chars, 100000)
  return 'MCP web_search + web_fetch 解析通过'
})

await check('网关搜索 MCP isError 映射为 WebError', async () => {
  const search = plugin.web.searchProviders.get('magpie-web-search')
  await assert.rejects(() => search.search({ query: 'please fail' }), error => {
    assert.equal(error.name, 'WebError')
    assert.equal(error.code, 'WEB_PROVIDER_ERROR')
    assert.match(error.message, /search backend failed/)
    return true
  })
  return 'WEB_PROVIDER_ERROR'
})

await check('运行中切换 replace/register 会改写或恢复 DSH web 选择', async () => {
  const toRegister = await callOp(plugin, 'setWebSearchMode', { value: 'register' })
  assert.equal(toRegister.webSearchMode, 'register')
  let webDescriptor = plugin.settings.describe().find(row => row.ns === 'web')
  assert.equal(webDescriptor.user.searchProvider, undefined)
  assert.equal(webDescriptor.user.fetchProvider, undefined)
  const toReplace = await callOp(plugin, 'setWebSearchMode', { value: 'replace' })
  assert.equal(toReplace.webSearchMode, 'replace')
  webDescriptor = plugin.settings.describe().find(row => row.ns === 'web')
  assert.equal(webDescriptor.user.searchProvider, 'magpie-web-search')
  assert.equal(webDescriptor.user.fetchProvider, 'magpie-web-search')
  return 'replace ↔ register'
})

await check('register 配置只注册 provider，不改 DSH web 选择', async () => {
  const regHome = await makeHome({ gateways: [{ id: 'gw-1', name: 'Reg', baseUrl, apiKey: 'reg-key', enabled: true }], gatewayState: {} })
  const reg = await boot(regHome, { webSearchMode: 'register' }, { web: { searchProvider: 'deepseek-search-api', fetchProvider: 'deepseek-fetch-api' } })
  assert.ok(reg.web.searchProviders.has('magpie-web-search'))
  assert.ok(reg.web.fetchProviders.has('magpie-web-search'))
  const webDescriptor = reg.settings.describe().find(row => row.ns === 'web')
  assert.equal(webDescriptor.user.searchProvider, 'deepseek-search-api')
  assert.equal(webDescriptor.user.fetchProvider, 'deepseek-fetch-api')
  const saved = JSON.parse(await readFile(join(regHome, 'storages', 'magpie', 'settings.json'), 'utf8'))
  assert.notEqual(saved.webSearchBridge?.pinned, true)
  process.env.DSH_HOME = home
  process.env.DSH_PROFILE_DIR = join(home, 'profiles', 'desktop')
  return 'provider 已注册，选择未动'
})

await check('从 replace 重启到 register 会恢复被替代前的 DSH web 选择', async () => {
  const switchHome = await makeHome({ gateways: [{ id: 'gw-1', name: 'Switch', baseUrl, apiKey: 'switch-key', enabled: true }], gatewayState: {} })
  const first = await boot(switchHome, {}, { web: { searchProvider: 'deepseek-search-api', fetchProvider: 'deepseek-fetch-api' } })
  let webDescriptor = first.settings.describe().find(row => row.ns === 'web')
  assert.equal(webDescriptor.user.searchProvider, 'magpie-web-search')
  assert.equal(webDescriptor.user.fetchProvider, 'magpie-web-search')
  const savedAfterReplace = JSON.parse(await readFile(join(switchHome, 'storages', 'magpie', 'settings.json'), 'utf8'))
  assert.deepEqual(savedAfterReplace.webSearchBridge.previous, { searchProvider: 'deepseek-search-api', fetchProvider: 'deepseek-fetch-api' })
  const second = await boot(switchHome, { webSearchMode: 'register' }, { web: { searchProvider: 'magpie-web-search', fetchProvider: 'magpie-web-search' } })
  webDescriptor = second.settings.describe().find(row => row.ns === 'web')
  assert.equal(webDescriptor.user.searchProvider, 'deepseek-search-api')
  assert.equal(webDescriptor.user.fetchProvider, 'deepseek-fetch-api')
  const savedAfterRegister = JSON.parse(await readFile(join(switchHome, 'storages', 'magpie', 'settings.json'), 'utf8'))
  assert.equal(savedAfterRegister.webSearchBridge.pinned, false)
  process.env.DSH_HOME = home
  process.env.DSH_PROFILE_DIR = join(home, 'profiles', 'desktop')
  return '恢复 deepseek-search-api / deepseek-fetch-api'
})

await check('隐藏一个模型后适配器目录少一个', async () => {
  await callOp(plugin, 'setVisible', { gatewayId: 'gw-1', id: 'auto/alpha', visible: false })
  const after = routeModels(plugin, 'dsh-magpie-gw-1').map(m => m.id)
  assert.ok(!after.includes('auto/alpha'))
  assert.equal(after.length, 3)
  await callOp(plugin, 'setVisible', { gatewayId: 'gw-1', id: 'auto/alpha', visible: true })
  return '3 个'
})

await check('显隐按网关隔离：动 gw-1 不写 gw-2 的状态', async () => {
  const settings = JSON.parse(await readFile(join(home, 'storages', 'magpie', 'settings.json'), 'utf8'))
  assert.ok(settings.gatewayState['gw-1'], 'gw-1 没有自己的显示状态')
  assert.equal(settings.gatewayState['gw-2'], undefined, 'gw-2 被写入了状态')
  return 'gw-1 有状态，gw-2 无'
})

await check('setAllVisible 只作用于给定的 ids（tab 范围）', async () => {
  await callOp(plugin, 'setAllVisible', { gatewayId: 'gw-1', visible: false, ids: ['direct/charlie', 'direct/delta'] })
  assert.deepEqual(routeModels(plugin, 'dsh-magpie-gw-1').map(m => m.id), ['auto/alpha', 'auto/beta'])
  await callOp(plugin, 'setAllVisible', { gatewayId: 'gw-1', visible: true })
  assert.equal(routeModels(plugin, 'dsh-magpie-gw-1').length, 4)
  return '只隐藏了 2 个'
})

await check('keepRoutingGroups 只留下路由组，并报出数量', async () => {
  const value = await callOp(plugin, 'keepRoutingGroups', { gatewayId: 'gw-1' })
  assert.equal(value.kept, 2)
  assert.equal(value.hid, 2)
  assert.deepEqual(routeModels(plugin, 'dsh-magpie-gw-1').map(m => m.id), ['auto/alpha', 'auto/beta'])
  await callOp(plugin, 'setAllVisible', { gatewayId: 'gw-1', visible: true })
  return 'kept 2 / hid 2'
})

await check('move 与 resetOrder 只改顺序，不改显隐', async () => {
  await callOp(plugin, 'move', { gatewayId: 'gw-1', id: 'direct/delta', dir: 'up' })
  let order = routeModels(plugin, 'dsh-magpie-gw-1').map(m => m.id)
  assert.equal(order[2], 'direct/delta')
  assert.equal(order.length, 4)
  await callOp(plugin, 'resetOrder', { gatewayId: 'gw-1' })
  order = routeModels(plugin, 'dsh-magpie-gw-1').map(m => m.id)
  assert.equal(order[0], 'auto/alpha')
  return '顺序可移可复位'
})

await check('setOrder 接受契约字段 order，并兼容旧字段 ids', async () => {
  const order = ['direct/delta', 'direct/charlie', 'auto/beta', 'auto/alpha']
  await callOp(plugin, 'setOrder', { gatewayId: 'gw-1', order })
  assert.deepEqual(routeModels(plugin, 'dsh-magpie-gw-1').map(m => m.id), order)
  const legacy = ['auto/alpha', 'auto/beta', 'direct/charlie', 'direct/delta']
  await callOp(plugin, 'setOrder', { gatewayId: 'gw-1', ids: legacy })
  assert.deepEqual(routeModels(plugin, 'dsh-magpie-gw-1').map(m => m.id), legacy)
  await callOp(plugin, 'resetOrder', { gatewayId: 'gw-1' })
  return 'order + ids 都生效'
})

await check('probe 按 gatewayId 取同一网关的密钥与管理配置，不跨网关借用', async () => {
  gateway.state.modelAuth = ''
  gateway.state.adminSignins = 0
  const value = await callOp(plugin, 'probe', { gatewayId: 'gw-3' })
  assert.equal(gateway.state.modelAuth, 'Bearer console-key', 'probe 没有用 gw-3 的密钥')
  assert.equal(value.quota.allowanceSource, 'console', 'probe 没有携带 gw-3 的管理密钥')
  assert.equal(value.quota.key, 'TestKey')
  assert.equal(value.models, MODELS.length)
  assert.equal(value.keyName, undefined, 'probe 返回了旧字段 keyName')

  gateway.state.modelAuth = ''
  gateway.state.adminSignins = 0
  const keyOnly = await callOp(plugin, 'probe', { gatewayId: 'gw-1' })
  assert.equal(gateway.state.modelAuth, 'Bearer test-key')
  assert.equal(gateway.state.adminSignins, 0, 'gw-1 的 probe 混入了其他网关的管理密钥')
  assert.equal(keyOnly.quota.allowanceSource, 'key', 'gw-1 的 probe 混入了其他网关的管理配置')
  assert.ok(Array.isArray(keyOnly.quota.alerts))

  // A new draft (explicit baseUrl, no gatewayId) must not borrow any saved key.
  let missingKey = ''
  try {
    await callOp(plugin, 'probe', { baseUrl, apiKey: '' })
  } catch (error) {
    missingKey = error.message
  }
  assert.match(missingKey, /请先填写网关密钥/, '新网关草稿错误地借用了已存密钥：' + missingKey)

  let unknown = ''
  try {
    await callOp(plugin, 'probe', { gatewayId: 'missing' })
  } catch (error) {
    unknown = error.message
  }
  assert.match(unknown, /没有网关 missing/)
  return 'gw-3 console-key + admin; gw-1 key only'
})

await check('quota 读取有 TTL，force 才强制重读', async () => {
  await callOp(plugin, 'quota', { force: true })
  const base = gateway.state.meCalls
  await callOp(plugin, 'quota')
  assert.equal(gateway.state.meCalls, base, 'TTL 内重复 quota 又请求了网关')
  await callOp(plugin, 'quota', { force: true })
  assert.ok(gateway.state.meCalls > base, 'force 没有触发重读')
  return `me ${base} -> ${gateway.state.meCalls}`
})

await check('quota 按网关返回，卡片按供应商分组且账号合并', async () => {
  const value = await callOp(plugin, 'quota')
  const row = value.gateways.find(g => g.id === 'gw-1')
  assert.ok(row, '额度里没有 gw-1')
  assert.equal(row.key, 'TestKey')
  assert.equal(row.usage.today.calls, 7)
  assert.equal(row.cards.length, 2, `卡片应只有 2 家供应商，实际 ${row.cards.length}`)
  const kiro = row.cards.find(c => c.provider === 'kiro')
  assert.equal(kiro.accountCount, 2, '同供应商的两个账号没合并成一张卡')
  assert.equal(kiro.accounts.length, 2)
  assert.equal(kiro.accounts[0].windows[0].name, 'Credits')
  assert.equal(kiro.accounts[0].windows[0].remainingPercent, 100)
  assert.ok(kiro.accounts[0].windows[0].resetsIn.includes('天'), '没有算出重置倒计时')
  const zcode = row.cards.find(c => c.provider === 'zcode')
  assert.equal(zcode.accounts[0].windows[0].usedPercent, 3)
  return `${row.cards.length} 张卡，kiro ${kiro.accountCount} 个账号`
})

await check('窗口的已用百分比按网关口径换算（used 是百分比，不是绝对值）', async () => {
  const value = await callOp(plugin, 'quota')
  const row = value.gateways.find(g => g.id === 'gw-3')
  const card = row.cards.find(c => c.provider === 'workbuddy-ai')
  assert.ok(card, '控制台的卡片没有进来')
  const token = card.accounts[0].windows.find(w => w.name.includes('tokens'))
  assert.ok(token, '没有 token 窗口')
  assert.equal(token.hasShare, true, 'token 窗口没有被认成有刻度')
  // 1,158,330 of 100,000,000 tokens: 1.15833% used, so 98.84% left.
  assert.ok(Math.abs(token.remainingPercent - 98.84167) < 0.01, `剩余 ${token.remainingPercent}%`)
  assert.equal(token.count, '1,158,330 / 100,000,000')
  return `剩余 ${token.remainingPercent}% · ${token.count}`
})

await check('只有余额没有窗口的账号保留余额，不被当成用尽', async () => {
  const value = await callOp(plugin, 'quota')
  const row = value.gateways.find(g => g.id === 'gw-3')
  const card = row.cards.find(c => c.provider === 'l-smallbearrr')
  assert.ok(card, '控制台里只有余额的卡片没有进来')
  assert.equal(card.accounts[0].balance, '$5001.80')
  assert.equal(card.accounts[0].windows.length, 0)
  assert.equal(row.allowanceSource, 'console', '没有用上控制台自己的额度清单')
  return '$5001.80 · 来源 console'
})

await check('没有管理密钥时退回密钥自己的额度清单', async () => {
  const value = await callOp(plugin, 'quota')
  const row = value.gateways.find(g => g.id === 'gw-1')
  assert.equal(row.allowanceSource, 'key')
  assert.equal(row.cards.length, 2, `卡片应只有 2 家供应商，实际 ${row.cards.length}`)
  return 'key'
})

await check('额度卡不会被误当成「窗口」一屏铺开', async () => {
  const value = await callOp(plugin, 'quota')
  const row = value.gateways.find(g => g.id === 'gw-1')
  const names = row.cards.map(c => c.name)
  assert.ok(names.every(n => n !== '窗口'), '卡片名仍然是「窗口」')
  assert.ok(names.includes('Kiro'))
  return names.join(', ')
})

await check('dsh-go 原生状态条与额度面板注册并推送真实数据', async () => {
  const hub = plugin.dshGo
  assert.equal(plugin.settings.presentations.length, 1, '没有注册 settings.configure 页面策略')
  assert.deepEqual(plugin.settings.presentations[0].presentation, { auto: false }, '页面策略不是 auto:false')
  assert.equal(plugin.settings.presentations[0].owner, plugin.fiber, '页面策略没有绑定插件自身 fiber')
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const panels = manifest.dshGo?.contributes?.panels ?? []
  const quota = panels.find(entry => entry.id === 'quota')
  assert.ok(quota, 'manifest 缺少 quota 面板')
  assert.ok(quota.placement.includes('plugin'), 'quota 面板没有声明 plugin 位置：' + quota.placement.join(','))
  assert.ok(hub.panels.has('quota'), '没有注册额度面板 quota')
  assert.ok(hub.strips.has('summary'), '没有注册状态条 summary')
  const view = hub.panels.get('quota').view({ sessionId: 's1' }, { protocol: 1, locale: 'zh' })
  assert.equal(view.type, 'stack')
  const encoded = JSON.stringify(view)
  assert.ok(encoded.includes('"$":"data.rows"'), '表格没有绑定 data.rows')
  assert.ok(encoded.includes('"$":"data.status"'), '状态行没有绑定 data.status')
  let panel = null
  const stopPanel = hub.panels.get('quota').data({ sessionId: 's1' }, value => { panel = value }, { protocol: 1, locale: 'zh' })
  let strip = null
  const stopStrip = hub.strips.get('summary')({}, value => { strip = value }, { protocol: 1, locale: 'zh' })
  assert.ok(panel, '面板订阅没有收到数据')
  assert.ok(strip && typeof strip.text === 'string', '状态条没有收到文字')
  assert.ok(Array.from(strip.text).length <= 24, '状态条超过 24 字：' + strip.text)
  assert.equal(strip.icon, 'wallet')
  assert.ok(panel.rows.length >= 2, '面板没有上游行：' + panel.rows.length)
  assert.ok(panel.rows.every(row => Array.isArray(row) && row.length === 4), '面板行不是四列')
  const names = panel.rows.map(row => row[1])
  assert.ok(names.includes('Kiro'), '面板缺少 Kiro：' + names.join(','))
  assert.ok(names.includes('L·smallbearrr'), '面板缺少余额上游 L·smallbearrr：' + names.join(','))
  assert.match(panel.cost, /^\$0\.0[12]$/, '今日花费不是两家网关之和：' + panel.cost)
  stopPanel()
  stopStrip()
  return strip.text + ' / ' + panel.rows.length + ' 行'
})

await check('MCP 列表按网关读取（hub 关闭时列出独立端点）', async () => {
  const probes = gateway.state.hubProbes
  const value = await callOp(plugin, 'mcpList', { gatewayId: 'gw-1' })
  assert.equal(value.servers.length, 1)
  assert.equal(value.gatewayId, 'gw-1')
  assert.equal(value.hub, null)
  assert.match(value.servers[0].url, /\/mcp\/magpie\/search$/)
  assert.deepEqual(value.skippedServers, ['magpie-web-search'], 'replace 模式没有跳过独立搜索端点')
  assert.ok(gateway.state.hubProbes > probes, '没有探测 hub 开关')
  return value.servers[0].url + ' / skipped ' + value.skippedServers.join(',')
})

await check('MCP 同步写入 mcp-manager/server 行，密钥走凭据引用，不覆盖别人的行', async () => {
  const patchPath = join(home, 'profiles', 'desktop', 'cordis.patch.yml')
  // A patch layer is a sequence of groups, each holding an `insert` sequence.
  await writeFile(patchPath, [
    '- insert:',
    '    - id: foreign-mcp',
    '      name: "@deepseek-ai/dsh-mcp-client"',
    '      config:',
    '        serverName: foreign',
    '        transport: streamable-http',
    '        url: https://elsewhere.test/mcp',
    '',
  ].join('\n'), 'utf8')
  const value = await callOp(plugin, 'mcpSync', { gatewayId: 'gw-1' })
  assert.deepEqual(value.added, ['magpie-mcp-gw-1-search'])
  assert.equal(value.servers, 1)
  assert.deepEqual(value.skippedServers, ['magpie-web-search'])
  assert.equal(value.restartRequired, true)
  const text = await readFile(patchPath, 'utf8')
  assert.match(text, /magpie-mcp-gw-1-search/)
  assert.ok(!text.includes('magpie-web-search'), 'replace 模式把独立搜索端点也写进了 patch')
  assert.match(text, /@deepseek-ai\/dsh-mcp-manager\/server/, '没有写成官方 server 行')
  assert.match(text, /serverName: search/)
  assert.match(text, /Bearer \$\{credential:MCP_SEARCH_TOKEN\}/, 'Authorization 没有使用凭据引用：' + text)
  assert.ok(!text.includes('test-key'), '网关密钥明文写进了 patch')
  assert.match(text, /foreign-mcp/, '把别人的行弄丢了')
  assert.equal(plugin.credentials.peek('MCP_SEARCH_TOKEN'), 'test-key')
  return `added ${value.added.length}`
})

await check('网关配置 hub 后只同步 hub 行，并清理本插件的旧行', async () => {
  const patchPath = join(home, 'profiles', 'desktop', 'cordis.patch.yml')
  const oldUrl = `http://127.0.0.1:${gateway.port}/mcp/magpie/web-search`
  await writeFile(patchPath, [
    '- insert:',
    '    - id: magpie-mcp-magpie-web-search',
    '      name: "@deepseek-ai/dsh-mcp-client"',
    '      config:',
    '        serverName: magpie-web-search',
    '        transport: streamable-http',
    `        url: ${oldUrl}`,
    '        headers:',
    '          Authorization: Bearer test-key',
    '    - id: foreign-mcp',
    '      name: "@deepseek-ai/dsh-mcp-client"',
    '      config:',
    '        serverName: foreign',
    '        transport: streamable-http',
    '        url: https://elsewhere.test/mcp',
    '- insert:',
    '    - id: magpie-mcp-magpie',
    '      name: "@deepseek-ai/dsh-mcp-client"',
    '      config:',
    '        serverName: magpie',
    '        transport: streamable-http',
    '        url: http://127.0.0.1:8000/mcp/magpie/hub/dsh',
    '',
  ].join('\n'), 'utf8')
  gateway.state.hubEnabled = true
  const list = await callOp(plugin, 'mcpList', { gatewayId: 'gw-1' })
  assert.equal(list.servers.length, 1, 'hub 开启时不应再列出独立端点')
  assert.equal(list.servers[0].hub, true)
  assert.match(list.servers[0].url, /\/mcp\/magpie\/hub$/)
  assert.ok(list.hub && list.hub.url === list.servers[0].url)

  const value = await callOp(plugin, 'mcpSync', { gatewayId: 'gw-1' })
  assert.ok(value.added.includes('magpie-mcp-gw-1-hub'), '没有写入 hub 行：' + JSON.stringify(value))
  assert.ok(value.removed.includes('magpie-mcp-magpie-web-search'), '旧的分端点行未清理')
  assert.ok(value.removed.includes('magpie-mcp-magpie'), '旧的 hub 行未清理')
  const text = await readFile(patchPath, 'utf8')
  assert.match(text, /@deepseek-ai\/dsh-mcp-manager\/server/)
  assert.match(text, /serverName: magpie-hub-gw-1/)
  assert.match(text, new RegExp(`url: http://127\\.0\\.0\\.1:${gateway.port}/mcp/magpie/hub`))
  assert.match(text, /Bearer \$\{credential:MCP_MAGPIE_HUB_GW_1_TOKEN\}/)
  assert.ok(!text.includes('magpie-mcp-magpie-web-search'), '旧的独立端点行还在')
  assert.ok(!text.includes('magpie-mcp-magpie\n'), '旧的 hub 行还在')
  assert.match(text, /foreign-mcp/, '把外部行清掉了')
  assert.equal(plugin.credentials.peek('MCP_MAGPIE_HUB_GW_1_TOKEN'), 'test-key')
  return `added ${value.added.length}, removed ${value.removed.length}`
})

await check('有管理密钥时优先读 /api/library，且多网关同步互不清理', async () => {
  const patchPath = join(home, 'profiles', 'desktop', 'cordis.patch.yml')
  const libraryBefore = gateway.state.libraryCalls
  const probesBefore = gateway.state.hubProbes
  const list = await callOp(plugin, 'mcpList', { gatewayId: 'gw-3' })
  assert.ok(gateway.state.libraryCalls > libraryBefore, '没有读管理端 /api/library')
  assert.equal(gateway.state.hubProbes, probesBefore, '管理端已给出结论却又探测了 hub')
  assert.equal(list.servers.length, 1)
  assert.equal(list.hub.title, 'Test Hub')
  assert.match(list.servers[0].url, /\/mcp\/magpie\/hub$/)

  const value = await callOp(plugin, 'mcpSync', { gatewayId: 'gw-3' })
  assert.ok(value.added.includes('magpie-mcp-gw-3-hub'))
  const text = await readFile(patchPath, 'utf8')
  assert.match(text, /magpie-mcp-gw-3-hub/)
  assert.match(text, /magpie-mcp-gw-1-hub/, '同步 gw-3 把 gw-1 的行清掉了')
  assert.match(text, /foreign-mcp/)
  const off = await callOp(plugin, 'mcpSetEnabled', { gatewayId: 'gw-3', id: 'magpie-mcp-gw-3-hub', enabled: false })
  assert.equal(off.rows.find(row => row.id === 'magpie-mcp-gw-3-hub').enabled, false)
  assert.match(await readFile(patchPath, 'utf8'), /disabled: true/)
  const on = await callOp(plugin, 'mcpSetEnabled', { gatewayId: 'gw-3', id: 'magpie-mcp-gw-3-hub', enabled: true })
  assert.equal(on.rows.find(row => row.id === 'magpie-mcp-gw-3-hub').enabled, true)
  gateway.state.hubEnabled = false
  return 'admin 优先 + 网关行隔离 + 行开关'
})

await check('replace 模式跳过独立搜索端点并清理旧独立行（含仅剩该端点的空同步）', async () => {
  const replaceHome = await makeHome({
    gateways: [{ id: 'gw-1', name: 'Replace', baseUrl, apiKey: 'replace-key', enabled: true }],
    gatewayState: {},
    refreshSeconds: 300,
    quotaSeconds: 120,
  })
  const patchPath = join(replaceHome, 'profiles', 'desktop', 'cordis.patch.yml')
  const oldUrl = `http://127.0.0.1:${gateway.port}/mcp/magpie/web-search`
  const oldRows = [
    '- insert:',
    '    - id: magpie-mcp-gw-1-magpie-web-search',
    '      name: "@deepseek-ai/dsh-mcp-manager/server"',
    '      config:',
    '        serverName: magpie-web-search',
    '        transport: streamable-http',
    `        url: ${oldUrl}`,
    '    - id: foreign-mcp',
    '      name: "@deepseek-ai/dsh-mcp-client"',
    '      config:',
    '        serverName: foreign',
    '        transport: streamable-http',
    '        url: https://elsewhere.test/mcp',
    '',
  ].join('\n')
  await writeFile(patchPath, oldRows, 'utf8')
  const prevHome = process.env.DSH_HOME
  const prevProfile = process.env.DSH_PROFILE_DIR
  try {
    gateway.state.hubEnabled = false
    gateway.state.mcpOnlySearch = false
    const replacePlugin = await boot(replaceHome)
    const list = await callOp(replacePlugin, 'mcpList', { gatewayId: 'gw-1' })
    assert.deepEqual(list.servers.map(server => server.name), ['search'])
    assert.deepEqual(list.skippedServers, ['magpie-web-search'])
    const value = await callOp(replacePlugin, 'mcpSync', { gatewayId: 'gw-1' })
    assert.deepEqual(value.added, ['magpie-mcp-gw-1-search'])
    assert.ok(value.removed.includes('magpie-mcp-gw-1-magpie-web-search'), '旧的独立搜索行未清理：' + JSON.stringify(value))
    assert.equal(value.servers, 1)
    assert.deepEqual(value.skippedServers, ['magpie-web-search'])
    const text = await readFile(patchPath, 'utf8')
    assert.match(text, /magpie-mcp-gw-1-search/)
    assert.ok(!text.includes('magpie-mcp-gw-1-magpie-web-search'), '独立搜索行仍在 patch 中')
    assert.match(text, /foreign-mcp/, '外部行被清掉')

    // Only the skipped endpoint is listed: sync still runs to remove old rows.
    gateway.state.mcpOnlySearch = true
    await writeFile(patchPath, oldRows, 'utf8')
    const only = await callOp(replacePlugin, 'mcpSync', { gatewayId: 'gw-1' })
    assert.equal(only.servers, 0)
    assert.deepEqual(only.skippedServers, ['magpie-web-search'])
    assert.deepEqual(only.added, [])
    assert.ok(only.removed.includes('magpie-mcp-gw-1-magpie-web-search'), '仅剩搜索端点时空同步未清理旧行：' + JSON.stringify(only))
    const afterOnly = await readFile(patchPath, 'utf8')
    assert.ok(!afterOnly.includes('magpie-mcp-gw-1-magpie-web-search'))
    assert.match(afterOnly, /foreign-mcp/)
    return `skipped ${value.skippedServers.join(',')} / cleaned ${only.removed.length}`
  } finally {
    gateway.state.mcpOnlySearch = false
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    if (prevProfile === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = prevProfile
  }
})

await check('register 模式仍列出并同步独立搜索端点', async () => {
  const registerHome = await makeHome({
    gateways: [{ id: 'gw-1', name: 'Register', baseUrl, apiKey: 'register-key', enabled: true }],
    gatewayState: {},
    refreshSeconds: 300,
    quotaSeconds: 120,
  })
  const prevHome = process.env.DSH_HOME
  const prevProfile = process.env.DSH_PROFILE_DIR
  try {
    gateway.state.hubEnabled = false
    gateway.state.mcpOnlySearch = false
    const registerPlugin = await boot(registerHome, { webSearchMode: 'register' })
    const list = await callOp(registerPlugin, 'mcpList', { gatewayId: 'gw-1' })
    assert.deepEqual(list.servers.map(server => server.name), ['search', 'magpie-web-search'])
    assert.deepEqual(list.skippedServers, [])
    const value = await callOp(registerPlugin, 'mcpSync', { gatewayId: 'gw-1' })
    assert.deepEqual(value.added, ['magpie-mcp-gw-1-search', 'magpie-mcp-gw-1-magpie-web-search'])
    assert.equal(value.servers, 2)
    assert.deepEqual(value.skippedServers, [])
    const text = await readFile(join(registerHome, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8')
    assert.match(text, /magpie-mcp-gw-1-magpie-web-search/)
    assert.match(text, /serverName: magpie-web-search/)
    assert.equal(registerPlugin.credentials.peek('MCP_MAGPIE_WEB_SEARCH_TOKEN'), 'register-key')
    return `added ${value.added.length}`
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    if (prevProfile === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = prevProfile
  }
})

await check('routeGroups 透传 providerOff，供卡片只统计启用的组成员', async () => {
  const value = await callOp(plugin, 'routeGroups', { gatewayId: 'gw-3' })
  const group = value.groups.find(row => row.id === 'auto/alpha')
  assert.ok(group, '没有返回分组')
  assert.equal(group.members.length, 2)
  assert.equal(group.members[0].providerOff, false)
  assert.equal(group.members[1].providerOff, true)
  assert.equal(group.members[1].ready, false)
  return group.members.map(member => member.provider + ':' + member.providerOff).join(' / ')
})

await check('saveGateway 增删改与启用开关都在真实回执里', async () => {

  let status = await callOp(plugin, 'saveGateway', { name: 'Second', baseUrl, apiKey: 'k2', enabled: true })
  assert.equal(status.gateways.length, 4)
  const created = status.gateways.find(g => g.name === 'Second')
  assert.ok(created, '新增的网关没出现')
  assert.equal(created.enabled, true)
  assert.equal(created.keyConfigured, true)

  status = await callOp(plugin, 'setGatewayEnabled', { id: created.id, enabled: false })
  assert.equal(status.gateways.find(g => g.id === created.id).enabled, false)

  status = await callOp(plugin, 'removeGateway', { id: created.id })
  assert.equal(status.gateways.length, 3)
  return `新建 ${created.id} 后已移除`
})

await check('保存时留空密钥 = 保持原密钥', async () => {
  await callOp(plugin, 'saveGateway', { id: 'gw-1', adminUrl: 'https://console.test/?k=2' })
  const settings = JSON.parse(await readFile(join(home, 'storages', 'magpie', 'settings.json'), 'utf8'))
  const row = settings.gateways.find(g => g.id === 'gw-1')
  assert.equal(row.apiKey, 'test-key', '留空却覆盖了密钥')
  assert.equal(row.adminUrl, 'https://console.test/?k=2')
  return '密钥保留、管理界面已更新'
})

await check('网关不可达时 op 报错/空目录，而不是崩溃', async () => {
  await callOp(plugin, 'saveGateway', { id: 'gw-1', baseUrl: 'http://127.0.0.1:1/v1' })
  const status = await callOp(plugin, 'status')
  const row = status.gateways.find(g => g.id === 'gw-1')
  assert.ok(row.lastError !== '' || row.counts.total === 0, '不可达时既没有错误也没有空目录')
  return row.lastError === '' ? '目录为空' : row.lastError.slice(0, 40)
})

await check('保存一个可用网关后，它的 MCP 服务自动登记（无需手点同步）', async () => {
  // A brand-new profile, so nothing of ours is registered yet — this is the
  // state a person is in when they first paste a key in.
  const freshHome = await makeHome({ gateways: [], gatewayState: {} })
  const fresh = await boot(freshHome)
  await callOp(fresh, 'saveGateway', { name: 'Auto', baseUrl, apiKey: 'auto-key', enabled: true })

  const patchPath = join(freshHome, 'profiles', 'desktop', 'cordis.patch.yml')
  const text = await readFile(patchPath, 'utf8')
  assert.match(text, /magpie-mcp-gw-1-search/, 'MCP 行没有自动写入')
  assert.match(text, /@deepseek-ai\/dsh-mcp-manager\/server/, '没有写成官方 server 行')
  assert.ok(!text.includes('magpie-mcp-gw-1-magpie-web-search'), 'replace 模式自动登记了独立搜索端点')
  assert.equal(fresh.credentials.peek('MCP_SEARCH_TOKEN'), 'auto-key')
  assert.equal(fresh.credentials.peek('MCP_MAGPIE_WEB_SEARCH_TOKEN'), undefined)

  // Provisioning happens once: saving again must not duplicate the row.
  await callOp(fresh, 'saveGateway', { id: 'gw-1', name: 'Auto' })
  const again = await readFile(patchPath, 'utf8')
  const occurrences = again.split('magpie-mcp-gw-1-search').length - 1
  assert.equal(occurrences, 1, `自动登记重复了：出现 ${occurrences} 次`)
  return '写入 1 条，重复保存不叠加'
})

await check('没有插件请求头时 HTTP 路由直接拒绝', async () => {
  const spec = plugin.routes.get('/dsh-magpie/api')
  let status = 0
  let payload = ''
  await spec.handler(
    { method: 'POST', headers: {}, async *[Symbol.asyncIterator]() { yield Buffer.from('{"op":"status"}') } },
    { writeHead(code) { status = code }, end(text) { payload = text } },
  )
  assert.equal(status, 403)
  assert.equal(JSON.parse(payload).ok, false)
  return '403'
})

await check('HTTP 边界按 lang 本地化英文错误与配额文案', async () => {
  const post = body => new Promise((resolve, reject) => {
    const spec = plugin.routes.get('/dsh-magpie/api')
    const req = {
      method: 'POST',
      headers: { 'x-dsh-plugin': 'dsh-magpie' },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)) },
    }
    const res = {
      writeHead() {},
      end(text) {
        try { resolve(JSON.parse(text)) } catch (error) { reject(error) }
      },
    }
    spec.handler(req, res).catch(reject)
  })
  const errZh = await post({ op: 'consoleApi', gatewayId: 'no-such-gateway', path: '/api/whoami' })
  assert.equal(errZh.ok, false)
  assert.match(errZh.error, /没有网关 no-such-gateway/)
  const errEn = await post({ op: 'consoleApi', lang: 'en', gatewayId: 'no-such-gateway', path: '/api/whoami' })
  assert.equal(errEn.ok, false)
  assert.equal(errEn.error, 'No gateway no-such-gateway', '英文错误未本地化：' + errEn.error)
  const quotaEn = await post({ op: 'quota', lang: 'en' })
  assert.equal(quotaEn.ok, true)
  const windowsEn = quotaEn.value.gateways.flatMap(g => (g.cards || []).flatMap(c => (c.accounts || []).flatMap(a => a.windows || [])))
  const resetsEn = windowsEn.map(w => w.resetsIn).filter(Boolean)
  assert.ok(resetsEn.length > 0, '配额窗口没有 resetsIn')
  assert.ok(resetsEn.every(text => /^in \d+ (min|h|d)$|^expired$/.test(text)), '英文 resetsIn 不符合预期：' + resetsEn.join(', '))
  const quotaZh = await post({ op: 'quota' })
  const windowsZh = quotaZh.value.gateways.flatMap(g => (g.cards || []).flatMap(c => (c.accounts || []).flatMap(a => a.windows || [])))
  assert.ok(windowsZh.some(w => /天/.test(w.resetsIn || '')), '默认中文配额 resetsIn 未保持中文')
  return resetsEn[0] + ' / zh ' + windowsZh.find(w => w.resetsIn).resetsIn
})

await check('consoleApi 按显式 gatewayId 读取对应网关，不再静默回退到第一个', async () => {
  const answer = await callOp(plugin, 'consoleApi', { gatewayId: 'gw-3', path: '/api/whoami' })
  assert.equal(answer.cookie, 'magpie_session=admin-key', '没有读到 gw-3 的管理会话：' + answer.cookie)
  let message = ''
  try {
    await callOp(plugin, 'consoleApi', { gatewayId: 'no-such-gateway', path: '/api/whoami' })
  } catch (error) {
    message = error.message
  }
  assert.match(message, /没有网关 no-such-gateway/, '未知 gatewayId 没有报错：' + message)
  for (const path of ['/api/../magpie/me', '/api/%2e%2e/magpie/me', '/api/x\\..\\y', '/not-api']) {
    let rejected = ''
    try {
      await callOp(plugin, 'consoleApi', { gatewayId: 'gw-3', path })
    } catch (error) {
      rejected = error.message
    }
    assert.match(rejected, /只转发 \/api\/ 路径/, '路径越界未被拒绝：' + path)
  }
  return answer.cookie
})

await check('HTTP 路由拒绝跨源 Origin/Sec-Fetch-Site，同源放行', async () => {
  const spec = plugin.routes.get('/dsh-magpie/api')
  const send = headers => new Promise((resolve, reject) => {
    const req = {
      method: 'POST',
      headers: { 'x-dsh-plugin': 'dsh-magpie', ...headers },
      async *[Symbol.asyncIterator]() { yield Buffer.from('{"op":"status"}') },
    }
    let status = 0
    let payload = ''
    spec.handler(req, { writeHead(code) { status = code }, end(text) { payload = text } })
      .then(() => resolve({ status, payload }))
      .catch(reject)
  })
  const cross = await send({ host: '127.0.0.1:3000', origin: 'https://evil.test' })
  assert.equal(cross.status, 403)
  const site = await send({ host: '127.0.0.1:3000', 'sec-fetch-site': 'cross-site' })
  assert.equal(site.status, 403)
  const same = await send({ host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', 'sec-fetch-site': 'same-origin' })
  assert.equal(same.status, 200)
  assert.equal(JSON.parse(same.payload).ok, true)
  return 'cross 403 / same 200'
})

await check('vendorBundle 提供本地控制台资源且不再携带 app.js', async () => {
  const bundle = await callOp(plugin, 'vendorBundle')
  assert.equal(bundle.app, '', 'app.js 仍被返回')
  assert.ok(typeof bundle.page === 'string' && bundle.page.length > 1000, '缺少 usage/page.js')
  assert.ok(typeof bundle.kernel === 'string' && bundle.kernel.length > 100, '缺少 kernel.js')
  assert.ok(typeof bundle.css === 'string' && bundle.css.length > 1000, '缺少控制台样式')
  return `page ${bundle.page.length} / css ${bundle.css.length}`
})

await check('虚拟 Skill 同步：纯虚拟注册、原因汇总、Bearer 与 ETag/304', async () => {
  const prevHome = process.env.DSH_HOME
  const prevProfile = process.env.DSH_PROFILE_DIR
  gateway.state.libraryEtag = '"virtual-1"'
  gateway.state.librarySkills = null
  gateway.state.libraryRequests = 0
  gateway.state.libraryIfNoneMatch = ''
  try {
    const virtualHome = await makeHome({
      gateways: [{ id: 'gw-1', name: 'Virtual', baseUrl, apiKey: 'virtual-key', enabled: true }],
      gatewayState: {},
      refreshSeconds: 300,
      quotaSeconds: 120,
    })
    const virtualPlugin = await boot(virtualHome)
    const provider = virtualPlugin.skills.providers.get('magpie-gateway')
    assert.ok(provider, '没有注册全局 magpie-gateway Skill provider')
    const globalCandidates = await provider.list()
    assert.deepEqual(globalCandidates.map(row => row.name), ['remote-only', 'shared-skill'])
    for (const row of globalCandidates) {
      assert.equal(row.rank, 1000)
      assert.equal(row.source, 'magpie-gateway')
      assert.equal(row.provider, 'magpie-gateway')
      assert.equal(row.path, undefined, '虚拟 Skill 不应带本地 path')
      assert.deepEqual(row.resourceBase, {
        kind: 'opaque',
        description: 'Virtual skill from the Magpie gateway library; only SKILL.md is synced and other bundled files are not available.',
      })
    }
    const detail = await callOp(virtualPlugin, 'skillSync', { force: true })
    assert.equal(detail.notModified, false)
    assert.equal(detail.enabled, true)
    assert.equal(detail.gatewayId, 'gw-1')
    assert.equal(detail.libraryCount, 6)
    assert.equal(detail.eligibleCount, 4)
    assert.equal(detail.skillCount, 2)
    assert.equal(detail.enabledCount, 2)
    assert.equal(detail.disabledCount, 0)
    assert.equal(detail.skippedCount, 3)
    assert.equal(gateway.state.libraryAuth, 'Bearer virtual-key')
    assert.equal(gateway.state.libraryIfNoneMatch, '')
    const remote = detail.skills.find(row => row.name === 'remote-only')
    assert.ok(remote, '缺少 remote-only')
    assert.ok(remote.description.includes('Remote skill line one') && remote.description.includes('remote skill line two'))
    assert.equal(remote.whenToUse, '当需要远程示例时')
    assert.equal(remote.modelInvocable, true)
    assert.equal(remote.userInvocable, true)
    assert.equal(remote.fileCount, 2)
    const shared = detail.skills.find(row => row.name === 'shared-skill')
    assert.equal(shared.modelInvocable, false)
    assert.equal(shared.userInvocable, true)
    assert.equal(shared.fileCount, 1)
    assert.ok(detail.skills.every(row => row.enabled === true))
    assert.deepEqual(detail.skipped, [
      { name: 'broken-no-skill', reason: '缺少 SKILL.md' },
      { name: 'broken-frontmatter', reason: '缺少 YAML frontmatter' },
      { name: '', reason: '技能条目无效' },
    ])
    const freshCandidates = await provider.list()
    const remoteCandidate = freshCandidates.find(row => row.name === 'remote-only')
    const definition = await provider.get(remoteCandidate)
    assert.ok(definition, 'provider.get 没有返回定义')
    assert.equal(definition.content, '# Remote Only\n\nGateway body here.')
    assert.deepEqual(definition.metadata, { source: 'magpie' })
    assert.equal(definition.resourceBase.kind, 'opaque')
    assert.equal(definition.path, undefined)
    // Pure virtual: nothing written under DSH_HOME/skills or the profile patch.
    assert.equal(existsSync(join(virtualHome, 'skills')), false, '纯虚拟同步写了 DSH_HOME/skills')
    assert.equal((await readFile(join(virtualHome, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8')).trim(), '[]')
    // Conditional request: 304 with the cached ETag.
    gateway.state.libraryRequests = 0
    const cached = await callOp(virtualPlugin, 'skillSync', {})
    assert.equal(cached.notModified, true)
    assert.equal(gateway.state.libraryIfNoneMatch, '"virtual-1"')
    assert.equal(cached.skillCount, 2)
    // A changed ETag downloads again.
    gateway.state.libraryEtag = '"virtual-2"'
    const refreshed = await callOp(virtualPlugin, 'skillSync', {})
    assert.equal(refreshed.notModified, false)
    assert.equal(gateway.state.libraryIfNoneMatch, '"virtual-1"')
    assert.equal(refreshed.skillCount, 2)
    const status = await callOp(virtualPlugin, 'status')
    assert.equal(status.skillSync.skillCount, 2)
    assert.equal(status.skillSync.lastError, '')
    return `缓存 ${detail.skillCount} / 跳过 ${detail.skippedCount} / 304 命中`
  } finally {
    gateway.state.libraryEtag = '"lib-1"'
    gateway.state.librarySkills = null
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    if (prevProfile === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = prevProfile
  }
})

await check('同名 Skill 逐个选择本地优先/远程优先，只覆盖所选名称', async () => {
  const prevHome = process.env.DSH_HOME
  const prevProfile = process.env.DSH_PROFILE_DIR
  gateway.state.libraryEtag = '"conflict-1"'
  gateway.state.librarySkills = null
  try {
    const conflictHome = await makeHome({
      gateways: [{ id: 'gw-1', name: 'Conflict', baseUrl, apiKey: 'conflict-key', enabled: true }],
      gatewayState: {},
      refreshSeconds: 300,
      quotaSeconds: 120,
    })
    const conflictPlugin = await boot(conflictHome)
    const globalProvider = conflictPlugin.skills.providers.get('magpie-gateway')
    assert.ok(globalProvider, '没有全局 provider')
    conflictPlugin.skills.listRows = [
      { name: 'shared-skill', provider: 'filesystem', source: 'user-dsh' },
      { name: 'unrelated-local', provider: 'filesystem', source: 'user-dsh' },
      { name: 'remote-only', provider: 'magpie-gateway', source: 'magpie-gateway' },
    ]
    const listed = await callOp(conflictPlugin, 'skillList')
    assert.deepEqual(listed.conflicts, [
      { name: 'shared-skill', localProvider: 'filesystem', localSource: 'user-dsh', choice: 'local-first' },
    ])
    const agentA = conflictPlugin.addAgent('agent-a')
    assert.equal(agentA.layer.providers.has('magpie-gateway'), false)
    const chosen = await callOp(conflictPlugin, 'setSkillConflictChoice', { name: 'shared-skill', value: 'gateway-first' })
    assert.equal(chosen.skillSync.conflicts[0].choice, 'gateway-first')
    assert.equal(chosen.skillSync.activeAgentScopes, 1)
    const agentProvider = agentA.layer.providers.get('magpie-gateway')
    assert.ok(agentProvider, '活跃 agent 作用域没有注册覆盖 provider')
    const agentCandidates = await agentProvider.list()
    assert.deepEqual(agentCandidates.map(row => row.name), ['shared-skill'])
    assert.equal(agentCandidates[0].rank, 0)
    const agentDefinition = await agentProvider.get(agentCandidates[0])
    assert.equal(agentDefinition.content, '# Shared Skill\n\nGateway body.')
    assert.equal(agentDefinition.invocation.modelInvocable, false)
    // Global provider is still the low-priority layer with every skill.
    const globalList = await globalProvider.list()
    assert.deepEqual(globalList.map(row => row.name), ['remote-only', 'shared-skill'])
    assert.ok(globalList.every(row => row.rank === 1000))
    const saved = JSON.parse(await readFile(join(conflictHome, 'storages', 'magpie', 'settings.json'), 'utf8'))
    assert.deepEqual(saved.skillConflictChoices, { 'shared-skill': 'gateway-first' })
    // A new agent created after the choice receives the override too.
    const agentB = conflictPlugin.addAgent('agent-b')
    conflictPlugin.emit('agent/created', { agent: agentB })
    assert.ok(agentB.layer.providers.has('magpie-gateway'))
    const bCandidates = await agentB.layer.providers.get('magpie-gateway').list()
    assert.deepEqual(bCandidates.map(row => row.name), ['shared-skill'])
    // Switching this one name back to local-first removes every agent override.
    const localAgain = await callOp(conflictPlugin, 'setSkillConflictChoice', { name: 'shared-skill', value: 'local-first' })
    assert.equal(localAgain.skillSync.conflicts[0].choice, 'local-first')
    assert.equal(localAgain.skillSync.activeAgentScopes, 0)
    assert.equal(agentA.layer.providers.size, 0)
    assert.equal(agentB.layer.providers.size, 0)
    const savedLocal = JSON.parse(await readFile(join(conflictHome, 'storages', 'magpie', 'settings.json'), 'utf8'))
    assert.deepEqual(savedLocal.skillConflictChoices, {})
    // Disposed agents lose their override; disabling detaches all and hides the global list.
    await callOp(conflictPlugin, 'setSkillConflictChoice', { name: 'shared-skill', value: 'gateway-first' })
    assert.ok(agentA.layer.providers.has('magpie-gateway'))
    assert.ok(agentB.layer.providers.has('magpie-gateway'))
    conflictPlugin.emit('agent/disposed', { agent: agentA })
    assert.equal(agentA.layer.providers.has('magpie-gateway'), false)
    assert.ok(agentB.layer.providers.has('magpie-gateway'))
    const disabled = await callOp(conflictPlugin, 'setSkillSyncEnabled', { value: false })
    assert.equal(disabled.skillSync.enabled, false)
    assert.equal(disabled.skillSync.activeAgentScopes, 0)
    assert.equal(agentB.layer.providers.size, 0)
    assert.deepEqual(await globalProvider.list(), [])
    const savedDisabled = JSON.parse(await readFile(join(conflictHome, 'storages', 'magpie', 'settings.json'), 'utf8'))
    assert.equal(savedDisabled.skillSyncEnabled, false)
    const enabled = await callOp(conflictPlugin, 'setSkillSyncEnabled', { value: true })
    assert.equal(enabled.skillSync.enabled, true)
    assert.equal(enabled.skillSync.skillCount, 2)
    assert.equal((await globalProvider.list()).length, 2)
    assert.ok(agentB.layer.providers.has('magpie-gateway'), '重新启用后未恢复 agent 作用域覆盖')
    return '冲突 1 项，agent 作用域覆盖仅 shared-skill'
  } finally {
    gateway.state.libraryEtag = '"lib-1"'
    gateway.state.librarySkills = null
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    if (prevProfile === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = prevProfile
  }
})

await check('单个 Skill 启用开关：停用不注册且保留同名选择', async () => {
  const prevHome = process.env.DSH_HOME
  const prevProfile = process.env.DSH_PROFILE_DIR
  gateway.state.libraryEtag = '"toggle-1"'
  gateway.state.librarySkills = null
  try {
    const toggleHome = await makeHome({
      gateways: [{ id: 'gw-1', name: 'Toggle', baseUrl, apiKey: 'toggle-key', enabled: true }],
      gatewayState: {},
      refreshSeconds: 300,
      quotaSeconds: 120,
    })
    const togglePlugin = await boot(toggleHome)
    const globalProvider = togglePlugin.skills.providers.get('magpie-gateway')
    assert.ok(globalProvider, '没有全局 provider')
    const listed = await callOp(togglePlugin, 'skillList')
    assert.equal(listed.enabledCount, 2)
    assert.equal(listed.disabledCount, 0)
    assert.ok(listed.skills.every(row => row.enabled === true))
    const initialCandidates = await globalProvider.list()
    const sharedCandidate = initialCandidates.find(row => row.name === 'shared-skill')
    assert.ok(sharedCandidate, '缺少 shared-skill 候选')
    const agent = togglePlugin.addAgent('agent-toggle')
    await callOp(togglePlugin, 'setSkillConflictChoice', { name: 'shared-skill', value: 'gateway-first' })
    assert.equal(agent.layer.providers.has('magpie-gateway'), true, 'gateway-first 未附加 agent 覆盖')
    assert.deepEqual((await agent.layer.providers.get('magpie-gateway').list()).map(row => row.name), ['shared-skill'])
    // Disabling an unrelated skill keeps the remaining gateway-first agent override.
    const remoteOff = await callOp(togglePlugin, 'setSkillEnabled', { name: 'remote-only', enabled: false })
    assert.equal(remoteOff.skillSync.enabledCount, 1)
    assert.equal(remoteOff.skillSync.disabledCount, 1)
    assert.equal(remoteOff.skillSync.activeAgentScopes, 1)
    assert.deepEqual((await globalProvider.list()).map(row => row.name), ['shared-skill'])
    assert.deepEqual((await agent.layer.providers.get('magpie-gateway').list()).map(row => row.name), ['shared-skill'])
    const savedRemoteOff = JSON.parse(await readFile(join(toggleHome, 'storages', 'magpie', 'settings.json'), 'utf8'))
    assert.deepEqual(savedRemoteOff.skillDisabled, { 'remote-only': true })
    const remoteOn = await callOp(togglePlugin, 'setSkillEnabled', { name: 'remote-only', enabled: true })
    assert.equal(remoteOn.skillSync.enabledCount, 2)
    assert.equal(remoteOn.skillSync.disabledCount, 0)
    assert.equal(remoteOn.skillSync.activeAgentScopes, 1)
    // Disable the gateway-first skill: no registration, agent override detached, choice kept.
    const sharedOff = await callOp(togglePlugin, 'setSkillEnabled', { name: 'shared-skill', enabled: false })
    assert.equal(sharedOff.skillSync.enabledCount, 1)
    assert.equal(sharedOff.skillSync.disabledCount, 1)
    assert.equal(sharedOff.skillSync.activeAgentScopes, 0)
    assert.equal(agent.layer.providers.has('magpie-gateway'), false)
    assert.deepEqual((await globalProvider.list()).map(row => row.name), ['remote-only'])
    assert.equal(await globalProvider.get(sharedCandidate), undefined, '停用的 Skill 仍能通过旧 candidate 读取')
    const afterSharedOff = await callOp(togglePlugin, 'skillList')
    assert.equal(afterSharedOff.skills.find(row => row.name === 'shared-skill').enabled, false)
    assert.equal(afterSharedOff.skills.find(row => row.name === 'remote-only').enabled, true)
    const savedSharedOff = JSON.parse(await readFile(join(toggleHome, 'storages', 'magpie', 'settings.json'), 'utf8'))
    assert.deepEqual(savedSharedOff.skillDisabled, { 'shared-skill': true })
    assert.deepEqual(savedSharedOff.skillConflictChoices, { 'shared-skill': 'gateway-first' })
    // Re-enabling restores the gateway-first agent override and cleans the stored flag.
    const sharedOn = await callOp(togglePlugin, 'setSkillEnabled', { name: 'shared-skill', enabled: true })
    assert.equal(sharedOn.skillSync.enabledCount, 2)
    assert.equal(sharedOn.skillSync.disabledCount, 0)
    assert.equal(sharedOn.skillSync.activeAgentScopes, 1)
    assert.deepEqual((await globalProvider.list()).map(row => row.name), ['remote-only', 'shared-skill'])
    assert.ok(agent.layer.providers.has('magpie-gateway'))
    assert.deepEqual((await agent.layer.providers.get('magpie-gateway').list()).map(row => row.name), ['shared-skill'])
    const savedOn = JSON.parse(await readFile(join(toggleHome, 'storages', 'magpie', 'settings.json'), 'utf8'))
    assert.deepEqual(savedOn.skillDisabled, {})
    assert.deepEqual(savedOn.skillConflictChoices, { 'shared-skill': 'gateway-first' })
    let missing = ''
    try {
      await callOp(togglePlugin, 'setSkillEnabled', { name: 'no-such-skill', enabled: false })
    } catch (error) {
      missing = error.message
    }
    assert.match(missing, /没有这个 Skill：no-such-skill/)
    let badFlag = ''
    try {
      await callOp(togglePlugin, 'setSkillEnabled', { name: 'shared-skill', enabled: 'yes' })
    } catch (error) {
      badFlag = error.message
    }
    assert.match(badFlag, /未知的 Skill 启用开关/)
    return '停用不注册，重新启用恢复同名覆盖'
  } finally {
    gateway.state.libraryEtag = '"lib-1"'
    gateway.state.librarySkills = null
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    if (prevProfile === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = prevProfile
  }
})

gateway.server.close()
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} failed`)
process.exit(failures === 0 ? 0 : 1)