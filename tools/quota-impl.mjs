/**
 * The allowance cards, written against the official markup captured from the live page
 * (tools/official-card.html): one card per provider, `.subscription-head` with the drag
 * handle and icon, `.quota-sum`, `.quota-more`, `.quota-all` aggregate line, then one
 * `.subscription-account` per account holding `.quota-windows` rows.
 *
 * Data comes from /api/usage/quotas?asked=1 — the endpoint the page itself calls.
 *
 * These are plain functions; the globals generator turns them into source text.
 */

export function loadQuotas(asked) {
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
}

export function renderQuotas() {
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
}

export function quotaCard(group) {
  const rows = group.rows
  const first = rows[0] || {}
  const card = el('div', 'subscription-card' + (rows.length > 1 ? ' several' : ''))
  card.dataset.key = group.key
  card.dataset.provider = first.provider || group.key

  const head = el('div', 'subscription-head')
  const handle = el('button', 'ag-handle us-handle')
  handle.type = 'button'
  handle.setAttribute('aria-label', '调整 ' + (first.name || group.key))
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
    const label = open => (open ? '收起其余 ' + hidden + ' 个账号' : '展开其余 ' + hidden + ' 个账号')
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
    aggregate.append(el('span', 'quota-all-head', '全部 ' + rows.length + ' 个账号'))
    for (const window of every) {
      const line = el('span', 'quota-all-w')
      line.append(el('span', 'quota-all-name', t(window.name)))
      line.append(el('span', 'quota-all-n', window.display + ' · 已用 ' + window.percent + '%'))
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
}

export function quotaWindow(window) {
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
      r.append(el('span', '', '重置于 ' + when.toLocaleDateString(intlLang(), { month: 'short', day: 'numeric' })))
      wrap.append(r)
    }
  }
  return wrap
}

export function quotaGroupSum(rows) {
  let sum = 0
  let seen = false
  for (const row of rows) {
    const value = parseFloat(String(row.balance || '').replace(/[^0-9.]/g, ''))
    if (!isFinite(value)) continue
    sum += value
    seen = true
  }
  return seen ? '合计 $' + sum.toFixed(2) : ''
}

export function quotaGroupWindows(rows) {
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
}

/** A window's count, as the console writes it: left/limit plus the unit's own word. */
export function quotaCount(w) {
  if (!(w.limit > 0)) return w.display || ''
  const amount = Math.max(0, w.amount || 0)
  const n = w.__left ? Math.max(0, w.limit - amount) : amount
  const format = new Intl.NumberFormat(intlLang())
  return (format.format(n) + ' / ' + format.format(w.limit) + (w.unit ? ' ' + t(w.unit) : '')).trim()
}

/** No share was reported (0 is one, absent is not), or it is a wallet's balance. */
export function quotaNoShare(w) {
  return !!w.text || w.used == null || w.balance != null
}

export function to100(v) {
  return Math.max(0, Math.min(100, Number(v) || 0))
}

/**
 * The line under a window's name.
 *
 * Ported from the console's quotaText; `__left` is the console's quotaLeft preference, false
 * by default (it shows what was used).
 */
/**
 * The console's used/left switch, shared by the cards and the table.
 *
 * `quotaText` reads `window.__left`; this flips it and redraws, so the two
 * views never disagree about which way round the shares read. The official
 * page also persists the choice; that is a nicety we drop rather than a state
 * the reader can see go wrong.
 */
export function setQuotaLeft(on) {
  window.__left = !!on
  if (typeof renderQuotas === 'function') renderQuotas()
}

export function quotaText(w) {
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
}

/**
 * Place the cards in the shortest column, measured against the real layout.
 *
 * Pass one appends them with natural row heights to measure each one's height; pass two
 * switches the container to 1px rows and gives every card an explicit
 * \`grid-area\` span, so the columns pack without leaving holes.
 */
export function layoutQuotaCards(host, cards) {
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
}

export function maskAccount(value) {
  const text = String(value || '')
  if (text === '') return ''
  const at = text.indexOf('@')
  if (at > 0) return text.slice(0, 3) + '***' + text.slice(at)
  if (text.length <= 4) return text
  return text.slice(0, 3) + '***' + text.slice(-4)
}