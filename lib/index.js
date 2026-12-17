/**
 * dsh-magpie — host half.
 *
 * One row, one job: make a Magpie gateway a first-class model provider in
 * DeepSeek Harness, and give the picker the three things the gateway knows that
 * DSH does not — what a model is really called there, what the key has left,
 * and which MCP servers the gateway itself serves.
 *
 *   1. **Models.** `GET /v1/models` is the only catalogue, and its ids are
 *      used verbatim — `auto/deepseek-v4.1-flash` is both the id DSH shows and
 *      the id the gateway bills and routes on. The catalogue is published as a
 *      *route* on DSH's own generic OpenAI-compatible provider, so the harness
 *      builds and sends the request itself (see the provider-routes block in
 *      `applyInner`); this plugin writes no transport code.
 *   2. **Visibility and order** are display decisions kept in this plugin's own
 *      settings document, never in another plugin's config: hiding a model
 *      cannot break a session that already uses it, because routing is by id.
 *      They take effect by rewriting the route's model list, which is the same
 *      list the picker reads.
 *   3. **Quota** is read from the gateway's own `/v1/magpie/*` status routes and
 *      cached; the browser half only reads the cache.
 *   4. **MCP.** The gateway answers `GET /v1/magpie/mcp` with the servers it
 *      serves. Those become ordinary `@deepseek-ai/dsh-mcp-client` rows in the
 *      profile's own patch layer, so they are managed, toggled and reloaded by
 *      the same machinery as every other MCP server.
 *
 * The browser half reaches all of it through the same-origin route
 * `/dsh-magpie/api` (see docs/CONTRACT.md); it never touches the filesystem and
 * never holds the gateway key itself.
 */
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import fs from 'node:fs/promises'

const require = createRequire(import.meta.url)

/**
 * The config schema builder.
 *
 * Resolved the same way `yaml` is: an installed copy finds it beside itself,
 * a linked checkout falls back to the profile. A missing schemastery only
 * costs the row its editable card, so it degrades instead of failing to load.
 */
let z
try {
  z = require('@deepseek-ai/schemastery').default ?? require('@deepseek-ai/schemastery')
} catch {
  try {
    const fromProfile = String(process.env.DSH_PROFILE_DIR || '').trim()
    const spec = fromProfile === ''
      ? ''
      : join(fromProfile, 'node_modules', '@deepseek-ai', 'schemastery')
    z = spec === '' ? undefined : require(spec).default ?? require(spec)
  } catch {
    z = undefined
  }
}

/**
 * A schema-shaped passthrough for hosts without schemastery.
 *
 * A schemastery schema is *callable*: the loader invokes `Config(value)` and
 * expects the resolved value back. So the fallback must be a function, not an
 * object with a `validate` method — nothing is validated, which is the honest
 * behaviour when no schema builder exists, and the row still activates.
 */
const anyConfig = value => value

export const name = 'dsh-magpie'

/** `llm` owns the catalogue; `fs`/`timer` are conveniences, never required. */
export const inject = ['llm']

const PROVIDER_DEFAULT = 'dsh-magpie'
const DISPLAY_DEFAULT = 'Magpie'
const BASEURL_DEFAULT = 'http://127.0.0.1:3425'
const RATE_SEPARATOR = ' · '
// The wording the gateway itself uses for a model served through a routing
// lane. Using its words keeps one vocabulary across the gateway console, this
// plugin's picker labels and its settings page.
const ROUTING_MARKER = 'routing group'
const STRENGTH_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']

/**
 * The row's config schema.
 *
 * `Config` is what makes the row addressable at all: Settings → Models lists a
 * provider by reading this schema, and its editor writes through it. The fields
 * are deliberately the ones a first run must answer — where the gateway is and
 * which key it takes — plus the two cosmetic values a deployment may want to
 * fix. Everything the settings page can change later lives in the plugin's own
 * storage document, because it is runtime state, not configuration.
 */
const configSpec = () => ({
  providerId: z.string().default(PROVIDER_DEFAULT).description({ zh: '注册进 DSH 的 provider 名称', en: 'Provider id registered in DSH' }),
  displayName: z.string().default(DISPLAY_DEFAULT).description({ zh: '模型选择器里的分组标题', en: 'Group title in the model picker' }),
  baseUrl: z.string().default(BASEURL_DEFAULT).description({ zh: '网关地址，可带或不带版本段（如 /v1）', en: 'Gateway URL, with or without the version segment (e.g. /v1)' }),
  apiKey: z.string().role('secret').default('').description({ zh: '网关密钥', en: 'Gateway key' }),
  adminUrl: z.string().default('').description({ zh: '旧版单网关管理界面地址（仅用于旧配置迁移）', en: 'Legacy single-gateway admin URL (migration only)' }),
  refreshSeconds: z.number().default(300).description({ zh: '模型目录刷新间隔（秒）', en: 'Model catalog refresh interval (seconds)' }),
  quotaSeconds: z.number().default(120).description({ zh: '额度刷新间隔（秒）', en: 'Quota refresh interval (seconds)' }),
  webSearchMode: z.union(['replace', 'register']).default('replace').description({ zh: '原生网页搜索桥接模式：replace=替代 DSH 原生 web_search/web_fetch，register=仅注册 provider', en: 'Native web search bridge mode: replace = replace DSH native web_search/web_fetch, register = register provider only' }),
  skillSyncEnabled: z.boolean().default(true).description({ zh: '是否把网关 Library 的 Skill 以纯虚拟方式同步进 DSH（不落盘，只注册 SKILL.md 正文）', en: 'Sync gateway Library skills virtually into DSH (no files written; only SKILL.md text is registered)' }),
})

/**
 * The row's schema, or a passthrough when schemastery is unavailable.
 *
 * Built lazily on purpose: calling `z.string()` at module scope would throw on
 * import in any composition without schemastery, taking the adapter down with
 * it. A missing schema builder costs the row its editable card and nothing
 * else, so the fallback is silence rather than failure.
 */
export const Config = (() => {
  if (z === undefined) return anyConfig
  try {
    const schema = z.object(configSpec())
    // Prove the shape before handing it over: a schema builder that answers
    // something the loader cannot call would fail at activation instead of
    // here, where the fallback can still be taken.
    if (typeof schema === 'function') return schema
    return anyConfig
  } catch {
    return anyConfig
  }
})()

// ---------------------------------------------------------------------------
// Paths and small helpers
// ---------------------------------------------------------------------------

function dshHome() {
  const fromEnv = String(process.env.DSH_HOME || '').trim()
  if (fromEnv !== '') return fromEnv
  return join(homedir(), '.dsh')
}

function defaultDataDir() {
  return join(dshHome(), 'storages', 'magpie')
}

function profileDir() {
  const fromEnv = String(process.env.DSH_PROFILE_DIR || '').trim()
  if (fromEnv !== '') return fromEnv
  const profile = String(process.env.DSH_PROFILE || '').trim()
  return join(dshHome(), 'profiles', profile || 'desktop')
}

function profilePatchPath() {
  return join(profileDir(), 'cordis.patch.yml')
}

/**
 * Resolve the YAML reader used to edit the profile's patch layer.
 *
 * A profile-installed copy finds its own `yaml` beside it. A linked development
 * checkout does not — its dependencies are the profile's — so resolution falls
 * back to the profile's `node_modules` before giving up. Failing loudly here is
 * better than writing a patch file with a second-hand serializer.
 */
function loadYaml() {
  const candidates = ['yaml']
  const fromEnv = String(process.env.DSH_PROFILE_DIR || '').trim()
  if (fromEnv !== '') candidates.push(join(fromEnv, 'node_modules', 'yaml'))
  candidates.push(join(dshHome(), 'profiles', 'desktop', 'node_modules', 'yaml'))
  for (const spec of candidates) {
    try {
      return require(spec)
    } catch {
      /* try the next location */
    }
  }
  throw new Error('dsh-magpie: 找不到 yaml 模块，无法编辑 profile 的 cordis.patch.yml')
}

/** A gateway URL may be given with or without the version segment. */
function apiRootOf(raw) {
  const base = String(raw || '').trim().replace(/\/+$/, '')
  if (base === '') return ''
  return /\/v\d+$/.test(base) ? base : `${base}/v1`
}

/** The gateway's own origin, for the MCP paths it publishes. */
function originOf(apiRoot) {
  return apiRoot.replace(/\/v\d+$/, '')
}

function errorText(error) {
  if (error === undefined || error === null) return 'unknown error'
  if (typeof error === 'string') return error
  if (typeof error.message === 'string' && error.message !== '') return error.message
  return String(error)
}

/*
 * Language of an op answer.
 *
 * The browser half sends `lang` with every op ('zh' or 'en'). Host code keeps
 * writing its own messages in Chinese (and host tests keep asserting that
 * source text); the HTTP boundary maps them for English so the plugin's own
 * surfaces never mix languages. Strings that do not match a known host wording
 * (gateway-provided names, model ids, upstream errors) pass through unchanged.
 */
function localizeHostErrorText(text) {
  const rules = [
    [/^dsh-magpie: 找不到 yaml 模块.*$/, () => 'dsh-magpie: yaml module not found; cannot edit the profile\'s cordis.patch.yml'],
    [/^网关 (.+) 返回 (\d+)$/, m => 'Gateway ' + m[1] + ' returned ' + m[2]],
    [/^网关 (.+) 的响应不是 JSON$/, m => 'Gateway ' + m[1] + ' response is not JSON'],
    [/^没有管理密钥$/, () => 'No admin key configured'],
    [/^没有网关地址$/, () => 'No gateway address'],
    [/^网关地址未配置$/, () => 'Gateway address is not configured'],
    [/^网关地址或密钥未配置$/, () => 'Gateway address or key is not configured'],
    [/^管理密钥未能换取会话（HTTP (\d+)）(.*)$/, m => 'Admin key could not exchange for a session (HTTP ' + m[1] + ')' + (m[2] === '' ? '' : ': ' + m[2].replace(/^：/, ''))],
    [/^控制台 (.+) 返回 (\d+)$/, m => 'Console ' + m[1] + ' returned ' + m[2]],
    [/^控制台 (.+) 的响应不是 JSON$/, m => 'Console ' + m[1] + ' response is not JSON'],
    [/^无法解析 (.+)：(.+)$/, m => 'Cannot parse ' + m[1] + ': ' + m[2]],
    [/^(.+) 的顶层不是一个 YAML 数组$/, m => m[1] + ' top level is not a YAML array'],
    [/^该 id 已被其他行占用，未覆盖$/, () => 'This id is already used by another row; not overwritten'],
    [/^serverName 已被其他 MCP 行占用，未覆盖$/, () => 'This serverName is already used by another MCP row; not overwritten'],
    [/^serverName 重复，未写入$/, () => 'Duplicate serverName; not written'],
    [/^未知的显示方式 (.*)$/, m => 'Unknown display mode ' + m[1]],
    [/^未知的搜索桥接模式 (.*)$/, m => 'Unknown search bridge mode ' + m[1]],
    [/^未知的技能同步开关 (.*)$/, m => 'Unknown skill sync setting ' + m[1]],
    [/^未知的同名冲突策略 (.*)$/, m => 'Unknown same-name conflict policy ' + m[1]],
    [/^没有可用的 Magpie 网关$/, () => 'No Magpie gateway available'],
    [/^技能条目无效$/, () => 'invalid skill entry'],
    [/^缺少 SKILL\.md$/, () => 'missing SKILL.md'],
    [/^SKILL\.md 不是 Base64 字符串$/, () => 'SKILL.md is not a Base64 string'],
    [/^缺少 YAML frontmatter$/, () => 'missing YAML frontmatter'],
    [/^frontmatter 解析失败：(.+)$/, m => 'invalid YAML frontmatter: ' + m[1]],
    [/^缺少 name 或 description$/, () => 'frontmatter requires name and description'],
    [/^技能名非法：(.+)$/, m => 'invalid skill name ' + m[1]],
    [/^未知的 Skill 启用开关 (.*)$/, m => 'Unknown skill enable setting ' + m[1]],
    [/^没有这个 Skill：(.+)$/, m => 'No such skill: ' + m[1]],
    [/^调用策略非法：(.+)$/, m => 'invalid invocation policy: ' + m[1]],
    [/^技能名重复：(.+)$/, m => 'duplicate skill name ' + m[1]],
    [/^没有网关 (.*)$/, m => 'No gateway ' + m[1]],
    [/^缺少网关 id$/, () => 'Missing gateway id'],
    [/^请先填写网关地址$/, () => 'Fill in the gateway address first'],
    [/^请先填写网关密钥$/, () => 'Fill in the gateway key first'],
    [/^vendor 资源缺失（lib\/vendor）$/, () => 'Missing vendor assets (lib/vendor)'],
    [/^只转发 \/api\/ 路径$/, () => 'Only /api/ paths are forwarded'],
    [/^缺少 gatewayId$/, () => 'Missing gatewayId'],
    [/^缺少模型 id$/, () => 'Missing model id'],
    [/^模型目录为空，先刷新模型$/, () => 'Model catalogue is empty; refresh models first'],
    [/^顺序里没有模型 (.*)$/, m => 'Model ' + m[1] + ' is not in the order'],
    [/^网关没有列出任何 MCP 服务$/, () => 'The gateway lists no MCP services'],
  ]
  for (const [pattern, build] of rules) {
    const match = pattern.exec(text)
    if (match !== null) return build(match)
  }
  return text
}

function localizeHostError(message, lang) {
  if (String(lang || '') !== 'en') return message
  const text = String(message === undefined || message === null ? '' : message)
  return text.split('; ').map(segment => {
    const prefixed = /^([a-z]+: )(.*)$/.exec(segment)
    if (prefixed !== null) return prefixed[1] + localizeHostErrorText(prefixed[2])
    return localizeHostErrorText(segment)
  }).join('; ')
}

function localizeHostRelative(value, lang) {
  const text = String(value || '')
  if (String(lang || '') !== 'en' || text === '') return text
  if (text === '已到期') return 'expired'
  let match = /^(\d+) 分钟后$/.exec(text)
  if (match !== null) return 'in ' + match[1] + ' min'
  match = /^(\d+) 小时后$/.exec(text)
  if (match !== null) return 'in ' + match[1] + ' h'
  match = /^(\d+) 天后$/.exec(text)
  if (match !== null) return 'in ' + match[1] + ' d'
  return text
}

function localizeHostAlert(value, lang) {
  const text = String(value || '')
  if (String(lang || '') !== 'en' || text === '') return text
  let match = /^预算已用尽（(.+) \/ (.+)）$/.exec(text)
  if (match !== null) return 'Budget used up (' + match[1] + ' / ' + match[2] + ')'
  match = /^预算已用 (\d+)%$/.exec(text)
  if (match !== null) return 'Budget at ' + match[1] + '%'
  match = /^(.+) 已用 (\d+)%$/.exec(text)
  if (match !== null) return match[1] + ' at ' + match[2] + '%'
  return text
}

function localizeHostPayload(value, lang, key) {
  if (String(lang || '') !== 'en') return value
  if (typeof value === 'string') {
    if (key === 'resetsIn') return localizeHostRelative(value, lang)
    if (key === 'lastError' || key === 'error' || key === 'quotaError' || key === 'modelError' || key === 'mcpError') return localizeHostError(value, lang)
    return value
  }
  if (Array.isArray(value)) {
    // Only the host's own fallback window name is translated; a gateway,
    // provider or model that happens to be named 额度 / 直连 keeps its name.
    if (key === 'windows') {
      return value.map(item => {
        if (item !== null && typeof item === 'object' && item.name === '额度') {
          return localizeHostPayload({ ...item, name: 'Allowance' }, lang, key)
        }
        return localizeHostPayload(item, lang, key)
      })
    }
    if (key === 'alerts') {
      return value.map(item => {
        if (item === null || typeof item !== 'object') return item
        return { ...item, text: localizeHostAlert(item.text, lang) }
      })
    }
    if (key === 'skipped') {
      return value.map(item => {
        if (item === null || typeof item !== 'object') return item
        return { ...item, reason: localizeHostErrorText(String(item.reason || '')) }
      })
    }
    return value.map(item => localizeHostPayload(item, lang, key))
  }
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const name of Object.keys(value)) out[name] = localizeHostPayload(value[name], lang, name)
    return out
  }
  return value
}

/** Ops whose answers are passthrough gateway data or build metadata, not our wording. */
const HOST_LOCALIZE_SKIP = new Set(['consoleApi', 'consoleIcon', 'vendorBundle', 'usage', 'routeGroups', 'mcpList', 'mcpSync', 'mcpSetEnabled', 'build'])

