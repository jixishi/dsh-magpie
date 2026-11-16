/**
 * The functions and constants the console page expects from its host.
 *
 * Each value is JavaScript source, evaluated in the page's global scope. Keeping them
 * in this module (rather than nested inside the generator's template literals) is what
 * makes them editable without quoting accidents.
 */

const fn = body => body

export const implementations = {
  el: fn(String.raw`function (tag, cls, text) {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text instanceof Node) node.append(text)
  else if (text !== undefined) node.textContent = text
  return node
}`),

  $: fn(String.raw`function (selector, root) { return (root || document).querySelector(selector) }`),
  $$: fn(String.raw`function (selector, root) { return Array.from((root || document).querySelectorAll(selector)) }`),

  svg: fn(String.raw`function (d, size, stroke) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  node.setAttribute('viewBox', '0 0 16 16')
  node.setAttribute('width', size === undefined ? 12 : size)
  node.setAttribute('height', size === undefined ? 12 : size)
  node.innerHTML = '<path d="' + d + '" fill="none" stroke="currentColor" stroke-width="' + (stroke === undefined ? 1.6 : stroke) + '" stroke-linecap="round" stroke-linejoin="round"/>'
  return node
}`),

  fmtN: fn(String.raw`function (n) {
  if (n === undefined || n === null) return '0'
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B'
  if (n >= 1e7) return Math.round(n / 1e6) + 'M'
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M'
  if (n >= 1e5) return Math.round(n / 1e3) + 'K'
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K'
  return String(n)
}`),

  fmtBytes: fn(String.raw`function (n) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = Number(n) || 0
  let index = 0
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1 }
  return (index === 0 ? value : value.toFixed(1)) + ' ' + units[index]
}`),

  fmtCost: fn(String.raw`function (entry) {
  const item = entry || {}
  if (typeof item.cost !== 'number' || (!item.cost && item.unpriced)) return ''
  const value = item.cost
  const text = value >= 100 ? value.toFixed(0) : value >= 1 ? value.toFixed(2) : value.toFixed(3)
  return '$' + text + (item.unpriced ? '+' : '')
}`),

  ledNum: fn(String.raw`(function () {
  let format = null
  return function (n) {
    const value = n === undefined || n === null ? 0 : n
    if (typeof value !== 'number') return String(value)
    if (format === null) format = new Intl.NumberFormat('zh-CN')
    return format.format(value)
  }
})()`),

  ledTook: fn(String.raw`function (ms) {
  const value = Math.round(ms || 0)
  return value < 1000 ? value + ' ms' : (value / 1000).toFixed(value < 10000 ? 1 : 0) + ' s'
}`),

  t: fn(String.raw`function (text, params) {
  const key = String(text === undefined ? '' : text)
  const language = String(window.__magpieLang || 'zh').toLowerCase()
  let words = key
  if (language.startsWith('zh')) {
    const tables = window.__magpieStrings || {}
    const table = tables[language] || tables.zh || {}
    if (table[key] !== undefined) words = table[key]
  }
  return String(words).replace(/\{(\w+)\}/g, (whole, name) => (params && name in params ? String(params[name]) : whole))
}`),

  it: fn(String.raw`function (text) {
  const language = String(window.__magpieLang || 'zh').toLowerCase()
  const key = String(text === undefined ? '' : text)
  // English is the console's own key language: no table needed for it.
  if (!language.startsWith('zh')) return key
  const table = (window.__magpieStrings || {})[language] || (window.__magpieStrings || {}).zh || {}
  return table[key] === undefined ? key : table[key]
}`),

  intlLang: fn(String.raw`function () {
  const language = String(window.__magpieLang || 'zh').toLowerCase()
  if (language.startsWith('zh')) return language.startsWith('zh-tw') ? 'zh-TW' : 'zh-CN'
  return 'en-US'
}`),

  api: fn(String.raw`function (path, body, _headers, signal) {
  return fetch('/api/' + String(path).replace(/^\/?api\//, ''), {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: signal,
  }).then(response => response.json())
}`),

  status: fn(String.raw`function (message, kind) { console.log('[status]', kind || '', message) }`),

  periodDays: fn(String.raw`function (p) {
  const match = /^([\d-]{10})(?:T([\d:]{5}))?\.\.([\d-]{10})(?:T([\d:]{5}))?$/.exec(p || '')
  return match ? { from: match[1], to: match[3], fromTime: match[2] || '', toTime: match[4] || '' } : null
}`),

  // ---- icons: agent and provider marks ----
  icon: fn(String.raw`function (name, lazy) {
  const node = el('span', 'ic')
  node.dataset.icon = name || ''
  if (!name || name === 'generic') {
    node.classList.add('generic')
    node.append(svg('M8 2.2 13.2 5.1v5.8L8 13.8 2.8 10.9V5.1Z M8 8v5.8 M2.8 5.1 8 8l5.2-2.9', 16, 1.4))
    return node
  }
  if (String(name).startsWith('file:')) {
    const img = el('img')
    if (lazy) img.loading = 'lazy'
    img.src = '/api/icons/' + encodeURIComponent(String(name).slice(5))
    img.alt = ''
    img.draggable = false
    img.onerror = function () { node.replaceWith(icon('generic')) }
    node.append(img)
    return node
  }
  node.classList.add('letter')
  node.textContent = String(name).slice(0, 1).toUpperCase()
  return node
}`),
  keptIcons: `null`,
  keepIcons: fn(String.raw`function () {}`),

  // ---- console state the page reads ----
  // `period` is app.js state, not a helper: the ledger's query string interpolates it,
  // and a function there produced `period=function%20%28%29%20%7B%7D` (zero rows).
  period: "'today'",
  // `view` is app.js state too: loadLedger ends with
  // `if (view === "usage" && usageTab === "requests") renderLedger()`, so a function
  // here left the Requests tab on its skeleton rows forever.
  view: "'usage'",
  currency: "'usd'",
  fx: "{ rate: 0 }",

  // The purpose filter's menu options, derived from the ledger's own purpose list.
  // Empty is a safe answer: the pick then offers no purpose to narrow by.
  purposeOptions: "function () { return [] }",

  // The agent filter labels: a name from the state the page already holds, else the id.
  agentLabel: fn(String.raw`function (id) {
  const key = String(id === undefined || id === null ? '' : id)
  const pools = []
  try {
    if (window.state) pools.push(state.clients, state.agents, state.agentList)
  } catch (error) { /* state not ready */ }
  for (const pool of pools) {
    if (!Array.isArray(pool)) continue
    for (const item of pool) {
      if (item && String(item.id) === key) return String(item.name || item.title || key)
    }
  }
  return key
}`),
  // How many categories the ranking lists before the rest fold under “others”.
  LED_SHOWN: '6',

  // More console state the page formats with.
  locale: "'zh'",
  chineseUnits: 'true',
  hourClock: "function () { return {} }",
  subs: '[]',
  // The page reads these as objects: context.js draws an agent's mark from
  // `agentMeta(id)?.icon`, which looks the id up in `state.clients || state.agents`, so a
  // no-op `state` left every agent with the generic cube. `api()` fills them from the answers.
  state: '{ agents: [], clients: [], settings: {} }',
  // `quotas` is iterated (`for (const q of quotas)`) by the console's own masking and quota
  // code; left to the no-op fallback it was a function, and `(quotas || [])` threw
  // "(quotas || []) is not iterable" before anything rendered.
  quotas: '[]',
  providers: '{ providers: [], plugins: [], presets: [] }',
  prefs: 'null',

  // ---- totals over a usage document ----
  tokensOf: fn(String.raw`function (item) { const x = item || {}; return (x.input || 0) + (x.output || 0) }`),
  cacheOf: fn(String.raw`function (item) { const x = item || {}; return (x.cache_read || 0) + (x.cache_write || 0) }`),
  cacheHitOf: fn(String.raw`function (item) {
  const x = item || {}
  const prompt = (x.input || 0) + (x.cache_read || 0) + (x.cache_write || 0) - (x.cache_unknown || 0)
  return prompt > 0 ? (x.cache_read || 0) / prompt : null
}`),
  hitPct: fn(String.raw`function (ratio, digits) { return (100 * (ratio || 0)).toFixed(digits === undefined ? 0 : digits) }`),
  unpricedCalls: fn(String.raw`function (n) { return t(n === 1 ? '{n} call unpriced' : '{n} calls unpriced', { n: ledNum(n) }) }`),
  unpricedCallsWhy: fn(String.raw`function () { return '' }`),
  usageParts: fn(String.raw`function (texts) {
  const out = []
  for (const text of (texts || []).flatMap(item => String(item).split(' · '))) {
    if (out.length > 0) out.push(' · ')
    out.push(el('span', '', text))
  }
  return out
}`),
  usageTokensPick: fn(String.raw`function () { return el('span', '', t('tokens')) }`),
  ledCredits: fn(String.raw`function (entry) {
  const x = entry || {}
  if (!x.credited) return null
  const credits = x.credits || 0
  const shown = credits > 0 && credits < 0.01 ? '<0.01' : String(+credits.toFixed(2))
  return el('span', 'rk-credits', t('{n} credits', { n: shown }))
}`),
  cacheTTLs: fn(String.raw`function () { return '' }`),
  costHead: fn(String.raw`function () {}`),
  readsNote: fn(String.raw`function () {}`),
  slide: fn(String.raw`function () {}`),
  noCallsIn: fn(String.raw`function () { return t('No calls') }`),

  // ---- constants ----
  web: '{}',
  LED_METRICS: "[['tokens', 'Tokens'], ['cost', 'Cost'], ['calls', 'Requests']]",
  LED_SPLITS: "[['model', 'Model'], ['modelAt', 'Model · provider'], ['provider', 'Provider'], ['agent', 'Agent'], ['callerKey', 'Gateway key']]",
  SESS_METRICS: "[['tokens', 'Tokens'], ['cost', 'Cost'], ['calls', 'Requests'], ['took', 'Time']]",
  SESS_RANGES: "[['24h', '24 hours'], ['7d', '7 days'], ['30d', '30 days'], ['all', 'All']]",
  PERIODS: "[['today', 'Today'], ['24h', '24 hours'], ['7d', '7 days'], ['30d', '30 days'], ['all', 'All']]",
  CHEV: "'M4 6l4 4 4-4'",
  CHEV_DOWN: "'M4 6l4 4 4-4'",
  CHEV_UP: "'M4 10l4-4 4 4'",
  CLOSE: "'M4 4l8 8M12 4l-8 8'",
  CHECK: "'M3 8.5l3.5 3.5L13 5'",
}