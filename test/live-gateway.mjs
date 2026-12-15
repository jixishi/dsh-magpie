/**
 * Live check of the multi-gateway plugin against the configured gateway.
 *
 * Runs `apply` exactly as the host does, against the profile's own settings,
 * with in-memory settings/credentials seams (test/fake-llm-pi-ai.mjs), and
 * checks the `llm-pi-ai` routes the plugin would publish. This is the closest
 * honest proof that the registered catalogue is what the user will see,
 * without spending a real inference through the harness or touching the real
 * settings document.
 *
 *   node test/live-gateway.mjs
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { existsSync } from 'node:fs'
import { createPiAiSettings, createCredentialStore } from './fake-llm-pi-ai.mjs'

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
const settings = createPiAiSettings()
const credentials = createCredentialStore()
const noop = () => {}

apply({
  logger: { info: noop, warn: noop, error: noop },
  get: name => {
    if (name === 'settings') return settings
    if (name === 'credentials') return credentials
    return undefined
  },
  emit: noop,
  effect: fn => { const cleanup = fn(); return typeof cleanup === 'function' ? cleanup : noop },
  inject: noop,
}, {})

const expected = gateways.filter(row => row.enabled !== false).map(row => `dsh-magpie-${row.id}`)
const deadline = Date.now() + 15000
while (Date.now() < deadline) {
  const keys = Object.keys(settings.value.providers || {})
  if (expected.every(id => keys.includes(id))) break
  await new Promise(resolve => setTimeout(resolve, 200))
}

const providers = settings.value.providers || {}

await check('启用的网关都写成了 llm-pi-ai 路由', async () => {
  assert.deepEqual(Object.keys(providers).sort(), [...expected].sort(), `写入了 ${Object.keys(providers).join(',')}，期望 ${expected.join(',')}`)
  return Object.keys(providers).join(', ')
})

const provider = expected[0]
const route = provider === undefined ? undefined : providers[provider]
const models = route === undefined ? [] : (route.models || [])

await check('路由协议与显示名符合契约', async () => {
  assert.ok(route, '没有路由：' + provider)
  assert.equal(route.api, 'openai-completions')
  const row = gateways.find(g => `dsh-magpie-${g.id}` === provider)
  assert.equal(route.displayName, `Magpie-${row.name}`)
  return `${route.displayName} / ${route.api}`
})

await check('密钥只以引用名写进路由，值在凭据存储里', async () => {
  assert.match(route.apiKeyEnv, /^MAGPIE_[A-Z0-9_]+_API_KEY$/)
  assert.ok(!JSON.stringify(settings.value).includes(String(gateways.find(g => `dsh-magpie-${g.id}` === provider)?.apiKey || '')), '路由文档里出现了明文密钥')
  const resolved = await credentials.resolve(route.apiKeyEnv)
  assert.ok(resolved && typeof resolved.value === 'string' && resolved.value !== '', '凭据存储里没有对应密钥')
  return route.apiKeyEnv
})

await check('目录非空且 id 保留网关原始值（auto/ 不剥离）', async () => {
  assert.ok(models.length > 0, '目录为空：检查地址、密钥，或刷新模型')
  const bad = models.filter(m => !m.id || m.id !== m.id.trim())
  assert.equal(bad.length, 0)
  return `${models.length} 个`
})

const routing = models.filter(m => / · routing group$/.test(m.name || ''))
const channels = models.filter(m => !/ · routing group$/.test(m.name || ''))

await check('路由组模型标的是 routing group，不是组内供应商', async () => {
  assert.ok(routing.length > 0, '没有任何 routing group 标记')
  const wrong = routing.filter(m => !m.id.includes('/'))
  assert.equal(wrong.length, 0)
  return `${routing.length} 个路由组`
})

await check('直连渠道模型标的是渠道名', async () => {
  for (const model of channels.slice(0, 5)) {
    const suffix = String(model.name || '').includes(' · ') ? String(model.name).split(' · ').pop() : ''
    assert.ok(suffix !== '', `直连模型没有渠道标记：${model.name}`)
    assert.ok(!/routing group/.test(suffix))
  }
  return channels.length === 0 ? '（本网关没有直连模型）' : `${channels.length} 个直连`
})

await check('模型带上下文窗口、最大输出与输入模态', async () => {
  const first = models[0]
  assert.ok(typeof first.contextWindow === 'number' && first.contextWindow > 0, '没有上下文窗口')
  assert.ok(typeof first.maxTokens === 'number' && first.maxTokens > 0, '没有最大输出')
  assert.ok(Array.isArray(first.input) && first.input.length > 0, '没有输入模态')
  return `${first.contextWindow} ctx / ${first.maxTokens} out / ${first.input.join('+')}`
})

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