function localizeHostResult(op, value, lang) {
  if (String(lang || '') !== 'en' || HOST_LOCALIZE_SKIP.has(op)) return value
  return localizeHostPayload(value, lang)
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * The same number, but absent stays absent.
 *
 * `num` answers 0 for a missing field, which is right for arithmetic and
 * wrong for a window: "no amount" and "an amount of zero" are different
 * allowances, and only the first one has no scale to divide.
 */
function maybeNum(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** A count the way the console writes one: grouped, at most two decimals. */
const countFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
function countText(value) {
  const n = maybeNum(value)
  return n === null ? '' : countFormat.format(n)
}

/**
 * Whether two JSON-shaped values are equal, key order included in what it
 * ignores: objects are compared by their sorted keys, arrays in order.
 *
 * The route document is rewritten on every settings change, so "is this
 * already what is stored?" has to be answered before writing — a spurious
 * write would publish a new settings revision on every keystroke in a field
 * that did not change the routes.
 */
function jsonEqual(left, right) {
  if (left === right) return true
  if (left === null || right === null) return false
  if (typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left) !== Array.isArray(right)) return false
  if (Array.isArray(left)) {
    return left.length === right.length && left.every((item, index) => jsonEqual(item, right[index]))
  }
  const leftKeys = Object.keys(left).sort()
  const rightKeys = Object.keys(right).sort()
  if (leftKeys.length !== rightKeys.length || leftKeys.some((key, index) => key !== rightKeys[index])) return false
  return leftKeys.every(key => jsonEqual(left[key], right[key]))
}

// ---------------------------------------------------------------------------
// State document
// ---------------------------------------------------------------------------

const STATE_DEFAULTS = {
  /** The gateway list. Only durable facts live here: an address, a key, a
   *  console URL, and whether the row is registered at all. */
  gateways: [],
  /** Per-gateway display decisions, keyed by gateway id. Keyed because two
   *  gateways may serve the same model name and must be able to disagree about
   *  it. */
  gatewayState: {},
  refreshSeconds: 300,
  quotaSeconds: 120,
  /**
   * How a routing-group model's allowance is shown on the composer caption.
   *
   * A group spreads over several upstreams, so there is a real choice: one
   * summary for the group as a whole ('whole', the default), or one line per
   * member upstream ('provider'), the way the gateway console lists it.
   */
  groupQuotaView: 'whole',
  /** 原生搜索桥接模式的运行时覆盖；空串时跟随插件配置 webSearchMode。 */
  webSearchMode: '',
  /** 纯虚拟 Skill 同步开关的运行时覆盖；null 时跟随插件配置 skillSyncEnabled。 */
  skillSyncEnabled: null,
  /** 同名 Skill 的冲突偏好，只记录选择远程优先（网关覆盖本地）的名称；缺省为本地优先。 */
  skillConflictChoices: {},
  /** 单独停用的虚拟 Skill 名称；值为 true 表示不注册到 DSH。 */
  skillDisabled: {},
  /** MCP row ids this plugin created, so a sync can remove what a gateway stopped serving. */
  mcpManaged: [],
  /** 本插件是否改写过 DSH web provider 选择，以及改写前用户的显式选择。 */
  webSearchBridge: { pinned: false, previous: {} },
  /**
   * The last catalogue each gateway answered with, keyed by gateway id.
   *
   * This caches a *remote* answer, which is what makes it a durable fact rather
   * than configuration: without it every start begins with no catalogue, so no
   * route can be written until the gateway answers. A non-interactive run
   * (headless) asks for a model within a second of boot, before that answer can
   * arrive; a gateway that is down at start would drop every model from the
   * picker. The last answer is replayed at activation, then corrected live.
   */
  catalogCache: {},
  /**
   * Reasoning levels taken from models.dev for models the gateway would not
   * enumerate, keyed as models.dev keys them. A cache of a remote answer, like
   * `catalogCache`: without it a cold start (headless, or a gateway that is slow
   * to answer) would publish those models as non-reasoning for one pass.
   */
  modelsDevCache: {},
}

/** Minimum interval between full quota reads for one gateway; bumps bypass it. */
const QUOTA_TTL_MS = 15000

class Store {
  #path
  #value
  #listeners = new Set()
  #writing = null

  constructor(path, seed) {
    this.#path = path
    this.#value = { ...STATE_DEFAULTS, ...seed }
  }

  get path() {
    return this.#path
  }

  get() {
    return this.#value
  }

  onChange(listener) {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  #emit() {
    for (const listener of [...this.#listeners]) {
      try {
        listener(this.#value)
      } catch {
        /* a listener must never break a write */
      }
    }
  }

  async load() {
    try {
      const raw = await fs.readFile(this.#path, 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        this.#value = { ...STATE_DEFAULTS, ...parsed }
      }
    } catch {
      /* first run, or an unreadable file: defaults stand */
    }
    return this.#value
  }

  async patch(fields) {
    this.#value = { ...this.#value, ...fields }
    this.#emit()
    // Serialised so two fast edits cannot interleave and lose one.
    this.#writing = (this.#writing ?? Promise.resolve()).then(async () => {
      await fs.mkdir(join(this.#path, '..'), { recursive: true })
      const temp = `${this.#path}.tmp`
      // settings.json holds gateway keys: keep it readable by the owner only.
      await fs.writeFile(temp, JSON.stringify(this.#value, null, 2), { encoding: 'utf8', mode: 0o600 })
      await fs.rename(temp, this.#path)
      await fs.chmod(this.#path, 0o600).catch(() => undefined)
    }).catch(() => undefined)
    await this.#writing
  }
}

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------

/**
 * One entry of the catalogue, normalised.
 *
 * The id is the gateway's own id, prefix and all, and it is the *only* id:
 * `auto/deepseek-v4.1-flash` is what the gateway routes on, what its billing
 * and usage rows are keyed by, and what DSH sends. It used to be split into a
 * display id and a wire id, which meant every layer had to remember which one
 * it held; a provider route needs exactly one spelling, so there is one.
 */
function labelOf(entry) {
  const base = String(entry.display_name || entry.id || '').trim()
  const explicit = typeof entry.magpie_label === 'string' ? entry.magpie_label.trim() : ''
  // The gateway sometimes names the lane itself — `Model · routing group` — and
  // when it does, that marker is authoritative and is kept verbatim.
  if (explicit.includes(RATE_SEPARATOR)) return explicit

  const name = base !== '' ? base : explicit
  const routing = isRoutingGroup(entry)

  // A routing group must be labelled as a group, never as one of the providers
  // inside it. `auto/kimi-k3` currently resolves through `sensenova`, but the
  // lane may pick a different provider on the very next call, so naming the
  // model after today's lane is wrong the moment it moves — and it reads as if
  // the model belonged to that provider, which it does not.
  if (routing) return `${name}${RATE_SEPARATOR}${ROUTING_MARKER}`

  // A directly served model is the opposite case: the channel *is* the thing
  // that answers, so its name is the honest marker.
  const channel = String(entry.owned_by || entry.owner || '').trim()
  return channel === '' ? name : `${name}${RATE_SEPARATOR}${channel}`
}

function groupOf(label, base) {
  if (label.startsWith(base + RATE_SEPARATOR)) return label.slice(base.length + RATE_SEPARATOR.length)
  return ''
}

function effortsOf(entry) {
  const raw = Array.isArray(entry.supported_reasoning_levels)
    ? entry.supported_reasoning_levels
    : Array.isArray(entry.reasoning_levels)
      ? entry.reasoning_levels
      : []
  const seen = []
  for (const item of raw) {
    const value = String(typeof item === 'object' && item !== null ? item.effort ?? '' : item || '').trim().toLowerCase()
    if (value !== '' && !seen.includes(value)) seen.push(value)
  }
  return STRENGTH_ORDER.filter(level => seen.includes(level)).concat(seen.filter(level => !STRENGTH_ORDER.includes(level)))
}

function normaliseCatalogue(list) {
  const entries = []
  for (const raw of Array.isArray(list) ? list : []) {
    const id = String(raw?.id || '').trim()
    if (id === '') continue
    const base = String(raw.display_name || id).trim()
    const label = labelOf(raw)
    const efforts = effortsOf(raw)
    const modalities = Array.isArray(raw?.modalities?.input) ? raw.modalities.input : []
    entries.push({
      // The id is the gateway's own id, prefix and all. The prefix describes the
      // routing lane, and this gateway's lane ids are what its billing and usage
      // rows are keyed by: rewriting them here would make every row in the
      // console read back as an unknown model.
      id,
      name: label,
      baseName: base,
      // The catalogue spells the channel `owned_by`; the label's tail and this
      // field are the two places the routing channel is named, and the group is
      // what the picker shows after the model name.
      group: groupOf(label, base) || String(raw.owned_by || raw.owner || '').trim(),
      owner: String(raw.owned_by || raw.owner || '').trim(),
      image: modalities.includes('image'),
      toolCall: raw.tool_call !== false,
      reasoning: raw.reasoning === true,
      efforts,
      contextWindow: num(raw.context_window) || num(raw.context_length) || 262144,
      maxTokens: num(raw.max_output_tokens) || num(raw.max_tokens) || 32768,
    })
  }
  return entries
}

// ---------------------------------------------------------------------------
// Catalogue views (visibility + order)
// ---------------------------------------------------------------------------

function findEntry(entries, id) {
  return entries.find(entry => entry.id === id)
}

/**
 * Whether a model is served by a routing group rather than by one channel.
 *
 * The gateway spells this in the id, not in a field: a routing group prefixes
 * the model with the group's name (`auto/deepseek-v4.1-flash`,
 * `group/free`), while a channel that serves its own models prefixes them with
 * its own name and says so in `owned_by` (`corecode/claude-opus-5-5` has
 * `owned_by: corecode`).
 *
 * So the test is: there is a prefix, and the channel that serves the model is
 * not the thing the prefix names. That keeps working when a gateway adds a new
 * routing group, and it does not need a list of known group names to be kept up
 * to date by hand.
 */
function isRoutingGroup(entry) {
  const id = String(entry?.id || '')
  const at = id.indexOf('/')
  if (at <= 0) return false
  const prefix = id.slice(0, at)
  const channel = String(entry?.owner || entry?.owned_by || '').trim()
  return channel === '' || channel !== prefix
}

/**
 * The catalogue split the model manager turns into tabs.
 *
 * 「路由组」 plus one entry per direct channel — the shape a user asked for by
 * name ("路由组 供应商1 供应商2 供应商3"), because hiding models provider by
 * provider is how the two kinds are actually managed. It is derived here so the
 * page does not have to re-implement `isRoutingGroup` and risk disagreeing with
 * the button that acts on it.
 */
function channelCounts(entries) {
  const list = Array.isArray(entries) ? entries : []
  const channels = new Map()
  let routingGroups = 0
  for (const entry of list) {
    if (isRoutingGroup(entry)) {
      routingGroups += 1
      continue
    }
    const name = String(entry?.owner || '').trim() || String(entry?.id || '').split('/')[0] || '直连'
    channels.set(name, (channels.get(name) || 0) + 1)
  }
  return {
    routingGroups,
    channels: [...channels.entries()].map(([name, count]) => ({ name, count })),
  }
}

/**
 * Apply the two display decisions in one pass.
 *
 * Order first, then visibility, so hiding a model never moves the rows after
 * it: the arrangement is a property of the catalogue, not of what is on screen.
 */
function visibleModels(state, entries) {
  const hidden = new Set(Array.isArray(state.hidden) ? state.hidden : [])
  const order = Array.isArray(state.order) ? state.order : []
  const rank = new Map()
  order.forEach((id, index) => {
    if (!rank.has(id)) rank.set(id, index)
  })
  const arranged = []
  const rest = []
  for (const entry of entries) {
    if (rank.has(entry.id)) arranged.push(entry)
    else rest.push(entry)
  }
  arranged.sort((a, b) => rank.get(a.id) - rank.get(b.id))
  return [...arranged, ...rest].filter(entry => !hidden.has(entry.id))
}

// ---------------------------------------------------------------------------
// Gateway reads
// ---------------------------------------------------------------------------

async function gatewayJson(state, suffix) {
  const apiRoot = apiRootOf(state.baseUrl)
  if (apiRoot === '' || String(state.apiKey || '').trim() === '') {
    throw new Error('网关地址或密钥未配置')
  }
  const response = await fetch(`${apiRoot}${suffix}`, {
    headers: { authorization: `Bearer ${state.apiKey}`, accept: 'application/json' },
  })
  const text = await response.text().catch(() => '')
  if (!response.ok) {
    const error = new Error(`网关 ${suffix} 返回 ${response.status}`)
    error.status = response.status
    error.body = text.slice(0, 300)
    throw error
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`网关 ${suffix} 的响应不是 JSON`)
  }
}

/**
 * Read the gateway Library with an optional conditional request.
 * A 304 means the in-memory virtual skill body is still current; 6.7MB is not
 * downloaded again just to learn the ETag did not change.
 */
async function gatewayLibrary(state, options = {}) {
  const apiRoot = apiRootOf(state.baseUrl)
  if (apiRoot === '' || String(state.apiKey || '').trim() === '') {
    throw new Error('网关地址或密钥未配置')
  }
  const headers = { authorization: 'Bearer ' + state.apiKey, accept: 'application/json' }
  if (typeof options.etag === 'string' && options.etag !== '') headers['if-none-match'] = options.etag
  const response = await fetch(apiRoot + SKILL_SYNC_LIBRARY_PATH, { headers })
  if (response.status === 304) {
    return { notModified: true, etag: options.etag || '', payload: undefined }
  }
  const text = await response.text().catch(() => '')
  if (!response.ok) {
    const error = new Error('网关 ' + SKILL_SYNC_LIBRARY_PATH + ' 返回 ' + response.status)
    error.status = response.status
    error.body = text.slice(0, 300)
    throw error
  }
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error('网关 ' + SKILL_SYNC_LIBRARY_PATH + ' 的响应不是 JSON')
  }
  const etag = response.headers && typeof response.headers.get === 'function' ? (response.headers.get('etag') || '') : ''
  return { notModified: false, etag, payload }
}

/**
 * A console session for one gateway, from its admin key.
 *
 * The sign-in is the same request a browser makes when it opens the link magpie
 * prints: `GET /?k=<key>`, answered with a 303 that carries the cookie. The
 * cookie value is the key itself, so the exchange is only a formality — but it
 * has to be done, because every API route reads the cookie, not the key.
 *
 * Cached per gateway and reused; a 401 drops the cache so the next call retries
 * once with a fresh session.
 */
const adminSessions = new Map()

async function adminCookie(state, { refresh = false } = {}) {
  const adminKey = String(state?.adminKey || '').trim()
  if (adminKey === '') throw new Error('没有管理密钥')
  const origin = originOf(String(state?.adminBaseUrl || '')) || originOf(String(state?.baseUrl || ''))
  if (origin === '') throw new Error('没有网关地址')
  const cacheKey = origin + '|' + adminKey
  const cached = adminSessions.get(cacheKey)
  if (cached !== undefined && refresh === false) return cached

  const response = await fetch(`${origin}/?k=${encodeURIComponent(adminKey)}`, {
    redirect: 'manual',
    headers: { accept: 'text/html,application/json' },
  })
  const raw = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : (response.headers.get('set-cookie') === null ? [] : [response.headers.get('set-cookie')])
  const cookie = raw.map(part => String(part).split(';')[0]).filter(part => part.includes('=')).join('; ')
  if (cookie === '') {
    const body = await response.text().catch(() => '')
    throw new Error(`管理密钥未能换取会话（HTTP ${response.status}）${body === '' ? '' : '：' + body.slice(0, 120)}`)
  }
  adminSessions.set(cacheKey, cookie)
  return cookie
}

/** One read from the console API, with a single re-sign-in on 401. */
async function adminJson(state, path) {
  const origin = originOf(String(state?.adminBaseUrl || '')) || originOf(String(state?.baseUrl || ''))
  if (origin === '') throw new Error('网关地址未配置')
  let cookie = await adminCookie(state)
  const ask = async token => {
    const response = await fetch(`${origin}${path}`, {
      headers: { cookie: token, accept: 'application/json' },
    })
    return response
  }
  let response = await ask(cookie)
  if (response.status === 401) {
    cookie = await adminCookie(state, { refresh: true })
    response = await ask(cookie)
  }
  const text = await response.text().catch(() => '')
  if (!response.ok) {
    const error = new Error(`控制台 ${path} 返回 ${response.status}`)
    error.status = response.status
    error.body = text.slice(0, 300)
    throw error
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`控制台 ${path} 的响应不是 JSON`)
  }
}

const consoleIconCache = new Map()
const CONSOLE_ICON_MISS_TTL = 60 * 1000
let vendorBundleCache = null

/** Fetch a path with the admin session and return its body as text. */
async function adminFetchText(gateway, path, method, body) {
  const cookie = await adminCookie(gateway)
  const origin = originOf(String(gateway?.adminBaseUrl || '')) || originOf(String(gateway?.baseUrl || ''))
  if (origin === '') throw new Error('网关地址未配置')
  const response = await fetch(origin + path, {
    method,
    headers: Object.assign({ cookie }, body === undefined ? {} : { 'content-type': 'application/json' }),
    body,
  })
  const text = await response.text()
  if (response.status === 401 || response.status === 403) {
    // the console session expired: sign in again once and retry
    const fresh = await adminCookie(gateway, { refresh: true })
    const retry = await fetch(origin + path, {
      method,
      headers: Object.assign({ cookie: fresh }, body === undefined ? {} : { 'content-type': 'application/json' }),
      body,
    })
    return retry.text()
  }
  return text
}


/** A console read whose bytes matter (a brand icon), base64 for a data URI. */
/** The bridge may send the payload flat or nested under args; accept both. */
function argOf(args, key) {
  if (args === undefined || args === null) return undefined
  if (args[key] !== undefined) return args[key]
  return args.args === undefined ? undefined : args.args[key]
}

async function adminRawBase64(state, path) {
  const origin = originOf(String(state?.adminBaseUrl || '')) || originOf(String(state?.baseUrl || ''))
  if (origin === '') throw new Error('网关地址未配置')
  const cookie = await adminCookie(state)
  const response = await fetch(origin + path, { headers: { cookie: cookie } })
  if (!response.ok) throw new Error('控制台 ' + path + ' 返回 ' + response.status)
  return Buffer.from(await response.arrayBuffer()).toString('base64')
}


function emptyQuota() {
  return {
    fetchedAt: 0,
    lastError: '',
    key: '',
    heldTo: [],
    limited: false,
    limits: [],
    limit: null,
    usage: {},
    topModels: [],
    speeds: [],
    cards: [],
    alerts: [],
    // 'console' when the admin console's own allowance list was read, 'key'
    // when the gateway key's narrower list is all there is.
    allowanceSource: '',
  }
}

/**
 * Human-readable distance to a reset, in the gateway console's own register.
 *
 * The console writes "重置于 12月1日 08:00 · 20 天后", and the useful half of
 * that is the distance. Only the distance is computed here: the date is already
 * in `resetsAt` for a surface that wants to format it.
 */
function resetsInText(iso, now) {
  const at = Date.parse(String(iso || ''))
  if (!Number.isFinite(at)) return ''
  const ms = at - now
  if (ms <= 0) return '已到期'
  const hours = ms / 3600000
  if (hours < 1) return `${Math.max(1, Math.round(ms / 60000))} 分钟后`
  if (hours < 48) return `${Math.round(hours)} 小时后`
  return `${Math.round(hours / 24)} 天后`
}

/**
 * Normalise one subscription window the gateway publishes.
 *
 * The gateway states a window the way its own console reads it, and the
 * wording matters:
 *
 *   - `used` is the share **already used, in percent**. A 100,000,000-token
 *     window that has spent 1,158,330 tokens arrives as `used: 1.15833`,
 *     `amount: 1158330`, `limit: 100000000` — reading `used` as an amount
 *     made that window read as 100% left, which is what this replaces.
 *   - `amount` is the absolute amount used and `limit` the absolute cap, so
 *     the count beside the share is `amount / limit`.
 *   - `remaining` (the key-scoped route) is the share **left**, in percent.
 *   - `balance` is a wallet's money or credits left: there is no scale to
 *     take a percentage of, so the console shows the amount and draws no bar.
 *   - `used == null` — or a `text` row — means no share was said at all: the
 *     console shows the vendor's own words and draws no bar.
 *
 * These are the console's own rules (`quotaFill`, `quotaText`,
 * `quotaNoShare` in its `app.js`); this mirrors them, because a card that
 * disagrees with the console is worse than no card.
 */
function normaliseWindow(raw, now) {
  const used = maybeNum(raw?.used)
  const limit = maybeNum(raw?.limit)
  const amount = maybeNum(raw?.amount)
  const remaining = maybeNum(raw?.remaining)
  const balance = raw?.balance === undefined ? null : num(raw?.balance)
  const unlimited = raw?.unlimited === true
  const text = String(raw?.text || '')
  // A share exists only when the window says how much of it is used.
  let usedPercent = null
  if (!unlimited && balance === null && text === '') {
    if (limit !== null && limit > 0 && amount !== null) usedPercent = (amount / limit) * 100
    else if (used !== null && used >= 0 && used <= 100 && (remaining === null || (remaining >= 0 && remaining <= 100))) usedPercent = used
    else if (limit !== null && limit > 0 && remaining !== null && remaining >= 0 && remaining <= 100) usedPercent = 100 - remaining
    else if (limit !== null && limit > 0 && used !== null) usedPercent = (used / limit) * 100
    else if (remaining !== null && remaining >= 0 && remaining <= 100) usedPercent = 100 - remaining
    else if (used !== null && remaining !== null && used + remaining > 0) usedPercent = (used / (used + remaining)) * 100
  }
  if (usedPercent !== null) usedPercent = Math.max(0, Math.min(100, usedPercent))
  const remainingPercent = usedPercent === null ? null : Math.max(0, Math.min(100, 100 - usedPercent))
  const kind = unlimited ? 'unlimited' : balance !== null ? 'balance' : usedPercent === null ? 'plain' : 'capped'
  const count = limit !== null && limit > 0 && amount !== null ? `${countText(amount)} / ${countText(limit)}` : ''
  return {
    name: String(raw?.name || raw?.label || raw?.window || '额度'),
    kind,
    ...(balance === null ? {} : { balance }),
    ...(unlimited ? { unlimited: true } : {}),
    ...(used === null ? {} : { used }),
    ...(amount === null ? {} : { amount }),
    ...(limit === null || limit <= 0 ? {} : { limit }),
    ...(remaining === null ? {} : { remaining }),
    ...(usedPercent === null ? {} : { usedPercent }),
    ...(remainingPercent === null ? {} : { remainingPercent }),
    // No share: the window says a number but not a scale, so there is no
    // percentage to report and no bar to draw.
    hasShare: usedPercent !== null,
    ...(count === '' ? {} : { count }),
    display: String(raw?.display || count),
    unit: String(raw?.unit || ''),
    ...(typeof raw?.resetsAt === 'string' ? { resetsAt: raw.resetsAt, resetsIn: resetsInText(raw.resetsAt, now) } : {}),
    ...(String(raw?.holdsWhy || '') !== '' ? { holdsWhy: String(raw.holdsWhy) } : {}),
    ...(Array.isArray(raw?.forModels) && raw.forModels.length > 0 ? { forModels: raw.forModels.map(String) } : {}),
  }
}

/**
 * Group the gateway's window entries into 「供应商 → 账号 → 窗口」.
 *
 * `/magpie/quotas` returns one entry per account's window set, not per provider:
 * one gateway here yields 35 entries across 14 providers, several sharing a
 * `name`, and some providers holding several accounts. Drawn as-is, that is a
 * wall of rows all titled with the same provider — which is exactly what the
 * first version rendered. Grouping here means every surface downstream gets the
 * shape the gateway's own console shows: a provider card, a count of accounts,
 * and each account's windows under it.
 */
function groupQuotaCards(entries) {
  const now = Date.now()
  const byProvider = new Map()
  const order = []

  for (const raw of Array.isArray(entries) ? entries : []) {
    const provider = String(raw?.provider || raw?.name || 'unknown')
    const name = String(raw?.name || raw?.provider || '')
    if (!byProvider.has(provider)) {
      byProvider.set(provider, { provider, name, kind: '', plan: '', accounts: [], readAt: '' })
      order.push(provider)
    }
    const card = byProvider.get(provider)
    if (card.name === '' && name !== '') card.name = name
    if (card.kind === '' && String(raw?.kind || '') !== '') card.kind = String(raw.kind)
    if (card.plan === '' && String(raw?.plan || '') !== '') card.plan = String(raw.plan)
    if (card.readAt === '' && typeof raw?.readAt === 'string') card.readAt = raw.readAt

    const windows = Array.isArray(raw?.windows) ? raw.windows : []
    if (windows.length === 0) continue

    const user = String(raw?.user || raw?.account || '')
    // The same account appears in several entries (one per window set), so an
    // account is identified by its user string and its windows are merged.
    let account = card.accounts.find(item => item.user === user)
    if (account === undefined) {
      account = { user, plan: String(raw?.plan || ''), windows: [] }
      card.accounts.push(account)
    }
    if (account.plan === '' && String(raw?.plan || '') !== '') account.plan = String(raw.plan)
    for (const window of windows) account.windows.push(normaliseWindow(window, now))
  }

  return order.map(provider => {
    const card = byProvider.get(provider)
    return {
      provider: card.provider,
      name: card.name === '' ? card.provider : card.name,
      ...(card.kind !== '' ? { kind: card.kind } : {}),
      ...(card.plan !== '' ? { plan: card.plan } : {}),
      accountCount: card.accounts.length,
      accounts: card.accounts,
      ...(card.readAt !== '' ? { readAt: card.readAt } : {}),
    }
  })
}

/**
 * The console's own allowance cards, read through the admin session.
 *
 * `/v1/magpie/quotas` is what the **key** may see: on this gateway it lists 12
 * providers and no balances, while the console's `/api/usage/quotas` lists 21
 * providers and the wallets among them — a provider with a balance and no
 * window at all (L·smallbearrr's $5001.80, the very upstream the router group
 * hangs this model on). A card that says "there is still quota" must not be
 * built from the narrower of the two views, so the console's list is preferred
 * when an admin key is configured, and the key's list fills in whatever the
 * console does not carry.
 *
 * The read is heavy — it asks every provider for its balance — so it is kept
 * for a minute, and any failure falls back to the key's own list rather than
 * emptying the card section.
 */
const adminAllowanceCache = new Map()
const ADMIN_ALLOWANCE_TTL = 60 * 1000

async function readAdminAllowances(state) {
  const adminKey = String(state?.adminKey || '').trim()
  if (adminKey === '') return null
  const origin = originOf(String(state?.adminBaseUrl || '')) || originOf(String(state?.baseUrl || ''))
  if (origin === '') return null
  const cacheKey = origin + '|' + adminKey
  const cached = adminAllowanceCache.get(cacheKey)
  if (cached !== undefined && Date.now() - cached.at < ADMIN_ALLOWANCE_TTL) return cached.cards
  try {
    const doc = await adminJson(state, '/api/usage/quotas')
    const list = Array.isArray(doc) ? doc : Array.isArray(doc?.quotas) ? doc.quotas : []
    const cards = groupAdminCards(list)
    adminAllowanceCache.set(cacheKey, { at: Date.now(), cards })
    return cards
  } catch (error) {
    // A gateway that serves no console route, or a refused admin key, must not
    // take the cards down: the key's own list still stands.
    adminAllowanceCache.set(cacheKey, { at: Date.now(), cards: null })
    return null
  }
}

/**
 * The console's cards in the same shape the key's list is grouped into.
 *
 * A console card is one account of one provider (the key's list splits the
 * same provider across several entries, one per window set), so the grouping
 * here is by provider and every card becomes one account. What the console
 * says that the key's list does not is carried along: a wallet's balance, and
 * the error that stopped the read (余额不足, 额度用尽, 401).
 */
function groupAdminCards(list) {
  const now = Date.now()
  const byProvider = new Map()
  const order = []
  for (const raw of Array.isArray(list) ? list : []) {
    const provider = String(raw?.provider || raw?.name || 'unknown')
    const name = String(raw?.name || raw?.provider || '')
    if (!byProvider.has(provider)) {
      byProvider.set(provider, { provider, name, kind: '', plan: '', accounts: [], readAt: '' })
      order.push(provider)
    }
    const card = byProvider.get(provider)
    if (card.name === '' && name !== '') card.name = name
    if (card.kind === '' && String(raw?.kind || '') !== '') card.kind = String(raw.kind)
    if (card.plan === '' && String(raw?.plan || '') !== '') card.plan = String(raw.plan)
    if (card.readAt === '' && typeof raw?.readAt === 'string') card.readAt = raw.readAt
    const user = String(raw?.user || raw?.account || '')
    const balance = raw?.balance === undefined || raw?.balance === null ? '' : String(raw.balance)
    const error = String(raw?.error || raw?.pluginError || '')
    const windows = (Array.isArray(raw?.windows) ? raw.windows : []).map(window => normaliseWindow(window, now))
    // A card with neither a window nor a balance nor an error says nothing.
    if (windows.length === 0 && balance === '' && error === '') continue
    let account = card.accounts.find(item => item.user === user)
    if (account === undefined) {
      account = { user, plan: String(raw?.plan || ''), windows: [] }
      card.accounts.push(account)
    }
    if (account.plan === '' && String(raw?.plan || '') !== '') account.plan = String(raw.plan)
    if (balance !== '') account.balance = balance
    if (error !== '') account.error = error
    for (const window of windows) account.windows.push(window)
  }
  return order.map(provider => {
    const card = byProvider.get(provider)
    return {
      provider: card.provider,
      name: card.name === '' ? card.provider : card.name,
      ...(card.kind !== '' ? { kind: card.kind } : {}),
      ...(card.plan !== '' ? { plan: card.plan } : {}),
      accountCount: card.accounts.length,
      accounts: card.accounts,
      ...(card.readAt !== '' ? { readAt: card.readAt } : {}),
    }
  })
}

/**
 * The console's list first, the key's list beside it.
 *
 * An account the console already carries keeps the console's reading — it is
 * the one the reader can check against the console's own page — and an account
 * only the key knows about is added under its provider.
 */
function mergeQuotaCards(primary, secondary) {
  const out = []
  const index = new Map()
  for (const card of Array.isArray(primary) ? primary : []) {
    index.set(card.provider, card)
    out.push(card)
  }
  for (const card of Array.isArray(secondary) ? secondary : []) {
    const existing = index.get(card.provider)
    if (existing === undefined) {
      index.set(card.provider, card)
      out.push(card)
      continue
    }
    for (const account of card.accounts) {
      if (existing.accounts.some(item => item.user === account.user)) continue
      existing.accounts.push(account)
    }
    existing.accountCount = existing.accounts.length
  }
  return out
}

/**
 * Read the console's usage summary for one gateway.
 *
 * The gateway documents `/v1/magpie/usage` as the same JSON its console's
 * `/api/usage` returns, with the same filters — so this is the real data, not
 * a re-derivation. A key held to a budget, models or accounts is refused that
 * route with 403; the refusal is returned as `held` so a surface can explain
 * it instead of drawing zeros.
 */
async function readUsage(state, period) {
  const wanted = ['today', '24h', '7d', '30d', 'all'].includes(period) ? period : '30d'
  const suffix = `/magpie/usage?period=${encodeURIComponent(wanted)}`
  try {
    const summary = await gatewayJson(state, suffix)
    return { period: wanted, held: false, summary }
  } catch (error) {
    if (error?.status === 403) return { period: wanted, held: true, message: errorText(error), summary: null }
    throw error
  }
}

/**
 * Read the key's whole quota picture in one pass.
 *
 * Three routes, three owners: `/magpie/me` is what this key has spent,
 * `/magpie/limit` is what it may spend, and `/magpie/quotas` is the upstream
 * subscription cards. A gateway key that is held to a budget is refused the
 * cards — that refusal is expected, not an error, so it only silences the card
 * section.
 */
async function readQuota(state) {
  const quota = emptyQuota()
  const problems = []

  try {
    const me = await gatewayJson(state, '/magpie/me')
    quota.key = String(me?.name || '')
    quota.gatewayVersion = String(me?.version || '')
    quota.readOnly = me?.readOnly === true
    quota.limits = Array.isArray(me?.limits) ? me.limits : []
    quota.usage = me?.usage && typeof me.usage === 'object' ? me.usage : {}
    quota.topModels = Array.isArray(me?.topModels) ? me.topModels : []
    quota.modelCount = Array.isArray(me?.models) ? me.models.length : 0
  } catch (error) {
    problems.push(`me: ${errorText(error)}`)
  }

  try {
    const limit = await gatewayJson(state, '/magpie/limit')
    quota.heldTo = Array.isArray(limit?.heldTo) ? limit.heldTo : []
    quota.limited = limit?.limited === true
    quota.key = quota.key || String(limit?.key || '')
    if (Array.isArray(limit?.limits)) quota.limits = limit.limits
    quota.limit = limit?.limit ?? null
  } catch (error) {
    problems.push(`limit: ${errorText(error)}`)
  }

  try {
    const quotas = await gatewayJson(state, '/magpie/quotas')
    // Grouped here, once, so every surface downstream receives the same
    // provider -> account -> window shape the gateway console shows.
    quota.cards = groupQuotaCards(quotas?.data)
  } catch (error) {
    if (error?.status !== 403) problems.push(`quotas: ${errorText(error)}`)
    quota.cardsHidden = error?.status === 403
  }

  // The console's own allowance list is the wider one: it also carries the
  // wallets (a provider with a balance and no window) and the upstreams the
  // key may not see. Without an admin key the key's own list stays the whole
  // truth, and the card says so rather than pretending it is complete.
  const adminCards = await readAdminAllowances(state)
  if (adminCards !== null) {
    quota.cards = mergeQuotaCards(adminCards, quota.cards)
    quota.allowanceSource = 'console'
  } else {
    quota.allowanceSource = 'key'
  }

  // Speeds and credits live only on the requests page; one row is enough.
  try {
    const requests = await gatewayJson(state, '/magpie/usage/requests?limit=1')
    quota.speeds = Array.isArray(requests?.speeds) ? requests.speeds : []
    const caller = Array.isArray(requests?.callerKeys) ? requests.callerKeys[0] : undefined
    if (caller) {
      quota.callerKey = {
        id: String(caller.callerKeyId || ''),
        name: String(caller.callerKeyName || caller.name || ''),
        credits: num(caller.credits),
        credited: num(caller.credited),
        calls: num(caller.calls),
        errors: num(caller.errors),
      }
      if (quota.key === '') quota.key = quota.callerKey.name
      // `/magpie/me` reports calls and cost per window but not credits — those
      // belong to the key, and the requests summary is where they live. Copy
      // them onto every window so the picker has one shape to read.
      for (const window of ['today', '7d', '30d']) {
        const bucket = quota.usage?.[window]
        if (bucket && typeof bucket === 'object') bucket.credits = quota.callerKey.credits
      }
    }
  } catch (error) {
    problems.push(`usage: ${errorText(error)}`)
  }

  quota.lastError = problems.join('; ')
  quota.fetchedAt = Date.now()
  quota.alerts = quotaAlerts(quota)
  return quota
}

/**
 * Everything the picker should refuse to hide: a budget nearly out, a card's
 * window nearly full, or a key that cannot call at all. Silence otherwise —
 * a hover panel that always warns is a hover panel nobody reads.
 */
function quotaAlerts(quota) {
  const alerts = []
  for (const entry of [...(Array.isArray(quota.limits) ? quota.limits : []), ...(quota.limit ? [quota.limit] : [])]) {
    const limit = num(entry?.limit ?? entry?.cost?.limit ?? entry?.amount)
    const used = num(entry?.used ?? entry?.cost?.used)
    if (limit <= 0) continue
    const share = used / limit
    if (share >= 1) alerts.push({ level: 'error', text: `预算已用尽（${used.toFixed(2)} / ${limit.toFixed(2)}）` })
    else if (share >= 0.85) alerts.push({ level: 'warn', text: `预算已用 ${Math.round(share * 100)}%` })
  }
  // Cards are grouped provider → account → window, so a window is two levels
  // down. Reading `card.windows` (the old shape) here threw a TypeError for
  // every gateway that published cards, which silently emptied the whole quota
  // read — the failure looked like "no quota" rather than a bug.
  for (const card of Array.isArray(quota.cards) ? quota.cards : []) {
    for (const account of Array.isArray(card.accounts) ? card.accounts : []) {
      for (const window of Array.isArray(account.windows) ? account.windows : []) {
        const share = typeof window.usedPercent === 'number'
          ? window.usedPercent / 100
          : (window.limit > 0 ? window.used / window.limit : window.used)
        if (!Number.isFinite(share) || share < 0.8) continue
        const who = card.name || card.provider || ''
        const what = window.name || '额度'
        const text = `${who} ${what} 已用 ${Math.round(share * 100)}%`
        alerts.push({ level: share >= 0.95 ? 'error' : 'warn', text })
      }
    }
  }
  return alerts
}

// ---------------------------------------------------------------------------
// MCP servers
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// MCP servers
// ---------------------------------------------------------------------------

const MCP_PACKAGE = '@deepseek-ai/dsh-mcp-manager/server'
const MCP_LEGACY_PACKAGE = '@deepseek-ai/dsh-mcp-client'
const MCP_OWN_PACKAGES = new Set([MCP_PACKAGE, MCP_LEGACY_PACKAGE])
const MCP_ROW_PREFIX = 'magpie-mcp-'
const MCP_HUB_PATH = '/mcp/magpie/hub'
const MCP_HUB_OFF_TEXT = "magpie's MCP hub is off"
const WEB_SEARCH_PROVIDER_ID = 'magpie-web-search'
const WEB_SEARCH_SERVER_NAME = 'magpie-web-search'
const WEB_SEARCH_MCP_PATH = '/mcp/magpie/web-search'
const WEB_SEARCH_PROVIDER_TITLE = 'Magpie Web Search'
const WEB_SEARCH_MCP_CLIENT = { name: 'dsh-magpie', version: '0.1.1' }
const WEB_SEARCH_PROVIDER_DESCRIPTION = {
  en: 'Search the web and fetch pages through the Magpie gateway search MCP (magpie-web-search: web_search, web_fetch).',
  zh: '通过 Magpie 网关的搜索 MCP（magpie-web-search：web_search、web_fetch）搜索网页并抓取页面。',
}

// ---------------------------------------------------------------------------
// Virtual skills (pure virtual sync from the gateway Library)
// ---------------------------------------------------------------------------

const SKILL_SYNC_PROVIDER_NAME = 'magpie-gateway'
const SKILL_SYNC_SOURCE = 'magpie-gateway'
const SKILL_SYNC_LIBRARY_PATH = '/magpie/library'
const SKILL_SYNC_RANK_GLOBAL = 1000
const SKILL_SYNC_RANK_AGENT = 0
const SKILL_SYNC_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SKILL_SYNC_RESOURCE_BASE = Object.freeze({
  kind: 'opaque',
  description: 'Virtual skill from the Magpie gateway library; only SKILL.md is synced and other bundled files are not available.',
})

function skillFrontmatterBoolean(data, key) {
  if (!Object.hasOwn(data, key)) return undefined
  const value = data[key]
  if (typeof value === 'boolean') return value
  if (value === 1 || value === '1') return true
  if (value === 0 || value === '0') return false
  if (typeof value === 'string') {
    switch (value.toLowerCase()) {
      case 'true':
      case 'yes':
      case 'on':
        return true
      case 'false':
      case 'no':
      case 'off':
        return false
    }
  }
  throw new TypeError('frontmatter field "' + key + '" must be a boolean')
}

function skillInvocationOf(data) {
  if (Object.hasOwn(data, 'disableModelInvocation')) throw new Error('frontmatter field "disableModelInvocation" is unsupported; use "disable-model-invocation"')
  if (Object.hasOwn(data, 'modelInvocable')) throw new Error('frontmatter field "modelInvocable" is unsupported; use "disable-model-invocation"')
  if (Object.hasOwn(data, 'userInvocable')) throw new Error('frontmatter field "userInvocable" is unsupported; use "user-invocable"')
  const disableModelInvocation = skillFrontmatterBoolean(data, 'disable-model-invocation')
  const userInvocable = skillFrontmatterBoolean(data, 'user-invocable')
  return {
    modelInvocable: disableModelInvocation !== true,
    userInvocable: userInvocable !== false,
  }
}

function findSkillFrontmatterEnd(raw, start) {
  let lineStart = start
  while (lineStart <= raw.length) {
    const nextNewline = raw.indexOf('\n', lineStart)
    const lineEnd = nextNewline < 0 ? raw.length : nextNewline
    const line = raw.slice(lineStart, lineEnd).replace(/\r$/, '')
    if (line === '---') {
      return { start: lineStart, bodyStart: nextNewline < 0 ? raw.length : nextNewline + 1 }
    }
    if (nextNewline < 0) return undefined
    lineStart = nextNewline + 1
  }
  return undefined
}

/** Parse one gateway Library SKILL.md with the same frontmatter rules DSH uses for local skills. */
function parseVirtualSkillMarkdown(raw, yaml) {
  const text = String(raw === undefined || raw === null ? '' : raw)
  const firstLineEnd = text.indexOf('\n')
  if (firstLineEnd < 0) return { ok: false, reason: '缺少 YAML frontmatter' }
  const firstLine = text.slice(0, firstLineEnd).replace(/\r$/, '')
  if (firstLine !== '---') return { ok: false, reason: '缺少 YAML frontmatter' }
  const start = firstLineEnd + 1
  const closing = findSkillFrontmatterEnd(text, start)
  if (closing === undefined) return { ok: false, reason: '缺少 YAML frontmatter' }
  let data
  try {
    data = yaml.parse(text.slice(start, closing.start))
  } catch (error) {
    return { ok: false, reason: 'frontmatter 解析失败：' + errorText(error) }
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { ok: false, reason: 'frontmatter 解析失败：顶层不是对象' }
  }
  const name = typeof data.name === 'string' && data.name.length > 0 ? data.name : undefined
  const description = typeof data.description === 'string' && data.description.length > 0 ? data.description : undefined
  if (name === undefined || description === undefined) return { ok: false, reason: '缺少 name 或 description' }
  if (!SKILL_SYNC_NAME_RE.test(name)) return { ok: false, reason: '技能名非法：' + name }
  let invocation
  try {
    invocation = skillInvocationOf(data)
  } catch (error) {
    return { ok: false, reason: '调用策略非法：' + errorText(error) }
  }
  const whenToUse = typeof data.whenToUse === 'string' && data.whenToUse.length > 0 ? data.whenToUse : undefined
  const metadata = typeof data.metadata === 'object' && data.metadata !== null && !Array.isArray(data.metadata) ? data.metadata : undefined
  return {
    ok: true,
    skill: {
      name,
      description,
      ...(whenToUse === undefined ? {} : { whenToUse }),
      invocation,
      ...(metadata === undefined ? {} : { metadata }),
      content: text.slice(closing.bodyStart).trim(),
    },
  }
}

/** Turn one /magpie/library answer into virtual skill bodies for DSH's dsh agent. */
function parseVirtualSkillsPayload(payload, yaml) {
  const listed = payload && Array.isArray(payload.skills) ? payload.skills : []
  const skills = []
  const skipped = []
  const seen = new Set()
  let eligibleCount = 0
  for (const item of listed) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      skipped.push({ name: '', reason: '技能条目无效' })
      continue
    }
    const agents = Array.isArray(item.agents) ? item.agents.map(agent => String(agent)) : []
    if (!agents.includes('dsh')) continue
    eligibleCount += 1
    const displayName = typeof item.name === 'string' ? item.name : ''
    const files = item.files && typeof item.files === 'object' && !Array.isArray(item.files) ? item.files : null
    if (files === null || typeof files['SKILL.md'] !== 'string') {
      skipped.push({ name: displayName, reason: '缺少 SKILL.md' })
      continue
    }
    const encoded = files['SKILL.md']
    if (encoded.trim() === '') {
      skipped.push({ name: displayName, reason: 'SKILL.md 不是 Base64 字符串' })
      continue
    }
    const raw = Buffer.from(encoded, 'base64').toString('utf8')
    const parsed = parseVirtualSkillMarkdown(raw, yaml)
    if (!parsed.ok) {
      skipped.push({ name: displayName, reason: parsed.reason })
      continue
    }
    if (seen.has(parsed.skill.name)) {
      skipped.push({ name: parsed.skill.name, reason: '技能名重复：' + parsed.skill.name })
      continue
    }
    seen.add(parsed.skill.name)
    skills.push({
      ...parsed.skill,
      resourceBase: SKILL_SYNC_RESOURCE_BASE,
      fileCount: Object.keys(files).length,
    })
  }
  return {
    libraryCount: listed.length,
    eligibleCount,
    skills,
    skipped,
  }
}

/** A stable, URL-safe slug for one gateway's MCP row ids and server names. */
function mcpGatewaySlug(gateway) {
  const raw = String(gateway && gateway.id !== undefined ? gateway.id : 'gw').toLowerCase()
  const cleaned = raw.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  return (cleaned === '' ? 'gw' : cleaned).slice(0, 16)
}

/** The official serverName rule: [A-Za-z0-9_-]{1,32}. */
function mcpServerName(raw, fallback) {
  const value = String(raw === undefined || raw === null ? '' : raw)
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const chosen = value === '' ? String(fallback || 'server') : value
  return chosen.slice(0, 32)
}

function mcpHubServerName(gateway) {
  return mcpServerName('magpie-hub-' + mcpGatewaySlug(gateway), 'magpie-hub')
}

/** The credential reference the official connectors/form uses for one server's bearer token. */
function mcpCredentialRef(serverName) {
  return ('MCP_' + serverName + '_TOKEN').toUpperCase().replace(/[^A-Z0-9_]/g, '_')
}

function trimTrailingSlashes(value) {
  const text = String(value === undefined || value === null ? '' : value)
  let end = text.length
  while (end > 0 && text.charAt(end - 1) === '/') end -= 1
  return text.slice(0, end)
}

function mcpHubUrl(base, rawPath) {
  let path = String(rawPath === undefined || rawPath === null ? '' : rawPath).trim()
  if (path === '') path = MCP_HUB_PATH
  if (path.startsWith('http://') || path.startsWith('https://')) {
    try {
      const parsed = new URL(path)
      const clean = trimTrailingSlashes(parsed.pathname)
      return parsed.origin + (clean === '' ? '' : clean)
    } catch {
      /* fall through to a relative path */
    }
  }
  if (path.charAt(0) !== '/') path = '/' + path
  path = trimTrailingSlashes(path)
  if (path === '') path = MCP_HUB_PATH
  const origin = originOf(String(base || ''))
  return origin + path
}

function hubTargetOf(gateway, rawPath, rawName) {
  const base = originOf(apiRootOf(gateway.baseUrl)) || originOf(String(gateway.adminBaseUrl || ''))
  if (base === '') return null
  const url = mcpHubUrl(base, rawPath || MCP_HUB_PATH)
  let path = MCP_HUB_PATH
  try {
    path = trimTrailingSlashes(new URL(url).pathname) || MCP_HUB_PATH
  } catch {
    /* keep the default path */
  }
  const label = String(rawName === undefined || rawName === null ? '' : rawName).trim()
  return {
    name: mcpHubServerName(gateway),
    title: label === '' ? 'MCP Hub' : label,
    path,
    url,
  }
}

/** Hub info a gateway may publish next to its /magpie/mcp server list (future-proof). */
function hubFromPayload(payload, gateway) {
  if (payload === null || typeof payload !== 'object') return undefined
  const rawHub = payload.hub
  let flag
  if (payload.mcpHub !== undefined) flag = payload.mcpHub
  else if (payload.hubEnabled !== undefined) flag = payload.hubEnabled
  else if (typeof rawHub === 'boolean') flag = rawHub
  else if (rawHub !== null && typeof rawHub === 'object') {
    if (rawHub.enabled !== undefined) flag = rawHub.enabled
    else if (rawHub.on !== undefined) flag = rawHub.on
  }
  let rawPath = ''
  if (typeof payload.hubPath === 'string') rawPath = payload.hubPath
  else if (typeof payload.hubUrl === 'string') rawPath = payload.hubUrl
  else if (rawHub !== null && typeof rawHub === 'object') {
    if (typeof rawHub.path === 'string') rawPath = rawHub.path
    else if (typeof rawHub.url === 'string') rawPath = rawHub.url
  }
  let rawName = ''
  if (typeof payload.hubName === 'string') rawName = payload.hubName
  else if (rawHub !== null && typeof rawHub === 'object' && typeof rawHub.name === 'string') rawName = rawHub.name
  if (flag === false) return null
  if (flag === true || rawPath.trim() !== '') return hubTargetOf(gateway, rawPath, rawName)
  return undefined
}

async function hubFromAdmin(gateway) {
  if (String(gateway && gateway.adminKey ? gateway.adminKey : '').trim() === '') return undefined
  try {
    const doc = await adminJson(gateway, '/api/library')
    if (doc === null || typeof doc !== 'object') return undefined
    const flag = doc.mcpHub !== undefined ? doc.mcpHub : doc.hubEnabled
    if (flag === false) return null
    if (flag === true) {
      return hubTargetOf(
        gateway,
        typeof doc.hubPath === 'string' ? doc.hubPath : MCP_HUB_PATH,
        typeof doc.hubName === 'string' ? doc.hubName : '',
      )
    }
  } catch {
    /* older gateways have no console library route; probe the hub endpoint */
  }
  return undefined
}

function parseMcpJsonRpcDocument(text) {
  const tryParse = raw => {
    try {
      const doc = JSON.parse(raw)
      return doc !== null && typeof doc === 'object' && (doc.result !== undefined || doc.error !== undefined) ? doc : null
    } catch {
      return null
    }
  }
  const whole = tryParse(String(text || '').trim())
  if (whole !== null) return whole
  const lines = String(text || '').split(String.fromCharCode(10))
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('data:')) continue
    const doc = tryParse(trimmed.slice(5).trim())
    if (doc !== null) return doc
  }
  return null
}

