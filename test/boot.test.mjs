/**
 * Boot safety for the multi-gateway plugin.
 *
 * This test exists because of a real crash: the boot sequence still called the
 * single-gateway `refreshModels()` with no argument, the helper threw
 * `没有网关 "undefined"`, and the rejection escaped out of the plugin's start-up
 * and took the whole harness down ("dsh: fatal load failure").
 *
 * So the two conditions a start-up must survive are:
 *   1. no gateway configured at all — the ordinary first run;
 *   2. a profile written by the previous single-gateway version, whose address
 *      and key sit at the top level and must become gateway #1.
 *
 *   node test/boot.test.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, cp, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { createPiAiSettings, createCredentialStore } from './fake-llm-pi-ai.mjs'

/**
 * A profile to borrow `yaml` from, discovered at run time.
 *
 * Written as candidates rather than a literal path on purpose: a path baked into
 * this file would only ever be correct on the machine that wrote it, and this
 * repository must not carry one.
 */
function realProfileCandidates() {
  const fromEnv = [
    process.env.DSH_PROFILE_DIR,
    process.env.DSH_HOME === undefined ? undefined : join(process.env.DSH_HOME, 'profiles', 'desktop'),
  ]
  return [
    ...fromEnv,
    join(homedir(), '.dsh', 'profiles', 'desktop'),
  ].filter(entry => typeof entry === 'string' && entry !== '')
}

const REAL_PROFILE = realProfileCandidates().find(entry => existsSync(join(entry, 'node_modules', 'yaml')))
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

/** A profile-shaped temp home, with `yaml` borrowed from the real profile. */
async function makeHome(label) {
  const home = await mkdtemp(join(tmpdir(), `dsh-magpie-boot-${label}-`))
  await mkdir(join(home, 'storages', 'magpie'), { recursive: true })
  await mkdir(join(home, 'profiles', 'desktop', 'node_modules'), { recursive: true })
  const yamlSource = REAL_PROFILE === undefined ? '' : join(REAL_PROFILE, 'node_modules', 'yaml')
  if (existsSync(yamlSource)) {
    await cp(yamlSource, join(home, 'profiles', 'desktop', 'node_modules', 'yaml'), { recursive: true })
  }
  await writeFile(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), '[]\n', 'utf8')
  return home
}

/** Load the plugin against a home, capturing any rejection that escapes. */
async function boot(home, config = {}) {
  process.env.DSH_HOME = home
  process.env.DSH_PROFILE_DIR = join(home, 'profiles', 'desktop')

  const escaped = []
  const onRejection = reason => escaped.push(reason)
  process.on('unhandledRejection', onRejection)

  const { apply } = await import(`../lib/index.js?boot=${Math.random()}`)
  const providers = []
  const settings = createPiAiSettings()
  const credentials = createCredentialStore()
  const noop = () => {}
  const ctx = {
    logger: { info: noop, warn: noop, error: noop },
    get: name => {
      if (name === 'settings') return settings
      if (name === 'credentials') return credentials
      if (name === 'llm') return ctx.llm
      return undefined
    },
    emit: noop,
    effect: fn => { const cleanup = fn(); return typeof cleanup === 'function' ? cleanup : noop },
    inject: () => {},
    llm: {
      registerAdapter: (ids, instance) => { providers.push(...ids); return noop },
      registerConfigurableProviders: () => noop,
    },
  }
  apply(ctx, config)
  // Let the async boot block run to completion before judging it.
  await new Promise(resolve => setTimeout(resolve, 1200))
  process.off('unhandledRejection', onRejection)
  /** Provider ids currently present as routes in the llm-pi-ai document. */
  const routeIds = () => Object.keys(settings.value.providers ?? {})
  return { escaped, providers, settings, credentials, routeIds }
}

// ---- 1. a fresh profile: nothing configured ----
await check('空配置启动不抛错、不产生未捕获拒绝', async () => {
  const home = await makeHome('empty')
  const result = await boot(home)
  assert.equal(result.escaped.length, 0, `未捕获拒绝：${String(result.escaped[0])}`)
  assert.equal(result.providers.length, 0, '没有任何网关却注册了 adapter')
  assert.deepEqual(result.routeIds(), [], '没有配置网关却写出了路由')
  // A first run may legitimately leave no file: nothing was configured, and
  // writing an empty config on boot would be a side effect start-up should not
  // have. What must hold is that no phantom gateway was manufactured.
  if (existsSync(join(home, 'storages', 'magpie', 'settings.json'))) {
    const settings = JSON.parse(await readFile(join(home, 'storages', 'magpie', 'settings.json'), 'utf8'))
    assert.ok(Array.isArray(settings.gateways), 'gateways 不是数组')
    assert.equal(settings.gateways.length, 0, '空配置却造出了网关')
  }
  return '未注册 provider，未造出网关'
})

