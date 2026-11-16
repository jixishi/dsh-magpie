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

function startGateway() {
  const state = { calls: 0, lastAuth: '' }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    state.calls += 1
    state.lastAuth = String(req.headers.authorization || '')
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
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
      send(200, { servers: [{ name: 'search', title: 'Search', path: '/mcp/magpie/search' }] })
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

/** Boot the plugin against a home and capture what it registered. */
async function boot(home, config = {}) {
  process.env.DSH_HOME = home
  process.env.DSH_PROFILE_DIR = join(home, 'profiles', 'desktop')

  const captured = { providers: [], routes: new Map(), settings: createPiAiSettings(), credentials: createCredentialStore() }
  const noop = () => {}
  const { apply } = await import(`../lib/index.js?host=${Math.random()}`)

  apply({
    logger: { info: noop, warn: noop, error: noop },
    // The plugin resolves its host seams through `ctx.get(name)`.
    get: name => {
      if (name === 'settings') return captured.settings
      if (name === 'credentials') return captured.credentials
      if (name === 'llm') return captured.llm
      if (name === 'attachments') return undefined
      return undefined
    },
    emit: noop,
    effect: fn => { const c = fn(); return typeof c === 'function' ? c : noop },
    inject: (names, fn) => {
      const child = {
        get: name => (name === 'webServer' ? { register: spec => captured.routes.set(spec.path, spec) } : undefined),
        effect: inner => { const c = inner(); return typeof c === 'function' ? c : noop },
      }
      if (Array.isArray(names) && names.includes('webServer')) fn(child)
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
  ],
  gatewayState: {},
  refreshSeconds: 300,
  quotaSeconds: 120,
})
const plugin = await boot(home)

await check('只有启用的网吧写成 llm-pi-ai 路由', () => {
  assert.deepEqual(Object.keys(plugin.settings.value.providers), ['dsh-magpie-gw-1'])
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
  assert.equal(status.gateways.length, 2)
  for (const row of status.gateways) {
    assert.equal(row.apiKey, undefined, 'status 回显了密钥')
    assert.equal(typeof row.keyConfigured, 'boolean')
  }
  const first = status.gateways.find(row => row.id === 'gw-1')
  assert.equal(first.displayName, 'Magpie-Starss')
  assert.equal(first.adminUrl, consoleUrl)
  assert.equal(first.keyConfigured, true)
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

await check('额度卡不会被误当成「窗口」一屏铺开', async () => {
  const value = await callOp(plugin, 'quota')
  const row = value.gateways.find(g => g.id === 'gw-1')
  const names = row.cards.map(c => c.name)
  assert.ok(names.every(n => n !== '窗口'), '卡片名仍然是「窗口」')
  assert.ok(names.includes('Kiro'))
  return names.join(', ')
})

await check('MCP 列表按网关读取', async () => {
  const value = await callOp(plugin, 'mcpList', { gatewayId: 'gw-1' })
  assert.equal(value.servers.length, 1)
  assert.equal(value.gatewayId, 'gw-1')
  assert.match(value.servers[0].url, /\/mcp\/magpie\/search$/)
  return value.servers[0].url
})

await check('MCP 同步写入 mcp-client 行，不覆盖别人的行', async () => {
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
  assert.ok(value.added.length > 0, '没有写入任何行')
  const text = await readFile(patchPath, 'utf8')
  assert.match(text, /magpie-mcp-search/)
  assert.match(text, /foreign-mcp/, '把别人的行弄丢了')
  return `added ${value.added.length}`
})

await check('saveGateway 增删改与启用开关都在真实回执里', async () => {
  let status = await callOp(plugin, 'saveGateway', { name: 'Second', baseUrl, apiKey: 'k2', enabled: true })
  assert.equal(status.gateways.length, 3)
  const created = status.gateways.find(g => g.name === 'Second')
  assert.ok(created, '新增的网关没出现')
  assert.equal(created.enabled, true)
  assert.equal(created.keyConfigured, true)

  status = await callOp(plugin, 'setGatewayEnabled', { id: created.id, enabled: false })
  assert.equal(status.gateways.find(g => g.id === created.id).enabled, false)

  status = await callOp(plugin, 'removeGateway', { id: created.id })
  assert.equal(status.gateways.length, 2)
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
  assert.match(text, /magpie-mcp-search/, 'MCP 行没有自动写入')
  assert.match(text, /@deepseek-ai\/dsh-mcp-client/, '没有写成 mcp-client 行')

  // Provisioning happens once: saving again must not duplicate the row.
  await callOp(fresh, 'saveGateway', { id: 'gw-1', name: 'Auto' })
  const again = await readFile(patchPath, 'utf8')
  const occurrences = again.split('magpie-mcp-search').length - 1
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

gateway.server.close()
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} failed`)
process.exit(failures === 0 ? 0 : 1)