function parseMcpJsonRpcResult(text) {
  const doc = parseMcpJsonRpcDocument(text)
  return doc !== null && doc.result !== undefined ? doc.result : null
}

/** Error type in the shape DSH's web seam expects from a provider. */
function webError(message, code) {
  const error = new Error(message)
  error.name = 'WebError'
  error.code = code
  return error
}

function mcpContentText(result) {
  const content = Array.isArray(result && result.content) ? result.content : []
  const parts = []
  for (const item of content) {
    if (item && item.type === 'text' && typeof item.text === 'string') parts.push(item.text)
  }
  return parts.join('\n')
}

function webSearchMcpUrl(gateway, rawPath) {
  const origin = originOf(apiRootOf(gateway && gateway.baseUrl))
  if (origin === '') return ''
  const candidate = String(rawPath === undefined || rawPath === null ? '' : rawPath).trim()
  if (candidate.startsWith('http://') || candidate.startsWith('https://')) {
    try {
      const parsed = new URL(candidate)
      const clean = trimTrailingSlashes(parsed.pathname)
      return parsed.origin + clean
    } catch {
      /* fall through to a relative path */
    }
  }
  let path = candidate === '' ? WEB_SEARCH_MCP_PATH : candidate
  if (path.charAt(0) !== '/') path = '/' + path
  path = trimTrailingSlashes(path)
  return origin + (path === '' ? WEB_SEARCH_MCP_PATH : path)
}

async function gatewayMcpRequest(url, key, payload, signal, sessionId) {
  const headers = {
    authorization: 'Bearer ' + key,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  }
  if (typeof sessionId === 'string' && sessionId !== '') headers['mcp-session-id'] = sessionId
  let response
  try {
    response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload), signal })
  } catch (error) {
    if (signal && signal.aborted) throw webError('网关搜索 MCP 请求已取消', 'WEB_ABORTED')
    throw webError('网关搜索 MCP 请求失败：' + errorText(error), 'WEB_PROVIDER_ERROR')
  }
  const text = await response.text().catch(() => '')
  if (!response.ok) {
    const detail = text.trim() === '' ? '' : '：' + text.trim().slice(0, 300)
    throw webError('网关搜索 MCP 返回 ' + response.status + detail, 'WEB_PROVIDER_ERROR')
  }
  const doc = parseMcpJsonRpcDocument(text)
  if (doc === null) throw webError('网关搜索 MCP 响应不是合法 JSON-RPC', 'WEB_PROVIDER_ERROR')
  if (doc.error !== undefined && doc.error !== null) {
    const detail = typeof doc.error === 'string' ? doc.error : String(doc.error.message || JSON.stringify(doc.error))
    throw webError('网关搜索 MCP 错误：' + detail, 'WEB_PROVIDER_ERROR')
  }
  const header = response.headers && typeof response.headers.get === 'function' ? response.headers.get('mcp-session-id') : ''
  return { result: doc.result, sessionId: header === null || header === undefined ? sessionId : String(header) }
}

