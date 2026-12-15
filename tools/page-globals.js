// Globals the console page expects from its host.
// Our implementations are assigned unconditionally (some, like `status`, already
// exist on window as browser properties); app.js helpers we do not implement are
// supplied as no-ops so a missing helper cannot abort a render.
(function () {
  // Follow the DSH language the runner was mounted with; zh keeps the original wording.
  const magpieIsZh = () => String(window.__magpieLang || 'zh').toLowerCase().startsWith('zh')
  const ours = {
    el: function (tag, cls, text) {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text instanceof Node) node.append(text)
  else if (text !== undefined) node.textContent = text
  return node
},
    $: function (selector, root) { return (root || document).querySelector(selector) },
    $$: function (selector, root) { return Array.from((root || document).querySelectorAll(selector)) },
    svg: function (d, size, stroke) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  node.setAttribute('viewBox', '0 0 16 16')
  node.setAttribute('width', size === undefined ? 12 : size)
  node.setAttribute('height', size === undefined ? 12 : size)
  node.innerHTML = '<path d="' + d + '" fill="none" stroke="currentColor" stroke-width="' + (stroke === undefined ? 1.6 : stroke) + '" stroke-linecap="round" stroke-linejoin="round"/>'
  return node
},
    fmtN: function (n) {
  if (n === undefined || n === null) return '0'
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B'
  if (n >= 1e7) return Math.round(n / 1e6) + 'M'
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M'
  if (n >= 1e5) return Math.round(n / 1e3) + 'K'
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K'
  return String(n)
},
    fmtBytes: function (n) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = Number(n) || 0
  let index = 0
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1 }
  return (index === 0 ? value : value.toFixed(1)) + ' ' + units[index]
},
    fmtCost: function (entry) {
  const item = entry || {}
  if (typeof item.cost !== 'number' || (!item.cost && item.unpriced)) return ''
  const value = item.cost
  const text = value >= 100 ? value.toFixed(0) : value >= 1 ? value.toFixed(2) : value.toFixed(3)
  return '$' + text + (item.unpriced ? '+' : '')
},
    ledNum: (function () {
  let format = null
  return function (n) {
    const value = n === undefined || n === null ? 0 : n
    if (typeof value !== 'number') return String(value)
    if (format === null) format = new Intl.NumberFormat(intlLang())
    return format.format(value)
  }
})(),
    ledTook: function (ms) {
  const value = Math.round(ms || 0)
  return value < 1000 ? value + ' ms' : (value / 1000).toFixed(value < 10000 ? 1 : 0) + ' s'
},
    t: function (text, params) {
  const key = String(text === undefined ? '' : text)
  const language = String(window.__magpieLang || 'zh').toLowerCase()
  let words = key
  if (language.startsWith('zh')) {
    const tables = window.__magpieStrings || {}
    const table = tables[language] || tables.zh || {}
    if (table[key] !== undefined) words = table[key]
  }
  return String(words).replace(/\{(\w+)\}/g, (whole, name) => (params && name in params ? String(params[name]) : whole))
},
    it: function (text) {
  const language = String(window.__magpieLang || 'zh').toLowerCase()
  const key = String(text === undefined ? '' : text)
  // English is the console's own key language: no table needed for it.
  if (!language.startsWith('zh')) return key
  const table = (window.__magpieStrings || {})[language] || (window.__magpieStrings || {}).zh || {}
  return table[key] === undefined ? key : table[key]
},
    intlLang: function () {
  const language = String(window.__magpieLang || 'zh').toLowerCase()
  if (language.startsWith('zh')) return language.startsWith('zh-tw') ? 'zh-TW' : 'zh-CN'
  return 'en-US'
},
    api: function (path, body, _headers, signal) {
  return fetch('/api/' + String(path).replace(/^\/?api\//, ''), {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: signal,
  }).then(response => response.json())
},
    status: function (message, kind) { console.log('[status]', kind || '', message) },
    periodDays: function (p) {
  const match = /^([\d-]{10})(?:T([\d:]{5}))?\.\.([\d-]{10})(?:T([\d:]{5}))?$/.exec(p || '')
  return match ? { from: match[1], to: match[3], fromTime: match[2] || '', toTime: match[4] || '' } : null
},
    icon: function (name, lazy) {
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
},
    keptIcons: null,
    keepIcons: function () {},
    period: 'today',
    view: 'usage',
    currency: 'usd',
    fx: { rate: 0 },
    purposeOptions: function () { return [] },
    agentLabel: function (id) {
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
},
    LED_SHOWN: 6,
    locale: 'zh',
    chineseUnits: true,
    hourClock: function () { return {} },
    subs: [],
    state: { agents: [], clients: [], settings: {} },
    quotas: [],
    providers: { providers: [], plugins: [], presets: [] },
    prefs: null,
    tokensOf: function (item) { const x = item || {}; return (x.input || 0) + (x.output || 0) },
    cacheOf: function (item) { const x = item || {}; return (x.cache_read || 0) + (x.cache_write || 0) },
    cacheHitOf: function (item) {
  const x = item || {}
  const prompt = (x.input || 0) + (x.cache_read || 0) + (x.cache_write || 0) - (x.cache_unknown || 0)
  return prompt > 0 ? (x.cache_read || 0) / prompt : null
},
    hitPct: function (ratio, digits) { return (100 * (ratio || 0)).toFixed(digits === undefined ? 0 : digits) },
    unpricedCalls: function (n) { return t(n === 1 ? '{n} call unpriced' : '{n} calls unpriced', { n: ledNum(n) }) },
    unpricedCallsWhy: function () { return '' },
    usageParts: function (texts) {
  const out = []
  for (const text of (texts || []).flatMap(item => String(item).split(' · '))) {
    if (out.length > 0) out.push(' · ')
    out.push(el('span', '', text))
  }
  return out
},
    usageTokensPick: function () { return el('span', '', t('tokens')) },
    ledCredits: function (entry) {
  const x = entry || {}
  if (!x.credited) return null
  const credits = x.credits || 0
  const shown = credits > 0 && credits < 0.01 ? '<0.01' : String(+credits.toFixed(2))
  return el('span', 'rk-credits', t('{n} credits', { n: shown }))
},
    cacheTTLs: function () { return '' },
    costHead: function () {},
    readsNote: function () {},
    slide: function () {},
    noCallsIn: function () { return t('No calls') },
    web: {},
    LED_METRICS: [['tokens', 'Tokens'], ['cost', 'Cost'], ['calls', 'Requests']],
    LED_SPLITS: [['model', 'Model'], ['modelAt', 'Model · provider'], ['provider', 'Provider'], ['agent', 'Agent'], ['callerKey', 'Gateway key']],
    SESS_METRICS: [['tokens', 'Tokens'], ['cost', 'Cost'], ['calls', 'Requests'], ['took', 'Time']],
    SESS_RANGES: [['24h', '24 hours'], ['7d', '7 days'], ['30d', '30 days'], ['all', 'All']],
    PERIODS: [['today', 'Today'], ['24h', '24 hours'], ['7d', '7 days'], ['30d', '30 days'], ['all', 'All']],
    CHEV: 'M4 6l4 4 4-4',
    CHEV_DOWN: 'M4 6l4 4 4-4',
    CHEV_UP: 'M4 10l4-4 4 4',
    CLOSE: 'M4 4l8 8M12 4l-8 8',
    CHECK: 'M3 8.5l3.5 3.5L13 5',
    layoutQuotaCards: function layoutQuotaCards(host, cards) {
  if (!host || cards.length === 0) return

  // measure: natural rows, one column each
  host.style.gridAutoRows = 'auto'
  // The console's grid is `gap: 0 7px`: no row gap, because a card's row span *is* its
  // height in 1px rows. A row gap multiplies every span, which is what scattered the cards.
  host.style.rowGap = '0px'
  host.style.columnGap = '7px'
  host.replaceChildren()
  for (const card of cards) {
    card.style.gridArea = ''
    host.append(card)
  }
  const heights = cards.map(card => Math.max(1, Math.round(card.getBoundingClientRect().height)))

  // The console targets a ~295px card. The count comes from the width the cards may use —
  // the panel's, not the grid's own, which is already as wide as its overflowing content —
  // and the pack is retried one column narrower while the last column would not fit.
  const panel = host.closest('.dsh-magpie-panel')
  const panelWidth = panel === null ? 0 : Math.round(panel.clientWidth) - 36
  const measured = Math.max(1, Math.round(host.getBoundingClientRect().width))
  const available = Math.max(1, panelWidth > 0 ? Math.min(measured, panelWidth) : measured)
  const spacing = 7
  const fit = count => Math.min(4, Math.max(1, Math.floor((available + spacing) / (295 + spacing))), count)

  const pack = columns => {
    host.style.gridTemplateColumns = 'repeat(' + columns + ', minmax(0, 1fr))'
    host.style.gridAutoRows = '1px'
    host.replaceChildren()
    const used = new Array(columns).fill(0)
    for (let index = 0; index < cards.length; index += 1) {
      let column = 0
      for (let candidate = 1; candidate < columns; candidate += 1) {
        if (used[candidate] < used[column]) column = candidate
      }
      const top = used[column]
      const span = heights[index] + spacing
      cards[index].style.gridArea = (top + 1) + ' / ' + (column + 1) + ' / span ' + span + ' / span 1'
      used[column] = top + span
      host.append(cards[index])
    }
  }

  let columns = fit(4)
  pack(columns)
  while (columns > 1 && host.scrollWidth > host.clientWidth + 1) {
    columns -= 1
    pack(columns)
  }
},
    loadQuotas: function loadQuotas(asked) {
  const suffix = asked ? '?asked=1' + (asked === 'all' ? '&all=1' : '') : ''
  return api('usage/quotas' + suffix)
    .then(answer => {
      window.quotas = Array.isArray(answer) ? answer : []
      if (typeof renderQuotas === 'function') renderQuotas()
      return window.quotas
    })
    .catch(error => {
      status(error.message, 'err')
      return []
    })
},
    maskAccount: function maskAccount(value) {
  const text = String(value || '')
  if (text === '') return ''
  const at = text.indexOf('@')
  if (at > 0) return text.slice(0, 3) + '***' + text.slice(at)
  if (text.length <= 4) return text
  return text.slice(0, 3) + '***' + text.slice(-4)
},
    quotaCard: function quotaCard(group) {
  const rows = group.rows
  const first = rows[0] || {}
  const card = el('div', 'subscription-card' + (rows.length > 1 ? ' several' : ''))
  card.dataset.key = group.key
  card.dataset.provider = first.provider || group.key

  const head = el('div', 'subscription-head')
  const handle = el('button', 'ag-handle us-handle')
  handle.type = 'button'
  handle.setAttribute('aria-label', (magpieIsZh() ? '调整 ' : 'Adjust ') + (first.name || group.key))
  handle.append(icon(first.icon || 'generic'))
  head.append(handle, el('b', '', first.name || group.key))

  const sum = quotaGroupSum(rows)
  if (sum !== '') head.append(el('span', 'quota-sum', sum))

  if (rows.length > 1) {
    // Several accounts open folded, as the console shows them; this button unfolds the rest.
    const hidden = rows.length - 1
    const more = el('button', 'text quota-more')
    more.type = 'button'
    more.setAttribute('aria-expanded', 'false')
    const label = open => (open
      ? (magpieIsZh() ? '收起其余 ' + hidden + ' 个账号' : 'Collapse ' + hidden + ' more account' + (hidden === 1 ? '' : 's'))
      : (magpieIsZh() ? '展开其余 ' + hidden + ' 个账号' : 'Show ' + hidden + ' more account' + (hidden === 1 ? '' : 's')))
    more.textContent = label(false)
    more.addEventListener('click', () => {
      const open = card.dataset.open === '1'
      card.dataset.open = open ? '0' : '1'
      more.setAttribute('aria-expanded', open ? 'false' : 'true')
      more.textContent = label(!open)
      for (const each of card.querySelectorAll('.subscription-account')) {
        if (each.dataset.first === '1') continue
        each.hidden = open
      }
      // The card just changed height: repack, or it runs under the card below it (the
      // console does this from its ResizeObserver; here the height is known to have changed).
      if (typeof packUsage === 'function') packUsage()
      else if (typeof layoutQuotaCards === 'function') {
        const box = card.parentElement
        if (box !== null) layoutQuotaCards(box, [...box.children])
      }
    })
    head.append(more)
  }
  const menu = el('button', 'icon us-more')
  menu.type = 'button'
  menu.setAttribute('aria-haspopup', 'menu')
  menu.append(svg('M3.5 8h.01M8 8h.01M12.5 8h.01', 14, 2.2))
  head.append(menu)
  card.append(head)

  const every = quotaGroupWindows(rows)
  if (every.length > 0) {
    const aggregate = el('div', 'quota-all')
    aggregate.dataset.fold = group.key
    aggregate.append(el('span', 'quota-all-head', magpieIsZh() ? '全部 ' + rows.length + ' 个账号' : 'All ' + rows.length + ' account' + (rows.length === 1 ? '' : 's')))
    for (const window of every) {
      const line = el('span', 'quota-all-w')
      line.append(el('span', 'quota-all-name', t(window.name)))
      line.append(el('span', 'quota-all-n', window.display + (magpieIsZh() ? ' · 已用 ' : ' · Used ') + window.percent + '%'))
      const bar = el('span', 'quota-all-bar')
      const fill = el('i')
      fill.style.width = window.percent + '%'
      bar.append(fill)
      line.append(bar)
      aggregate.append(line)
    }
    card.append(aggregate)
  }

  rows.forEach((row, index) => {
    const several = rows.length > 1
    // The console does not draw a folded account at all (`if (folded.has(sub)) continue`); the
    // aggregate line above is what summarises them. `.brief` is only a compact style for the
    // ones still shown, so it cannot stand in for folding.
    const account = el('div', 'subscription-account')
    if (index === 0) account.dataset.first = '1'
    else if (several) account.hidden = true
    account.dataset.card = group.key + '|' + (row.user || '')
    const who = el('span', 'user')
    who.title = row.user || ''
    // The text is written plain. Masking is the console's own: its hideAccounts walks the
    // document and wraps what it finds in `.pii` (see mask-impl.mjs), and its eye reveals one
    // account. Writing a masked string here would hide the account whatever the eye did.
    who.textContent = String(row.user || '')
    account.append(who)

    if (typeof hideAccounts === 'object' && hideAccounts !== null && typeof hideAccounts.eye === 'function') {
      account.append(hideAccounts.eye(String(row.user || ''), first.provider || group.key))
    }

    if (row.balance) account.append(el('span', 'quota-balance', row.balance))
    if (Array.isArray(row.windows) && row.windows.length > 0) {
      const windows = el('div', 'quota-windows')
      for (const window of row.windows) windows.append(quotaWindow(window))
      account.append(windows)
    }
    card.append(account)
  })
  return card
},
    quotaCount: function quotaCount(w) {
  if (!(w.limit > 0)) return w.display || ''
  const amount = Math.max(0, w.amount || 0)
  const n = w.__left ? Math.max(0, w.limit - amount) : amount
  const format = new Intl.NumberFormat(intlLang())
  return (format.format(n) + ' / ' + format.format(w.limit) + (w.unit ? ' ' + t(w.unit) : '')).trim()
},
    quotaGroupSum: function quotaGroupSum(rows) {
  let sum = 0
  let seen = false
  for (const row of rows) {
    const value = parseFloat(String(row.balance || '').replace(/[^0-9.]/g, ''))
    if (!isFinite(value)) continue
    sum += value
    seen = true
  }
  return seen ? (magpieIsZh() ? '合计 $' : 'Total $') + sum.toFixed(2) : ''
},
    quotaGroupWindows: function quotaGroupWindows(rows) {
  const byName = new Map()
  for (const row of rows) {
    for (const window of row.windows || []) {
      const name = String(window.name || '')
      if (!byName.has(name)) byName.set(name, { name, used: 0, amount: 0, limit: 0 })
      const slot = byName.get(name)
      slot.used += Number(window.used) || 0
      // `display` is amount/limit, and `amount` is what is left, so the aggregate line
      // is summed on the same quantities the console prints.
      slot.amount += Number(window.amount) || 0
      slot.limit += Number(window.limit) || 0
    }
  }
  const out = []
  for (const slot of byName.values()) {
    if (slot.limit <= 0) continue
    out.push({
      name: slot.name,
      display: ledNum(slot.amount) + ' / ' + ledNum(slot.limit),
      percent: Math.round((slot.used / slot.limit) * 100),
    })
  }
  return out
},
    quotaNoShare: function quotaNoShare(w) {
  return !!w.text || w.used == null || w.balance != null
},
    quotaText: function quotaText(w) {
  const window = w || {}
  if (window.unlimited) return t('Unlimited')
  if (window.balance != null) {
    const format = new Intl.NumberFormat(intlLang())
    return t('{n} left', { n: (format.format(window.balance) + ' ' + t(window.unit || '')).trim() })
  }
  if (window.text && window.used >= 100) return t('In use')
  if (quotaNoShare(window)) return t(window.display || 'No allowance reported')
  const used = to100(window.used)
  const n = window.__left ? 100 - used : used
  const pct = t(window.__left ? '{n} left' : '{n} used', {
    n: (Number.isInteger(n) ? n : n.toFixed(1)) + '%',
  })
  const count = quotaCount(window)
  return count ? count + ' · ' + pct : pct
},
    quotaWindow: function quotaWindow(window) {
  const wrap = el('div', 'quota')
  // The console's own shape: `.quota-labels` holds the name and the count, and the packer
  // measures both (`const [name, n] = l.children`), so one child leaves it reading undefined.
  const labels = el('div', 'quota-labels')
  const n = el('button', 'quota-n')
  const text = quotaText(window)
  const [count, share] = text.split(' · ')
  n.append(el('span', '', share ? count + ' ·' : count))
  if (share) n.append(' ', el('span', '', share))
  n.title = text
  if (typeof setQuotaLeft === 'function') n.onclick = () => setQuotaLeft(!(window.__left === true))
  labels.append(el('span', 'quota-name', t(window.name || '')), n)
  wrap.append(labels)

  const used = Number(window.used) || 0
  const limit = Number(window.limit) || 0
  const percent = limit > 0 ? Math.max(0, Math.min(100, (used / limit) * 100)) : 0
  if (!window.unlimited) {
    const track = el('div', 'quota-track')
    const fill = el('i')
    fill.style.width = percent.toFixed(1) + '%'
    track.append(fill)
    wrap.append(track)
  }
  if (window.resetsAt) {
    const when = new Date(window.resetsAt)
    if (!isNaN(when.getTime())) {
      const r = el('div', 'quota-reset')
      r.append(el('span', '', (magpieIsZh() ? '重置于 ' : 'Resets ') + when.toLocaleDateString(intlLang(), { month: 'short', day: 'numeric' })))
      wrap.append(r)
    }
  }
  return wrap
},
    renderQuotas: function renderQuotas() {
  const host = document.getElementById('subscriptionUsage')
  if (host === null) return
  const rows = Array.isArray(window.quotas) ? window.quotas : []
  const head = document.getElementById('quotaHead')
  if (head !== null) head.hidden = rows.length === 0
  // The reader may have asked for the table (the page's own second view); it
  // owns the head's toggles and, when chosen, draws every allowance itself.
  if (typeof accountQuotas === 'function' && accountQuotas()) return
  host.replaceChildren()
  // The endpoint answers one row per account; the console draws one card per provider.
  const groups = []
  const index = new Map()
  for (const row of rows) {
    const key = String(row.provider || row.key || row.name || '')
    if (!index.has(key)) {
      const group = { key, rows: [] }
      index.set(key, group)
      groups.push(group)
    }
    index.get(key).rows.push(row)
  }
  const cards = groups.map(group => quotaCard(group))
  host.replaceChildren(...cards)
  // The console repacks on a ResizeObserver (packUsage), so a card that grows when an account
  // is unfolded is moved to another column instead of running under the card below it. One
  // pass at draw time is what let it overlap; this is the console's own packer.
  if (typeof packUsageNow === 'function') packUsageNow(host)
  else layoutQuotaCards(host, cards)
},
    setQuotaLeft: function setQuotaLeft(on) {
  window.__left = !!on
  if (typeof renderQuotas === 'function') renderQuotas()
},
    to100: function to100(v) {
  return Math.max(0, Math.min(100, Number(v) || 0))
},
    segs: function segs(items, current, onPick) {
  const box = el('div', 'segs')
  const list = Array.isArray(items) ? items : []
  box.dataset.kind = list.map(item => item[0]).join('|')
  for (const entry of list) {
    const id = entry[0]
    const name = entry[1]
    const button = el('button', 'opt' + (id === current ? ' on' : ''), name)
    button.type = 'button'
    button.dataset.seg = id
    button.setAttribute('aria-pressed', String(id === current))
    button.onclick = () => {
      for (const other of box.querySelectorAll('.opt')) {
        other.classList.toggle('on', other === button)
        other.setAttribute('aria-pressed', String(other === button))
      }
      if (typeof onPick === 'function') onPick(id)
    }
    box.append(button)
  }
  return box
},
    allTokens: function allTokens(x) {
  const item = x || {}
  return (Number(item.input) || 0) + (Number(item.output) || 0)
    + (Number(item.cache_read) || 0) + (Number(item.cache_write) || 0)
},
    drawLedColumns: function drawLedColumns(box, ledger, split, metric, line, chooseDay) {
  if (!box || !ledger) return
  box.replaceChildren()
  const points = Array.isArray(ledger.series) ? ledger.series : []
  if (points.length === 0) {
    box.append(el('div', 'none', t(metric === 'cost' ? 'No known price for these requests' : 'Nothing in this range')))
    return
  }
  const plot = el('div', 'plot')
  // the console gets this from its page layout; without it the SVG has no height and the
  // columns collapse into a line
  if (!plot.clientHeight) plot.style.height = '220px'
  box.append(plot)

  const width = Math.max(240, plot.clientWidth || box.clientWidth || 720)
  const height = Math.max(120, plot.clientHeight || 220)
  const categories = ledCategories(ledger, split, metric)

  // totals per bucket and the axis top
  let max = 0
  const totals = points.map(point => {
    const splitBy = (point.by || {})[split] || {}
    let sum = 0
    for (const category of categories.top) sum += ledPart(metric, splitBy[category.id] || {})
    const total = sum > 0 ? sum : ledPart(metric, point)
    if (total > max) max = total
    return total
  })
  const top = ledAxis(max)
  const margin = { l: 44, r: 6, t: 8, b: 22 }
  const plotWidth = width - margin.l - margin.r
  const plotHeight = height - margin.t - margin.b
  const slot = plotWidth / points.length
  const barWidth = Math.max(2, Math.min(30, slot * 0.68))
  const Y = value => margin.t + plotHeight - (top > 0 ? (value / top) * plotHeight : 0)

  const svgNode = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svgNode.setAttribute('viewBox', '0 0 ' + width + ' ' + height)
  svgNode.setAttribute('width', '100%')
  svgNode.setAttribute('height', '100%')
  svgNode.setAttribute('role', 'img')
  svgNode.setAttribute('aria-label', t('Usage trend'))

  // grid lines and their labels
  for (let step = 0; step <= 4; step += 1) {
    const value = (top / 4) * step
    const y = Y(value)
    const grid = document.createElementNS('http://www.w3.org/2000/svg', 'line')
    grid.setAttribute('x1', String(margin.l))
    grid.setAttribute('x2', String(width - margin.r))
    grid.setAttribute('y1', String(y))
    grid.setAttribute('y2', String(y))
    grid.setAttribute('class', 'grid')
    svgNode.append(grid)
    const label = document.createElementNS('http://www.w3.org/2000/svg', 'text')
    label.setAttribute('x', String(margin.l - 6))
    label.setAttribute('y', String(y + 3))
    label.setAttribute('text-anchor', 'end')
    label.setAttribute('class', 'axis')
    label.textContent = step === 0 ? '0' : fmtN(Math.round(value))
    svgNode.append(label)
  }

  // x labels, every few slots
  const room = Math.max(2, Math.floor(plotWidth / 62))
  const every = Math.ceil(points.length / room)
  points.forEach((point, index) => {
    if (index % every !== 0 && index !== points.length - 1) return
    const label = document.createElementNS('http://www.w3.org/2000/svg', 'text')
    label.setAttribute('x', String(margin.l + slot * (index + 0.5)))
    label.setAttribute('y', String(height - 6))
    label.setAttribute('text-anchor', 'middle')
    label.setAttribute('class', 'axis')
    label.textContent = ledTick(point, ledger.bucket)
    svgNode.append(label)
  })

  // stacked columns
  points.forEach((point, index) => {
    const x = margin.l + slot * (index + 0.5) - barWidth / 2
    let stacked = 0
    const drawSegment = (key, color, value, extraClass) => {
      if (value <= 0) return
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
      rect.setAttribute('x', String(x))
      rect.setAttribute('width', String(barWidth))
      rect.setAttribute('y', String(Y(stacked + value)))
      rect.setAttribute('height', String(Math.max(0.5, Y(stacked) - Y(stacked + value))))
      rect.setAttribute('rx', '1')
      rect.setAttribute('class', 'col' + (extraClass ? ' ' + extraClass : ''))
      rect.setAttribute('data-k', key)
      rect.setAttribute('data-day', String(point.time || '').slice(0, 10))
      // a presentation attribute does not resolve var(--cN); the CSS property does
      rect.style.fill = color
      svgNode.append(rect)
      stacked += value
    }
    const splitBy = (point.by || {})[split] || {}
    for (const category of categories.top) {
      drawSegment(category.id, category.color, ledPart(metric, splitBy[category.id] || {}))
    }
    const rest = Math.max(0, totals[index] - stacked)
    if (rest > 0) drawSegment('\0other', 'var(--faint)', rest)
    if (totals[index] > 0) {
      const total = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
      total.setAttribute('x', String(x))
      total.setAttribute('width', String(barWidth))
      total.setAttribute('y', String(Y(totals[index])))
      total.setAttribute('height', '1')
      total.setAttribute('class', 'col all')
      total.style.fill = 'var(--pill)'
      svgNode.append(total)
    }
  })

  // one hover target per slot
  points.forEach((point, index) => {
    const hit = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
    hit.setAttribute('class', 'led-day')
    hit.setAttribute('x', String(margin.l + slot * index))
    hit.setAttribute('y', String(margin.t))
    hit.setAttribute('width', String(slot))
    hit.setAttribute('height', String(plotHeight))
    hit.setAttribute('fill', 'transparent')
    hit.setAttribute('role', 'button')
    hit.setAttribute('tabindex', '0')
    hit.setAttribute('aria-label', ledTick(point, ledger.bucket))
    if (typeof chooseDay === 'function') {
      hit.addEventListener('click', () => chooseDay(String(point.time || '').slice(0, 10)))
      hit.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          chooseDay(String(point.time || '').slice(0, 10))
        }
      })
    }
    svgNode.append(hit)
  })

  plot.append(svgNode)
},
    drawLedRank: function drawLedRank(host, ledger, split, metric, chooseKey) {
  if (!host || !ledger) return
  host.replaceChildren()
  const categories = ledCategories(ledger, split, metric)
  if (categories.list.length === 0) {
    host.append(el('div', 'none', t('Nothing in this range')))
    return
  }
  let max = 0
  for (const item of categories.top) max = Math.max(max, ledPart(metric, item))
  for (const item of categories.top) {
    const value = ledPart(metric, item)
    const row = el('button', 'rk')
    row.type = 'button'
    const head = el('div', 'rk-a')
    const dot = el('i', 'rk-sw')
    dot.style.background = item.color
    head.append(dot)
    if (item.icon && split !== 'model') head.append(icon(item.icon))
    head.append(el('span', 'rk-nm', t(item.name || item.id || '—')))
    head.append(el('span', 'rk-val', metric === 'speed' ? ledNum(Math.round(value)) : metric === 'cost' ? fmtCost({ cost: value, unpriced: 0 }) : ledNum(Math.round(value))))
    row.append(head)
    const bar = el('div', 'rk-bar')
    const fill = el('i')
    fill.style.width = (max > 0 ? Math.max(2, (value / max) * 100) : 2) + '%'
    fill.style.background = item.color
    bar.append(fill)
    row.append(bar)
    if (typeof chooseKey === 'function') row.addEventListener('click', () => chooseKey(item.id))
    host.append(row)
  }
},
    ledAxis: function ledAxis(max) {
  if (!(max > 0)) return 4
  const step = 10 ** Math.floor(Math.log10(max / 4))
  for (const multiple of [1, 2, 2.5, 5, 10]) if (multiple * step * 4 >= max) return multiple * step * 4
  return 10 * step * 4
},
    ledCategories: function ledCategories(ledger, split, metric) {
  const list = ((ledger && ledger.by && ledger.by[split]) || []).slice()
  list.sort((a, b) => ledPart(metric, b) - ledPart(metric, a) || ledPart('tokens', b) - ledPart('tokens', a))
  const top = list.slice(0, LED_SHOWN).map((item, index) => ({ ...item, color: 'var(--c' + ((index % 8) + 1) + ')' }))
  return { top, rest: list.slice(LED_SHOWN), list }
},
    ledPart: function ledPart(metric, x) {
  const item = x || {}
  if (metric === 'speed') return ledSpeed(item)
  if (metric === 'traffic') return (Number(item.up_bytes) || 0) + (Number(item.down_bytes) || 0)
  if (metric === 'cost') return Number(item.cost) || 0
  if (metric === 'calls') return Number(item.calls) || 0
  // a category entry carries input/output rather than a tokens total
  if (typeof item.tokens === 'number') return item.tokens
  return (Number(item.input) || 0) + (Number(item.output) || 0)
},
    ledSpeed: function ledSpeed(x) {
  const item = x || {}
  return item.decode_ms > 0 ? (1000 * item.decode_out) / item.decode_ms : 0
},
    ledTick: function ledTick(point, bucket) {
  const date = new Date(point.time)
  if (bucket === 'hour') return date.toLocaleTimeString(intlLang(), { hour: '2-digit', minute: '2-digit' })
  return date.toLocaleDateString(intlLang(), { month: 'numeric', day: 'numeric' })
},
    fitQuota: function fitQuota(groups) {
  const wide = (e) => [...e.children].reduce((w, c) => w + c.getBoundingClientRect().width, 0) + 4 * (e.children.length - 1)
  const wraps = groups.map((g) => [...g.querySelectorAll('.quota-labels')].some((l) => {
    const [name, n] = l.children
    return name.getBoundingClientRect().width + 6 + wide(n) > l.clientWidth
  }))
  const labels = groups.map((g) => [...g.querySelectorAll(':scope > .quota > .quota-labels')])
  groups.forEach((g, i) => {
    g.classList.toggle('stacked', wraps[i])
    for (const l of labels[i]) l.style.minHeight = ''
  })
  const read = labels.map((ls) => ls.map((l) => [l.offsetTop, l.getBoundingClientRect().height]))
  labels.forEach((ls, i) => {
    const top = {}
    for (const [y, h] of read[i]) top[y] = Math.max(top[y] || 0, h)
    ls.forEach((l, j) => { const [y, h] = read[i][j]; if (top[y] > h + 0.5) l.style.minHeight = top[y] + 'px' })
  })
},
    packState: function packState() {
  if (!window.__magpiePack) window.__magpiePack = { packed: null, frame: 0, observer: null }
  return window.__magpiePack
},
    packUsage: function packUsage() {
  const list = document.getElementById('subscriptionUsage')
  if (packState().frame) { cancelAnimationFrame(packState().frame); packState().frame = 0 }
  if (!list || list.classList.contains('sorting')) return
  const cards = [...list.children], width = list.clientWidth
  if (!width || !cards.length) {
    list.classList.remove('packed')
    list.style.gridTemplateColumns = ''
    for (const c of cards) { c.style.gridArea = ''; c.style.minHeight = '' }
    packState().packed = null
    return
  }
  const keys = cards.map((c) => c.dataset.key || '').sort().join()
  const most = Math.max(1, Math.min(cards.length, Math.floor((width + 7) / (260 + 7))))
  const place = (n, hs) => {
    const { at, ends } = usagePlace(n, hs)
    const tall = Math.max(...ends) - 7
    const empty = ends.reduce((s, e) => s + tall - (e - 7), 0) * (width - (n - 1) * 7) / n
    return { n, at, tall, empty }
  }
  const heights = () => {
    for (const c of cards) c.style.minHeight = ''
    fitQuota([...list.querySelectorAll('.quota-windows')])
    return cards.map((c) => c.getBoundingClientRect().height)
  }
  const columns = (n) => { list.style.gridTemplateColumns = 'repeat(' + n + ', minmax(0, 1fr))' }
  let best
  if (packState().packed && packState().packed.most === most && packState().packed.keys === keys && list.classList.contains('packed')) {
    best = place(packState().packed.n, heights())
  } else {
    list.classList.remove('packed')
    for (const c of cards) c.style.gridArea = ''
    for (let n = most; n >= Math.max(1, most - 1); n--) {
      columns(n)
      const p = place(n, heights())
      if (!best) best = p
      else if (p.tall <= best.tall * 1.3 && p.empty < best.empty * 0.6) best = p
    }
    columns(best.n)
    best = place(best.n, heights())
  }
  packState().packed = { most, keys, n: best.n }
  list.classList.add('packed')
  best.at.forEach(([c, top, h], i) => {
    const area = (top + 1) + ' / ' + (c + 1) + ' / span ' + Math.max(1, h) + ' / span 1'
    if (cards[i].style.gridArea !== area) cards[i].style.gridArea = area
    if (cards[i].style.minHeight) cards[i].style.minHeight = ''
  })
},
    packUsageNow: function packUsageNow(list) {
  const target = list || document.getElementById('subscriptionUsage')
  if (!target) return
  packUsage()
  const observer = usageWatch()
  observer.disconnect()
  observer.observe(target)
  for (const card of target.children) {
    observer.observe(card)
    for (const part of card.children) observer.observe(part)
  }
},
    usagePlace: function usagePlace(n, hs) {
  const ends = Array(n).fill(0), at = []
  for (const h of hs.map(Math.ceil)) {
    const low = Math.min(...ends), c = ends.findIndex((e) => e <= low + 1)
    at.push([c, ends[c], h])
    ends[c] += h + 7
  }
  return { at, ends }
},
    usageWatch: function usageWatch() {
  if (packState().observer === null) {
    packState().observer = new ResizeObserver(() => {
      if (!packState().frame) packState().frame = requestAnimationFrame(packUsage)
    })
  }
  return packState().observer
},
    accountQuotas: function accountQuotas() {
  const subs = Array.isArray(window.quotas) ? window.quotas : []
  const viewEl = document.getElementById('quotaView')
  const modeEl = document.getElementById('quotaMode')
  const hasShare = subs.some(s => !s.error && Array.isArray(s.windows) && s.windows.length > 0)

  // A window's share as the page reads it: used% (or left%, when asked),
  // -1 when it has none to show. Raw rows already carry used as a percent.
  // `quotaLeft` is the console's own switch, shared with the cards: one state
  // for both views, so flipping used/left on a card and on the table agree.
  const leftwards = () => window.__left === true
  const shareOf = (w) => {
    if (!w || w.unlimited || w.used == null || w.balance != null) return -1
    const used = Math.min(100, Math.max(0, Number(w.used) || 0))
    return leftwards() ? 100 - used : used
  }
  // A window's figure: what the card would print, one line.
  const textOf = (w) => {
    if (w.unlimited) return magpieIsZh() ? '无限' : 'Unlimited'
    if (w.balance != null) return String(w.balance) + (magpieIsZh() ? ' 剩余' : ' left')
    if (w.display) return String(w.display)
    if (w.limit > 0) return (Number(w.amount) || 0) + ' / ' + w.limit + (w.unit ? ' ' + w.unit : '')
    return magpieIsZh() ? '未报告额度' : 'No allowance reported'
  }
  const resetOf = (w) => {
    if (!w || !w.resetsAt) return ''
    const at = new Date(w.resetsAt)
    if (!(at > new Date())) return magpieIsZh() ? '重置时间已过' : 'Reset time passed'
    const days = Math.floor((at - Date.now()) / 86400000)
    const hours = Math.floor(((at - Date.now()) % 86400000) / 3600000)
    if (days > 0) return magpieIsZh() ? days + ' 天 ' + hours + ' 小时后重置' : days + 'd ' + hours + 'h until reset'
    const mins = Math.floor(((at - Date.now()) % 3600000) / 60000)
    return magpieIsZh() ? (hours > 0 ? hours + ' 小时 ' : '') + mins + ' 分钟后重置' : (hours > 0 ? hours + 'h ' : '') + mins + 'm until reset'
  }
  // The windows most rows share, by their span, then the rest in one column.
  const spanOf = (name) => {
    const m = /^(\d+)\s*(minute|hour|day|week|month)s?$/i.exec(name || '')
    if (!m) return Infinity
    return m[1] * { minute: 1 / 60, hour: 1, day: 24, week: 168, month: 720 }[m[2].toLowerCase()]
  }
  const windowsOf = (sub) => (sub && !sub.error && Array.isArray(sub.windows) ? sub.windows : [])

  const buildTable = () => {
    const rows = subs.map((sub, order) => ({ sub, order, ws: windowsOf(sub) }))
    const count = new Map()
    for (const r of rows) for (const w of r.ws) {
      if (w.members) continue
      const n = String(w.name || '')
      count.set(n, (count.get(n) || 0) + 1)
    }
    const names = [...count.keys()]
      .map((n, i) => [n, i])
      .sort(([a, i], [b, j]) => count.get(b) - count.get(a) || i - j)
      .slice(0, 4)
      .sort(([a, i], [b, j]) => spanOf(a) - spanOf(b) || i - j)
      .map(([n]) => n)
    const extra = r => r.ws.filter(w => !names.includes(String(w.name || '')))
    const wrap = el('div', 'qt-wrap')
    const table = el('table', 'qt')
    const headRow = el('tr')
    const th = (label, cls) => {
      const c = el('th', cls || '')
      c.scope = 'col'
      c.textContent = label
      return c
    }
    headRow.append(th(magpieIsZh() ? '订阅' : 'Subscription', 'qt-sub'), th(magpieIsZh() ? '账号' : 'Account', 'qt-acct'))
    for (const n of names) headRow.append(th(n, 'qt-w'))
    if (rows.some(r => extra(r).length)) headRow.append(th(magpieIsZh() ? '其他' : 'Other', 'qt-w'))
    const thead = el('thead'); thead.append(headRow); table.append(thead)
    const tbody = el('tbody')
    for (const { sub, ws } of rows) {
      const tr = el('tr')
      if (sub.provider) tr.dataset.provider = sub.provider
      const s = el('td', 'qt-sub')
      const id = el('div', 'qt-id')
      id.append(el('b', '', String(sub.name || sub.provider || (magpieIsZh() ? '网关' : 'Gateway'))))
      s.append(id)
      if (sub.plan) s.append(el('div', 'qt-plan', String(sub.plan)))
      const a = el('td', 'qt-acct')
      a.append(el('div', 'subscription-account', String(sub.alias || sub.user || '—')))
      tr.append(s, a)
      const cols = names.length + (rows.some(r => extra(r).length) ? 1 : 0)
      if (sub.error) {
        const e = el('td', 'qt-msg', String(sub.error))
        e.colSpan = cols + 2
        tr.append(e)
      } else if (ws.length === 0 && sub.balance != null) {
        // A wallet with no windows: the balance is the whole of what it has,
        // so it spans the row rather than sitting under one empty column.
        const b = el('td', 'qt-msg', String(sub.balance) + (magpieIsZh() ? ' 剩余' : ' left'))
        b.colSpan = cols + 2
        tr.append(b)
      } else {
        for (const n of names) {
          const w = ws.find(x => String(x.name || '') === n)
          const c = el('td', 'qt-w')
          if (w) c.append(cell(w))
          tr.append(c)
        }
        if (cols > names.length) {
          const o = el('td', 'qt-w')
          for (const w of extra({ ws })) o.append(cell(w))
          if (sub.balance != null) o.append(el('div', 'qt-fig', String(sub.balance) + (magpieIsZh() ? ' 剩余' : ' left')))
          tr.append(o)
        }
      }
      tbody.append(tr)
    }
    table.append(tbody)
    wrap.append(table)
    return wrap
  }
  const cell = (w) => {
    const box = el('div', 'qt-win')
    const top = el('div', 'qt-fig')
    const share = shareOf(w)
    top.append(el('span', 'qt-n', share >= 0 ? Math.round(share) + '%' : textOf(w)))
    box.append(top)
    if (share >= 0) {
      const track = el('div', 'quota-track')
      const fill = el('i')
      fill.style.width = share + '%'
      track.append(fill)
      box.append(track)
    }
    const reset = resetOf(w)
    if (reset) box.append(el('div', 'qt-reset', reset))
    box.title = String(w.name || '') + ' · ' + textOf(w)
    return box
  }

  // The cards/table toggle, drawn into the page's own #quotaView.
  if (viewEl) {
    viewEl.hidden = !hasShare
    if (hasShare) {
      viewEl.replaceChildren(...[['cards', magpieIsZh() ? '卡片' : 'Cards'], ['table', magpieIsZh() ? '表格' : 'Table']].map(([v, label]) => {
        const b = el('button', 'opt' + ((window.__quotaView === v) ? ' on' : ''), label)
        b.type = 'button'
        b.onclick = () => { if (window.__quotaView !== v) { window.__quotaView = v; if (typeof renderQuotas === 'function') renderQuotas() } }
        return b
      }))
    }
  }
  if (modeEl) {
    modeEl.hidden = !hasShare
    if (hasShare) {
      modeEl.replaceChildren(...[[false, magpieIsZh() ? '已用' : 'Used'], [true, magpieIsZh() ? '剩余' : 'Left']].map(([left, label]) => {
        const b = el('button', 'opt' + (leftwards() === left ? ' on' : ''), label)
        b.type = 'button'
        b.onclick = () => {
          if (leftwards() === left) return
          // The console's setter keeps the cards and the table on one switch.
          if (typeof setQuotaLeft === 'function') setQuotaLeft(left)
          else { window.__left = left; if (typeof renderQuotas === 'function') renderQuotas() }
        }
        return b
      }))
    }
  }

  if (window.__quotaView !== 'table' || !hasShare) return false
  const host = document.getElementById('subscriptionUsage')
  if (host) host.replaceChildren(buildTable())
  return true
},
  }
  for (const key of Object.keys(ours)) {
    try { Object.defineProperty(window, key, { value: ours[key], writable: true, configurable: true }) }
    catch (error) { window[key] = ours[key] }
  }

  const fallbacks = {
    params: function () {},
    mode: function () {},
    NO_SCROLL: function () {},
    outOfSight: function () {},
    kept: function () {},
    keep: function () {},
    pageVersion: function () {},
    remotePage: function () {},
    gatewayMode: function () {},
    GATEWAY_HIDES: function () {},
    featuresOff: function () {},
    featureSel: function () {},
    featureHides: function () {},
    featureStyle: function () {},
    providersPage: function () {},
    winRuntime: function () {},
    backTo: function () {},
    showAllAgents: function () {},
    showHiddenAgents: function () {},
    usage: function () {},
    pick: function () {},
    editing: function () {},
    draft: function () {},
    naming: function () {},
    advanced: function () {},
    adding: function () {},
    partnersCounted: function () {},
    partnersShone: function () {},
    importing: function () {},
    importingApps: function () {},
    providerDiscovery: function () {},
    discoveryAt: function () {},
    discoveryIgnored: function () {},
    modelFavorites: function () {},
    favoriteKey: function () {},
    isFavorite: function () {},
    sameReads: function () {},
    readsSame: function () {},
    readTags: function () {},
    notJSON: function () {},
    blurOnEnter: function () {},
    replaceKeeping: function () {},
    DOTS: function () {},
    CHEV_R: function () {},
    CROSS: function () {},
    PLUS: function () {},
    HEART: function () {},
    SPONSOR_MAIL: function () {},
    OUT: function () {},
    PLAY_ICON: function () {},
    COPY_ICON: function () {},
    PENCIL: function () {},
    PUZZLE: function () {},
    maskLoads: function () {},
    maskShelf: function () {},
    maskSpan: function () {},
    oneTone: function () {},
    toneCheck: function () {},
    pngIcons: function () {},
    saidOk: function () {},
    statusErr: function () {},
    statusTErr: function () {},
    settingsErr: function () {},
    optionFor: function () {},
    optNamed: function () {},
    directSaid: function () {},
    renderAgentsLoading: function () {},
    agentArranging: function () {},
    renderAgents: function () {},
    renderProfiles: function () {},
    profileArm: function () {},
    ARM: function () {},
    armOrDo: function () {},
    disarmProfile: function () {},
    paintArm: function () {},
    profileOpen: function () {},
    toggleProfile: function () {},
    closeProfileDetail: function () {},
    profileEscape: function () {},
    showProfile: function () {},
    profileDetail: function () {},
    driftFix: function () {},
    explainDrift: function () {},
    DRIFT_WHY: function () {},
    INFO_I: function () {},
    REAPPLY: function () {},
    UNPLUG: function () {},
    DISCONNECT_TIP: function () {},
    connectField: function () {},
    connectable: function () {},
    kindOf: function () {},
    arranged: function () {},
    noneLeft: function () {},
    reopenNote: function () {},
    PICKS_IN: function () {},
    connectSaid: function () {},
    CONNECTED_HOW: function () {},
    connectedSaid: function () {},
    menuOf: function () {},
    libSwitch: function () {},
    connectSwitch: function () {},
    NATIVE_ONLY: function () {},
    NO_PICKER: function () {},
    MENU_FROM_LIST: function () {},
    listsMenu: function () {},
    menuFromList: function () {},
    menuSaid: function () {},
    menuButton: function () {},
    fillMenuButton: function () {},
    CONNECT_COST: function () {},
    CONNECT_BEFORE: function () {},
    STARTS_WITH: function () {},
    agentExpanded: function () {},
    agentExpandRequest: function () {},
    staleSeen: function () {},
    previews: function () {},
    anyMagpieModels: function () {},
    connectKind: function () {},
    SEEN_KEY: function () {},
    seenTimer: function () {},
    newModels: function () {},
    staleNow: function () {},
    STALE_HOW: function () {},
    STALE_SHORT: function () {},
    staleSaid: function () {},
    connectLine: function () {},
    expandLink: function () {},
    sheet: function () {},
    startField: function () {},
    startButton: function () {},
    connectRow: function () {},
    accountSwitched: function () {},
    switchesAccounts: function () {},
    switchable: function () {},
    switchEntry: function () {},
    panelSeveral: function () {},
    agentsLead: function () {},
    GUIDE_TEMPLATES: function () {},
    GUIDE_TEMPLATE_NAMES: function () {},
    GUIDE_TEMPLATE_SAYS: function () {},
    GUIDE_X: function () {},
    GUIDE_CHIPS: function () {},
    guideGroups: function () {},
    guideBusy: function () {},
    guideShown: function () {},
    guideStep: function () {},
    guideCard: function () {},
    guideLoadGroups: function () {},
    guideRedraw: function () {},
    agSwitchLine: function () {},
    desktopIsolatedLine: function () {},
    isoLazy: function () {},
    desktopLongestLine: function () {},
    daemonRestart: function () {},
    confirmRestart: function () {},
    appReopen: function () {},
    appOutSaid: function () {},
    appBackSaid: function () {},
    appBackRestart: function () {},
    keepChatGPT: function () {},
    appRestart: function () {},
    AIR_KINDS: function () {},
    airSaid: function () {},
    connectPanel: function () {},
    changesList: function () {},
    askDisconnect: function () {},
    cliInfo: function () {},
    cliBusy: function () {},
    CLI_UP: function () {},
    CLI_SPIN: function () {},
    cliTag: function () {},
    paintCLIButton: function () {},
    paintCLI: function () {},
    cliLoading: function () {},
    versionChange: function () {},
    cliAll: function () {},
    updatable: function () {},
    paintUpdateAll: function () {},
    updatedSay: function () {},
    installInfo: function () {},
    goneSaid: function () {},
    installsOpen: function () {},
    VIA: function () {},
    pluginAgents: function () {},
    installNote: function () {},
    installNoteFor: function () {},
    paintInstalls: function () {},
    pluginAgentsRow: function () {},
    agentsGlide: function () {},
    panelOpenAgent: function () {},
    tweak: function () {},
    onMagpie: function () {},
    agentUsed: function () {},
    importButton: function () {},
    unhid: function () {},
    hiddenIds: function () {},
    isHidden: function () {},
    agentSeen: function () {},
    agentSig: function () {},
    unhideCleared: function () {},
    arrangeAgents: function () {},
    agentsVisibilitySaving: function () {},
    agentsVisibilityRevision: function () {},
    agentsManageButton: function () {},
    moveAgent: function () {},
    HERE: function () {},
    HERE_GLYPH: function () {},
    isHere: function () {},
    setAgentHidden: function () {},
    ALT: function () {},
    SHIFT: function () {},
    MOVE_UP: function () {},
    MOVE_TOP: function () {},
    EYE_OFF: function () {},
    EYE: function () {},
    agentHandle: function () {},
    dragAgent: function () {},
    dragScroll: function () {},
    dragListen: function () {},
    tapLike: function () {},
    dragRows: function () {},
    dragCards: function () {},
    CODEX_APP_MENU: function () {},
    modelsEntry: function () {},
    fillModelsEntry: function () {},
    ctxShort: function () {},
    agentModels: function () {},
    agentModelsLoading: function () {},
    closeAgentModels: function () {},
    holdAgentModels: function () {},
    agentMenu: function () {},
    closeAgentMenu: function () {},
    openAgentMenu: function () {},
    openRowMenu: function () {},
    TIERS: function () {},
    TIER_EFFORTS: function () {},
    FOLLOWS_MODEL: function () {},
    OMP_UNSET: function () {},
    OMP_OWN_PICK: function () {},
    OMP_ROLES: function () {},
    ompAgent: function () {},
    menuRoles: function () {},
    roleLevel: function () {},
    grouped: function () {},
    ROLE_MODELS: function () {},
    PICKS_ITSELF: function () {},
    SUB_EFFORT: function () {},
    MEMORIES: function () {},
    SUB_MODEL: function () {},
    AUTO_MODE: function () {},
    AUTO_MODE_UNSET: function () {},
    ADVISOR: function () {},
    COMPACT_MODEL: function () {},
    COMPACT_UNSET: function () {},
    leadPicks: function () {},
    LEAD_PICKS: function () {},
    CLAUDE_PICKS: function () {},
    claudePicks: function () {},
    codexSub: function () {},
    codexOwnSub: function () {},
    hermesBot: function () {},
    protocolField: function () {},
    codexRowed: function () {},
    CODEX_SUB_LEAD: function () {},
    LEADS_PICK: function () {},
    SAME_AS_LEAD: function () {},
    SUB_MODEL_UNSET: function () {},
    SUB_MODEL_UNSET_PLAIN: function () {},
    SUB_MODEL_LEAD: function () {},
    SUB_MODEL_LEAD_PLAIN: function () {},
    SUB_MODEL_SET: function () {},
    SUB_MODEL_OLD: function () {},
    codexSubSaid: function () {},
    extra: function () {},
    EXTRA_GLYPH: function () {},
    MEMORIES_DEFAULT: function () {},
    SAME_SESSION: function () {},
    extraField: function () {},
    menuTitle: function () {},
    subEffortTitle: function () {},
    agentPrefsButton: function () {},
    launchButton: function () {},
    launchSolo: function () {},
    LAUNCH_GLYPH: function () {},
    tierMenu: function () {},
    DESKTOP_TIERS_FOOT: function () {},
    levelUnset: function () {},
    UNROLL: function () {},
    ROW_OPEN: function () {},
    ROW_CLOSE: function () {},
    ROLLUP: function () {},
    TAB_GLIDE: function () {},
    tintTitleBar: function () {},
    fit: function () {},
    fitSend: function () {},
    panelQuotasNow: function () {},
    recoveredShown: function () {},
    recoveredOnce: function () {},
    installFrom: function () {},
    updateBusyText: function () {},
    updatePath: function () {},
    usedAt: function () {},
    UPDATE_STEPS: function () {},
    downloadingText: function () {},
    speedText: function () {},
    updatePillOff: function () {},
    reloadingAnew: function () {},
    servedAnew: function () {},
    updateStuck: function () {},
    ISSUES: function () {},
    whatsNewAsked: function () {},
    cliBehindAsked: function () {},
    cliBehindOnce: function () {},
    configBlockedAsked: function () {},
    configBlockedAsk: function () {},
    wnKept: function () {},
    notesJS: function () {},
    showWhatsNew: function () {},
    score: function () {},
    popTop: function () {},
    placePop: function () {},
    holdPop: function () {},
    TOGGLES: function () {},
    toggled: function () {},
    fieldToggle: function () {},
    oneRowPerModel: function () {},
    foldSame: function () {},
    toggleFold: function () {},
    openPicker: function () {},
    pickSize: function () {},
    followPick: function () {},
    effortName: function () {},
    EFFORT_ORDER: function () {},
    effortStops: function () {},
    effortLit: function () {},
    effortIcon: function () {},
    effortBars: function () {},
    effortSeg: function () {},
    effortSaid: function () {},
    renderEffortPicker: function () {},
    filter: function () {},
    updatePickerRailSelection: function () {},
    switchPickerGroup: function () {},
    railTip: function () {},
    showRailTip: function () {},
    hideRailTip: function () {},
    renderPickerRail: function () {},
    namedFree: function () {},
    freeWhy: function () {},
    freeBadge: function () {},
    rateTag: function () {},
    loadTag: function () {},
    modelTells: function () {},
    tellTag: function () {},
    contextTag: function () {},
    pathTag: function () {},
    modelSpeeds: function () {},
    readSpeeds: function () {},
    speedRank: function () {},
    speedTag: function () {},
    modelLoads: function () {},
    readLoads: function () {},
    loadOf: function () {},
    groupHead: function () {},
    renderList: function () {},
    BOLT: function () {},
    fastToggle: function () {},
    boltIcon: function () {},
    setFast: function () {},
    fastTag: function () {},
    foldRow: function () {},
    keptNote: function () {},
    move: function () {},
    roleLevelStep: function () {},
    asideAccount: function () {},
    leavesMagpie: function () {},
    askLeave: function () {},
    popGhost: function () {},
    closePicker: function () {},
    profileLibrary: function () {},
    profilePending: function () {},
    saveCurrent: function () {},
    saveField: function () {},
    closeSave: function () {},
    providersEarly: function () {},
    prefetchProviders: function () {},
    loadProviders: function () {},
    rtView: function () {},
    providersWhileFetching: function () {},
    upstream: function () {},
    loadUpstream: function () {},
    UPSTREAM_LEVEL: function () {},
    UPSTREAM_PART: function () {},
    upstreamOf: function () {},
    upstreamBadge: function () {},
    markUpstream: function () {},
    renderProvidersLoading: function () {},
    offFolded: function () {},
    providersBehind: function () {},
    pasteLoad: function () {},
    setupPaste: function () {},
    renderProviders: function () {},
    providerArranging: function () {},
    providerHandle: function () {},
    onProviderIds: function () {},
    shownProviderIds: function () {},
    shownToOn: function () {},
    stepProvider: function () {},
    openProviderMenu: function () {},
    pvSel: function () {},
    pvQuery: function () {},
    providerText: function () {},
    pvSq: function () {},
    findProviders: function () {},
    providerArrangeSeq: function () {},
    providerSwitch: function () {},
    renderFileError: function () {},
    DEPRECATED_WHY: function () {},
    deprecatedSub: function () {},
    unusedSub: function () {},
    replacedSub: function () {},
    deprecatedBadge: function () {},
    renderMovable: function () {},
    discoveryOffLine: function () {},
    depLine: function () {},
    unmovedSaid: function () {},
    unmovedLine: function () {},
    renderExcluded: function () {},
    askForgetSaved: function () {},
    askForgetAccount: function () {},
    askSignOutLogin: function () {},
    accountPlan: function () {},
    copyByCommand: function () {},
    flashCopied: function () {},
    copyBtn: function () {},
    decideEntry: function () {},
    segsMade: function () {},
    segsOO: function () {},
    segsDue: function () {},
    segsFlush: function () {},
    segsPlace: function () {},
    tapBack: function () {},
    segsPress: function () {},
    optAt: function () {},
    segsWho: function () {},
    NAME_SORTS: function () {},
    sortOf: function () {},
    sortBy: function () {},
    byName: function () {},
    KEYWORDS: function () {},
    highlight: function () {},
    IMAGE_GLYPH: function () {},
    effortSpan: function () {},
    modelInfo: function () {},
    archiveSaving: function () {},
    renderArchive: function () {},
    modelField: function () {},
    ofProvider: function () {},
    pickForAgent: function () {},
    shinePartners: function () {},
    presetQuery: function () {},
    renderAdd: function () {},
    pickRow: function () {},
    morePluginsTile: function () {},
    markAdded: function () {},
    shortName: function () {},
    chinaOf: function () {},
    globalOf: function () {},
    pairTile: function () {},
    regionAt: function () {},
    presetProvider: function () {},
    subTile: function () {},
    tile: function () {},
    pageLangs: function () {},
    partnerShown: function () {},
    partnerNote: function () {},
    countPartner: function () {},
    markNewPartners: function () {},
    newPartnerTiles: function () {},
    newPartnerDotsIn: function () {},
    partnerTile: function () {},
    fieldIDs: function () {},
    field: function () {},
    fieldInputs: function () {},
    decimalOf: function () {},
    tokensTyped: function () {},
    tokenSize: function () {},
    samePrice: function () {},
    input: function () {},
    providerDraftRef: function () {},
    providerDraftValue: function () {},
    providerDirty: function () {},
    backdropClick: function () {},
    confirmationPending: function () {},
    confirmAction: function () {},
    confirmRemoval: function () {},
    confirmDiscard: function () {},
    priceTypedError: function () {},
    modelPrefsOfDraft: function () {},
    PROXY_HINT: function () {},
    savedProxyList: function () {},
    savedProxyName: function () {},
    withSavedMode: function () {},
    firstSavedRef: function () {},
    savedProxyButton: function () {},
    proxyPicker: function () {},
    concurrencyField: function () {},
    priceRateField: function () {},
    countFreeField: function () {},
    billingWord: function () {},
    billingField: function () {},
    rateWindowsField: function () {},
    pluginOptionsField: function () {},
    optionWords: function () {},
    pluginFilterNote: function () {},
    priceRateOfDraft: function () {},
    shown: function () {},
    foldMoves: function () {},
    advancedSet: function () {},
    priceRateError: function () {},
    concurrencyDraft: function () {},
    queueOfDraft: function () {},
    queueError: function () {},
    concurrencyOfDraft: function () {},
    concurrencyError: function () {},
    accountsError: function () {},
    proxyDraft: function () {},
    asTyped: function () {},
    CERT_FIELDS: function () {},
    proxyOfDraft: function () {},
    ACCOUNT_PROXY_HINT: function () {},
    accountProxyPicker: function () {},
    KEY_PROXY_HINT: function () {},
    keyProxyPicker: function () {},
    proxyLines: function () {},
    proxyLine: function () {},
    accountProxiesOfDraft: function () {},
    keyRateField: function () {},
    headerRows: function () {},
    headersOf: function () {},
    minifyJSON: function () {},
    prettyJSON: function () {},
    looksJSON: function () {},
    headerEditor: function () {},
    parses: function () {},
    nauRow: function () {},
    digitRow: function () {},
    newAPIUserOf: function () {},
    setNewAPIUser: function () {},
    EXTRA_BODY_RESERVED: function () {},
    extraBodyText: function () {},
    REPLY_NEVER: function () {},
    REPLY_NEVER_PREFIX: function () {},
    REQUEST_NEVER: function () {},
    REQUEST_NEVER_PREFIX: function () {},
    replyHeadersOf: function () {},
    extraBodyOf: function () {},
    extraBodyEditor: function () {},
    stackIcon: function () {},
    optionIcon: function () {},
    ROUTING_GROUPS: function () {},
    dot: function () {},
    FAN: function () {},
    MORE_ICONS: function () {},
    iconPicker: function () {},
    SPRING: function () {},
    IOS_EASE: function () {},
    calm: function () {},
    birdOff: function () {},
    BIRD: function () {},
    SKEL: function () {},
    skelSeen: function () {},
    skelSince: function () {},
    skelGate: function () {},
    skelAdded: function () {},
    skelWatch: function () {},
    ROW_GRIDS: function () {},
    TEXTY: function () {},
    textFirst: function () {},
    settleRows: function () {},
    pressed: function () {},
    modalOrigin: function () {},
    originRect: function () {},
    rowOwnRect: function () {},
    fromRect: function () {},
    MORPH_REST: function () {},
    morphFrom: function () {},
    VEIL_OFF: function () {},
    unveil: function () {},
    modalReturnFocus: function () {},
    formValues: function () {},
    modalFormValues: function () {},
    modalFormDirty: function () {},
    markModalSaved: function () {},
    modalBackgroundElements: function () {},
    modalBackground: function () {},
    modalHold: function () {},
    modalRefocus: function () {},
    modalDepth: function () {},
    modalMark: function () {},
    modalStandIn: function () {},
    modalScrolled: function () {},
    modalCap: function () {},
    holdModal: function () {},
    modalClimb: function () {},
    openModal: function () {},
    edAlign: function () {},
    edAlignAt: function () {},
    edAligned: function () {},
    frame: function () {},
    closeModal: function () {},
    modalBackdrop: function () {},
    thumbs: function () {},
    THUMB_MS: function () {},
    thumbKeys: function () {},
    thumbKey: function () {},
    thumbTo: function () {},
    thumbAt: function () {},
    thumbGlide: function () {},
    thumbPut: function () {},
    thumbsPut: function () {},
    thumbPlaced: function () {},
    thumbNow: function () {},
    thumbPick: function () {},
    thumbSame: function () {},
    thumbRefit: function () {},
    thumbFit: function () {},
    slides: function () {},
    PROTOS: function () {},
    VERTEX_EP_HINT: function () {},
    apiLabel: function () {},
    vertexRoot: function () {},
    vertexBase: function () {},
    vertexOfDraft: function () {},
    decideOnly: function () {},
    decidesModel: function () {},
    modelAPIs: function () {},
    pickedOf: function () {},
    baseAPIOf: function () {},
    draftOf: function () {},
    duplicateProvider: function () {},
    renderEditor: function () {},
    drawEditor: function () {},
    contextsText: function () {},
    contextPicks: function () {},
    limitsSaid: function () {},
    sizePicks: function () {},
    outputField: function () {},
    nativeCompactionField: function () {},
    compactField: function () {},
    compactError: function () {},
    contextError: function () {},
    pickError: function () {},
    proxyError: function () {},
    outputError: function () {},
    sameContexts: function () {},
    parseContexts: function () {},
    fetchImportIcon: function () {},
    renderProviderDiscovery: function () {},
    appIcon: function () {},
    renderImportApps: function () {},
    importAppRow: function () {},
    renderImport: function () {},
    renderEndpoints: function () {},
    showRest: function () {},
    DETECT_MAX: function () {},
    addFormModels: function () {},
    detectAPIs: function () {},
    modelTestWhy: function () {},
    modelTests: function () {},
    testsOn: function () {},
    testErr: function () {},
    testBtns: function () {},
    testButton: function () {},
    typedIds: function () {},
    chosenIds: function () {},
    noneChosen: function () {},
    pickingNone: function () {},
    bestChosen: function () {},
    servedIds: function () {},
    modelsOpen: function () {},
    foldNeeded: function () {},
    unpickedShown: function () {},
    picksLeft: function () {},
    MCHIPS_MAX: function () {},
    emptyModelsHint: function () {},
    renderModels: function () {},
    renderDrawers: function () {},
    renderVideomakers: function () {},
    mediaChips: function () {},
    KIND_NAMES: function () {},
    savedModelKind: function () {},
    modelKindNow: function () {},
    kindAct: function () {},
    kindTag: function () {},
    ROUTINGS: function () {},
    drawRotFig: function () {},
    ROTATION: function () {},
    jsRoutings: function () {},
    routingSegs: function () {},
    routingsOf: function () {},
    STAYS: function () {},
    SINKS: function () {},
    routingOfDraft: function () {},
    signInMovesLine: function () {},
    renderRouting: function () {},
    renderFallback: function () {},
    fallbackHint: function () {},
    WORKBUDDY_RISK: function () {},
    QODER_RISK: function () {},
    SUBS: function () {},
    subOf: function () {},
    subNames: function () {},
    movedSub: function () {},
    pluginMethod: function () {},
    pluginSubs: function () {},
    importSay: function () {},
    signing: function () {},
    stopSignIn: function () {},
    signingOpen: function () {},
    justAdded: function () {},
    accountToolsOpen: function () {},
    hasLogins: function () {},
    openBlocked: function () {},
    openSignInPage: function () {},
    signInPage: function () {},
    signingKept: function () {},
    signInProxyOf: function () {},
    inLang: function () {},
    renderPluginAsk: function () {},
    renderStepPlan: function () {},
    cancelSignIn: function () {},
    proxyShown: function () {},
    proxyName: function () {},
    signInThrough: function () {},
    signInProxyChoices: function () {},
    signInProxyLink: function () {},
    signInProxyForm: function () {},
    GHE_HOST: function () {},
    copilotHostSwitch: function () {},
    startClaudeToken: function () {},
    startExport: function () {},
    dropSigningIn: function () {},
    codexWay: function () {},
    renderSigning: function () {},
    accountArranging: function () {},
    accountArrangementDone: function () {},
    arrangeAccountRows: function () {},
    forgetOwnTitle: function () {},
    keptLogin: function () {},
    loginsInOrder: function () {},
    firstLogin: function () {},
    byQuotaOf: function () {},
    firstNoteOf: function () {},
    putFirst: function () {},
    renderAccounts: function () {},
    claudeMode: function () {},
    claudeModeRow: function () {},
    renderCodexDaemon: function () {},
    renderCodexApp: function () {},
    codexNote: function () {},
    startImport: function () {},
    importStatus: function () {},
    renderLoginImport: function () {},
    loginUsage: function () {},
    loginUsageOf: function () {},
    redrawAccounts: function () {},
    SIGN_IN_GONE: function () {},
    quotaError: function () {},
    balanceFieldOf: function () {},
    balanceError: function () {},
    balanceFix: function () {},
    accountRefresh: function () {},
    accountQuota: function () {},
    poolLine: function () {},
    CAP_SHARES: function () {},
    acctIn: function () {},
    accountNameOf: function () {},
    accountSeatOf: function () {},
    accountUserOf: function () {},
    accountShownOf: function () {},
    renameIn: function () {},
    accountNameButton: function () {},
    EXPORT_GLYPH: function () {},
    addRow: function () {},
    accountCapOf: function () {},
    windowOwnCapOf: function () {},
    windowCapsOf: function () {},
    windowAmountOf: function () {},
    windowCapOf: function () {},
    capHeldOf: function () {},
    directNote: function () {},
    capHeldNote: function () {},
    capMark: function () {},
    capOf: function () {},
    pillNumber: function () {},
    windowCapMeter: function () {},
    accountCapPill: function () {},
    LANE_LIMITS: function () {},
    lanesNow: function () {},
    laneOwnOf: function () {},
    laneLimitOf: function () {},
    laneText: function () {},
    laneLimitPill: function () {},
    keySpend: function () {},
    quotaLeft: function () {},
    spanBtn: function () {},
    tipLines: function () {},
    quotaFill: function () {},
    quotaPace: function () {},
    paceNumber: function () {},
    paceLine: function () {},
    countFormat: function () {},
    FAMILY_FIRST: function () {},
    familyWindows: function () {},
    isPool: function () {},
    poolOfModel: function () {},
    poolWord: function () {},
    poolWindows: function () {},
    pooledModels: function () {},
    poolTip: function () {},
    ringName: function () {},
    quotaAllJS: function () {},
    quotaAllOf: function () {},
    quotaView: function () {},
    quotaTableJS: function () {},
    tiersText: function () {},
    resetClock: function () {},
    untilText: function () {},
    resetText: function () {},
    resetInText: function () {},
    runsOutText: function () {},
    acctModels: function () {},
    accountModelsOf: function () {},
    accountModelsDraft: function () {},
    accountModels: function () {},
    keyWeight: function () {},
    addingKey: function () {},
    renderKeyAccounts: function () {},
    KEYS_FOLD: function () {},
    keysOpen: function () {},
    keyFold: function () {},
    keyMatches: function () {},
    keyDead: function () {},
    keyFoldRows: function () {},
    focusKeyFilter: function () {},
    splitKeys: function () {},
    restLineOf: function () {},
    accountRestLines: function () {},
    KEY_FAIL: function () {},
    keyFail: function () {},
    PROTO_OPTS: function () {},
    keyLacksURL: function () {},
    protoPicker: function () {},
    planPicker: function () {},
    pickPill: function () {},
    pointerAt: function () {},
    hoverFocus: function () {},
    protoMenu: function () {},
    stepFocus: function () {},
    holdMenu: function () {},
    closeProtoMenu: function () {},
    scrollCloses: function () {},
    placeMenu: function () {},
    bareTicks: function () {},
    openProtoMenu: function () {},
    keyPill: function () {},
    apiField: function () {},
    API_NAMES: function () {},
    urlHint: function () {},
    WORKSPACE: function () {},
    workspaceOf: function () {},
    respellURL: function () {},
    moveWhy: function () {},
    moveSaid: function () {},
    renderMove: function () {},
    saving: function () {},
    doneSaving: function () {},
    saidMoved: function () {},
    editorError: function () {},
    slug: function () {},
    groupSlug: function () {},
    withScheme: function () {},
    hostOf: function () {},
    localAddress: function () {},
    hostSite: function () {},
    originOf: function () {},
    movedURLs: function () {},
    atAddress: function () {},
    closeAddSheet: function () {},
    unrollSheet: function () {},
    unrollInView: function () {},
    rollUpSheet: function () {},
    quotasAt: function () {},
    quotasKept: function () {},
    quotaHist: function () {},
    QUOTAS_OPEN_GAP: function () {},
    quotasAskedAt: function () {},
    quotasOpened: function () {},
    quotasLoading: function () {},
    quotaRefreshVersion: function () {},
    quotaRefreshVersions: function () {},
    quotaHistSeq: function () {},
    loadQuotaHist: function () {},
    keepRefreshedQuotas: function () {},
    dayOfKey: function () {},
    totalCurrency: function () {},
    yuanProviders: function () {},
    costInYuan: function () {},
    ownWhy: function () {},
    ownBadge: function () {},
    ownLine: function () {},
    usageOpen: function () {},
    usageFolds: function () {},
    usageShown: function () {},
    usageAcctKey: function () {},
    usageAcctOpen: function () {},
    setUsageAccts: function () {},
    KEYS_SHOWN: function () {},
    usageKeysAll: function () {},
    keysFolded: function () {},
    keysMore: function () {},
    ACCTS_FOLD: function () {},
    usageAcctsAll: function () {},
    acctsFolded: function () {},
    acctsMore: function () {},
    keysSum: function () {},
    usageMore: function () {},
    usageAcctFold: function () {},
    byUsageOrder: function () {},
    keyCards: function () {},
    usageArranging: function () {},
    usageHandle: function () {},
    usageKeys: function () {},
    creditDays: function () {},
    QUOTA_DAYS_MAX: function () {},
    quotaDays: function () {},
    quotaRangeOk: function () {},
    quotaRange: function () {},
    quotaRangeName: function () {},
    quotaHistOf: function () {},
    quotaPointsRead: function () {},
    quotaPoints: function () {},
    quotaLines: function () {},
    quotaCycleBreak: function () {},
    quotaCyclesRead: function () {},
    quotaRecordedCycles: function () {},
    quotaPastCycles: function () {},
    quotaCyclePicks: function () {},
    quotaCycleHolds: function () {},
    quotaCycleHoldsOf: function () {},
    quotaHistoryView: function () {},
    quotaHistoryCard: function () {},
    quotaCycleLength: function () {},
    quotaCycle: function () {},
    quotaEtaSpan: function () {},
    quotaEta: function () {},
    quotaEtaText: function () {},
    quotaSpan: function () {},
    quotaPaths: function () {},
    quotaTimeText: function () {},
    quotaCycleDate: function () {},
    drawQuotaPlot: function () {},
    quotaCurveTitle: function () {},
    quotaCurve: function () {},
    quotaLeftText: function () {},
    curveZoom: function () {},
    balanceAmount: function () {},
    balanceCurve: function () {},
    setQuotaRange: function () {},
    quotaWindowLine: function () {},
    sparkClips: function () {},
    quotaSpark: function () {},
    sparkGap: function () {},
    planTerm: function () {},
    PLAN_NAMES: function () {},
    planName: function () {},
    planChip: function () {},
    planSpan: function () {},
    panelArranging: function () {},
    panelZeroOpen: function () {},
    quotaAtZero: function () {},
    profBtn: function () {},
    placeProfiles: function () {},
    openProfiles: function () {},
    closeProfiles: function () {},
    panelTab: function () {},
    setPanelTab: function () {},
    flashCard: function () {},
    keepQuotaFlash: function () {},
    focusQuotaCard: function () {},
    panelQuotaFocus: function () {},
    panelUseFocus: function () {},
    panelUse: function () {},
    PANEL_USE_PERIODS: function () {},
    panelUsePeriod: function () {},
    panelUseAt: function () {},
    panelUseFlight: function () {},
    loadPanelUse: function () {},
    panelUseShown: function () {},
    renderPanelUse: function () {},
    renderPanelQuota: function () {},
    sameUser: function () {},
    panelAcctsKey: function () {},
    panelFirstOf: function () {},
    panelFirstMenu: function () {},
    panelBalances: function () {},
    asOfText: function () {},
    shortWindow: function () {},
    panelQuotaCard: function () {},
    panelOptsFolded: function () {},
    resetsWords: function () {},
    resetsEach: function () {},
    codexResetCard: function () {},
    resetUseTitle: function () {},
    AUTO_RESET_KEPT: function () {},
    autoResetKept: function () {},
    autoResetOn: function () {},
    autoResetWhen: function () {},
    autoResetWhenOf: function () {},
    AUTO_RESET_CASES: function () {},
    autoResetStatus: function () {},
    autoResetRow: function () {},
    resetsUsedLine: function () {},
    resetUsedWhy: function () {},
    autoResetTitle: function () {},
    RESET_LEADS: function () {},
    resetLeadMinutes: function () {},
    resetLeadWords: function () {},
    resetLeadVars: function () {},
    autoResetBrief: function () {},
    autoResetButton: function () {},
    creditsKept: function () {},
    creditsOn: function () {},
    creditsLast: function () {},
    creditsFirst: function () {},
    creditsRow: function () {},
    creditsTitle: function () {},
    creditsButton: function () {},
    creditsSwitch: function () {},
    CHECKINS: function () {},
    pluginCheckin: function () {},
    PLUGIN_CHECKIN_INHERITS: function () {},
    pluginCheckinOn: function () {},
    checkinRow: function () {},
    checkinDue: function () {},
    checkinPressSaid: function () {},
    checkinVendorName: function () {},
    wbToday: function () {},
    confirmAsk: function () {},
    cancelAsk: function () {},
    showNotices: function () {},
    closeConfirmAsk: function () {},
    panelAge: function () {},
    quotaFitting: function () {},
    quotaFit: function () {},
    fitQuotas: function () {},
    balanceRow: function () {},
    balanceShown: function () {},
    expiresIn: function () {},
    balanceMeter: function () {},
    balanceText: function () {},
    readWhen: function () {},
    quotaRefreshing: function () {},
    keptQuotaRefresh: function () {},
    keepQuotaRefresh: function () {},
    pqLine: function () {},
    quotaRefresh: function () {},
    everyModel: function () {},
    familyQuota: function () {},
    isKeyCard: function () {},
    quotaName: function () {},
    keyLimitLine: function () {},
    quotaWindows: function () {},
    computerOpts: function () {},
    ledFmt: function () {},
    ledMoney: function () {},
    cacheLeftOut: function () {},
    ledFloor: function () {},
    ledGroupSpeed: function () {},
    ledTTFT: function () {},
    ledBytes: function () {},
    ledValue: function () {},
    ledRankValue: function () {},
    ledFormat: function () {},
    ledFormatLong: function () {},
    ledProv: function () {},
    ledOthers: function () {},
    ledWhen: function () {},
    SVGNS: function () {},
    sv: function () {},
    ledRankEdges: function () {},
    quotaFocus: function () {},
    quotaFocusUntil: function () {},
    sessions: function () {},
    ago: function () {},
    stamp: function () {},
    baseName: function () {},
    sessPick: function () {},
    SESS_COMBO_MAX: function () {},
    openSessCombo: function () {},
    THEMES: function () {},
    LOCALES: function () {},
    TRAYS: function () {},
    CURRENCIES: function () {},
    TEXT_SIZES: function () {},
    textSizeKeys: function () {},
    applyZoom: function () {},
    textSize: function () {},
    newTextSize: function () {},
    keyRec: function () {},
    MAC: function () {},
    keyName: function () {},
    renderPanelKey: function () {},
    fontList: function () {},
    fontDrafts: function () {},
    fontChoices: function () {},
    chooseFont: function () {},
    closestFont: function () {},
    renderFonts: function () {},
    applyPrefs: function () {},
    barIcon: function () {},
    renderBarIcon: function () {},
    loginItemsURL: function () {},
    renderLoginAllow: function () {},
    prefsWrites: function () {},
    prefWrite: function () {},
    prefsSettled: function () {},
    GITHUB_SVG: function () {},
    DISCORD_SVG: function () {},
    PROV_PREFS: function () {},
    PROV_PREF_LABEL: function () {},
    provPrefListEls: function () {},
    homeProvPrefRows: function () {},
    provPrefsOf: function () {},
    provPrefKey: function () {},
    mountProvPrefs: function () {},
    remountProvPrefs: function () {},
    provPrefsField: function () {},
    provLinksDrawn: function () {},
    renderProvPrefLinks: function () {},
    provLinksDraw: function () {},
    tabKeys: function () {},
    SET_TABS: function () {},
    setTab: function () {},
    setShown: function () {},
    setQuery: function () {},
    partShows: function () {},
    setSetTab: function () {},
    setText: function () {},
    findSettings: function () {},
    searchSettings: function () {},
    cliView: function () {},
    exeName: function () {},
    renderCLI: function () {},
    mirrorEditing: function () {},
    setUpdateMirror: function () {},
    editMirror: function () {},
    renderUpdateMirror: function () {},
    renderSettings: function () {},
    renderGatewayMode: function () {},
    renderLangPick: function () {},
    syncOpen: function () {},
    syncNames: function () {},
    syncServers: function () {},
    syncView: function () {},
    syncFile: function () {},
    serverFileSaid: function () {},
    refreshAfterSync: function () {},
    hhmm: function () {},
    restBack: function () {},
    syncWhen: function () {},
    awayHost: function () {},
    urlHost: function () {},
    localIP: function () {},
    lanNames: function () {},
    lanAskTimer: function () {},
    askLANNames: function () {},
    selfNote: function () {},
    tick: function () {},
    syncBar: function () {},
    trayCardID: function () {},
    IN_USE: function () {},
    suffixMode: function () {},
    suffixSegs: function () {},
    noNamesSaid: function () {},
    noNamesLine: function () {},
    redrawNoNames: function () {},
    sayNoNamesInSettings: function () {},
    redrawSuffix: function () {},
    suffixed: function () {},
    trayUsageLoading: function () {},
    renderTrayUsage: function () {},
    TRAY_EVERY: function () {},
    TRAY_TOTALS: function () {},
    UPDATE_EVERY: function () {},
    proxyFields: function () {},
    proxyAddress: function () {},
    proxyLoginRow: function () {},
    proxyDisplay: function () {},
    renderProxy: function () {},
    proxyState: function () {},
    pluginProxyState: function () {},
    renderPluginProxy: function () {},
    proxyRow: function () {},
    proxyCheck: function () {},
    renderProxyCheck: function () {},
    proxyCheckText: function () {},
    githubTokenErr: function () {},
    renderGitHubToken: function () {},
    warmTimes: function () {},
    nextWarmTime: function () {},
    renderWarmAt: function () {},
    renderAutoResetOwn: function () {},
    renderWarmAtOwn: function () {},
    warmNowSaid: function () {},
    renderWarmNow: function () {},
    renderAlerts: function () {},
    AGENT_PREFS: function () {},
    agentPrefsOf: function () {},
    telemetryRow: function () {},
    OMP_ADVISOR: function () {},
    ompAdvisorIn: function () {},
    PREFS_GLYPH: function () {},
    agentPrefRowEls: function () {},
    agentCompactIn: function () {},
    homeAgentPrefRows: function () {},
    renderAgentPrefs: function () {},
    renderAgentPrefLinks: function () {},
    modelOpt: function () {},
    namedIn: function () {},
    codexSidePick: function () {},
    CODEX_TIERS: function () {},
    renderCodexServiceTier: function () {},
    codexMenuPick: function () {},
    CODEX_CLIENTS: function () {},
    renderCodexClient: function () {},
    CODEX_OPENS: function () {},
    renderCodexOpen: function () {},
    renderCodexDescriptions: function () {},
    renderCodexPredictions: function () {},
    renderCodexTitles: function () {},
    renderCodexAutoReview: function () {},
    renderCodexMemories: function () {},
    renderCodexSubagentModel: function () {},
    renderImages: function () {},
    libWay: function () {},
    renderImageGen: function () {},
    segRow: function () {},
    waitRow: function () {},
    mcpAddress: function () {},
    sideEffortChip: function () {},
    REPLY_MODELS: function () {},
    replyModelRow: function () {},
    renderReplies: function () {},
    disabledSaves: function () {},
    renderDisabledModels: function () {},
    REDACT_KINDS: function () {},
    renderDiscovery: function () {},
    renderRedact: function () {},
    pmState: function () {},
    privacyModelRow: function () {},
    PM_MODELS: function () {},
    pmBusy: function () {},
    pmPick: function () {},
    PM_SCORES: function () {},
    pmScore: function () {},
    pmSub: function () {},
    MASK_KINDS: function () {},
    MASK_BY: function () {},
    SHIELD: function () {},
    PLACEHOLDER: function () {},
    maskSum: function () {},
    maskValues: function () {},
    maskKindName: function () {},
    maskByName: function () {},
    maskColor: function () {},
    maskShape: function () {},
    maskDot: function () {},
    maskValue: function () {},
    maskTipEl: function () {},
    maskTip: function () {},
    maskTipOff: function () {},
    maskTipOn: function () {},
    maskSnipTexts: function () {},
    maskPlace: function () {},
    maskedBadge: function () {},
    openMaskRecord: function () {},
    ruleDraft: function () {},
    renderRedactRules: function () {},
    MASK_SECRET_KINDS: function () {},
    MASK_PERSONAL_KINDS: function () {},
    MASK_ACT_SUB: function () {},
    maskActAll: function () {},
    maskRuleKind: function () {},
    maskActKinds: function () {},
    renderMaskActions: function () {},
    maskTry: function () {},
    renderMaskTry: function () {},
    maskTryRun: function () {},
    maskTryDraw: function () {},
    ruleEdit: function () {},
    updateBusy: function () {},
    updateSeq: function () {},
    renderPluginCheckins: function () {},
    checkinAtRow: function () {},
    checkinNowRow: function () {},
    checkinAccountRows: function () {},
    ciLines: function () {},
    wbCheckinLine: function () {},
    dockChoice: function () {},
    prefsKeep: function () {},
    prefsBase: function () {},
    savePrefs: function () {},
    purposeUntil: function () {},
    guardUntil: function () {},
    readerScrolls: function () {},
    scrollOnPurpose: function () {},
    arrived: function () {},
    SCROLL_KEYS: function () {},
    keyboardFocus: function () {},
    putBack: function () {},
    puttingBack: function () {},
    deaf: function () {},
    waits: function () {},
    waitsBack: function () {},
    givesBack: function () {},
    holds: function () {},
    touchY: function () {},
    flingUntil: function () {},
    flings: function () {},
    downAt: function () {},
    barDrag: function () {},
    barLifted: function () {},
    panning: function () {},
    panEnds: function () {},
    readerAt: function () {},
    scrolledFrom: function () {},
    pinOf: function () {},
    keepInView: function () {},
    readerLeaves: function () {},
    pinnedAt: function () {},
    pinSizes: function () {},
    backToReader: function () {},
    readerWay: function () {},
    backAfterLoad: function () {},
    onScreen: function () {},
    MOVES: function () {},
    moving: function () {},
    atRest: function () {},
    room: function () {},
    roomOf: function () {},
    setRoom: function () {},
    contentEnd: function () {},
    fitRoom: function () {},
    pathIn: function () {},
    atPath: function () {},
    standIn: function () {},
    scrolls: function () {},
    laid: function () {},
    redrawn: function () {},
    hold: function () {},
    holding: function () {},
    heldWidth: function () {},
    relaidUntil: function () {},
    relaid: function () {},
    heldSizes: function () {},
    keepHeld: function () {},
    settingsLoad: function () {},
    syncURL: function () {},
    setGatewayMode: function () {},
    offView: function () {},
    navList: function () {},
    navMine: function () {},
    navHides: function () {},
    applyFeatures: function () {},
    renderBuiltins: function () {},
    featWho: function () {},
    featGo: function () {},
    featOff: function () {},
    openSettings: function () {},
    jumpFrom: function () {},
    pageName: function () {},
    renderBack: function () {},
    refreshKind: function () {},
    syncTitle: function () {},
    onTop: function () {},
    renderOnTop: function () {},
    wag: function () {},
    phoneWeb: function () {},
    fitTop: function () {},
    topFit: function () {},
    markNav: function () {},
    SIDE_AT: function () {},
    sideQuery: function () {},
    sideNav: function () {},
    navPick: function () {},
    layoutNav: function () {},
    SIDE_MIN: function () {},
    sideW: function () {},
    sideFit: function () {},
    sideWidth: function () {},
    sideKeep: function () {},
    sideDrag: function () {},
    sideBars: function () {},
    renderSideToggle: function () {},
    toggleSideNav: function () {},
    MORPH_MAX: function () {},
    navMorph: function () {},
    NAV_SUBS: function () {},
    NAV_SUB_IC: function () {},
    navSubItems: function () {},
    navSubsAt: function () {},
    navSubs: function () {},
    NAV_EASE: function () {},
    navCalm: function () {},
    navSubMark: function () {},
    navSubGlide: function () {},
    NAV_SPRING: function () {},
    navTop: function () {},
    navTopOn: function () {},
    navTopHl: function () {},
    navTopDraw: function () {},
    navTopPut: function () {},
    navTopGo: function () {},
    navTopLands: function () {},
    navTopStep: function () {},
    navSubEnter: function () {},
    navSubLeave: function () {},
    renderCrumb: function () {},
    sideGwAt: function () {},
    sideGwRead: function () {},
    renderSideGw: function () {},
    loadBack: function () {},
    pluginUpdates: function () {},
    accountNames: function () {},
    NOT_ACCOUNTS: function () {},
    nameLike: function () {},
    noteAccount: function () {},
    noteAccounts: function () {},
  }
  for (const key of Object.keys(fallbacks)) {
    if (window[key] === undefined) window[key] = fallbacks[key]
  }
})()

