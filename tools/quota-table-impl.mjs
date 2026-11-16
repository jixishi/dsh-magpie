/**
 * The allowances as a table, the console's own second view of the same read.
 *
 * Cards suit a handful of accounts; a dozen or more are easier to scan as rows
 * (it is why the official console grew this view). The data is *not* our card
 * model: it is the raw answer of /api/usage/quotas (`window.quotas`), the very
 * array the official table consumes, where a window's `used` is already a
 * percentage and `amount`/`limit` carry the absolute figures. Reading the raw
 * rows here (instead of our normalised cards) is what lets the figures match
 * the page exactly.
 *
 * `accountQuotas` returns true when it drew the table (so renderQuotas stops),
 * false when the reader is on cards (so the cards draw as usual). It also owns
 * the cards/table and used/left toggles, filling the official #quotaView and
 * #quotaMode containers the page already ships.
 */
export function accountQuotas() {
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
    if (w.unlimited) return '无限'
    if (w.balance != null) return String(w.balance) + ' 剩余'
    if (w.display) return String(w.display)
    if (w.limit > 0) return (Number(w.amount) || 0) + ' / ' + w.limit + (w.unit ? ' ' + w.unit : '')
    return '未报告额度'
  }
  const resetOf = (w) => {
    if (!w || !w.resetsAt) return ''
    const at = new Date(w.resetsAt)
    if (!(at > new Date())) return '重置时间已过'
    const days = Math.floor((at - Date.now()) / 86400000)
    const hours = Math.floor(((at - Date.now()) % 86400000) / 3600000)
    if (days > 0) return days + ' 天 ' + hours + ' 小时后重置'
    const mins = Math.floor(((at - Date.now()) % 3600000) / 60000)
    return (hours > 0 ? hours + ' 小时 ' : '') + mins + ' 分钟后重置'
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
    headRow.append(th('订阅', 'qt-sub'), th('账号', 'qt-acct'))
    for (const n of names) headRow.append(th(n, 'qt-w'))
    if (rows.some(r => extra(r).length)) headRow.append(th('其他', 'qt-w'))
    const thead = el('thead'); thead.append(headRow); table.append(thead)
    const tbody = el('tbody')
    for (const { sub, ws } of rows) {
      const tr = el('tr')
      if (sub.provider) tr.dataset.provider = sub.provider
      const s = el('td', 'qt-sub')
      const id = el('div', 'qt-id')
      id.append(el('b', '', String(sub.name || sub.provider || '网关')))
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
        const b = el('td', 'qt-msg', String(sub.balance) + ' 剩余')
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
          if (sub.balance != null) o.append(el('div', 'qt-fig', String(sub.balance) + ' 剩余'))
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
      viewEl.replaceChildren(...[['cards', '卡片'], ['table', '表格']].map(([v, label]) => {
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
      modeEl.replaceChildren(...[[false, '已用'], [true, '剩余']].map(([left, label]) => {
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
}