async function callGatewayWebTool(gateway, url, toolName, args, signal) {
  if (url === '') throw webError('网关搜索 MCP 地址未配置', 'WEB_PROVIDER_UNAVAILABLE')
  const key = String(gateway && gateway.apiKey ? gateway.apiKey : '').trim()
  if (key === '') throw webError('网关密钥未配置', 'WEB_PROVIDER_CREDENTIAL_MISSING')
  const init = await gatewayMcpRequest(url, key, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: WEB_SEARCH_MCP_CLIENT,
    },
  }, signal, '')
  const called = await gatewayMcpRequest(url, key, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: toolName, arguments: args },
  }, signal, init.sessionId)
  const result = called.result
  if (result === null || result === undefined || typeof result !== 'object') {
    throw webError('网关搜索 MCP 没有返回结果', 'WEB_PROVIDER_ERROR')
  }
  if (result.isError === true) {
    throw webError(mcpContentText(result) || '网关搜索 MCP 工具返回错误', 'WEB_PROVIDER_ERROR')
  }
  return mcpContentText(result)
}

/** Parse the gateway web_search text (`N. Title — URL` + snippet blocks). */
function parseGatewaySearchText(text) {
  const normalized = String(text === undefined || text === null ? '' : text).replace(/\r\n/g, '\n')
  const sources = []
  let current = null
  const header = /^\s*\d+\.\s*(.*?)\s+[—–]\s+(https?:\/\/\S+)\s*$/u
  const finish = item => {
    const snippet = item.lines.join('\n').trim()
    return {
      url: item.url,
      ...(item.title === '' ? {} : { title: item.title }),
      ...(snippet === '' ? {} : { snippet }),
    }
  }
  for (const line of normalized.split('\n')) {
    const match = header.exec(line)
    if (match !== null) {
      if (current !== null) sources.push(finish(current))
      current = { title: match[1].trim(), url: match[2].trim(), lines: [] }
      continue
    }
    if (current !== null) current.lines.push(line)
  }
  if (current !== null) sources.push(finish(current))
  const clean = sources.filter(source => source.url !== '')
  if (clean.length > 0) return { sources: clean, truncated: false }
  const fallback = normalized.trim()
  return fallback === '' ? { sources: [], truncated: false } : { content: fallback, sources: [], truncated: false }
}

/** Parse the gateway web_fetch text (`URL:` / `Title:` header + Markdown body + pagination tail). */
function parseGatewayFetchText(text, requestUrl) {
  let body = String(text === undefined || text === null ? '' : text).replace(/\r\n/g, '\n')
  let truncated = false
  const tail = /\n*\[[^\]]*more characters[^\]]*call web_fetch[^\]]*read on\]\s*$/u.exec(body)
  if (tail !== null) {
    truncated = true
    body = body.slice(0, tail.index)
  }
  let url = String(requestUrl || '')
  let title = ''
  const lines = body.split('\n')
  let index = 0
  while (index < Math.min(lines.length, 3)) {
    const line = lines[index]
    if (/^URL:\s*\S+/.test(line)) {
      const value = line.replace(/^URL:\s*/, '').trim()
      if (value !== '') url = value
      index += 1
      continue
    }
    if (/^Title:\s*/.test(line)) {
      title = line.replace(/^Title:\s*/, '').trim()
      index += 1
      continue
    }
    break
  }
  if (index > 0 && lines[index] === '') index += 1
  let content = lines.slice(index).join('\n')
  if (title !== '' && !/^\s*# /.test(content)) content = '# ' + title + (content === '' ? '' : '\n\n' + content)
  let statusCode = 200
  const status = /^Status:\s*(\d{3})\b/m.exec(body)
  if (status !== null) statusCode = Number(status[1])
  return { url, statusCode, body: { kind: 'text', content }, truncated }
}

/** The explicit search/fetch provider ids a DSH web settings descriptor carries. */
function explicitWebSelection(descriptor) {
  const user = descriptor && descriptor.user && typeof descriptor.user === 'object' && !Array.isArray(descriptor.user) ? descriptor.user : {}
  const selection = {}
  if (typeof user.searchProvider === 'string' && user.searchProvider.trim() !== '') selection.searchProvider = user.searchProvider
  if (typeof user.fetchProvider === 'string' && user.fetchProvider.trim() !== '') selection.fetchProvider = user.fetchProvider
  return selection
}

/**
 * Ask the public hub endpoint whether the hub is switched on.
 *
 * The initialize answer's instructions are the gateway's exact off wording
 * when the Library switch is off, and a tool summary when it is on.
 */
async function hubFromProbe(gateway) {
  const origin = originOf(apiRootOf(gateway.baseUrl))
  const key = String(gateway && gateway.apiKey ? gateway.apiKey : '').trim()
  if (origin === '' || key === '') return null
  try {
    const response = await fetch(origin + MCP_HUB_PATH, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + key,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'dsh-magpie', version: '0.1.1' },
        },
      }),
      signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(8000)
        : undefined,
    })
    if (!response.ok) return null
    const text = await response.text().catch(() => '')
    const result = parseMcpJsonRpcResult(text)
    if (result === null) return null
    const instructions = typeof result.instructions === 'string' ? result.instructions : ''
    if (instructions.includes(MCP_HUB_OFF_TEXT) || instructions.includes('MCP hub is off')) return null
    return hubTargetOf(gateway, MCP_HUB_PATH, '')
  } catch {
    return null
  }
}

/**
 * What one gateway lends DSH as MCP: its hub when the hub is configured and
 * switched on, otherwise its individual servers.
 */
async function gatewayMcpTargets(state) {
  const payload = await gatewayJson(state, '/magpie/mcp')
  const origin = originOf(apiRootOf(state.baseUrl))
  const gatewayServers = (Array.isArray(payload && payload.servers) ? payload.servers : []).map(server => ({
    name: String(server && server.name ? server.name : ''),
    title: String(server && (server.title || server.name) ? (server.title || server.name) : ''),
    path: String(server && server.path ? server.path : ''),
    url: origin + String(server && server.path ? server.path : ''),
  })).filter(server => server.name !== '' && server.path !== '')
  let hub = hubFromPayload(payload, state)
  if (hub === undefined) hub = await hubFromAdmin(state)
  if (hub === undefined) hub = await hubFromProbe(state)
  if (hub === undefined || hub === null) {
    return { servers: gatewayServers, hub: null, gatewayServers }
  }
  const effective = [{
    name: hub.name,
    title: hub.title,
    path: hub.path,
    url: hub.url,
    hub: true,
  }]
  return { servers: effective, hub, gatewayServers }
}

function mcpPatchRows(doc, yaml) {
  const rows = []
  const root = doc.contents
  if (!yaml.isSeq(root)) return rows
  for (const entry of root.items) {
    if (!yaml.isMap(entry)) continue
    const insert = entry.get('insert')
    if (!yaml.isSeq(insert)) continue
    insert.items.forEach((node, index) => {
      if (!yaml.isMap(node)) return
      const configNode = node.get('config')
      const config = yaml.isMap(configNode) ? configNode.toJSON() : {}
      rows.push({
        node,
        entry,
        insert,
        index,
        id: String(node.get('id') === undefined || node.get('id') === null ? '' : node.get('id')),
        name: String(node.get('name') === undefined || node.get('name') === null ? '' : node.get('name')),
        serverName: String(config && config.serverName !== undefined ? config.serverName : ''),
        url: String(config && config.url !== undefined ? config.url : ''),
        disabled: node.get('disabled') === true,
      })
    })
  }
  return rows
}

function isOwnMcpRow(row) {
  return typeof row.id === 'string'
    && row.id.startsWith(MCP_ROW_PREFIX)
    && MCP_OWN_PACKAGES.has(row.name)
}

function otherGatewayMcpPrefixes(gateway, gateways) {
  const ownId = String(gateway && gateway.id !== undefined ? gateway.id : '')
  const prefixes = new Set()
  for (const item of Array.isArray(gateways) ? gateways : []) {
    if (item === null || typeof item !== 'object') continue
    if (String(item.id === undefined ? '' : item.id) === ownId) continue
    prefixes.add(MCP_ROW_PREFIX + mcpGatewaySlug(item) + '-')
  }
  return prefixes
}

async function provisionMcpCredential(credentials, ref, key) {
  if (credentials === undefined || credentials === null) return false
  if (typeof credentials.set !== 'function') return false
  try {
    if (typeof credentials.resolve === 'function') {
      const current = await credentials.resolve(ref)
      if (current && current.value === key) return true
    }
  } catch {
    /* try to write the value below */
  }
  try {
    await credentials.set(ref, key)
    return true
  } catch {
    return false
  }
}

function desiredMcpRow(item, headers, existing) {
  const baseConfig = existing && existing.config && typeof existing.config === 'object' && !Array.isArray(existing.config)
    ? { ...existing.config }
    : {}
  delete baseConfig.enabled
  delete baseConfig.serverName
  delete baseConfig.transport
  delete baseConfig.url
  delete baseConfig.headers
  const row = {
    id: item.id,
    name: MCP_PACKAGE,
    config: {
      serverName: item.serverName,
      transport: 'streamable-http',
      url: item.url,
      headers,
      ...baseConfig,
    },
  }
  if (existing && existing.disabled === true) row.disabled = true
  return row
}

async function writePatchAtomically(path, text) {
  const temp = path + '.tmp-dsh-magpie-' + process.pid
  try {
    await fs.writeFile(temp, text, 'utf8')
    await fs.rename(temp, path)
  } catch (error) {
    await fs.unlink(temp).catch(() => undefined)
    throw error
  }
}

/**
 * Write the gateway's effective MCP target(s) into the profile's patch layer.
 *
 * Rows use the official `@deepseek-ai/dsh-mcp-manager/server` row format, so
 * the built-in Connectors tab (custom MCP servers) lists them. Rows this plugin
 * wrote earlier (including the old `dsh-mcp-client` rows) are cleaned up, while
 * rows of other gateways and rows created by hand are left untouched.
 */
async function syncMcpRows(gateway, servers, options = {}) {
  const yaml = loadYaml()
  const path = profilePatchPath()
  let text = ''
  try {
    text = await fs.readFile(path, 'utf8')
  } catch {
    text = ''
  }
  const doc = yaml.parseDocument(text === '' ? '[]' : text)
  if (doc.errors.length > 0) throw new Error('无法解析 ' + path + '：' + doc.errors[0].message)
  const root = doc.contents
  if (!yaml.isSeq(root)) throw new Error(path + ' 的顶层不是一个 YAML 数组')

  const managed = Array.isArray(options.managed) ? options.managed.map(String) : []
  const otherPrefixes = otherGatewayMcpPrefixes(gateway, options.gateways)
  const apiKey = String(gateway && gateway.apiKey ? gateway.apiKey : '').trim()
  const credentials = options.credentials
  const slug = mcpGatewaySlug(gateway)

  const wanted = []
  const usedIds = new Set()
  const usedNames = new Set()
  const skipped = []
  for (const server of Array.isArray(servers) ? servers : []) {
    if (server === null || typeof server !== 'object') continue
    const url = String(server.url === undefined || server.url === null ? '' : server.url).trim()
    if (url === '') continue
    const isHub = server.hub === true
    const serverName = isHub ? mcpHubServerName(gateway) : mcpServerName(server.name, 'server')
    const keyPart = isHub ? 'hub' : mcpServerName(server.name, 'server')
    const id = MCP_ROW_PREFIX + slug + '-' + keyPart
    if (usedIds.has(id) || usedNames.has(serverName)) {
      skipped.push({ id, reason: 'serverName 重复，未写入' })
      continue
    }
    usedIds.add(id)
    usedNames.add(serverName)
    wanted.push({ id, serverName, url, hub: isHub })
  }

  const wantedById = new Map(wanted.map(item => [item.id, item]))
  const rows = mcpPatchRows(doc, yaml)
  const reuse = new Map()
  const remove = []
  const foreignIds = new Set()
  const foreignNames = new Set()
  for (const row of rows) {
    const other = [...otherPrefixes].some(prefix => row.id.startsWith(prefix))
    const owned = isOwnMcpRow(row) && other === false
    if (owned) {
      if (row.id === '' || wantedById.has(row.id) === false || reuse.has(row.id)) {
        remove.push(row)
        continue
      }
      reuse.set(row.id, row)
      continue
    }
    if (row.id !== '') foreignIds.add(row.id)
    if (row.serverName !== '') foreignNames.add(row.serverName)
  }

  const toWrite = []
  for (const item of wanted) {
    if (foreignIds.has(item.id)) {
      skipped.push({ id: item.id, reason: '该 id 已被其他行占用，未覆盖' })
      continue
    }
    if (foreignNames.has(item.serverName)) {
      skipped.push({ id: item.id, reason: 'serverName 已被其他 MCP 行占用，未覆盖' })
      continue
    }
    toWrite.push(item)
  }

  const headersByServer = new Map()
  for (const item of toWrite) {
    const headers = {}
    if (apiKey !== '') {
      const ref = mcpCredentialRef(item.serverName)
      const stored = await provisionMcpCredential(credentials, ref, apiKey)
      headers.Authorization = stored ? 'Bearer $' + '{credential:' + ref + '}' : 'Bearer ' + apiKey
    }
    headersByServer.set(item.serverName, headers)
  }

  const removed = []
  const touchedEntries = new Set()
  const removeNode = node => {
    for (const entry of root.items) {
      if (!yaml.isMap(entry)) continue
      const insert = entry.get('insert')
      if (!yaml.isSeq(insert)) continue
      const at = insert.items.indexOf(node)
      if (at !== -1) {
        insert.items.splice(at, 1)
        touchedEntries.add(entry)
        return true
      }
    }
    return false
  }
  for (const row of remove) {
    if (removeNode(row.node)) removed.push(row.id)
  }

  let targetEntry = null
  for (const entry of root.items) {
    if (!yaml.isMap(entry)) continue
    const insert = entry.get('insert')
    if (yaml.isSeq(insert)) {
      targetEntry = entry
      break
    }
  }
  const ensureTarget = () => {
    if (targetEntry !== null && root.items.includes(targetEntry)) return targetEntry
    targetEntry = doc.createNode({ insert: [] })
    root.add(targetEntry)
    return targetEntry
  }

  const added = []
  const replaced = []
  let changed = removed.length > 0
  for (const item of toWrite) {
    const existingRow = reuse.get(item.id)
    const headers = headersByServer.get(item.serverName) || {}
    const existingPlain = existingRow === undefined ? undefined : {
      id: existingRow.id,
      name: existingRow.name,
      config: yaml.isMap(existingRow.node.get('config')) ? existingRow.node.get('config').toJSON() : {},
      ...(existingRow.disabled === true ? { disabled: true } : {}),
    }
    const desired = desiredMcpRow(item, headers, existingPlain)
    if (existingRow !== undefined) {
      if (jsonEqual(existingPlain, desired)) continue
      const node = doc.createNode(desired)
      const insert = existingRow.entry.get('insert')
      const at = yaml.isSeq(insert) ? insert.items.indexOf(existingRow.node) : -1
      if (at !== -1) insert.items[at] = node
      else {
        const owner = ensureTarget()
        owner.get('insert').add(node)
        touchedEntries.add(owner)
      }
      touchedEntries.add(existingRow.entry)
      replaced.push(item.id)
      changed = true
    } else {
      const owner = ensureTarget()
      owner.get('insert').add(doc.createNode(desired))
      touchedEntries.add(owner)
      added.push(item.id)
      changed = true
    }
  }

  for (const entry of touchedEntries) {
    if (!root.items.includes(entry)) continue
    const insert = entry.get('insert')
    if (yaml.isSeq(insert) && insert.items.length === 0) {
      const at = root.items.indexOf(entry)
      if (at !== -1) root.items.splice(at, 1)
    }
  }

  if (changed) {
    await fs.mkdir(join(path, '..'), { recursive: true })
    await fs.copyFile(path, path + '.bak-dsh-magpie').catch(() => undefined)
    await writePatchAtomically(path, String(doc))
  }

  const finalIds = new Set(mcpPatchRows(doc, yaml).map(row => row.id).filter(id => id !== ''))
  const nextManaged = new Set()
  for (const id of managed) {
    if (finalIds.has(id)) nextManaged.add(id)
  }
  for (const item of toWrite) {
    if (finalIds.has(item.id)) nextManaged.add(item.id)
  }
  const nextList = [...nextManaged]
  const managedChanged = nextList.length !== managed.length || nextList.some((id, index) => id !== managed[index])
  if (managedChanged && typeof options.rememberManaged === 'function') {
    await options.rememberManaged(nextList)
  }
  return { added, replaced, removed, skipped, patchPath: path }
}

async function readMcpRows(gateway, options = {}) {
  const yaml = loadYaml()
  const path = profilePatchPath()
  const rows = []
  let doc
  try {
    doc = yaml.parseDocument(await fs.readFile(path, 'utf8'))
  } catch {
    return rows
  }
  const managedSet = new Set((Array.isArray(options.managed) ? options.managed : []).map(String))
  const otherPrefixes = otherGatewayMcpPrefixes(gateway, options.gateways)
  for (const row of mcpPatchRows(doc, yaml)) {
    if (!isOwnMcpRow(row)) continue
    if ([...otherPrefixes].some(prefix => row.id.startsWith(prefix))) continue
    rows.push({
      id: row.id,
      serverName: row.serverName,
      url: row.url,
      enabled: row.disabled !== true,
      managed: managedSet.has(row.id),
      package: row.name,
      hub: row.url.endsWith(MCP_HUB_PATH) || row.url.includes(MCP_HUB_PATH + '/'),
    })
  }
  return rows
}

// ---------------------------------------------------------------------------
// Gateway rows
// ---------------------------------------------------------------------------

/** Every provider this plugin registers is prefixed with this. */
const PROVIDER_PREFIX = 'dsh-magpie-'