// ---- masking: ported from the console's app.js (yetone/magpie) ----
const accountNames = new Set();
const NOT_ACCOUNTS = new Set(["default", "own", "desktop", "account", "main", "local", "unknown", "none", "free", "pro", "api key", "signed in"]);
const nameLike = (s) => [...s].length > 1 || /^(?!\p{ASCII})\p{L}$/u.test(s);
function noteAccount(s) {
  if (typeof s !== "string") return;
  s = s.trim();
  if (nameLike(s) && s.length <= 80 && !/[\n\r]/.test(s)) accountNames.add(s);
}
function noteAccounts(x, depth = 0) {
  if (!x || typeof x !== "object" || depth > 8) return;
  if (Array.isArray(x)) { for (const v of x) noteAccounts(v, depth + 1); return; }
  for (const k in x) {
    if (!Object.hasOwn(x, k)) continue;
    const v = x[k];
    if (typeof v === "string") {
      if (k === "user" || k === "account" || (k === "alias" && !x.named) || (k === "who" && x.kind === "account")) noteAccount(v);
    } else if (k === "who" && x.kind === "account" && Array.isArray(v)) for (const w of v) noteAccount(w);
    else if (v && typeof v === "object") noteAccounts(v, depth + 1);
  }
}
window.noteAccounts = noteAccounts;

