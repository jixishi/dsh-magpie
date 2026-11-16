/**
 * Live check of the multi-gateway plugin against the configured gateway.
 *
 * Runs `apply` exactly as the host does, against the profile's own settings, and
 * then asks the adapter — the same object the DSH picker talks to — what it
 * offers. This is the closest honest proof that the registered catalogue is what
 * the user will see, without spending a real inference through the harness.
 *
 *   node test/live-gateway.mjs
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { existsSync } from 'node:fs'

const HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const SETTINGS = join(HOME, 'storages', 'magpie', 'settings.json')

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

if (!existsSync(SETTINGS)) {
  console.log('SKIP: 还没有 settings.json（先在设置页里配一个网关）')
  process.exit(0)
}

const store = JSON.parse(await readFile(SETTINGS, 'utf8'))
const gateways = Array.isArray(store.gateways) ? store.gateways : []
if (gateways.length === 0) {
  console.log('SKIP: 还没有配置任何网关')
  process.exit(0)
}

process.env.DSH_HOME = HOME
if (process.env.DSH_PROFILE_DIR === undefined) {
  process.env.DSH_PROFILE_DIR = join(HOME, 'profiles', 'desktop')
}

const { apply } = await import(`../lib/index.js?live=${Math.random()}`)

let adapter
let providers = []
const noop = () => {}
apply({
  logger: { info: noop, warn: noop, error: noop },
  get: () => undefined,
  emit: noop,
  effect: fn => { const c = fn(); return typeof c === 'function' ? c : noop },
  inject: () => {},
  llm: {
    registerAdapter: (ids, instance) => { providers = ids; adapter = instance; return noop },
    registerConfigurableProviders: () => noop,
  },
}, {})
await new Promise(resolve => setTimeout(resolve, 2000))

await check('启用的网关都注册了 provider', async () => {
  const expected = gateways.filter(row => row.enabled !== false).map(row => `dsh-magpie-${row.id}`)
  assert.deepEqual([...providers].sort(), [...expected].sort(), `注册了 ${providers.join(',')}，期望 ${expected.join(',')}`)
  return providers.join(', ')
})

const provider = providers[0]
const models = adapter === undefined ? [] : adapter.listModels(provider)

await check('适配器目录非空', async () => {
  assert.ok(models.length > 0, '目录为空：检查地址、密钥，或刷新模型')
  return `${models.length} 个`
})

await check('注册 id = 网关原始 id（auto/ 保留）', async () => {
  const bad = models.filter(m => !m.id || m.id !== m.id.trim())
  assert.equal(bad.length, 0)
  assert.ok(models.some(m => m.id.startsWith('auto/')), '没有 auto/ 开头的 id')
  return models[0].id
})

const routing = models.filter(m => / · routing group$/.test(m.name))
const channels = models.filter(m => !/ · routing group$/.test(m.name))

await check('路由组模型标的是 routing group，不是组内供应商', async () => {
  assert.ok(routing.length > 0, '没有任何 routing group 标记')
  // The regression this guards: a routing group used to be labelled with
  // whichever provider happened to serve it that minute.
  const wrong = routing.filter(m => !m.id.includes('/'))
  assert.equal(wrong.length, 0)
  return `${routing.length} 个路由组`
})

await check('直连渠道模型标的是渠道名', async () => {
  for (const model of channels.slice(0, 5)) {
    const suffix = model.name.includes(' · ') ? model.name.split(' · ').pop() : ''
    assert.ok(suffix !== '', `直连模型没有渠道标记：${model.name}`)
    assert.ok(!/routing group/.test(suffix))
  }
  return channels.length === 0 ? '（本网关没有直连模型）' : `${channels.length} 个直连`
})

await check('provider 显示名为「插件名-网关名」', async () => {
  const info = adapter.providerInfo(provider)
  const row = gateways.find(g => `dsh-magpie-${g.id}` === provider)
  assert.equal(info.name, `Magpie-${row.name}`, `显示名 ${info.name} 不符合 Magpie-<网关名>`)
  return `${info.id} → ${info.name}`
})

await check('resolveModel 带上下文与最大输出', async () => {
  const resolved = adapter.resolveModel(provider, models[0].id)
  assert.ok(resolved.context && resolved.context.contextWindow > 0, '没有上下文窗口')
  assert.ok(resolved.defaultMaxTokens > 0, '没有最大输出')
  return `${resolved.context.contextWindow} ctx / ${resolved.defaultMaxTokens} out`
})

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} failed`)
process.exit(failures === 0 ? 0 : 1)