/** A name a person can read, derived from a URL, for a gateway nobody named yet. */
function nameFromUrl(url) {
  const text = String(url || '').trim()
  if (text === '') return 'gateway'
  try {
    const host = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`).hostname
    const first = host.split('.').filter(part => part !== '' && part !== 'www')[0] || host
    return first
  } catch {
    return 'gateway'
  }
}

/** A stable, URL-safe id for a new gateway. */
function newGatewayId(taken) {
  const used = new Set(Array.isArray(taken) ? taken : [])
  for (let index = 1; index < 10000; index += 1) {
    const id = `gw-${index}`
    if (!used.has(id)) return id
  }
  return `gw-${Date.now()}`
}

/**
 * The gateway list a fresh install starts from.
 *
 * A profile upgrading from the single-gateway version has its address and key
 * in the plugin config, so that pair becomes gateway #1 rather than being
 * dropped — an upgrade must not look like "my gateway disappeared".
 */
function legacyGatewayFrom(config) {
  const baseUrl = String(config?.baseUrl || '').trim()
  const apiKey = String(config?.apiKey || '').trim()
  const adminUrl = String(config?.adminUrl || '').trim()
  if (baseUrl === '' && apiKey === '') return []
  return [{
    id: 'gw-1',
    name: nameFromUrl(baseUrl || BASEURL_DEFAULT),
    baseUrl: baseUrl === '' ? BASEURL_DEFAULT : baseUrl,
    apiKey,
    adminUrl,
    enabled: true,
  }]
}

/**
 * Bring a persisted store up to the multi-gateway shape.
 *
 * Three shapes can be on disk: the multi-gateway one (nothing to do), the
 * single-gateway one (`baseUrl`/`apiKey`/`adminUrl` plus a flat `hidden`/`order`),
 * and an empty one. The single-gateway fields are folded into gateway #1 and its
 * display decisions move into `gatewayState`, so the same gateway keeps the same
 * models hidden after the upgrade.
 */
function migrateGatewayStore(store) {
  const state = store.get()
  const gateways = Array.isArray(state.gateways) ? state.gateways.filter(row => row && typeof row === 'object') : []
  const legacyBase = String(state.baseUrl || '').trim()
  const legacyKey = String(state.apiKey || '').trim()
  const legacyAdmin = String(state.adminUrl || '').trim()
  const legacyHidden = Array.isArray(state.hidden) ? state.hidden : undefined
  const legacyOrder = Array.isArray(state.order) ? state.order : undefined
  // `baseUrl` alone proves nothing: the previous version shipped a default for
  // it, so a fresh profile would look like a configured one. A key, a console
  // URL or an actual display decision is evidence a human configured something.
  const hasLegacy = legacyKey !== ''
    || legacyAdmin !== ''
    || (legacyHidden !== undefined && legacyHidden.length > 0)
    || (legacyOrder !== undefined && legacyOrder.length > 0)

  if (!hasLegacy && gateways.length === 0) return

  const next = gateways.map((row, index) => ({
    id: String(row.id || `gw-${index + 1}`),
    name: String(row.name || nameFromUrl(row.baseUrl)),
    baseUrl: String(row.baseUrl || ''),
    apiKey: String(row.apiKey || ''),
    adminKey: String(row.adminKey || ''),
    adminBaseUrl: String(row.adminBaseUrl || ''),
    adminUrl: String(row.adminUrl || ''),
    enabled: row.enabled !== false,
  }))

  // A gateway with no key cannot reach anything, so a stored address alone is
  // not evidence that someone configured a gateway — it is the leftover default.
  if (next.length === 0 && legacyKey !== '') {
    next.push({
      id: 'gw-1',
      name: nameFromUrl(legacyBase || BASEURL_DEFAULT),
      baseUrl: legacyBase || BASEURL_DEFAULT,
      apiKey: legacyKey,
      adminUrl: legacyAdmin,
      enabled: true,
    })
  }

  const display = { ...(state.gatewayState && typeof state.gatewayState === 'object' ? state.gatewayState : {}) }
  if ((legacyHidden !== undefined || legacyOrder !== undefined) && next.length > 0 && display[next[0].id] === undefined) {
    display[next[0].id] = { hidden: legacyHidden || [], order: legacyOrder || [] }
  }

  void store.patch({
    gateways: next,
    gatewayState: display,
    // Retire the single-gateway fields so a later read cannot resurrect them.
    baseUrl: undefined,
    apiKey: undefined,
    adminUrl: undefined,
    providerId: undefined,
    displayName: undefined,
    hidden: undefined,
    order: undefined,
  }).catch(() => undefined)
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// dsh-go native surfaces (composer strip + quota panel)
// ---------------------------------------------------------------------------
//
// dsh-go is the third-party mobile client for DeepSeek Harness. It draws
// plugin views natively from JSON: `package.json` -> `dshGo` declares where
// they appear (a status strip above the composer and a panel), and the host
// half feeds them through the bridge's `ctx.dshGo`. The web UI is untouched:
// the bridge only exists in dsh-go, so the `ctx.inject(['dshGo'], ...)` block
// below stays dormant on every other host.

function nativeWords(locale) {
  const en = typeof locale === 'string' && locale.toLowerCase().startsWith('en')
  if (en) {
    return {
      todayCost: 'Today cost', todayCalls: 'Requests today', providers: 'Upstreams',
      gateway: 'Gateway', provider: 'Upstream', left: 'Left', accounts: 'Accounts',
      refresh: 'Refresh', refreshing: 'Refreshing gateway quota…',
      strip: (cost, calls) => 'Today $' + cost + ' · ' + calls + ' calls',
      stripLoading: 'Magpie: reading quota…', stripOff: 'Magpie not configured', stripReady: 'Magpie quota ready',
      loading: 'Reading gateway quota…', noGateway: 'No enabled Magpie gateway',
      source: source => source === '' ? '' : ' · source ' + source,
      updated: text => ' · updated ' + text,
      gateways: count => count + (count === 1 ? ' gateway' : ' gateways'),
      errors: text => ' · ' + text,
      leftPercent: value => 'Left ' + value,
      balance: value => 'Balance ' + value,
      usedUp: 'used up', readError: 'read error', noCard: 'No data',
    }
  }
  return {
    todayCost: '今日花费', todayCalls: '今日请求', providers: '上游卡',
    gateway: '网关', provider: '上游', left: '剩余', accounts: '账号',
    refresh: '刷新', refreshing: '正在刷新网关额度…',
    strip: (cost, calls) => '今日 $' + cost + ' · ' + calls + ' 次',
    stripLoading: 'Magpie 额度读取中…', stripOff: 'Magpie 未配置', stripReady: 'Magpie 额度已就绪',
    loading: '网关额度读取中…', noGateway: '没有启用的 Magpie 网关',
    source: source => source === '' ? '' : ' · 来源 ' + source,
    updated: text => ' · 更新于 ' + text,
    gateways: count => count + ' 个网关',
    errors: text => ' · ' + text,
    leftPercent: value => '剩余 ' + value,
    balance: value => '余额 ' + value,
    usedUp: '用尽', readError: '读取失败', noCard: '无数据',
  }
}

const nativeCountText = value => {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return '—'
  if (n >= 1000000) return (Math.round(n / 100000) / 10) + 'M'
  if (n >= 1000) return (Math.round(n / 100) / 10) + 'k'
  return String(Math.round(n))
}

const nativeClipText = (text, limit) => {
  const chars = Array.from(String(text || ''))
  return chars.length <= limit ? chars.join('') : chars.slice(0, Math.max(0, limit - 1)).join('') + '…'
}

function nativeQuotaView(caps) {
  const words = nativeWords(caps && caps.locale)
  return {
    type: 'stack',
    children: [
      {
        type: 'row',
        children: [
          { type: 'metric', label: words.todayCost, value: { $: 'data.cost' } },
          { type: 'metric', label: words.todayCalls, value: { $: 'data.calls' } },
          { type: 'metric', label: words.providers, value: { $: 'data.providers' } },
        ],
      },
      { type: 'text', text: { $: 'data.status' }, tone: 'muted' },
      {
        type: 'table',
        columns: [words.gateway, words.provider, words.left, words.accounts],
        rows: { $: 'data.rows' },
      },
      { type: 'actions', items: [{ label: words.refresh, icon: 'refresh', action: 'refresh' }] },
    ],
  }
}

export function apply(ctx, config) {
  try {
    return applyInner(ctx, config)
  } catch (error) {
    try { require('node:fs').appendFileSync(join(dshHome(), 'storages', 'magpie', 'activation-error.log'), new Date().toISOString() + ' apply threw: ' + (error && error.stack) + '\n') } catch {}
    throw error
  }
}

function applyInner(ctx, config) {
  const logger = ctx.logger ?? console

  // dsh-magpie draws its own settings page in the web client
  // (`settings.section`), so it opts out of the auto-generated config page.
  // DSH-GO reads this policy to offer the web settings entry on the plugin
  // detail page while the Config schema fields remain drawable natively.
  ctx.inject(['settings'], child => {
    const settings = child && child.settings
    if (!settings || typeof settings.configure !== 'function' || ctx.fiber === undefined) return
    child.effect(() => settings.configure({ auto: false }, ctx.fiber), 'dsh-magpie: settings page policy')
  })

  // A plugin that throws during activation leaves no trace in the harness log,
  // and the failure then reads only as `fiberPhase: failed` from the outside.
  // Recording the real error beside the plugin's own state makes that failure
  // diagnosable without a debugger.
  const trace = (stage, error) => {
    try {
      const line = `${new Date().toISOString()} ${stage}: ${error?.stack ?? error}\n`
      void fs.mkdir(defaultDataDir(), { recursive: true })
        .then(() => fs.appendFile(join(defaultDataDir(), 'activation-error.log'), line, 'utf8'))
        .catch(() => undefined)
    } catch {
      /* nothing left to report to */
    }
    logger.error?.(`dsh-magpie: ${stage} 失败：${errorText(error)}`)
  }

  const optional = serviceName => {
    try {
      return ctx.get(serviceName)
    } catch {
      return undefined
    }
  }

  // ---- the runtime cache ----
  //
  // A profile holds a *list* of gateways, each an independent connection. The
  // store keeps only what is durable (addresses, keys, per-gateway display
  // decisions); everything a gateway answered — its catalogue, its quota, its
  // MCP servers — lives in `runtime`, keyed by gateway id, because it is a
  // cache and must never be written to disk as configuration.
  //
  // The one legacy shape worth caring about is the previous single-gateway
  // state: a profile upgrading into this version has `baseUrl`/`apiKey`/
  // `adminUrl`/`hidden`/`order` at the top level. Turning that into gateway #1
  // is what makes the upgrade invisible to the user.
  const seed = {
    gateways: legacyGatewayFrom(config),
    gatewayState: {},
    refreshSeconds: Number.isFinite(config?.refreshSeconds) ? config.refreshSeconds : STATE_DEFAULTS.refreshSeconds,
    quotaSeconds: Number.isFinite(config?.quotaSeconds) ? config.quotaSeconds : STATE_DEFAULTS.quotaSeconds,
  }
  const store = new Store(join(defaultDataDir(), 'settings.json'), seed)

  const runtime = new Map()

  // dsh-go native subscribers: the strip and the panel are re-emitted whenever
  // a quota read lands or the gateway list changes. Nothing here touches the
  // web half; on hosts without the dsh-go bridge the set stays empty.
  const nativeWatchers = new Set()
  const watchNative = push => {
    const run = () => {
      try { push() } catch { /* a dead bridge subscription must not stop quota refresh */ }
    }
    run()
    nativeWatchers.add(run)
    return () => nativeWatchers.delete(run)
  }
  const notifyNative = () => { for (const run of [...nativeWatchers]) run() }

  /** The cache bucket for one gateway, created on first use. */
  function unitOf(gatewayId) {
    const id = String(gatewayId || '')
    let unit = runtime.get(id)
    if (unit === undefined) {
      // Start from the catalogue this gateway last answered with (see
      // STATE_DEFAULTS.catalogCache): a route can then be published the instant
      // the plugin activates, instead of waiting for a round-trip.
      const cached = store.get().catalogCache?.[id]
      unit = {
        catalog: {
          entries: Array.isArray(cached?.entries) ? cached.entries : [],
          lastError: '',
          loadedAt: num(cached?.loadedAt),
        },
        quota: { ...emptyQuota() },
        mcpServers: [],
        mcpHub: null,
        mcpGatewayServers: [],
        mcpSkipped: [],
        mcpLastError: '',
        refreshing: false,
        quotaFetching: null,
      }
      runtime.set(id, unit)
    }
    return unit
  }

  const gatewaysOf = () => (Array.isArray(store.get().gateways) ? store.get().gateways : [])
  const gatewayById = gatewayId => gatewaysOf().find(gateway => gateway.id === String(gatewayId || ''))
  const enabledGateways = () => gatewaysOf().filter(gateway => gateway.enabled !== false)

  const providerIdOf = gateway => `${PROVIDER_PREFIX}${gateway.id}`
  const displayNameOf = gateway => `${DISPLAY_DEFAULT}-${gateway.name || gateway.id}`

  /** Resolve a DSH provider id back to its gateway row. */
  const gatewayForProvider = provider => {
    const id = String(provider || '')
    if (!id.startsWith(PROVIDER_PREFIX)) return undefined
    return gatewayById(id.slice(PROVIDER_PREFIX.length))
  }

  /** The per-gateway display decisions, defaulted. */
  function displayStateOf(gatewayId) {
    const all = store.get().gatewayState
    const entry = all && typeof all === 'object' ? all[gatewayId] : undefined
    return {
      hidden: Array.isArray(entry?.hidden) ? entry.hidden : [],
      order: Array.isArray(entry?.order) ? entry.order : [],
    }
  }

  async function patchDisplayState(gatewayId, patch) {
    const all = { ...(store.get().gatewayState || {}) }
    all[gatewayId] = { ...displayStateOf(gatewayId), ...patch }
    await store.patch({ gatewayState: all })
  }

  /**
   * The entries to publish for one gateway.
   *
   * Prefers what the gateway answered this session, but falls back to the
   * persisted last answer. The fallback matters because a unit can be created
   * before the store is read — an empty unit is memoized, and it must not hide
   * the cache that was on disk the whole time.
   */
  const getCatalog = gatewayId => {
    const live = unitOf(gatewayId).catalog.entries
    if (live.length > 0) return live
    const cached = store.get().catalogCache?.[String(gatewayId || '')]
    return Array.isArray(cached?.entries) ? cached.entries : []
  }

  const announce = () => {
    try {
      if (typeof ctx.emit === 'function') ctx.emit('llm/adapters-updated')
    } catch {
      /* an older host without the event still lists the catalogue on read */
    }
  }

  /**
   * Remember one gateway's latest catalogue in the durable store.
   *
   * Kept beside `gatewayState` rather than in the runtime cache on purpose: the
   * runtime cache is exactly what is missing at a cold start. The write is
   * fire-and-forget and only touches this gateway's key, so one slow write can
   * never block a refresh or another gateway.
   */
  async function persistCatalog(gatewayId, entries, loadedAt) {
    try {
      const cache = { ...(store.get().catalogCache || {}) }
      cache[gatewayId] = { entries, loadedAt }
      await store.patch({ catalogCache: cache })
    } catch (error) {
      logger.warn?.(`dsh-magpie: 无法缓存网关目录：${errorText(error)}`)
    }
  }

  async function refreshModels(gatewayId) {
    const gateway = gatewayById(gatewayId)
    // A timer may fire for a gateway that was just removed; that is a race, not
    // a failure, and it must never surface as a thrown error during boot.
    if (gateway === undefined) return undefined
    const unit = unitOf(gateway.id)
    unit.refreshing = true
    try {
      const payload = await gatewayJson(gateway, '/models')
      const entries = normaliseCatalogue(payload?.data)
      if (entries.length > 0) {
        unit.catalog.entries = entries
        unit.catalog.loadedAt = Date.now()
        unit.catalog.lastError = ''
        // Persist the answer so the next start can publish a route before the
        // gateway replies. Written off the critical path: a slow disk must not
        // hold the refresh that keeps the picker current.
        void persistCatalog(gateway.id, entries, unit.catalog.loadedAt)
      }
    } catch (error) {
      unit.catalog.lastError = errorText(error)
    }
    unit.refreshing = false
    announce()
    // The catalogue that just arrived may carry a model this gateway will not
    // enumerate, which is the only thing models.dev is consulted for.
    requestModelsDev()
    return unit.catalog
  }

  async function refreshQuota(gatewayId, options = {}) {
    const gateway = gatewayById(gatewayId)
    if (gateway === undefined) return undefined
    const unit = unitOf(gateway.id)
    const force = options && options.force === true
    if (unit.quotaFetching) {
      await unit.quotaFetching.catch(() => undefined)
      if (!force) return unit.quota
    }
    if (!force && Date.now() - (Number(unit.quota.fetchedAt) || 0) < QUOTA_TTL_MS) return unit.quota
    const task = (async () => {
      try {
        const next = await readQuota(gateway)
        Object.assign(unit.quota, next)
        notifyNative()
        return unit.quota
      } finally {
        if (unit.quotaFetching === task) unit.quotaFetching = null
      }
    })()
    unit.quotaFetching = task
    return task
  }

  /** Effective native-search bridge mode: runtime override, then plugin config, then replace. */
  const webSearchModeOf = () => {
    const stored = String(store.get().webSearchMode || '')
    if (stored === 'replace' || stored === 'register') return stored
    return config?.webSearchMode === 'register' ? 'register' : 'replace'
  }

  async function refreshMcp(gatewayId) {
    const gateway = gatewayById(gatewayId)
    if (gateway === undefined) return []
    const unit = unitOf(gateway.id)
    try {
      const info = await gatewayMcpTargets(gateway)
      const listed = Array.isArray(info.servers) ? info.servers : []
      // In replace mode the native search tool already fronts this endpoint:
      // keep its descriptor for endpoint discovery, but do not expose it as a
      // separate MCP server to register. `register` and hub keep the old list.
      const skipped = webSearchModeOf() === 'replace'
        ? listed.filter(server => server && server.hub !== true && server.name === WEB_SEARCH_SERVER_NAME)
        : []
      unit.mcpServers = skipped.length === 0 ? listed : listed.filter(server => !skipped.includes(server))
      unit.mcpSkipped = skipped.map(server => server.name)
      unit.mcpHub = info.hub
      unit.mcpGatewayServers = info.gatewayServers
      unit.mcpLastError = ''
    } catch (error) {
      unit.mcpLastError = errorText(error)
    }
    return unit.mcpServers
  }

  // The route writer runs before, and independently of, the store read — so it
  // must not run *against an unread store*: at that instant every gateway list is
  // empty, and a sync would faithfully delete every route the document holds.
  // This promise is resolved once the store is loaded (or has failed to load),
  // and the first sync waits on it. It also lets HTTP ops avoid the same window.
  let markLoaded = () => {}
  const loaded = new Promise(resolve => { markLoaded = resolve })

  /**
   * Keep DSH's own web provider selection in the configured bridging mode.
   * `replace` pins both DSH capabilities to the Magpie provider and remembers
   * the user's prior explicit selection; `register` leaves DSH's selection
   * alone, and restores the remembered selection after a replace -> register switch.
   */
  async function syncWebSearchBridge(mode) {
    const webService = optional('web')
    const settings = optional('settings')
    if (webService === undefined || settings === undefined) return
    if (typeof settings.describe !== 'function' || typeof settings.replace !== 'function') return
    const descriptor = settings.describe().find(row => row && row.ns === 'web')
    if (descriptor === undefined) return
    const currentState = store.get().webSearchBridge && typeof store.get().webSearchBridge === 'object'
      ? store.get().webSearchBridge
      : { pinned: false, previous: {} }
    if (mode === 'replace') {
      let previous = currentState.pinned === true && currentState.previous && typeof currentState.previous === 'object'
        ? { ...currentState.previous }
        : null
      if (previous === null) {
        previous = explicitWebSelection(descriptor)
        await store.patch({ webSearchBridge: { pinned: true, previous } })
      }
      const current = explicitWebSelection(descriptor)
      if (current.searchProvider !== WEB_SEARCH_PROVIDER_ID || current.fetchProvider !== WEB_SEARCH_PROVIDER_ID) {
        await settings.replace('web', {
          ...current,
          searchProvider: WEB_SEARCH_PROVIDER_ID,
          fetchProvider: WEB_SEARCH_PROVIDER_ID,
        }, descriptor.revision)
      }
      return
    }
    if (currentState.pinned !== true) return
    const current = explicitWebSelection(descriptor)
    const previous = currentState.previous && typeof currentState.previous === 'object' ? currentState.previous : {}
    const next = { ...current }
    let changed = false
    for (const field of ['searchProvider', 'fetchProvider']) {
      if (current[field] !== WEB_SEARCH_PROVIDER_ID) continue
      if (typeof previous[field] === 'string' && previous[field] !== '') next[field] = previous[field]
      else delete next[field]
      changed = true
    }
    if (changed) await settings.replace('web', next, descriptor.revision)
    await store.patch({ webSearchBridge: { pinned: false, previous: {} } })
  }

  /** The first enabled, configured gateway supplies the Magpie search MCP. */
  const webSearchGatewayOf = () => enabledGateways().find(gateway =>
    apiRootOf(gateway && gateway.baseUrl) !== '' && String(gateway && gateway.apiKey ? gateway.apiKey : '').trim() !== '')

  // ---- virtual Magpie Library skills ----
  //
  // Pure virtual: the gateway Library is fetched into memory and only SKILL.md
  // bodies are exposed through ctx.skills. Nothing is written under
  // DSH_HOME/skills, no symlinks are created and no profile patch is touched.
  // The global provider uses the lowest priority (rank 1000), so a local
  // same-name skill wins by default. For each same-name skill the user chooses
  // "gateway-first", a second provider is registered into every live agent's
  // own scope (rank 0): that is the nearest scope layer and overrides local.

  const skillSync = {
    gatewayId: '',
    etag: '',
    loadedAt: 0,
    checkedAt: 0,
    lastError: '',
    libraryCount: 0,
    eligibleCount: 0,
    skills: [],
    skipped: [],
    conflicts: [],
    controls: new Set(),
    agentRegistrations: new Map(),
    inFlight: null,
  }

  const skillGatewayOf = () => webSearchGatewayOf()

  const skillSyncEnabledOf = () => {
    const stored = store.get().skillSyncEnabled
    if (typeof stored === 'boolean') return stored
    return config && config.skillSyncEnabled !== undefined ? config.skillSyncEnabled !== false : true
  }

  const skillConflictChoicesOf = () => {
    const raw = store.get().skillConflictChoices
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  }

  const skillChoiceOf = name => (skillConflictChoicesOf()[name] === 'gateway-first' ? 'gateway-first' : 'local-first')

  const skillDisabledOf = () => {
    const raw = store.get().skillDisabled
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  }

  const isSkillDisabled = name => skillDisabledOf()[name] === true

  const gatewayFirstSkillNames = () => {
    const choices = skillConflictChoicesOf()
    const names = new Set()
    for (const skill of skillSync.skills) {
      if (isSkillDisabled(skill.name)) continue
      if (choices[skill.name] === 'gateway-first') names.add(skill.name)
    }
    return names
  }

  const skillCandidateOf = (skill, rank) => ({
    name: skill.name,
    description: skill.description,
    ...(skill.whenToUse === undefined ? {} : { whenToUse: skill.whenToUse }),
    invocation: { ...skill.invocation },
    source: SKILL_SYNC_SOURCE,
    provider: SKILL_SYNC_PROVIDER_NAME,
    resourceBase: skill.resourceBase,
    rank,
    locator: skill,
  })

  const skillDefinitionOf = skill => ({
    name: skill.name,
    description: skill.description,
    ...(skill.whenToUse === undefined ? {} : { whenToUse: skill.whenToUse }),
    invocation: { ...skill.invocation },
    source: SKILL_SYNC_SOURCE,
    provider: SKILL_SYNC_PROVIDER_NAME,
    resourceBase: skill.resourceBase,
    ...(skill.metadata === undefined ? {} : { metadata: skill.metadata }),
    content: skill.content,
  })

  const skillProviderFactory = scopeKind => control => {
    skillSync.controls.add(control)
    if (control && control.signal && typeof control.signal.addEventListener === 'function') {
      control.signal.addEventListener('abort', () => { skillSync.controls.delete(control) }, { once: true })
    }
    return {
      name: SKILL_SYNC_PROVIDER_NAME,
      async list() {
        if (!skillSyncEnabledOf()) return []
        let skills = skillSync.skills.filter(skill => !isSkillDisabled(skill.name))
        if (scopeKind === 'agent') {
          const wanted = gatewayFirstSkillNames()
          if (wanted.size === 0) return []
          skills = skills.filter(skill => wanted.has(skill.name))
        }
        const rank = scopeKind === 'agent' ? SKILL_SYNC_RANK_AGENT : SKILL_SYNC_RANK_GLOBAL
        return skills.map(skill => skillCandidateOf(skill, rank))
      },
      async get(candidate) {
        if (!skillSyncEnabledOf()) return undefined
        const skill = candidate && candidate.locator
        if (skill === null || typeof skill !== 'object' || !skillSync.skills.includes(skill)) return undefined
        if (isSkillDisabled(skill.name)) return undefined
        if (scopeKind === 'agent' && !gatewayFirstSkillNames().has(skill.name)) return undefined
        return skillDefinitionOf(skill)
      },
    }
  }

  const skillInvalidateAll = () => {
    for (const control of [...skillSync.controls]) {
      try {
        control.invalidate()
      } catch {
        /* a disposed registration may already be gone */
      }
    }
  }

  const clearSkillData = () => {
    skillSync.etag = ''
    skillSync.loadedAt = 0
    skillSync.checkedAt = 0
    skillSync.libraryCount = 0
    skillSync.eligibleCount = 0
    skillSync.skills = []
    skillSync.skipped = []
    skillSync.conflicts = []
  }

  const skillConflictsOf = () => skillSync.conflicts.map(row => ({
    name: row.name,
    localProvider: row.localProvider,
    localSource: row.localSource,
    choice: skillChoiceOf(row.name),
  }))

  const localSkillRowsForConflicts = async skillsService => {
    const presets = optional('agentPresets')
    if (presets && typeof presets.acquireScope === 'function') {
      let lease
      try {
        lease = await presets.acquireScope()
      } catch {
        try {
          const listed = typeof presets.list === 'function' ? await presets.list() : []
          const firstId = Array.isArray(listed) && listed.length > 0 && listed[0] && typeof listed[0].id === 'string' ? listed[0].id : undefined
          if (firstId !== undefined) lease = await presets.acquireScope(firstId)
        } catch {
          lease = undefined
        }
      }
      if (lease && lease.key !== undefined) {
        try {
          return await skillsService.list({ scope: lease.key })
        } finally {
          try {
            if (typeof lease[Symbol.asyncDispose] === 'function') await lease[Symbol.asyncDispose]()
          } catch {
            /* lease cleanup must not break the read */
          }
        }
      }
    }
    const agentsService = optional('agents')
    let live = []
    if (agentsService && typeof agentsService.list === 'function') {
      try { live = agentsService.list() } catch { live = [] }
    }
    if (Array.isArray(live) && live.length > 0 && live[0] && live[0].ctx) {
      return await skillsService.list({ scope: live[0] })
    }
    return await skillsService.list({})
  }

  const updateSkillConflicts = async () => {
    const names = new Set(skillSync.skills.map(skill => skill.name))
    const skillsService = optional('skills')
    if (names.size === 0 || skillsService === undefined || typeof skillsService.list !== 'function') {
      skillSync.conflicts = []
      return
    }
    try {
      const rows = await localSkillRowsForConflicts(skillsService)
      const found = []
      const seen = new Set()
      for (const row of Array.isArray(rows) ? rows : []) {
        if (row === null || typeof row !== 'object') continue
        const name = String(row.name || '')
        if (name === '' || !names.has(name) || seen.has(name)) continue
        if (row.provider === SKILL_SYNC_PROVIDER_NAME) continue
        seen.add(name)
        found.push({
          name,
          localProvider: String(row.provider || ''),
          localSource: String(row.source || ''),
        })
      }
      found.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
      skillSync.conflicts = found
    } catch (error) {
      logger.warn?.('dsh-magpie: 读取本地同名 Skill 失败：' + errorText(error))
    }
  }

  const attachAgentSkillProvider = agent => {
    if (agent === null || typeof agent !== 'object' || skillSync.agentRegistrations.has(agent)) return
    const agentCtx = agent.ctx
    if (!agentCtx) return
    let skillsService
    try {
      skillsService = typeof agentCtx.get === 'function' ? agentCtx.get('skills') : agentCtx.skills
    } catch {
      skillsService = undefined
    }
    if (!skillsService || typeof skillsService.registerProvider !== 'function') return
    try {
      const dispose = skillsService.registerProvider(skillProviderFactory('agent'))
      skillSync.agentRegistrations.set(agent, typeof dispose === 'function' ? dispose : () => {})
    } catch (error) {
      logger.warn?.('dsh-magpie: 注册会话 Skill 覆盖失败：' + errorText(error))
    }
  }

  const detachAgentSkillProvider = agent => {
    const dispose = skillSync.agentRegistrations.get(agent)
    if (dispose === undefined) return
    skillSync.agentRegistrations.delete(agent)
    try {
      dispose()
    } catch {
      /* the agent scope may already be disposed */
    }
  }

  const detachAllAgentSkillProviders = () => {
    for (const agent of [...skillSync.agentRegistrations.keys()]) detachAgentSkillProvider(agent)
  }

  const reconcileAgentSkillProviders = () => {
    if (!skillSyncEnabledOf() || gatewayFirstSkillNames().size === 0) {
      detachAllAgentSkillProviders()
      return
    }
    const agentsService = optional('agents')
    let live = []
    if (agentsService && typeof agentsService.list === 'function') {
      try { live = agentsService.list() } catch { live = [] }
      if (!Array.isArray(live)) live = []
      const liveSet = new Set(live)
      for (const agent of [...skillSync.agentRegistrations.keys()]) {
        if (!liveSet.has(agent)) detachAgentSkillProvider(agent)
      }
    }
    for (const agent of live) attachAgentSkillProvider(agent)
  }

  const syncSkills = options => {
    const force = Boolean(options && options.force === true)
    if (skillSync.inFlight !== null) return skillSync.inFlight
    const task = (async () => {
      const gateway = skillGatewayOf()
      if (gateway === undefined) {
        if (skillSync.gatewayId !== '') {
          skillSync.gatewayId = ''
          clearSkillData()
          reconcileAgentSkillProviders()
          skillInvalidateAll()
        }
        skillSync.lastError = '没有可用的 Magpie 网关'
        return { notModified: false }
      }
      if (skillSync.gatewayId !== gateway.id) {
        skillSync.gatewayId = gateway.id
        clearSkillData()
        skillInvalidateAll()
      }
      try {
        const response = await gatewayLibrary(gateway, { etag: force ? '' : skillSync.etag })
        const now = Date.now()
        if (response.notModified) {
          skillSync.checkedAt = now
          skillSync.lastError = ''
          return { notModified: true }
        }
        const yaml = loadYaml()
        const parsed = parseVirtualSkillsPayload(response.payload, yaml)
        skillSync.skills = parsed.skills
        skillSync.skipped = parsed.skipped
        skillSync.libraryCount = parsed.libraryCount
        skillSync.eligibleCount = parsed.eligibleCount
        skillSync.etag = response.etag || ''
        skillSync.loadedAt = now
        skillSync.checkedAt = now
        skillSync.lastError = ''
        skillInvalidateAll()
        await updateSkillConflicts()
        reconcileAgentSkillProviders()
        skillInvalidateAll()
        return { notModified: false }
      } catch (error) {
        skillSync.checkedAt = Date.now()
        skillSync.lastError = errorText(error)
        return { notModified: false }
      }
    })().finally(() => {
      if (skillSync.inFlight === task) skillSync.inFlight = null
    })
    skillSync.inFlight = task
    return task
  }

  const reconcileSkillGateway = async forceFetch => {
    const gateway = skillGatewayOf()
    if (gateway === undefined) {
      if (skillSync.gatewayId !== '') {
        skillSync.gatewayId = ''
        clearSkillData()
        reconcileAgentSkillProviders()
        skillInvalidateAll()
      }
      return
    }
    if (skillSync.gatewayId !== gateway.id) {
      skillSync.gatewayId = gateway.id
      clearSkillData()
      reconcileAgentSkillProviders()
      skillInvalidateAll()
    }
    if (skillSyncEnabledOf()) await syncSkills({ force: forceFetch === true })
  }

  const skillStatusOf = () => {
    const gateway = skillGatewayOf()
    const skillCount = skillSync.skills.length
    const disabledCount = skillSync.skills.filter(skill => isSkillDisabled(skill.name)).length
    return {
      enabled: skillSyncEnabledOf(),
      gatewayId: gateway === undefined ? '' : gateway.id,
      gatewayName: gateway === undefined ? '' : String(gateway.name || ''),
      libraryCount: skillSync.libraryCount,
      eligibleCount: skillSync.eligibleCount,
      skillCount,
      enabledCount: skillCount - disabledCount,
      disabledCount,
      skippedCount: skillSync.skipped.length,
      loadedAt: skillSync.loadedAt,
      checkedAt: skillSync.checkedAt,
      syncing: skillSync.inFlight !== null,
      lastError: skillSync.lastError,
      conflicts: skillConflictsOf(),
      activeAgentScopes: skillSync.agentRegistrations.size,
    }
  }

  const skillDetailOf = () => ({
    ...skillStatusOf(),
    skills: skillSync.skills.map(skill => ({
      name: skill.name,
      enabled: !isSkillDisabled(skill.name),
      description: skill.description,
      ...(skill.whenToUse === undefined ? {} : { whenToUse: skill.whenToUse }),
      modelInvocable: skill.invocation.modelInvocable,
      userInvocable: skill.invocation.userInvocable,
      fileCount: skill.fileCount,
    })),
    skipped: skillSync.skipped.map(row => ({ name: row.name, reason: row.reason })),
  })

  ctx.inject(['skills'], child => {
    let skillsService
    try {
      skillsService = child && (child.skills || (typeof child.get === 'function' ? child.get('skills') : undefined))
    } catch {
      skillsService = undefined
    }
    if (!skillsService || typeof skillsService.registerProvider !== 'function') return
    try {
      skillsService.registerProvider(skillProviderFactory('global'))
    } catch (error) {
      skillSync.lastError = errorText(error)
      logger.warn?.('dsh-magpie: 注册虚拟 Skill provider 失败：' + errorText(error))
    }
  })

  if (typeof ctx.on === 'function') {
    ctx.on('agent/created', payload => {
      if (!skillSyncEnabledOf() || gatewayFirstSkillNames().size === 0) return
      attachAgentSkillProvider(payload && payload.agent)
    })
    ctx.on('agent/disposed', payload => {
      detachAgentSkillProvider(payload && payload.agent)
    })
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => { detachAllAgentSkillProviders() }, 'dsh-magpie: skill agent scopes')
  }

  ctx.inject(['web'], child => {
    const web = child && (child.web || (typeof child.get === 'function' ? child.get('web') : undefined))
    if (!web || typeof web.registerSearchProvider !== 'function') return
    const endpointOf = gateway => {
      const unit = unitOf(gateway.id)
      const listed = (Array.isArray(unit.mcpGatewayServers) ? unit.mcpGatewayServers : [])
        .find(server => server && server.name === WEB_SEARCH_SERVER_NAME && String(server.path || '').trim() !== '')
      return webSearchMcpUrl(gateway, listed ? listed.path : WEB_SEARCH_MCP_PATH)
    }
    const available = () => {
      const gateway = webSearchGatewayOf()
      return gateway !== undefined && endpointOf(gateway) !== ''
    }
    const ready = async () => available()
    const providerBase = {
      id: WEB_SEARCH_PROVIDER_ID,
      title: WEB_SEARCH_PROVIDER_TITLE,
      description: WEB_SEARCH_PROVIDER_DESCRIPTION,
      available,
      ready,
    }
    const runTool = async (toolName, args, signal) => {
      const gateway = webSearchGatewayOf()
      if (gateway === undefined) throw webError('没有可用的 Magpie 网关', 'WEB_PROVIDER_CREDENTIAL_MISSING')
      return await callGatewayWebTool(gateway, endpointOf(gateway), toolName, args, signal)
    }
    child.effect(() => {
      const disposers = []
      disposers.push(web.registerSearchProvider({
        ...providerBase,
        async search(request, signal) {
          const args = { query: String(request && request.query !== undefined ? request.query : '') }
          if (Number.isFinite(request && request.maxResults) && request.maxResults > 0) {
            args.count = Math.max(1, Math.min(20, Math.trunc(request.maxResults)))
          }
          const text = await runTool('web_search', args, signal)
          return parseGatewaySearchText(text)
        },
      }))
      if (typeof web.registerFetchProvider === 'function') {
        disposers.push(web.registerFetchProvider({
          ...providerBase,
          async fetch(request, signal) {
            const url = String(request && request.url !== undefined ? request.url : '')
            const text = await runTool('web_fetch', { url, max_chars: 100000 }, signal)
            return parseGatewayFetchText(text, url)
          },
        }))
      }
      return () => {
        for (const dispose of disposers) {
          try { if (typeof dispose === 'function') dispose() } catch { /* already disposed */ }
        }
      }
    }, 'dsh-magpie: web search provider')
  })

  // ---- provider routes ----
  //
  // The gateway is a *route* on DSH's own generic OpenAI-compatible provider
  // (`llm-pi-ai`), not an adapter of ours. That is the whole design: the
  // request is built and sent by the harness, so it carries the harness's
  // `User-Agent` and its `cache_control` prefix markers — neither of which a
  // hand-written `fetch` in this plugin ever reproduced.
  //
  // Two consequences shape the code below:
  //
  //   * The route is configuration, not registration. Writing one entry into
  //     the `llm-pi-ai` settings document is all that makes the gateway's
  //     models appear, and `llm-pi-ai` publishes a configuration card for every
  //     route in that document by itself — so Settings → Models needs nothing
  //     from us.
  //   * The credential is a *reference*, never a value in that document. The
  //     key goes to the credentials seam under a name derived from the route,
  //     and the profile names the reference.
  //
  // The catalogue is the gate: a route with no models is not written at all,
  // because `llm-pi-ai` refuses a hand-declared route without one.

  /** The settings namespace of the generic provider; also its plugin row id. */
  const PI_AI_NS = 'llm-pi-ai'

  /** The credential reference for one gateway's key. */
  const keyRefOf = gatewayId => `MAGPIE_${String(gatewayId || '').toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`

  /**
   * The reasoning levels pi-ai will accept, and the gateway spelling each one
   * answers to.
   *
   * The two vocabularies are close but not equal, and the difference is a
   * rejected route rather than a degraded one: the gateway offers `none` where
   * pi-ai says `off`, and it may offer `ultra`, which pi-ai does not name at
   * all. A level pi-ai cannot name is dropped instead of passed through — one
   * unknown key fails Schemastery's check for the whole provider, taking every
   * model on the route out of the picker with it.
   */
  const PI_THINKING_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
  const PI_EFFORT_ALIAS = { none: 'off', disabled: 'off', off: 'off' }

  // ---- reasoning levels the gateway will not state (models.dev) ----
  //
  // A gateway that serves a model through a routing lane sometimes answers
  // `reasoning: true` with an empty level list. There is then nothing to declare
  // from its own answer, and the only other thing DSH's schema takes is `false`,
  // which says the model cannot reason at all - the opposite of what that same
  // answer just said. models.dev publishes a per-model `reasoning_options`, so it
  // is consulted for exactly these models and no others: where the gateway does
  // name levels its answer is the authority and stands untouched.
  const MODELS_DEV_URL = 'https://models.dev/api.json'
  const MODELS_DEV_TTL = 24 * 60 * 60 * 1000
  const MODELS_DEV_TIMEOUT = 20000
  /** A failed load is not retried on every refresh, only after this long. */
  const MODELS_DEV_RETRY = 5 * 60 * 1000

  /** model id -> the effort level sets models.dev names. Null until loaded. */
  let modelsDevIndex = null
  let modelsDevAt = 0
  let modelsDevLoading = null
  /** When a failed load may be tried again; 0 before any attempt. */
  let modelsDevRetryAt = 0
  /** Levels taken from models.dev this pass, keyed as models.dev keys them. */
  let modelsDevUsed = {}

  /**
   * The ids to try for one gateway model id.
   *
   * models.dev keys a model by its bare name, while a gateway model id carries its
   * routing lane in front (`auto/minimax-m3`), so the tail is tried as well.
   */
  function modelsDevIds(modelId) {
    const id = String(modelId || '').trim()
    if (id === '') return []
    const tail = id.slice(id.lastIndexOf('/') + 1)
    return tail !== id && tail !== '' ? [id, tail] : [id]
  }

  /**
   * One set of levels from the sets models.dev's providers name for a model.
   *
   * Providers disagree about the same model, and a routing lane may answer through
   * any of them, so the levels *every* set names are taken: a level one of them does
   * not offer could be refused upstream. When they agree on nothing, the set most of
   * them name is used instead - an empty answer is indistinguishable from 'no idea',
   * and offering nothing leaves the model unusable in the picker.
   */
  function pickModelsDevLevels(sets) {
    const tally = new Map()
    for (const set of sets) {
      const key = [...set].sort().join(',')
      const row = tally.get(key) || { values: set, votes: 0 }
      row.votes += 1
      tally.set(key, row)
    }
    const rows = [...tally.values()]
    let common = [...rows[0].values]
    for (const row of rows.slice(1)) common = common.filter(level => row.values.includes(level))
    if (common.length > 0) return common
    let best = rows[0]
    for (const row of rows) if (row.votes > best.votes) best = row
    return [...best.values]
  }

  /** The models.dev levels for one model id, from the session index or the cache. */
  function modelsDevLookup(modelId) {
    const cached = (store.get().modelsDevCache || {}).levels || {}
    for (const id of modelsDevIds(modelId)) {
      const sets = modelsDevIndex === null ? undefined : modelsDevIndex.get(id)
      if (sets !== undefined && sets.length > 0) return { id: id, levels: pickModelsDevLevels(sets) }
      const held = cached[id]
      if (Array.isArray(held) && held.length > 0) return { id: id, levels: held.slice() }
    }
    return null
  }

  /**
   * Whether any enabled gateway serves a reasoning model it would not enumerate.
   *
   * This is what keeps models.dev off the path of every other start: a profile
   * whose gateways name their levels never fetches a third-party site, and the
   * tests never touch the network.
   */
  function wantsModelsDev() {
    for (const gateway of enabledGateways()) {
      for (const entry of getCatalog(gateway.id)) {
        if (entry.reasoning && entry.efforts.length === 0) return true
      }
    }
    return false
  }

  /**
   * Load models.dev once per session, at most once a day.
   *
   * Fire-and-forget on purpose: a route must be publishable whether or not this
   * succeeds, so a slow or unreachable models.dev delays nothing. Callers that
   * need the levels await the promise it returns.
   */
  async function ensureModelsDev() {
    if (modelsDevIndex !== null && Date.now() - modelsDevAt < MODELS_DEV_TTL) return modelsDevIndex
    if (modelsDevLoading !== null) return modelsDevLoading
    if (modelsDevIndex === null && Date.now() < modelsDevRetryAt) return null
    modelsDevLoading = (async () => {
      try {
        const response = await fetch(MODELS_DEV_URL, { signal: AbortSignal.timeout(MODELS_DEV_TIMEOUT) })
        if (!response.ok) throw new Error('HTTP ' + response.status)
        const doc = await response.json()
        const index = new Map()
        for (const provider of Object.values(doc || {})) {
          const models = provider !== null && typeof provider === 'object' ? provider.models : null
          if (models === null || typeof models !== 'object') continue
          for (const [id, model] of Object.entries(models)) {
            const options = Array.isArray(model?.reasoning_options) ? model.reasoning_options : []
            const sets = []
            for (const option of options) {
              if (option?.type !== 'effort' || !Array.isArray(option.values) || option.values.length === 0) continue
              sets.push(option.values.map(value => String(value).toLowerCase()))
            }
            if (sets.length === 0) continue
            const held = index.get(id)
            if (held === undefined) index.set(id, sets)
            else held.push(...sets)
          }
        }
        modelsDevIndex = index
        modelsDevAt = Date.now()
        modelsDevRetryAt = 0
        logger.info?.(`dsh-magpie: models.dev 载入 ${index.size} 个模型的推理档位`)
      } catch (error) {
        // Leave the index null: the next pass retries, and until then a model the
        // gateway did not enumerate stays declared as non-reasoning rather than
        // being given levels nobody named.
        modelsDevRetryAt = Date.now() + MODELS_DEV_RETRY
        logger.warn?.(`dsh-magpie: 无法读取 models.dev（推理档位兜底不可用）：${errorText(error)}`)
      } finally {
        modelsDevLoading = null
      }
      return modelsDevIndex
    })()
    return modelsDevLoading
  }

  /**
   * Ask models.dev for the levels a gateway would not state, then rewrite routes.
   *
   * Called where a catalogue first becomes known. Without it a model the gateway
   * declines to enumerate would keep the declaration this pass gave it (`false`,
   * no reasoning control) for the whole session.
   */
  function requestModelsDev() {
    if (!wantsModelsDev()) return
    void ensureModelsDev().then(found => {
      if (found !== null) queueSyncRoutes()
    }).catch(() => undefined)
  }

  /** Fold the levels this pass took from models.dev into the durable cache. */
  async function persistModelsDev() {
    const taken = modelsDevUsed
    modelsDevUsed = {}
    if (Object.keys(taken).length === 0) return
    try {
      const held = (store.get().modelsDevCache || {}).levels || {}
      await store.patch({ modelsDevCache: { at: Date.now(), levels: { ...held, ...taken } } })
    } catch (error) {
      logger.warn?.(`dsh-magpie: 无法缓存 models.dev 档位：${errorText(error)}`)
    }
  }

  /**
   * A model's reasoning levels as the pi-ai `reasoningEfforts` object, or undefined.
   *
   * The gateway's own list is the authority. It is only when the gateway says the
   * model reasons without naming a single level that models.dev is asked, and a
   * model with no levels from either source returns undefined (declared as `false`):
   * DSH's schema takes a non-empty dict or `false`, and naming a level nobody stated
   * would be a claim this plugin cannot support.
   */
  function piReasoningEfforts(entry) {
    if (!entry.reasoning) return undefined
    let levels = entry.efforts
    let source = ''
    if (levels.length === 0) {
      const found = modelsDevLookup(entry.id)
      if (found !== null) {
        levels = found.levels
        source = found.id
      }
    }
    if (levels.length === 0) return undefined
    const efforts = {}
    for (const level of levels) {
      const mapped = PI_EFFORT_ALIAS[level] ?? level
      if (!PI_THINKING_LEVELS.has(mapped)) continue
      // `off` carries no wire spelling: the API is told "do not think" by the
      // key's presence, not by a value.
      efforts[mapped] = mapped === 'off' ? null : mapped
    }
    const mapped = Object.keys(efforts)
    if (mapped.length === 0) return undefined
    // Remembered for the durable cache, so the next cold start can publish this
    // route before models.dev is reachable again.
    if (source !== '') modelsDevUsed[source] = mapped
    return efforts
  }

  /**
   * One gateway's route profile, or undefined while it cannot be served.
   *
   * The models are the point. `llm-pi-ai` will not take a declared route
   * without them, and they are what the picker shows — so this mapping is the
   * plugin's real product surface, and everything in it comes from the
   * gateway's own `/v1/models` answer.
   */
  function routeProfileOf(gateway) {
    const apiRoot = apiRootOf(gateway.baseUrl)
    if (apiRoot === '') return undefined
    const entries = getCatalog(gateway.id)
    if (entries.length === 0) return undefined
    const display = displayStateOf(gateway.id)
    const models = visibleModels(display, entries).map(entry => ({
      id: entry.id,
      ...(entry.name === '' ? {} : { name: entry.name }),
      contextWindow: entry.contextWindow,
      maxTokens: entry.maxTokens,
      input: entry.image ? ['text', 'image'] : ['text'],
      // A model the gateway says does not reason must say so, or pi-ai inherits
      // whatever the installed catalog guessed for a same-named model.
      reasoningEfforts: piReasoningEfforts(entry) ?? false,
    }))
    return {
      displayName: displayNameOf(gateway),
      api: 'openai-completions',
      baseURL: apiRoot,
      apiKeyEnv: keyRefOf(gateway.id),
      models,
    }
  }

  /** Every enabled gateway as a route, keyed by its provider id. */
  function desiredRoutes() {
    const routes = {}
    for (const gateway of enabledGateways()) {
      const profile = routeProfileOf(gateway)
      if (profile !== undefined) routes[providerIdOf(gateway)] = profile
    }
    return routes
  }

  /**
   * Write the routes this plugin owns into the `llm-pi-ai` document.
   *
   * Read-modify-write over the section, not overwrite: a person may have added
   * their own route to that document from Settings → Models, and this must not
   * delete it. Ours are the keys that carry our provider prefix, which is also
   * how a removed or disabled gateway's route is retired.
   *
   * The write is `replace`, not `update`: `update` merges objects, so a route
   * this plugin no longer wants (gateway disabled, gateway deleted) would stay
   * in the document forever. `replace` resets the live fields first, which is
   * what makes omission mean deletion. `providers` is the only live field on
   * this section, so nothing else is disturbed.
   */
  async function syncRoutes() {
    // Never derive routes from an unread store: it would look like "no gateways"
    // and delete every route this plugin owns.
    await loaded
    const credentials = optional('credentials')
    const settings = optional('settings')
    // Writing a route needs only the settings document (the credential is
    // optional: a route may legitimately resolve its key from the environment).
    if (settings === undefined) return

    // models.dev is deliberately *not* awaited here. It is a third-party site, and
    // a route must be publishable without it: a non-interactive run asks for a
    // model within a second of activation, so waiting on the network here is what
    // turned a slow answer into no route at all. The levels it carries arrive
    // through requestModelsDev(), which rewrites the routes once they do.
    const wanted = desiredRoutes()
    // Provision the keys first: a route naming a reference that resolves to
    // nothing fails every request it serves, so the credential must land
    // before the route advertises models.
    if (credentials !== undefined && typeof credentials.set === 'function') {
      for (const gateway of enabledGateways()) {
        const key = String(gateway.apiKey || '').trim()
        if (key === '') continue
        const ref = keyRefOf(gateway.id)
        try {
          const current = await credentials.resolve(ref)
          if (current?.value !== key) await credentials.set(ref, key)
        } catch (error) {
          logger.warn?.(`dsh-magpie: 无法写入网关密钥引用 ${ref}：${errorText(error)}`)
        }
      }
    }

    const descriptor = settings.describe().find(row => row.ns === PI_AI_NS)
    if (descriptor === undefined) {
      logger.warn?.('dsh-magpie: 宿主没有 llm-pi-ai 配置段，网关模型不会出现')
      return
    }
    const current = descriptor.value && typeof descriptor.value === 'object' ? descriptor.value : {}
    const providers = current.providers && typeof current.providers === 'object' && !Array.isArray(current.providers)
      ? { ...current.providers }
      : {}
    // Ours are rewritten wholesale; everyone else's are left exactly as found.
    for (const key of Object.keys(providers)) {
      if (key.startsWith(PROVIDER_PREFIX)) delete providers[key]
    }
    Object.assign(providers, wanted)

    if (jsonEqual(providers, current.providers ?? {})) {
      await persistModelsDev()
      return
    }
    await settings.replace(PI_AI_NS, { providers }, descriptor.revision)
    await persistModelsDev()
    logger.info?.(`dsh-magpie: 已写入 ${Object.keys(wanted).length} 条网关路由（${Object.keys(wanted).join(', ') || '无'}）`)
  }

  /**
   * Serialized sync.
   *
   * Boot primes several gateways at once, and each prime can change the
   * catalogue the routes are derived from. Two `syncRoutes` running together
   * would read the same settings revision and the second write would fail the
   * revision check — a spurious conflict, not a real one. One chain removes it.
   */
  let routeWrites = Promise.resolve()
  function queueSyncRoutes() {
    routeWrites = routeWrites.then(() => syncRoutes()).catch(error => trace('routes', error))
    return routeWrites
  }

  ctx.effect(() => {
    let cancelled = false
    void queueSyncRoutes()
    return () => { cancelled = true }
  }, 'dsh-magpie: provider routes')


  // ---- refresh clocks ----
  ctx.effect(() => {
    const timers = []
    const every = (seconds, task) => {
      const delay = Math.max(15, Number(seconds) || 300) * 1000
      const run = () => void task().catch(() => undefined)
      timers.push(setInterval(run, delay))
    }
    const state = store.get()
    // Each clock sweeps the enabled gateways rather than one shared connection:
    // a disabled gateway costs nothing and is skipped without an error.
    every(state.refreshSeconds, async () => {
      for (const gateway of enabledGateways()) {
        if (apiRootOf(gateway.baseUrl) === '') continue
        await refreshModels(gateway.id).catch(() => undefined)
      }
      // The catalogue just moved: republish the routes derived from it, or the
      // picker keeps offering models the gateway dropped (and misses new ones).
      void queueSyncRoutes()
    })
    every(state.quotaSeconds, async () => {
      for (const gateway of enabledGateways()) {
        if (apiRootOf(gateway.baseUrl) === '') continue
        await refreshQuota(gateway.id, { force: true }).catch(() => undefined)
      }
    })
    every(Math.max(300, state.refreshSeconds), async () => {
      for (const gateway of enabledGateways()) {
        if (apiRootOf(gateway.baseUrl) === '') continue
        await refreshMcp(gateway.id).catch(() => undefined)
      }
    })
    // Prime once so the first paint has data instead of waiting a full window.
    for (const gateway of enabledGateways()) {
      if (apiRootOf(gateway.baseUrl) === '') continue
      void refreshModels(gateway.id).catch(() => undefined)
      void refreshQuota(gateway.id).catch(() => undefined)
    }
    // Routes are written after the first catalogue exists; the earlier boot
    // sync saw an empty catalogue and wrote nothing (correctly — a route with
    // no models is refused by llm-pi-ai).
    void queueSyncRoutes()
    return () => {
      for (const timer of timers) clearInterval(timer)
    }
  }, 'dsh-magpie: refresh')

  ctx.effect(() => store.onChange(() => {
    // A gateway may have been added, renamed, toggled, or had models hidden or
    // reordered: every one of those is a change to the route profile, so the
    // document is rewritten from the current state rather than patched.
    void queueSyncRoutes()
    announce()
    notifyNative()
  }), 'dsh-magpie: follow gateway edits')

  /**
   * Register a gateway's own MCP servers the first time it becomes usable.
   *
   * Requirement: wiring a gateway up in the settings page should be enough to
   * get its tools. So this runs when a gateway is saved or enabled, and only
   * when nothing of ours is in the profile yet — it provisions once, never
   * rewrites rows a person may have since disabled, and never touches a row it
   * did not create. Failures are reported through `mcpManagedError` rather than
   * thrown, because a gateway whose MCP endpoint is unavailable must still save.
   */
  async function autoRegisterMcp(gateway) {
    if (gateway === undefined || gateway.enabled === false) return { skipped: 'disabled' }
    if (String(gateway.apiKey || '').trim() === '' || apiRootOf(gateway.baseUrl) === '') {
      return { skipped: 'unconfigured' }
    }
    try {
      const rows = await readMcpRows(gateway, { managed: store.get().mcpManaged, gateways: gatewaysOf() })
      if (rows.length > 0) {
        return { skipped: 'already-registered' }
      }
      const servers = await refreshMcp(gateway.id)
      if (!Array.isArray(servers) || servers.length === 0) return { skipped: 'no-servers' }
      const result = await syncMcpRows(gateway, servers, {
        managed: store.get().mcpManaged,
        rememberManaged: list => store.patch({ mcpManaged: list }),
        credentials: optional('credentials'),
        gateways: gatewaysOf(),
      })
      logger.info?.(`dsh-magpie: 网关 "${gateway.name}" 自动登记了 ${result.added.length} 个 MCP 服务`)
      return {
        added: result.added.length,
        replaced: result.replaced.length,
        removed: result.removed.length,
        restartRequired: result.added.length + result.replaced.length + result.removed.length > 0,
      }
    } catch (error) {
      // A gateway may serve models but no MCP route at all; that is a state, not
      // a failure of the save.
      return { error: errorText(error) }
    }
  }

  // ---- HTTP API for the browser half ----
  //
  // `status` is the aggregate the browser half reads: every gateway with its
  // own catalogue, counts and connection state. Each gateway's models are
  // projected with both the visibility flag (for the settings list, which must
  // show a hidden model so it can be turned back on) and the routing-group flag
  // (so the page can split 路由组 from the direct channels without re-deriving
  // the rule).
  const gatewayStatusOf = gateway => {
    const unit = unitOf(gateway.id)
    const entries = getCatalog(gateway.id)
    const display = displayStateOf(gateway.id)
    const hidden = new Set(display.hidden)
    const ordered = visibleModels({ hidden: [], order: display.order }, entries)
    const quota = unit.quota
    return {
      id: gateway.id,
      name: gateway.name,
      providerId: providerIdOf(gateway),
      displayName: displayNameOf(gateway),
      baseUrl: gateway.baseUrl,
      // Never return the admin URL or any key material: the admin key is a
      // secret, and the panel talks to the console through consoleApi.
      adminBaseUrl: String(gateway.adminBaseUrl || ''),
      adminKeyConfigured: String(gateway.adminKey || '').trim() !== '',
      enabled: gateway.enabled !== false,
      // The key itself never leaves the host: what a surface needs is whether
      // one is stored, not what it is.
      keyConfigured: String(gateway.apiKey || '').trim() !== '',
      keyName: quota.key || '',
      version: quota.gatewayVersion || '',
      lastError: unit.catalog.lastError,
      refreshing: unit.refreshing === true,
      loadedAt: unit.catalog.loadedAt,
      counts: {
        total: entries.length,
        routingGroups: entries.filter(entry => isRoutingGroup(entry)).length,
        visible: ordered.filter(entry => !hidden.has(entry.id)).length,
      },
      /** 路由组与直连渠道的分布，供模型管理分 tab 用。 */
      channels: channelCounts(entries),
      models: ordered.map((entry, index) => ({
        ...entry,
        routingGroup: isRoutingGroup(entry),
        visible: !hidden.has(entry.id),
        order: index,
        fromGateway: unit.catalog.entries.length > 0,
      })),
      hidden: [...hidden],
      order: display.order,
    }
  }

  const statusOf = () => {
    const state = store.get()
    const rows = gatewaysOf()
    const gateways = rows.map(gatewayStatusOf)
    return {
      configured: gateways.some(row => row.enabled && apiRootOf(row.baseUrl) !== '' && row.keyConfigured),
      refreshSeconds: state.refreshSeconds,
      quotaSeconds: state.quotaSeconds,
      groupQuotaView: state.groupQuotaView === 'provider' ? 'provider' : 'whole',
      webSearchMode: webSearchModeOf(),
      skillSync: skillStatusOf(),
      gateways,
    }
  }

  const ops = {
      status: async () => statusOf(),

      /** Choose how a routing group's allowance is shown: 'whole' or 'provider'. */
      setGroupQuotaView: async args => {
        const value = String(argOf(args, 'value') || '').trim()
        if (value !== 'whole' && value !== 'provider') throw new Error('未知的显示方式 ' + value)
        await store.patch({ groupQuotaView: value })
        return statusOf()
      },

      /** Switch the native search bridge between replacing DSH's web providers and registering only. */
      setWebSearchMode: async args => {
        const value = String(argOf(args, 'value') || '').trim()
        if (value !== 'replace' && value !== 'register') throw new Error('未知的搜索桥接模式 ' + value)
        await syncWebSearchBridge(value)
        await store.patch({ webSearchMode: value })
        return statusOf()
      },

      /** Turn the pure virtual Magpie Library skill sync on or off. */
      setSkillSyncEnabled: async args => {
        if (typeof args?.value !== 'boolean') throw new Error('未知的技能同步开关 ' + String(args && args.value))
        await store.patch({ skillSyncEnabled: args.value })
        reconcileAgentSkillProviders()
        skillInvalidateAll()
        if (args.value) await syncSkills()
        return statusOf()
      },

      /**
       * Choose local-first or gateway-first for one same-name skill. Choices are
       * per name; only gateway-first entries are persisted, everything else
       * falls back to local-first.
       */
      setSkillConflictChoice: async args => {
        const name = String(args && args.name !== undefined ? args.name : '').trim()
        const value = String(args && args.value !== undefined ? args.value : '').trim()
        if (name === '' || !SKILL_SYNC_NAME_RE.test(name)) throw new Error('技能名非法：' + name)
        if (value !== 'local-first' && value !== 'gateway-first') throw new Error('未知的同名冲突策略 ' + value)
        const next = { ...skillConflictChoicesOf() }
        if (value === 'gateway-first') next[name] = 'gateway-first'
        else delete next[name]
        await store.patch({ skillConflictChoices: next })
        reconcileAgentSkillProviders()
        skillInvalidateAll()
        return statusOf()
      },

      /**
       * Turn one cached gateway skill on or off. A disabled skill is left out of
       * both the global and agent-scope providers; its conflict choice is kept so
       * re-enabling restores the same behaviour.
       */
      setSkillEnabled: async args => {
        const name = String(args && args.name !== undefined ? args.name : '').trim()
        if (name === '' || !SKILL_SYNC_NAME_RE.test(name)) throw new Error('技能名非法：' + name)
        if (typeof (args && args.enabled) !== 'boolean') throw new Error('未知的 Skill 启用开关 ' + String(args && args.enabled))
        if (!skillSync.skills.some(skill => skill.name === name)) throw new Error('没有这个 Skill：' + name)
        const next = { ...skillDisabledOf() }
        if (args.enabled) delete next[name]
        else next[name] = true
        await store.patch({ skillDisabled: next })
        reconcileAgentSkillProviders()
        skillInvalidateAll()
        return statusOf()
      },

      /** Current virtual skill detail plus a fresh same-name conflict scan. */
      skillList: async () => {
        await updateSkillConflicts()
        reconcileAgentSkillProviders()
        return skillDetailOf()
      },

      /** Fetch the gateway Library (conditional unless force) and rebuild the virtual skills. */
      skillSync: async args => {
        const result = await syncSkills({ force: args && args.force === true })
        return { ...skillDetailOf(), notModified: result.notModified === true }
      },

      /**
       * The gateway's route groups, as members only.
       *
       * A model whose id names a group (`auto/...`) is served by several
       * upstreams, and the gateway's own console lists one allowance line per
       * member. `/api/groups` is the admin route that names those members; the
       * gateway key cannot see it, so a profile without an admin key simply gets
       * no membership and the caption falls back to the whole gateway.
       */
      routeGroups: async args => {
        const gatewayId = String(argOf(args, 'gatewayId') || '')
        const gateway = gatewayById(gatewayId) || gatewaysOf()[0]
        if (gateway === undefined) return { groups: [] }
        if (String(gateway.adminKey || '').trim() === '') return { groups: [] }
        try {
          const doc = await adminJson(gateway, '/api/groups')
          const groups = Array.isArray(doc?.groups) ? doc.groups : []
          return {
            groups: groups.map(group => ({
              id: String(group?.id || ''),
              name: String(group?.name || ''),
              members: (Array.isArray(group?.memberInfo) ? group.memberInfo : []).map(member => {
                const id = String(member?.of || member?.id || '')
                const slash = id.indexOf('/')
                return {
                  provider: String(member?.provider || (slash > 0 ? id.slice(0, slash) : '')),
                  model: String(member?.model || (slash > 0 ? id.slice(slash + 1) : '')),
                  name: String(member?.name || ''),
                  accounts: num(member?.on),
                  ready: member?.ready !== false,
                  providerOff: member?.providerOff === true,
                }
              }),
            })),
          }
        } catch (error) {
          return { groups: [], error: errorText(error) }
        }
      },

      gateways: async () => ({ gateways: statusOf().gateways }),

      /**
       * Create or update one gateway.
       *
       * An empty `id` means "new row": an id is allocated and the gateway lands in
       * the list configured-but-disabled, so a typo cannot silently start routing
       * traffic. An empty or absent `apiKey` keeps the stored key, which is what
       * lets the settings page save an edited address without ever holding the
       * secret in the browser.
       */
      saveGateway: async args => {
        const rows = gatewaysOf().map(row => ({ ...row }))
        const wanted = String(args?.id || '').trim()
        const existing = wanted === '' ? undefined : rows.find(row => row.id === wanted)
        if (wanted !== '' && existing === undefined) throw new Error('没有网关 ' + wanted)

        const baseUrl = typeof args?.baseUrl === 'string' ? args.baseUrl.trim() : undefined
        if (existing === undefined && (baseUrl === undefined || apiRootOf(baseUrl) === '')) {
          throw new Error('请先填写网关地址')
        }

        const apiKey = typeof args?.apiKey === 'string' ? args.apiKey.trim() : ''
        const adminKey = typeof args?.adminKey === 'string' ? args.adminKey.trim() : ''
        const adminBaseUrl = typeof args?.adminBaseUrl === 'string' ? args.adminBaseUrl.trim() : undefined
        const adminUrl = typeof args?.adminUrl === 'string' ? args.adminUrl.trim() : undefined
        const name = typeof args?.name === 'string' ? args.name.trim() : undefined
        const enabled = args?.enabled === undefined ? undefined : args.enabled !== false

        let touched = ''
        if (existing === undefined) {
          const id = newGatewayId(rows.map(row => row.id))
          rows.push({
            id,
            name: name !== undefined && name !== '' ? name : nameFromUrl(baseUrl),
            baseUrl,
            apiKey,
            adminKey,
            adminBaseUrl: adminBaseUrl || '',
            adminUrl: adminUrl || '',
            enabled: enabled === undefined ? false : enabled,
          })
          touched = id
        } else {
          if (baseUrl !== undefined) existing.baseUrl = baseUrl
          if (adminUrl !== undefined) existing.adminUrl = adminUrl
          if (name !== undefined && name !== '') existing.name = name
          if (apiKey !== '') existing.apiKey = apiKey
          if (adminKey !== '') existing.adminKey = adminKey
          if (adminBaseUrl !== undefined) existing.adminBaseUrl = adminBaseUrl
          if (enabled !== undefined) existing.enabled = enabled
          if (existing.name === '') existing.name = nameFromUrl(existing.baseUrl)
          touched = existing.id
        }

        await store.patch({ gateways: rows })
        announce()

        // A saved gateway is read straight away: its own name and version come
        // from the connection, and an empty catalogue would otherwise look like a
        // broken address until the next clock tick.
        const saved = rows.find(row => row.id === touched)
        if (saved !== undefined && apiRootOf(saved.baseUrl) !== '') {
          await refreshModels(saved.id).catch(() => undefined)
          await refreshQuota(saved.id, { force: true }).catch(() => undefined)
          // A gateway that just became usable also brings its own MCP servers:
          // registering them is the point of the feature, and doing it here means
          // a user who configures one gateway once ends up with working tools
          // instead of a list they have to remember to press.
          await autoRegisterMcp(saved)
        }
        void reconcileSkillGateway(saved !== undefined && saved.id === skillSync.gatewayId).catch(() => undefined)
        return statusOf()
      },

      removeGateway: async args => {
        const id = String(args?.id || '')
        if (id === '') throw new Error('缺少网关 id')
        const rows = gatewaysOf().filter(row => row.id !== id)
        const display = { ...(store.get().gatewayState || {}) }
        delete display[id]
        await store.patch({ gateways: rows, gatewayState: display })
        runtime.delete(id)
        void reconcileSkillGateway().catch(() => undefined)
        announce()
        return statusOf()
      },

      setGatewayEnabled: async args => {
        const id = String(args?.id || '')
        if (gatewayById(id) === undefined) throw new Error('没有网关 ' + id)
        const rows = gatewaysOf().map(row => (row.id === id ? { ...row, enabled: args?.enabled !== false } : row))
        await store.patch({ gateways: rows })
        announce()
        const row = rows.find(item => item.id === id)
        if (row !== undefined && row.enabled !== false) await autoRegisterMcp(row)
        void reconcileSkillGateway().catch(() => undefined)
        return statusOf()
      },

      /**
       * Check a connection before it is saved.
       *
       * Acts on either a stored gateway (`gatewayId`) or the pair of fields in the
       * form, which is what "测试连接" has to do — the whole point is to find out
       * whether these values work before committing them.
       */
      probe: async args => {
        const wantedId = typeof args?.gatewayId === 'string' ? args.gatewayId.trim() : ''
        const explicitBase = typeof args?.baseUrl === 'string' && args.baseUrl.trim() !== ''
        // A probe of an existing gateway must resolve to that gateway; a new
        // draft (explicit baseUrl, no gateway id) must never borrow another
        // gateway's stored key or admin credentials.
        const saved = wantedId !== '' ? gatewayById(wantedId) : (explicitBase ? undefined : gatewaysOf()[0])
        if (wantedId !== '' && saved === undefined) throw new Error('没有网关 ' + wantedId)
        const baseArg = explicitBase ? args.baseUrl.trim() : (typeof args?.baseUrl === 'string' ? args.baseUrl.trim() : '')
        const apiKeyArg = typeof args?.apiKey === 'string' ? args.apiKey.trim() : ''
        const adminKeyArg = typeof args?.adminKey === 'string' ? args.adminKey.trim() : ''
        const adminBaseArg = typeof args?.adminBaseUrl === 'string' ? args.adminBaseUrl.trim() : undefined
        const candidate = {
          id: saved?.id || 'probe',
          name: saved?.name || '',
          baseUrl: baseArg !== '' ? baseArg : (saved?.baseUrl || ''),
          apiKey: apiKeyArg !== '' ? apiKeyArg : (saved?.apiKey || ''),
          adminKey: adminKeyArg !== '' ? adminKeyArg : (saved?.adminKey || ''),
          adminBaseUrl: adminBaseArg !== undefined ? adminBaseArg : (saved?.adminBaseUrl || ''),
          adminUrl: saved?.adminUrl || '',
        }
        if (apiRootOf(candidate.baseUrl) === '') throw new Error('请先填写网关地址')
        if (String(candidate.apiKey || '').trim() === '') throw new Error('请先填写网关密钥')
        const payload = await gatewayJson(candidate, '/models')
        const entries = normaliseCatalogue(payload?.data)
        let keyName = ''
        let alerts = []
        let quotaError = ''
        let allowanceSource = ''
        try {
          const read = await readQuota(candidate)
          keyName = read.key
          alerts = read.alerts
          quotaError = read.lastError
          allowanceSource = read.allowanceSource
        } catch (error) {
          quotaError = errorText(error)
        }
        let mcpServers = 0
        let mcpError = ''
        try {
          const info = await gatewayMcpTargets(candidate)
          const listed = Array.isArray(info.servers) ? info.servers : []
          mcpServers = (webSearchModeOf() === 'replace'
            ? listed.filter(server => server && server.hub !== true && server.name !== WEB_SEARCH_SERVER_NAME)
            : listed).length
        } catch (error) {
          mcpError = errorText(error)
        }
        return {
          models: entries.length,
          modelError: '',
          quota: { key: keyName, lastError: quotaError, alerts, allowanceSource },
          mcpServers,
          mcpError,
          checkedAt: Date.now(),
        }
      },

      /**
       * The console's usage summary, per gateway and per period.
       */
      usage: async args => {
        const gatewayId = String(argOf(args, 'gatewayId') || '')
        const gateway = gatewayById(gatewayId)
        if (gateway === undefined) throw new Error('没有网关 ' + gatewayId)
        if (String(gateway.apiKey || '').trim() === '' || apiRootOf(gateway.baseUrl) === '') {
          return { id: gateway.id, configured: false, held: false, summary: null }
        }
        const read = await readUsage(gateway, args?.period)
        let requests = null
        if (read.held === false) {
          try {
            requests = await gatewayJson(gateway, `/magpie/usage/requests?limit=200&period=${encodeURIComponent(read.period)}`)
          } catch (error) {
            requests = { error: errorText(error) }
          }
        }
        return { id: gateway.id, name: gateway.name, configured: true, ...read, requests }
      },

      /**
       * The build this host is running: its version and the client file's mtime.
       * A stale page compares this with what it loaded and reloads itself once.
       */
      build: async () => {
        const nodeFs = createRequire(import.meta.url)('node:fs')
        const nodeUrl = createRequire(import.meta.url)('node:url')
        const here = nodeUrl.fileURLToPath(import.meta.url)
        let version = ''
        let stamp = ''
        try {
          version = String(JSON.parse(nodeFs.readFileSync(join(here, '..', '..', 'package.json'), 'utf8')).version || '')
        } catch {
          version = ''
        }
        try {
          stamp = String(nodeFs.statSync(join(here, '..', 'client.js')).mtimeMs || '')
        } catch {
          stamp = ''
        }
        return { id: version + ':' + stamp, version, stamp }
      },

      /**
       * The console's own page, served from this package instead of from the gateway.
       *
       * The files under `lib/vendor` are the console's assets (github.com/yetone/magpie,
       * internal/gui/assets) trimmed to the pages this panel carries: `i18n.js` keeps the
       * Chinese table only, and the usage page's Sessions pane is gone. Serving them here is
       * what keeps the panel from depending on the gateway's own JS at runtime.
       */
      vendorBundle: async () => {
        // The assets ship with the plugin and never change while it runs: read them
        // once and serve the same document to every mount. `app.js` is not part of
        // the runner any more (the client passes an empty app), so it is not read.
        if (vendorBundleCache !== null) return vendorBundleCache
        const base = new URL('./vendor/', import.meta.url)
        const read = async path => {
          try {
            return await fs.readFile(new URL(path, base), 'utf8')
          } catch {
            return ''
          }
        }
        const [css, kernel, usageI18n, usageClient, i18n, context, page, globals] = await Promise.all([
          Promise.all([read('app.css'), read('plugins.css'), read('context.css')]).then(parts => parts.filter(Boolean).join(String.fromCharCode(10))),
          read('kernel.js'),
          read('usage/i18n.js'),
          read('usage/client.js'),
          read('i18n.js'),
          read('context.js'),
          read('usage/page.js'),
          (async () => { try { return await fs.readFile(new URL('../usage-globals.js', base), 'utf8') } catch { return '' } })(),
        ])
        if (kernel === '' || page === '') throw new Error('vendor 资源缺失（lib/vendor）')
        let extra = {}
        try { extra = JSON.parse(await read('i18n-extra.json')) } catch { extra = {} }
        vendorBundleCache = {
          extra: extra,
          globals: globals,
          css: css,
          kernel: kernel,
          usageI18n: usageI18n,
          client: usageClient,
          i18n: i18n,
          app: '',
          context: context,
          page: page,
        }
        return vendorBundleCache
      },

      /**
       * Forward one of the page's API calls to the gateway.
       *
       * The page builds paths like `usage?period=today&tz=…`; they are resolved against the
       * gateway origin with the admin cookie, which is the only credential those routes take.
       */
      consoleApi: async args => {
        const gatewayId = String(argOf(args, 'gatewayId') || '')
        // An explicit id must resolve to that gateway: silently falling back to the
        // first gateway showed every other gateway's panel the first one's data.
        const gateway = gatewayId === '' ? gatewaysOf()[0] : gatewayById(gatewayId)
        if (gateway === undefined) throw new Error('没有网关 ' + gatewayId)
        const path = String(args?.path || '')
        if (!path.startsWith('/api/')) throw new Error('只转发 /api/ 路径')
        // Reject dot-segments, percent-encoded traversal, backslashes and
        // control characters before the gateway's URL parser can normalize
        // them out of the /api/ prefix.
        const pathOnly = path.split(/[?#]/)[0]
        let normalized = ''
        try {
          normalized = new URL(path, 'https://magpie.invalid').pathname
        } catch {
          normalized = ''
        }
        if (/[\u0000-\u001f\u007f\\]/.test(path) || /(^|\/)\.\.(\/|$)/.test(pathOnly) || !normalized.startsWith('/api/')) {
          throw new Error('只转发 /api/ 路径')
        }
        const method = String(args?.method || 'GET').toUpperCase()
        const body = args?.body === undefined ? undefined : JSON.stringify(args.body)
        const text = await adminFetchText(gateway, path, method, body)
        try {
          return JSON.parse(text)
        } catch {
          return { ok: false, error: 'gateway answered non-JSON', status: text.slice(0, 200) }
        }
      },

      /**
       * One brand icon, as a data URI.
       *
       * The console serves them at icons/<name>.svg (mono, drawn as a CSS mask) or a .png for
       * the few bitmaps; both need its session, so the picture is inlined here and the page
       * never reaches for a cross-origin file.
       */
      consoleIcon: async args => {
        const gatewayId = String(argOf(args, 'gatewayId') || '')
        const gateway = gatewayId === '' ? gatewaysOf()[0] : gatewayById(gatewayId)
        if (gateway === undefined) throw new Error('没有网关 ' + gatewayId)
        const name = String(argOf(args, 'name') || '')
        if (name === '') return { name, found: false }
        // a picture someone uploaded: the console serves it from the api, not from icons/
        const uploaded = name.startsWith('file:')
        if (!uploaded && /[:/\\]/.test(name)) return { name, found: false }
        const cached = consoleIconCache.get(gateway.id + '/' + name)
        if (cached !== undefined && (cached.value.found === true || Date.now() - cached.at < CONSOLE_ICON_MISS_TTL)) return cached.value

        const attempts = uploaded
          ? [['/api/icons/' + encodeURIComponent(name.slice(5)), 'image/png', true]]
          : [[name + '.svg', 'image/svg+xml', false], [name + '.png', 'image/png', false]]
        let value = { name, found: false }
        for (const [file, mime, api] of attempts) {
          try {
            const bytes = await adminRawBase64(gateway, api ? file : '/icons/' + file)
            if (bytes === '') continue
            value = {
              name,
              found: true,
              // a colour logo is a picture; a mono one is a mask the text colour shows through
              kind: api || name.endsWith('-color') || file.endsWith('.png') ? 'img' : 'mask',
              data: 'data:' + mime + ';base64,' + bytes,
            }
            break
          } catch (error) {
            // keep the reason: a silent miss cannot be diagnosed
            value = { name, found: false, error: String((error && error.message) || error) }
          }
        }
        consoleIconCache.set(gateway.id + '/' + name, { at: Date.now(), value: value })
        return value
      },


      refreshModels: async args => {
        const id = String(argOf(args, 'gatewayId') || '')
        if (gatewayById(id) === undefined) throw new Error('缺少 gatewayId')
        await refreshModels(id)
        return statusOf()
      },

      setVisible: async args => {
        const gatewayId = String(argOf(args, 'gatewayId') || '')
        if (gatewayById(gatewayId) === undefined) throw new Error('没有网关 ' + gatewayId)
        const id = String(args?.id || '')
        if (id === '') throw new Error('缺少模型 id')
        const hidden = new Set(displayStateOf(gatewayId).hidden)
        if (args?.visible === false) hidden.add(id)
        else hidden.delete(id)
        await patchDisplayState(gatewayId, { hidden: [...hidden] })
        return statusOf()
      },

      /**
       * Show or hide a whole scope.
       *
       * `ids` narrows the action to the models the caller is looking at — the tab
       * a user is standing in. Without it the action covers the whole catalogue,
       * which is what the panel's all-or-nothing buttons mean.
       */
      setAllVisible: async args => {
        const gatewayId = String(argOf(args, 'gatewayId') || '')
        if (gatewayById(gatewayId) === undefined) throw new Error('没有网关 ' + gatewayId)
        const scope = Array.isArray(args?.ids) && args.ids.length > 0
          ? new Set(args.ids.map(String))
          : undefined
        const hidden = new Set(displayStateOf(gatewayId).hidden)
        if (args?.visible === false) {
          for (const entry of getCatalog(gatewayId)) {
            if (scope === undefined || scope.has(entry.id)) hidden.add(entry.id)
          }
          await patchDisplayState(gatewayId, { hidden: [...hidden] })
        } else if (scope === undefined) {
          await patchDisplayState(gatewayId, { hidden: [] })
        } else {
          for (const id of scope) hidden.delete(id)
          await patchDisplayState(gatewayId, { hidden: [...hidden] })
        }
        return statusOf()
      },

      /**
       * One click: offer only the routing groups.
       *
       * A gateway commonly serves the same models twice — once through a routing
       * group, which is what a user actually wants (it moves between accounts when
       * one runs out), and once straight off a single channel. Keeping the groups
       * and dropping the rest is a display decision like any other, so it is
       * recorded as a hidden list and undone by "全部显示".
       */
      keepRoutingGroups: async args => {
        const gatewayId = String(argOf(args, 'gatewayId') || '')
        if (gatewayById(gatewayId) === undefined) throw new Error('没有网关 ' + gatewayId)
        const entries = getCatalog(gatewayId)
        if (entries.length === 0) throw new Error('模型目录为空，先刷新模型')
        const hidden = entries.filter(entry => !isRoutingGroup(entry)).map(entry => entry.id)
        const groups = entries.filter(entry => isRoutingGroup(entry)).length
        await patchDisplayState(gatewayId, { hidden })
        return { ...statusOf(), kept: groups, hid: hidden.length }
      },

      move: async args => {
        const gatewayId = String(argOf(args, 'gatewayId') || '')
        if (gatewayById(gatewayId) === undefined) throw new Error('没有网关 ' + gatewayId)
        const id = String(args?.id || '')
        const direction = args?.dir === 'up' ? -1 : 1
        const display = displayStateOf(gatewayId)
        const current = visibleModels({ hidden: [], order: display.order }, getCatalog(gatewayId)).map(entry => entry.id)
        const at = current.indexOf(id)
        if (at === -1) throw new Error('顺序里没有模型 ' + id)
        const target = at + direction
        if (target < 0 || target >= current.length) return statusOf()
        const next = [...current]
        ;[next[at], next[target]] = [next[target], next[at]]
        await patchDisplayState(gatewayId, { order: next })
        return statusOf()
      },

      setOrder: async args => {
        const gatewayId = String(argOf(args, 'gatewayId') || '')
        if (gatewayById(gatewayId) === undefined) throw new Error('没有网关 ' + gatewayId)
        // Contract name is `order`; `ids` is accepted for older callers.
        const raw = Array.isArray(args?.order) ? args.order : (Array.isArray(args?.ids) ? args.ids : [])
        const ids = raw.map(String).filter(id => id !== '')
        await patchDisplayState(gatewayId, { order: ids })
        return statusOf()
      },

      resetOrder: async args => {
        const gatewayId = String(argOf(args, 'gatewayId') || '')
        if (gatewayById(gatewayId) === undefined) throw new Error('没有网关 ' + gatewayId)
        await patchDisplayState(gatewayId, { order: [] })
        return statusOf()
      },

      quota: async args => {
        const force = args?.force === true
        const results = []
        for (const gateway of enabledGateways()) {
          if (apiRootOf(gateway.baseUrl) === '') continue
          await refreshQuota(gateway.id, { force }).catch(() => undefined)
          const unit = unitOf(gateway.id)
          results.push({
            id: gateway.id,
            name: gateway.name,
            providerId: providerIdOf(gateway),
            displayName: displayNameOf(gateway),
            ...unit.quota,
          })
        }
        return { gateways: results }
      },

      mcpList: async args => {
        const gatewayId = String(argOf(args, 'gatewayId') || '')
        const gateway = gatewayById(gatewayId)
        if (gateway === undefined) throw new Error('没有网关 ' + gatewayId)
        await refreshMcp(gateway.id).catch(() => undefined)
        const unit = unitOf(gateway.id)
        return {
          gatewayId: gateway.id,
          servers: unit.mcpServers,
          skippedServers: Array.isArray(unit.mcpSkipped) ? unit.mcpSkipped : [],
          hub: unit.mcpHub || null,
          rows: await readMcpRows(gateway, { managed: store.get().mcpManaged, gateways: gatewaysOf() }),
          lastError: unit.mcpLastError,
        }
      },

      mcpSync: async args => {
        const gatewayId = String(argOf(args, 'gatewayId') || '')
        const gateway = gatewayById(gatewayId)
        if (gateway === undefined) throw new Error('没有网关 ' + gatewayId)
        await refreshMcp(gateway.id)
        const unit = unitOf(gateway.id)
        if (unit.mcpLastError !== '') throw new Error(unit.mcpLastError)
        const skippedServers = Array.isArray(unit.mcpSkipped) ? unit.mcpSkipped : []
        // An empty target list is only an error when nothing was skipped on purpose;
        // when the sole independent target is the bridged search endpoint, syncing
        // must still run so the old independent row is cleaned up.
        if (unit.mcpServers.length === 0 && skippedServers.length === 0) throw new Error('网关没有列出任何 MCP 服务')
        const result = await syncMcpRows(gateway, unit.mcpServers, {
          managed: store.get().mcpManaged,
          rememberManaged: list => store.patch({ mcpManaged: list }),
          credentials: optional('credentials'),
          gateways: gatewaysOf(),
        })
        return {
          ...result,
          servers: unit.mcpServers.length,
          skippedServers,
          hub: unit.mcpHub || null,
          restartRequired: result.added.length + result.replaced.length + result.removed.length > 0,
        }
      },

      mcpSetEnabled: async args => {
        const gatewayId = String(argOf(args, 'gatewayId') || '')
        const gateway = gatewayById(gatewayId)
        if (gateway === undefined) throw new Error('没有网关 ' + gatewayId)
        const yaml = loadYaml()
        const id = String(args?.id || '')
        const enabled = args?.enabled !== false
        const path = profilePatchPath()
        let text = ''
        try {
          text = await fs.readFile(path, 'utf8')
        } catch {
          text = '[]'
        }
        const doc = yaml.parseDocument(text === '' ? '[]' : text)
        const root = doc.contents
        let found = false
        if (yaml.isSeq(root)) {
          for (const item of root.items) {
            if (!yaml.isMap(item)) continue
            const insert = item.get('insert')
            if (!yaml.isSeq(insert)) continue
            for (const row of insert.items) {
              if (!yaml.isMap(row) || String(row.get('id') ?? '') !== id) continue
              found = true
              if (enabled) row.delete('disabled')
              else row.set('disabled', true)
            }
          }
        }
        if (found) await writePatchAtomically(path, String(doc))
        return { rows: await readMcpRows(gateway, { managed: store.get().mcpManaged, gateways: gatewaysOf() }) }
      },
    }

  // ---- dsh-go native surfaces ----
  //
  // The manifest in package.json declares the strip and the panel; these
  // callbacks feed them from the same runtime cache the web card reads. Data
  // is pushed as complete snapshots (the bridge diffs and throttles), and each
  // data function returns its unsubscriber.
  const nativeSnapshot = (scope, caps) => {
    const words = nativeWords(caps && caps.locale)
    const gateways = enabledGateways().filter(gateway => apiRootOf(gateway.baseUrl) !== '')
    if (gateways.length === 0) {
      return { cost: '—', calls: '—', providers: '0', status: words.noGateway, rows: [] }
    }
    let totalCost = null
    let totalCalls = null
    let totalProviders = 0
    let updatedAt = 0
    const sources = new Set()
    const problems = []
    const rows = []
    for (const gateway of gateways) {
      const quota = unitOf(gateway.id).quota || {}
      const fetchedAt = Number(quota.fetchedAt) || 0
      if (fetchedAt > updatedAt) updatedAt = fetchedAt
      if (String(quota.allowanceSource || '') !== '') sources.add(String(quota.allowanceSource))
      if (String(quota.lastError || '') !== '') problems.push(String(quota.lastError))
      const today = quota.usage && typeof quota.usage === 'object' ? quota.usage.today : undefined
      if (today && typeof today === 'object') {
        if (typeof today.cost === 'number' && Number.isFinite(today.cost)) totalCost = (totalCost === null ? 0 : totalCost) + today.cost
        if (typeof today.calls === 'number' && Number.isFinite(today.calls)) totalCalls = (totalCalls === null ? 0 : totalCalls) + today.calls
      }
      const cards = Array.isArray(quota.cards) ? quota.cards : []
      totalProviders += cards.length
      for (const rawCard of cards) {
        const card = rawCard && typeof rawCard === 'object' ? rawCard : {}
        const accounts = Array.isArray(card.accounts) ? card.accounts : []
        let tightest = null
        let usedUp = false
        let accountCount = 0
        const balances = []
        const errors = []
        for (const rawAccount of accounts) {
          const account = rawAccount && typeof rawAccount === 'object' ? rawAccount : {}
          accountCount += 1
          if (typeof account.balance === 'string' && account.balance !== '') balances.push(account.balance)
          if (typeof account.error === 'string' && account.error !== '') errors.push(account.error)
          for (const window of Array.isArray(account.windows) ? account.windows : []) {
            if (!window || window.hasShare === false) continue
            if (typeof window.remainingPercent !== 'number' || !Number.isFinite(window.remainingPercent)) continue
            if (tightest === null || window.remainingPercent < tightest) tightest = window.remainingPercent
            if (window.remainingPercent <= 0) usedUp = true
          }
        }
        let left = words.noCard
        if (tightest !== null) {
          const shown = Math.round(tightest * 10) / 10
          left = words.leftPercent((Number.isInteger(shown) ? shown : shown.toFixed(1)) + '%') + (usedUp ? ' · ' + words.usedUp : '')
        } else if (balances.length > 0) {
          left = words.balance(balances[0])
        } else if (errors.length > 0) {
          left = words.readError
        }
        rows.push([
          String(gateway.name || gateway.id || ''),
          String(card.name || card.provider || ''),
          left,
          String(accountCount || Number(card.accountCount) || 0),
        ])
      }
    }
    let status = ''
    if (updatedAt > 0) {
      status = words.gateways(gateways.length) + words.source([...sources].join('/'))
      const at = new Date(updatedAt)
      status += words.updated(String(at.getHours()).padStart(2, '0') + ':' + String(at.getMinutes()).padStart(2, '0'))
    } else {
      status = words.loading
    }
    if (problems.length > 0) status += words.errors(nativeClipText(problems.join('; '), 60))
    return {
      cost: totalCost === null ? '—' : '$' + totalCost.toFixed(2),
      calls: totalCalls === null ? '—' : nativeCountText(totalCalls),
      providers: String(totalProviders),
      status: status,
      rows: rows.slice(0, 48),
    }
  }

  const nativeStripData = caps => {
    const words = nativeWords(caps && caps.locale)
    const gateways = enabledGateways().filter(gateway => apiRootOf(gateway.baseUrl) !== '')
    if (gateways.length === 0) return { text: words.stripOff, icon: 'wallet' }
    const quota = unitOf(gateways[0].id).quota || {}
    if (!Number(quota.fetchedAt)) return { text: words.stripLoading, icon: 'wallet' }
    const today = quota.usage && typeof quota.usage === 'object' ? quota.usage.today : undefined
    if (!today || typeof today !== 'object') return { text: words.stripReady, icon: 'wallet' }
    const cost = typeof today.cost === 'number' && Number.isFinite(today.cost) ? today.cost.toFixed(2) : '—'
    const calls = typeof today.calls === 'number' && Number.isFinite(today.calls) ? nativeCountText(today.calls) : '—'
    return { text: nativeClipText(words.strip(cost, calls), 24), icon: 'wallet' }
  }

  // The dsh-go bridge is an optional service: ctx.inject(['dshGo'], ...) — never
  // a member of the plugin's top-level inject list — runs only on hosts that
  // carry it, so a web/desktop host without the bridge is unaffected.
  ctx.inject(['dshGo'], child => {
    const hub = child.dshGo
    if (!hub || typeof hub !== 'object') return
    if (typeof hub.panel === 'function') {
      hub.panel('quota', {
        view: (scope, caps) => nativeQuotaView(caps),
        data: (scope, emit, caps) => watchNative(() => emit(nativeSnapshot(scope, caps))),
        actions: {
          refresh: (scope, event) => {
            for (const gateway of enabledGateways()) {
              if (apiRootOf(gateway.baseUrl) === '') continue
              void refreshQuota(gateway.id, { force: true }).catch(() => undefined)
            }
            return { toast: nativeWords(event && event.locale).refreshing }
          },
        },
      })
    }
    if (typeof hub.strip === 'function') {
      hub.strip('summary', (scope, emit, caps) => watchNative(() => emit(nativeStripData(caps))))
    }
  })


  // The route is registered before the settings file is read (the read must not block
  // activation), so an op arriving in that window saw an empty store: `gatewayById` found
  // nothing and the settings page answered 「请先填写网关密钥」 for a gateway that has a key.
  // Every op waits for the load to finish.
  ctx.inject(['webServer'], child => {
    const server = child.get('webServer')
    if (!server || typeof server.register !== 'function') return
    child.effect(() => server.register({
      kind: 'exact',
      path: '/dsh-magpie/api',
      handler: async (req, res) => {
        const send = (status, body) => {
          res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify(body))
        }
        if (String(req.method || 'POST').toUpperCase() !== 'POST') {
          send(405, { ok: false, error: 'method not allowed' })
          return
        }
        // Same-origin only: another page must not be able to read this key's
        // quota, or flip which models the harness offers.
        if (req.headers['x-dsh-plugin'] !== 'dsh-magpie') {
          send(403, { ok: false, error: 'forbidden' })
          return
        }
        const origin = String(req.headers.origin || '')
        const host = String(req.headers.host || '')
        if (origin !== '' && host !== '') {
          let originHost = ''
          try {
            originHost = new URL(origin).host
          } catch {
            originHost = ''
          }
          if (originHost === '' || originHost.toLowerCase() !== host.toLowerCase()) {
            send(403, { ok: false, error: 'forbidden' })
            return
          }
        }
        const site = String(req.headers['sec-fetch-site'] || '').toLowerCase()
        if (site !== '' && site !== 'same-origin' && site !== 'none') {
          send(403, { ok: false, error: 'forbidden' })
          return
        }
        let body = ''
        for await (const chunk of req) body += chunk
        let args = {}
        try {
          args = body === '' ? {} : JSON.parse(body)
        } catch {
          send(400, { ok: false, error: 'body is not JSON' })
          return
        }
        const op = String(args?.op || '')
        const lang = String(args?.lang || 'zh')
        const handler = ops[op]
        // the settings file is read asynchronously at boot; nothing should run against an
        // empty store
        await loaded
        if (typeof handler !== 'function') {
          send(400, { ok: false, error: `unknown op: ${op}` })
          return
        }
        try {
          send(200, { ok: true, value: localizeHostResult(op, await handler(args), lang) })
        } catch (error) {
          logger.warn?.(`dsh-magpie: ${op} failed: ${errorText(error)}`)
          send(200, { ok: false, error: localizeHostError(errorText(error), lang) })
        }
      },
    }), 'dsh-magpie: http api')
  })

  void (async () => {
    // Never let a boot-time failure escape: a rejected promise here surfaces as
    // "entry did not activate" for the whole plugin.
    try {
    await store.load()
    // Only now is the persisted shape known: migrate after the file is read,
    // never before it.
    migrateGatewayStore(store)
    // Apply the configured native-search bridge mode before ops can observe the store.
    try {
      await syncWebSearchBridge(webSearchModeOf())
    } catch (error) {
      logger.warn?.('dsh-magpie: 同步原生搜索桥接失败：' + errorText(error))
    }
    // the store is usable: let the ops that waited for it run (the slow priming below must
    // not hold them)
    markLoaded()
    // Pure virtual skills: restore any agent-scope overrides and warm the
    // gateway Library off the critical path; a slow 6.7MB read must not delay
    // model routes or settings ops.
    reconcileAgentSkillProviders()
    if (skillSyncEnabledOf() && skillGatewayOf() !== undefined) {
      void syncSkills().catch(() => undefined)
    }
    // Every enabled gateway primes in parallel: the first paint must not wait
    // for the slowest of them, and one unreachable gateway must not stop the
    // others from listing. A boot-time refresh never throws — a harness that
    // cannot start because a gateway is offline would be a worse failure than
    // an empty catalogue.
    await Promise.all(enabledGateways()
      .filter(gateway => apiRootOf(gateway.baseUrl) !== '')
      .map(async gateway => {
        await refreshModels(gateway.id).catch(() => undefined)
        await refreshQuota(gateway.id).catch(() => undefined)
      }))
    // models.dev is started, not awaited: it is only needed for models the
    // gateway declines to enumerate, and a route must be publishable whether or
    // not a third-party site answers. When it does arrive, the routes are written
    // again so those models pick up their levels.
    requestModelsDev()
    // Now the catalogues exist, so the routes derived from them can be written.
    // The clock effect fired its own sync before this point, when every
    // catalogue was still empty and correctly produced no route at all.
    await queueSyncRoutes()
    } catch (error) {
      logger.warn?.('dsh-magpie: startup priming failed: ' + errorText(error))
      // a failed load must not leave every op waiting forever
      markLoaded()
    }
  })()
}