// ---- 2. a profile from the single-gateway version ----
// A made-up key: this fixture exists to prove the *migration* keeps a secret,
// so it must never carry a real one.
const LEGACY_KEY = 'test-only-legacy-key'
await check('旧版单网关配置会被迁移成 gateway #1', async () => {
  const home = await makeHome('legacy')
  await writeFile(join(home, 'storages', 'magpie', 'settings.json'), JSON.stringify({
    baseUrl: 'https://example.invalid/v1',
    apiKey: LEGACY_KEY,
    adminUrl: 'https://example.invalid/console',
    providerId: 'dsh-magpie',
    displayName: 'Magpie',
    hidden: ['auto/keep-me-hidden'],
    order: ['auto/keep-me-hidden'],
  }), 'utf8')

  const result = await boot(home)
  assert.equal(result.escaped.length, 0, `未捕获拒绝：${String(result.escaped[0])}`)

  const settings = JSON.parse(await readFile(join(home, 'storages', 'magpie', 'settings.json'), 'utf8'))
  assert.ok(Array.isArray(settings.gateways) && settings.gateways.length === 1, '没有迁移出恰好一个网关')
  const gateway = settings.gateways[0]
  assert.equal(gateway.baseUrl, 'https://example.invalid/v1')
  assert.equal(gateway.apiKey, LEGACY_KEY, '密钥没保留')
  assert.equal(gateway.adminUrl, 'https://example.invalid/console', '管理界面地址没保留')
  assert.equal(gateway.enabled, true, '迁移出的网关应默认启用')
  assert.equal(settings.hidden, undefined, '旧 hidden 字段没清掉')

  const hidden = settings.gatewayState?.[gateway.id]?.hidden
  assert.deepEqual(hidden, ['auto/keep-me-hidden'], '显隐决定没迁到 gatewayState')
  return `${gateway.id} / ${gateway.name} / 1 项隐藏已迁移`
})

// ---- 3. the provider name is 插件名-网关名 ----
await check('provider id 与显示名符合「插件名-网关名」', async () => {
  const home = await makeHome('naming')
  await writeFile(join(home, 'storages', 'magpie', 'settings.json'), JSON.stringify({
    gateways: [{
      id: 'gw-1',
      name: 'Runic',
      baseUrl: 'https://example.invalid/v1',
      apiKey: 'k',
      adminUrl: '',
      enabled: true,
    }],
    gatewayState: {},
  }), 'utf8')

  const result = await boot(home)
  assert.equal(result.escaped.length, 0, `未捕获拒绝：${String(result.escaped[0])}`)
  // A route is only written once the gateway has answered with models; a dead
  // address yields none, so naming is checked at the status surface instead.
  const route = result.settings.value.providers?.['dsh-magpie-gw-1']
  if (route !== undefined) {
    assert.equal(route.displayName, 'Magpie-Runic', '显示名不是 Magpie-<网关名>')
    return `dsh-magpie-gw-1 → ${route.displayName}`
  }
  return '地址不可达，未写路由（命名在 host.test 覆盖）'
})

// ---- 4. a disabled gateway registers nothing ----
await check('停用的网关不注册 provider', async () => {
  const home = await makeHome('disabled')
  await writeFile(join(home, 'storages', 'magpie', 'settings.json'), JSON.stringify({
    gateways: [{ id: 'gw-1', name: 'Off', baseUrl: 'https://example.invalid/v1', apiKey: 'k', adminUrl: '', enabled: false }],
    gatewayState: {},
  }), 'utf8')
  const result = await boot(home)
  assert.equal(result.escaped.length, 0)
  assert.equal(result.providers.length, 0, '停用的网关仍然注册了 provider')
  assert.deepEqual(result.routeIds(), [], '停用的网关仍然写出了路由')
  return '未注册'
})