function installHideAccounts() {
  if (window.hideAccounts) return true;
  const EYE = "M2 12s3.5-8 10-8 10 8 10 8-3.5 8-10 8-10-8-10-8zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z";
  const EYE_OFF = "M9.9 4.2A10.4 10.4 0 0 1 12 4c6.5 0 10 8 10 8a17.6 17.6 0 0 1-2.2 3.2M6.6 6.6C3.9 8.4 2 12 2 12s3.5 8 10 8a9.7 9.7 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2M2 2l20 20";
  const EMAIL = /[\w.+*•-]+@[\w*•-]+(?:\.[\w*•-]+)+/g, IS_EMAIL = new RegExp("^" + EMAIL.source + "$");
  const dots = (s) => { let h = 7; return s.replace(/[^@.]/g, (c) => (h = (h * 31 + c.charCodeAt(0)) >>> 0, "aeiounrstlcmdh"[h % 14])); };
  const esc = (s) => s.replace(/[.*+?^\${}()|[\]\\]/g, "\\$&");
  function names() {
    const all = new Set(accountNames), not = new Set(NOT_ACCOUNTS);
    for (const p of providers?.providers || []) {
      for (const n of [p.id, p.name, p.account?.agentName, p.account?.agent]) if (n) not.add(String(n).toLowerCase());
      if (p.account) { all.add((p.account.user || "").trim()); for (const l of p.account.logins || []) all.add((l.user || "").trim()); }
      for (const n of Object.values(p.accountUsers || {})) all.add(String(n).trim());
    }
    for (const p of providers?.plugins || []) for (const n of [p.id, p.pid, p.name]) if (n) not.add(String(n).toLowerCase());
    for (const q of quotas || []) {
      for (const n of [q.provider, q.name, q.plan]) if (n) not.add(String(n).toLowerCase());
      all.add((q.user || "").trim());
      if (q.alias && !q.named && q.alias !== q.seat) all.add(q.alias.trim());
    }
    for (const a of state?.agents || []) for (const n of [a.id, a.name]) if (n) not.add(String(n).toLowerCase());
    return [...all].filter((n) => nameLike(n) && !IS_EMAIL.test(n) && !not.has(n.toLowerCase().replace(/ \(\d+\)$/, ""))).sort((a, b) => b.length - a.length);
  }
  let findKey = null, find = EMAIL;
  function finder() {
    const ns = names(), key = ns.join("\n");
    if (key !== findKey) {
      findKey = key;
      const at = (n) => n.includes("@");
      find = ns.length ? new RegExp([...ns.filter(at).map(esc), EMAIL.source, ...ns.filter((n) => !at(n)).map(esc)].join("|"), "g") : EMAIL;
    }
    return find;
  }
  const WORD = /[A-Za-z0-9_]/, JOIN = /[-.]/;
  const joined = (s, i, step) => WORD.test(s[i] || "") || (JOIN.test(s[i] || "") && WORD.test(s[i + step] || ""));
  const inWord = (s, i, end) => /[\p{L}\p{N}]$/u.test(s.slice(0, i)) || /^[\p{L}\p{N}]/u.test(s.slice(end));
  const shown = new Set(), low = (x) => String(x).trim().toLowerCase(), sk = (p, k) => p + "\n" + low(k);
  const isShown = (k, e) => {
    if (!shown.size) return false;
    for (; e && e !== document.body; e = e.parentElement) { const b = e.querySelector?.(":scope>.acct-eye,:scope>*>.acct-eye"); if (b?._p) return shown.has(sk(b._p, k)); }
    return [...shown].some((s) => s.endsWith("\n" + low(k)));
  };
  function* hits(s, re, at) {
    re.lastIndex = 0;
    for (const m of s.matchAll(re)) {
      if (isShown(m[0], at)) continue;
      const name = !m[0].includes("@"), end = m.index + m[0].length;
      if (name && ((WORD.test(m[0][0]) && joined(s, m.index - 1, -1)) || (WORD.test(m[0].at(-1)) && joined(s, end, 1)))) continue;
      if (name && [...m[0]].length < 2 && inWord(s, m.index, end)) continue;
      yield m;
    }
  }
  const OBS = { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["title"] };
  const SKIP = new Set(["SCRIPT", "STYLE", "OPTION", "TEXTAREA"]);
  const KEEP = "[data-no-pii]";
  const NAMELESS = "#sessionsPane, #contextPane";
  const LABELS = ".own-name, .plan, .acct-plan, .model-value, .subscription-head > b", TIPS = ".plan, .acct-plan, .model-value";
  const sw = [["magpie.maskEmails", ["#rtMask", "#usageMask", "#pvMask"]]].map(([k, bs]) => {
    let c = null, p = null;
    try { c = localStorage.getItem(k); p = localStorage.getItem("magpie.maskProviders"); } catch {}
    if (p !== null) {
      c = c === "1" || p === "1" ? "1" : "0";
      try { localStorage.setItem(k, c); localStorage.removeItem("magpie.maskProviders"); } catch {}
    }
    return { k, c, on: c === null ? true : c === "1", btns: bs.map((b) => $(b)).filter(Boolean) };
  });
  const cur = () => sw[0];
  let masked = false;
  const page = (() => {
    const view = document.body;
    function mask(root = view) {
      const all = finder(), reOf = (e) => e?.closest(NAMELESS) || e?.closest?.(LABELS) ? EMAIL : all;
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), found = [];
      for (let n; (n = walk.nextNode());) {
        if (!n.data || SKIP.has(n.parentElement?.tagName) || n.parentElement?.closest(".pii, " + KEEP)) continue;
        const re = reOf(n.parentElement);
        re.lastIndex = 0;
        if (re.test(n.data)) found.push(n);
      }
      for (const n of found) {
        const bits = [];
        let last = 0;
        for (const m of hits(n.data, reOf(n.parentElement), n.parentElement)) {
          if (m.index > last) bits.push(n.data.slice(last, m.index));
          const s = el("span", "pii", dots(m[0]));
          s.dataset.raw = m[0];
          bits.push(s);
          last = m.index + m[0].length;
        }
        if (!last) continue;
        if (last < n.data.length) bits.push(n.data.slice(last));
        if (bits.length > 1) { const run = el("span", "pii-run"); run.append(...bits); n.replaceWith(run); }
        else n.replaceWith(...bits);
      }
      for (const e of [root, ...root.querySelectorAll("[title]")]) {
        if (!e.dataset || "piiTitle" in e.dataset || !e.title || e.closest(KEEP)) continue;
        let out = "", last = 0;
        for (const m of hits(e.title, e.matches?.(TIPS) || e.closest?.(NAMELESS) ? EMAIL : all, e)) {
          out += e.title.slice(last, m.index) + m[0].replace(m[0].includes("@") ? /[^@.]/g : /./gu, "•");
          last = m.index + m[0].length;
        }
        if (!last) continue;
        e.dataset.piiTitle = e.title;
        e.title = out + e.title.slice(last);
      }
    }
    function unmask() {
      for (const s of view.querySelectorAll(".pii")) s.replaceWith(s.dataset.raw);
      for (const r of view.querySelectorAll(".pii-run")) r.replaceWith(r.textContent);
      view.normalize();
      for (const e of view.querySelectorAll("[data-pii-title]")) { e.title = e.dataset.piiTitle; delete e.dataset.piiTitle; }
    }
    const watch = new MutationObserver((recs) => {
      if (!masked) return;
      watch.disconnect();
      const roots = new Set();
      for (const r of recs) {
        const e = r.target.nodeType === Node.TEXT_NODE ? r.target.parentElement : r.target;
        if (e?.isConnected) roots.add(e);
      }
      for (const e of roots) if (![...roots].some((o) => o !== e && o.contains(e))) mask(e);
      watch.observe(view, OBS);
    });
    return (on) => {
      masked = on;
      view.classList.toggle("masked", on);
      if (on) { watch.disconnect(); unmask(); mask(); watch.observe(view, OBS); }
      else { watch.disconnect(); unmask(); }
    };
  })();
  function setMasked(s, on, keep) {
    s.on = on;
    if (!keep) { s.c = on ? "1" : "0"; try { localStorage.setItem(s.k, s.c); } catch {} }
    for (const btn of s.btns) {
      btn.setAttribute("aria-pressed", String(on));
      btn.querySelector("path").setAttribute("d", on ? EYE_OFF : EYE);
      const label = btn.querySelector("[data-t]");
      label.dataset.en = on ? "Accounts hidden" : "Hide accounts";
      label.textContent = t(label.dataset.en);
      btn.dataset.enTitle = on ? "Accounts are masked for a screenshot — click to show them"
        : "Mask the accounts on every page — email addresses and account names — for a screenshot to share";
      btn.title = t(btn.dataset.enTitle);
    }
    page(cur().on);
  }
  for (const s of sw) for (const btn of s.btns) btn.onclick = () => {
    setMasked(s, !s.on);
    document.body.classList.add("masking");
    clearTimeout(btn._t);
    btn._t = setTimeout(() => document.body.classList.remove("masking"), 450);
  };
  const kin = (u, pid) => {
    const k = [u];
    for (const p of providers?.providers || []) if (p.id === pid) for (const m of [p.accountNames, p.accountUsers]) for (const [a, n] of Object.entries(m || {})) if (a === low(u) || n === u) k.push(a, n);
    for (const q of quotas || []) if (q.provider === pid && (q.user === u || q.alias === u)) k.push(q.user, q.alias);
    return k.filter(Boolean).map((x) => sk(pid, x));
  };
  const paintEye = (b) => {
    const on = shown.has(sk(b._p, b._u));
    b.setAttribute("aria-pressed", on);
    b.title = t(on ? "Hide this account" : "Show this account");
    b.querySelector("path").setAttribute("d", on ? EYE : EYE_OFF);
  };
  const redraw = () => {
    document.querySelectorAll(".acct-eye").forEach(paintEye);
    if (masked) page(true);
  };
  window.hideAccounts = {
    eye: (u, p) => {
      const b = el("button", "acct-eye");
      b._u = u;
      b._p = p;
      b.setAttribute("aria-label", t("Show this account"));
      b.append(svg("", 13, 2));
      b.firstChild.setAttribute("viewBox", "0 0 24 24");
      paintEye(b);
      b.onclick = (e) => {
        e.stopPropagation();
        const on = !shown.has(sk(p, u));
        for (const k of kin(u, p)) on ? shown.add(k) : shown.delete(k);
        redraw();
      };
      return b;
    },
    closed: () => { if (shown.size) { shown.clear(); redraw(); } },
    on: () => sw[0].on,
    set: (on) => { for (const s of sw) setMasked(s, on); },
    follow: (personal) => { for (const s of sw) if (s.c === null && personal !== s.on) setMasked(s, personal, true); },
    page: () => { if (cur().on !== masked) page(cur().on); },
  };
  window.addEventListener("storage", (e) => {
    const s = sw.find((x) => x.k === e.key);
    if (!s) return;
    s.c = e.newValue;
    if ((e.newValue === "1") !== s.on) setMasked(s, e.newValue === "1", true);
  });
  for (const s of sw) setMasked(s, s.on, true);
  return true;
}