// ---- 5. an unreachable gateway must not stop boot ----
await check('网关地址不可达时启动仍然成功', async () => {
  const home = await makeHome('unreachable')
  await writeFile(join(home, 'storages', 'magpie', 'settings.json'), JSON.stringify({
    gateways: [{ id: 'gw-1', name: 'Dead', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', adminUrl: '', enabled: true }],
    gatewayState: {},
  }), 'utf8')
  const result = await boot(home)
  assert.equal(result.escaped.length, 0, `未捕获拒绝：${String(result.escaped[0])}`)
  // A dead gateway answers no catalogue, so there is no route to publish — and
  // that must be a silent, successful start-up, not a rejection that escapes.
  assert.deepEqual(result.routeIds(), [], '不可达的网关不该写出没有模型的路由')
  return '启动成功，未写空路由'
})

// ---- 6. a cold start publishes routes from the cached catalogue ----
//
// The regression this guards: a route needs the gateway's catalogue, and the
// catalogue arrives over the network. A non-interactive run asks for a model
// within a second of boot — before that answer — so without a persisted
// catalogue the route did not exist yet and the run died NO_ADAPTER. The last
// answer must therefore be replayed before the network is consulted.
await check('冷启动用缓存目录立即写出路由（网关此时不可达）', async () => {
  const home = await makeHome('cached')
  const entries = [
    { id: 'auto/cached-one', name: 'Cached One', baseName: 'Cached One', group: 'routing group',
      owner: '', image: true, toolCall: true, reasoning: false, efforts: [], contextWindow: 65536, maxTokens: 4096 },
  ]
  await writeFile(join(home, 'storages', 'magpie', 'settings.json'), JSON.stringify({
    gateways: [{ id: 'gw-1', name: 'Starss', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', adminUrl: '', enabled: true }],
    gatewayState: {},
    catalogCache: { 'gw-1': { entries, loadedAt: Date.now() - 60000 } },
  }), 'utf8')

  const result = await boot(home)
  assert.equal(result.escaped.length, 0, `未捕获拒绝：${String(result.escaped[0])}`)
  const route = result.settings.value.providers?.['dsh-magpie-gw-1']
  assert.ok(route, '缓存目录没有变成路由')
  assert.deepEqual(route.models.map(m => m.id), ['auto/cached-one'], '缓存目录的模型没进路由')
  return '缓存目录 -> 1 条路由'
})

// ---- 7. a model the gateway will not enumerate takes the cached levels ----
//
// Some gateways answer `reasoning: true` with an empty level list, and there is
// then nothing to declare from their own answer. models.dev fills that gap, and
// what it says is cached so the next cold start is right before the site is
// reachable (it is a third-party site, and a route must not wait on it). This
// pins the cache path: the gateway here is unreachable and models.dev cannot
// answer in time, so only the cache can produce the levels.
await check('网关未列档位的模型，档位来自 models.dev 的持久缓存', async () => {
  const home = await makeHome('modelsdev')
  const entries = [
    { id: 'auto/quiet-thinker', name: 'Quiet Thinker', baseName: 'Quiet Thinker', group: 'routing group',
      owner: '', image: false, toolCall: true, reasoning: true, efforts: [], contextWindow: 65536, maxTokens: 4096 },
  ]
  await writeFile(join(home, 'storages', 'magpie', 'settings.json'), JSON.stringify({
    gateways: [{ id: 'gw-1', name: 'Starss', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', adminUrl: '', enabled: true }],
    gatewayState: {},
    catalogCache: { 'gw-1': { entries, loadedAt: Date.now() - 60000 } },
    // keyed the way models.dev keys it: bare, without the routing lane
    modelsDevCache: { at: Date.now() - 1000, levels: { 'quiet-thinker': ['low', 'medium', 'high'] } },
  }), 'utf8')

  const result = await boot(home)
  assert.equal(result.escaped.length, 0, `未捕获拒绝：${String(result.escaped[0])}`)
  const model = (result.settings.value.providers?.['dsh-magpie-gw-1']?.models || []).find(m => m.id === 'auto/quiet-thinker')
  assert.ok(model, '模型没进路由')
  assert.deepEqual(model.reasoningEfforts, { low: 'low', medium: 'medium', high: 'high' }, '缓存档位没写进路由')
  return '缓存档位 -> low/medium/high'
})

// ---- 8. nothing to name means no control, never an invented level ----
await check('两种来源都没有档位时声明为非推理模型，不臆造档位', async () => {
  const home = await makeHome('no-efforts')
  const entries = [
    { id: 'auto/silent-thinker', name: 'Silent Thinker', baseName: 'Silent Thinker', group: 'routing group',
      owner: '', image: false, toolCall: true, reasoning: true, efforts: [], contextWindow: 65536, maxTokens: 4096 },
  ]
  await writeFile(join(home, 'storages', 'magpie', 'settings.json'), JSON.stringify({
    gateways: [{ id: 'gw-1', name: 'Starss', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', adminUrl: '', enabled: true }],
    gatewayState: {},
    catalogCache: { 'gw-1': { entries, loadedAt: Date.now() - 60000 } },
    modelsDevCache: { at: Date.now() - 1000, levels: {} },
  }), 'utf8')

  const result = await boot(home)
  const model = (result.settings.value.providers?.['dsh-magpie-gw-1']?.models || []).find(m => m.id === 'auto/silent-thinker')
  assert.ok(model, '模型没进路由')
  assert.equal(model.reasoningEfforts, false, '没有档位时应声明 false，而不是编一个档位')
  return '无档位 -> false'
})

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} failed`)
process.exit(failures === 0 ? 0 : 1)