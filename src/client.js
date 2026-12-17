/** * dsh-magpie — browser half. * * This file is the *only* browser-side piece of the plugin. It draws three * surfaces and owns no data of its own: the settings page where a gateway is * connected and its catalogue is arranged, a hover caption on the composer's * model label that shows what the key has left, and the sidebar button that * opens the gateway's own admin UI. * * Everything it knows arrives through one same-origin route served by the host * half (`lib/index.js`): * *     POST /dsh-magpie/api   { op, ...args }  ->  { ok: true, value } | { ok: false, error } *     headers: content-type: application/json  +  x-dsh-plugin: dsh-magpie * * That route, its `op` list, and the exact shape of `status` and `quota` are * specified in `docs/CONTRACT.md`, which is the single source of truth for the * data this file renders. Nothing here reads the filesystem, holds the gateway * key, or talks to the gateway directly — the key never leaves the host half, * which is also why the settings page shows a blank key field for "unchanged". * * The file is loaded by the harness's client module system, so it is a * `window.__ModuleLoader__.load` factory rather than an ES module, and React * comes from that factory's CommonJS `require`. No imports, no build step, no * bundled copy of React. * * Two rules shaped the code below: * *   1. **A throwing component empties the whole slot.** Every registered *      component is wrapped in an error boundary, and every read of server data *      goes through `asObject`/`asArray`/`asText`/`asNum`, so a missing or *      mistyped field degrades to a dash instead of blanking the seat. *   2. **The settings page and the hover caption live in different React *      trees.** They share one module-scoped store, which polls the light *      `quota` op on a slow clock and is flushed by the pages that mutate *      state, so both surfaces always read the same numbers. */window.__ModuleLoader__.load({  id: 'dsh-magpie',  factory: require => {
    const module = { exports: {} }
    const exports = module.exports
    const react = require('react')
    const h = react.createElement
    /*
     * v2 contract (see docs/CONTRACT.md): one profile holds a LIST of gateways.
     * Each enabled gateway is registered once, as provider `dsh-magpie-<id>` with
     * the display name `Magpie-<name>`; the settings page edits that list and
     * never draws quota, the `main` panel draws one block per gateway, and the
     * composer caption draws the hover summary of the gateway that owns the
     * model being shown. `quota` is per gateway, and its cards are grouped
     * provider → account → window, mirroring the gateway's own usage console.
     */
    /** Settings section id, sidebar action id, and the style tag's id. */
    const NS = 'dsh-magpie'
    const CONSOLE_ID = 'dsh-magpie-console'
    const STYLE_ID = 'dsh-magpie-styles'
    /** The provider this plugin's adapter registers, used as a fallback. */
    const DEFAULT_PROVIDER = 'dsh-magpie'
    /** How often the shared store re-reads the key's quota, in ms. */
    const POLL_MS = 120 * 1000
    //#region data helpers
    /*     * Every value below comes off the wire, so none of it is trusted. These four     * readers are the only places that touch an unknown field: each returns a     * safe empty value rather than the thing it was given, which is what keeps     * `undefined.map` out of the render path.     */
    function asObject(value) {
      if (value === null || value === undefined) return {}
      if (typeof value !== 'object' || Array.isArray(value)) return {}
      return value
    }
    function asArray(value) {
      return Array.isArray(value) ? value : []
    }
    function asText(value, fallback) {
      if (typeof value === 'string') return value
      if (typeof value === 'number' && Number.isFinite(value)) return String(value)
      return fallback === undefined ? '' : fallback
    }
    function asNum(value) {
      if (typeof value === 'number' && Number.isFinite(value)) return value
      if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value)
      return null
    }
    /* ---- gateway rows: the shape `status` and `quota` both carry ---- */
    /** The provider id the host registers for one gateway row. */
    function providerIdOf(gateway) {
      const row = asObject(gateway)
      const id = asText(row.providerId)
      if (id !== '') return id
      const slug = asText(row.id)
      return slug === '' ? DEFAULT_PROVIDER : NS + '-' + slug
    }
    /** The name the model selector shows: 插件名称-网关名称. */
    function displayNameOf(gateway) {
      const row = asObject(gateway)
      const name = asText(row.displayName)
      if (name !== '') return name
      const bare = asText(row.name).trim()
      return bare === '' ? 'Magpie' : 'Magpie-' + bare
    }
    /** The gateway rows of a `status` value, narrowed to rows with an id. */
    function gatewayRows(status) {
      const rows = []
      for (const raw of asArray(asObject(status).gateways)) {
        const row = asObject(raw)
        if (asText(row.id) !== '') rows.push(row)
      }
      return rows
    }
    /** One gateway row by id (falling back to name), or null. */
    function findGateway(status, id) {
      const key = asText(id)
      if (key === '') return null
      const rows = gatewayRows(status)
      for (const row of rows) if (asText(row.id) === key) return row
      for (const row of rows) if (asText(row.name) === key) return row
      return null
    }
    /** The per-gateway blocks of a `quota` value. */
    function quotaRows(quota) {
      const rows = []
      for (const raw of asArray(asObject(quota).gateways)) {
        const row = asObject(raw)
        if (asText(row.id) !== '' || asText(row.name) !== '') rows.push(row)
      }
      return rows
    }
    /** One gateway's quota block by id (falling back to name), or null. */
    function findQuota(quota, gateway) {
      const row = asObject(gateway)
      const id = asText(row.id)
      const name = asText(row.name)
      const rows = quotaRows(quota)
      if (id !== '') for (const cand of rows) if (asText(cand.id) === id) return cand
      if (name !== '') for (const cand of rows) if (asText(cand.name) === name) return cand
      return null
    }
    /** The newest `fetchedAt` in a quota value, for "is this newer?" checks. */
    function quotaNewest(quota) {
      const single = asNum(asObject(quota).fetchedAt)
      let newest = single
      for (const row of quotaRows(quota)) {
        const at = asNum(row.fetchedAt)
        if (at !== null && (newest === null || at > newest)) newest = at
      }
      return newest
    }
    function errText(error) {
      if (error === null || error === undefined) return pickText('未知错误', 'Unknown error')
      if (typeof error === 'string') return error
      if (typeof error.message === 'string' && error.message !== '') return error.message
      return String(error)
    }
    /** A count, or a dash when the gateway did not send one. */
    /**
     * A count as a person reads it: 10.7M rather than 10693572. The console
     * abbreviates its own tiles the same way, and a seven-digit number is not
     * comparable at a glance. The exact value stays available through fmtExact.
     */
    function fmtCount(value) {
      const n = asNum(value)
      if (n === null) return '—'
      const size = Math.abs(n)
      const trim = text => text.replace(/\.0$/, '')
      if (size >= 1e9) return trim((n / 1e9).toFixed(1)) + 'B'
      if (size >= 1e6) return trim((n / 1e6).toFixed(1)) + 'M'
      if (size >= 1e4) return trim((n / 1e3).toFixed(1)) + 'K'
      return String(Math.round(n))
    }
    /** The unabbreviated number, for a tooltip beside the compact one. */
    function fmtExact(value) {
      const n = asNum(value)
      if (n === null) return '—'
      return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    }
    /** A count that may arrive either as a number or as the list it counts. */
    function countOf(value) {
      if (Array.isArray(value)) return value.length
      return asNum(value)
    }
    /** Money in the gateway's own unit; four decimals for sub-cent amounts. */
    function fmtCost(value) {
      const n = asNum(value)
      if (n === null) return '—'
      if (n === 0) return '$0'
      if (Math.abs(n) < 0.01) return '$' + n.toFixed(4)
      return '$' + n.toFixed(2)
    }
    function fmtCredits(value) {
      const n = asNum(value)
      if (n === null) return '—'
      return String(Math.round(n * 100) / 100)
    }
    function pctText(pct) {
      if (pct === null || pct === undefined || !Number.isFinite(pct)) return '—'
      return Math.round(pct) + '%'
    }
    /** Bar fill tone: state tokens once the number stops being comfortable. */
    function barTone(pct) {
      if (pct === null || !Number.isFinite(pct)) return ''
      if (pct >= 90) return ' is-error'
      if (pct >= 75) return ' is-warn'
      return ''
    }
    /**     * One `limits` entry flattened to the three numbers a progress bar needs.     *     * The gateway has published limits in more than one shape (`limit`/`used`     * at the top or under `cost`), and CONTRACT.md only promises "the limits     * array", so both arenas are read here rather than in the view.     */
    function limitInfo(row) {
      const entry = asObject(row)
      const cost = asObject(entry.cost)
      let used = asNum(entry.used)
      if (used === null) used = asNum(cost.used)
      let limit = asNum(entry.limit)
      if (limit === null) limit = asNum(cost.limit)
      if (limit === null) limit = asNum(entry.amount)
      let pct = null
      if (used !== null && limit !== null && limit > 0) pct = Math.min(100, Math.max(0, (used / limit) * 100))
      return {
        label: asText(entry.label) || asText(entry.name) || asText(entry.kind) || asText(entry.id) || pickText('预算', 'Budget'),
        used: used,
        limit: limit,
        pct: pct,
      }
    }
    /** Keep a percentage inside 0..100, or null when it is not a number. */
    function clampPct(value) {
      if (value === null || !Number.isFinite(value)) return null
      return Math.min(100, Math.max(0, value))
    }
    /*
     * One quota window flattened.
     *
     * The gateway reports a window in whichever shape it has: absolute numbers
     * (`used`/`limit`/`remaining`) with its own percentages, only a percentage,
     * or the older 0..1 fraction. All three land on `usedPct`/`remainingPct`
     * here, so the view never has to guess — and the bar is drawn from the
     * *remaining* percentage, which is what the gateway's own console shows.
     */
    function windowInfo(win) {
      const entry = asObject(win)
      const used = asNum(entry.used)
      const limit = asNum(entry.limit)
      const amount = asNum(entry.amount)
      const remaining = asNum(entry.remaining)
      const balance = asNum(entry.balance)
      // The host says whether the window has a scale at all: a wallet's balance
      // and a vendor's own text row have none, so there is no percentage to
      // report and no bar to draw — and they must not be read as "nothing left".
      const shared = entry.hasShare !== false
      let usedPct = asNum(entry.usedPercent)
      let remainingPct = asNum(entry.remainingPercent)
      if (shared && usedPct === null && remainingPct === null) {
        if (limit !== null && limit > 0 && amount !== null) usedPct = (amount / limit) * 100
        else if (limit !== null && limit > 0) {
          if (used !== null) usedPct = (used / limit) * 100
          else if (remaining !== null) usedPct = ((limit - remaining) / limit) * 100
        } else if (used !== null && remaining !== null && used + remaining > 0) {
          usedPct = (used / (used + remaining)) * 100
        } else if (used !== null && limit === null && remaining === null) {
          usedPct = used * 100
        }
      }
      usedPct = clampPct(usedPct)
      remainingPct = clampPct(remainingPct)
      if (shared && remainingPct === null && usedPct !== null) remainingPct = clampPct(100 - usedPct)
      if (shared && usedPct === null && remainingPct !== null) usedPct = clampPct(100 - remainingPct)
      // Full-precision floats reach here when the gateway divides to build its own
    // label (one window arrived as `8.143366666666667 / 1200`). Round every
    // numeric token to two decimals; leave the rest of the string alone.
    const display = asText(entry.display).replace(/\d+\.\d{3,}/g, token => {
      const value = Number(token)
      if (!Number.isFinite(value)) return token
      const rounded = Math.round(value * 100) / 100
      return String(rounded)
    })
      const unit = asText(entry.unit)
      let main = display
      if (main === '') {
        if (used !== null && limit !== null) main = fmtCount(used) + ' / ' + fmtCount(limit)
        else if (remaining !== null) main = pickText('剩 ', 'left ') + fmtCount(remaining)
        else if (used !== null) main = fmtCount(used)
        if (main !== '' && unit !== '') main = main + ' ' + unit
      }
      const bits = []
      if (main !== '') bits.push(main)
      if (shared && remainingPct !== null) bits.push(pickText('剩余 ', 'left ') + pctText(remainingPct))
      return {
        label: asText(entry.name) || asText(entry.label) || asText(entry.window) || pickText('窗口', 'Window'),
        usedPct: usedPct,
        remainingPct: remainingPct,
        used: used,
        limit: limit,
        amount: amount,
        remaining: remaining,
        balance: balance,
        // Whether this window has a scale: a wallet's balance has none, so it
        // is shown as an amount and never as a percentage.
        shared: shared,
        count: asText(entry.count),
        value: bits.length === 0 ? '—' : bits.join(' · '),
        resetLine: resetLineOf(entry),
        holdsWhy: asText(entry.holdsWhy),
      }
    }
    /** The footer under a window: when it resets, how long that is, its pace. */
    function resetLineOf(entry) {
      const row = asObject(entry)
      const bits = []
      const when = momentText(row.resetsAt)
      if (when !== '') bits.push(pickText('重置于 ', 'Resets ') + when)
      // The host writes `resetsIn` in Chinese ("20 天后"); in English mode the
      // distance is recomputed from `resetsAt` (or translated as a fallback).
      const soon = uiIsZh() ? asText(row.resetsIn) : (relativeText(row.resetsAt) || localizeRelativeText(row.resetsIn))
      if (soon !== '') bits.push(soon)
      const pace = asText(row.pace)
      if (pace !== '') bits.push(pickText('配速 ', 'Pace ') + pace)
      return bits.join(' · ')
    }
    /** `20 天后` style distance to a reset, in the active UI language. */
    function relativeText(value) {
      const at = Date.parse(asText(value))
      if (!Number.isFinite(at)) return ''
      const ms = at - Date.now()
      if (ms <= 0) return pickText('已到期', 'expired')
      const hours = ms / 3600000
      if (hours < 1) {
        const mins = Math.max(1, Math.round(ms / 60000))
        return pickText(mins + ' 分钟后', 'in ' + mins + ' min')
      }
      if (hours < 48) {
        const h = Math.round(hours)
        return pickText(h + ' 小时后', 'in ' + h + ' h')
      }
      const d = Math.round(hours / 24)
      return pickText(d + ' 天后', 'in ' + d + ' d')
    }
    /** Translate the host's Chinese distance wording when no resetsAt is present. */
    function localizeRelativeText(value) {
      const text = asText(value)
      if (text === '' || uiIsZh()) return text
      if (text === '已到期') return 'expired'
      let m = /^(\d+) 分钟后$/.exec(text)
      if (m) return 'in ' + m[1] + ' min'
      m = /^(\d+) 小时后$/.exec(text)
      if (m) return 'in ' + m[1] + ' h'
      m = /^(\d+) 天后$/.exec(text)
      if (m) return 'in ' + m[1] + ' d'
      return text
    }
    const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    /** `M月D日 HH:mm` (zh) or `Mon D HH:mm` (en) for an ISO stamp, or ''. */
    function momentText(value) {
      const text = asText(value)
      if (text === '') return ''
      const at = Date.parse(text)
      if (Number.isNaN(at)) return ''
      try {
        const date = new Date(at)
        const pad = n => (n < 10 ? '0' + n : String(n))
        if (uiIsZh()) return (date.getMonth() + 1) + '月' + date.getDate() + '日 ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
        return EN_MONTHS[date.getMonth()] + ' ' + date.getDate() + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
      } catch (error) {
        return ''
      }
    }
    /*
     * The tightest window the key is held to, as one readable clause.
     *
     * Under the v2 shape a budget is a window of an account of a provider card,
     * so the walk goes card → account → window. The older two-level shape
     * (`limits`, `limit`, windows straight on a card) still resolves, because a
     * stale host half must not blank the composer caption.
     */
    function budgetLine(quota) {
      const q = asObject(quota)
      const rows = []
      for (const raw of asArray(q.limits)) rows.push(limitInfo(raw))
      if (q.limit !== null && q.limit !== undefined && typeof q.limit === 'object') rows.push(limitInfo(q.limit))
      for (const rawCard of asArray(q.cards)) {
        const card = asObject(rawCard)
        for (const rawAccount of accountsOf(card)) {
          for (const rawWindow of asArray(asObject(rawAccount).windows)) rows.push(windowInfo(rawWindow))
        }
      }
      let tightest = null
      for (const info of rows) {
        if (info.usedPct === null && info.remainingPct === null) continue
        if (tightest === null || remainingOf(info) < remainingOf(tightest)) tightest = info
      }
      if (tightest !== null) {
        const detail = tightest.limit !== null && tightest.used !== null
          ? fmtCount(tightest.used) + ' / ' + fmtCount(tightest.limit)
          : tightest.value
        return pickText(
          '额度：最紧的「' + tightest.label + '」剩余 ' + pctText(remainingOf(tightest)) + '（' + detail + '）',
          'Quota: tightest "' + tightest.label + '" has ' + pctText(remainingOf(tightest)) + ' left (' + detail + ')',
        )
      }
      if (rows.length === 0) return pickText('额度：无限制', 'Quota: unlimited')
      return pickText('额度：见左侧栏「网关管理」', 'Quota: see Gateway Manager in the sidebar')
    }
    /** Remaining percentage of a flattened row; used-percent when only that is known. */
    function remainingOf(info) {
      if (asNum(info.remainingPct) !== null) return asNum(info.remainingPct)
      if (asNum(info.usedPct) !== null) return 100 - asNum(info.usedPct)
      return 100
    }
    /**     * The multi-line caption the composer's model label carries.     *     * Plain `title` text on purpose: the label seat is documented as inline,     * non-interactive content owned by someone else's buttons, so a hand-drawn     * popover there would fight the selector's own menu. A native tooltip costs     * nothing, works in all three placements (trigger, menu value, option row)     * and cannot break the selector.     */
    /**
     * The console's own words for a window, through its translator when the page has loaded
     * (the strings are its own: "Used up" is 已用完 in its table) and a copy of the three this
     * card can show otherwise.
     */
    function tipWords(key) {
      if (typeof window.t === 'function') {
        try {
          const text = String(window.t(key))
          if (text !== '' && text !== key) return text
        } catch (error) { /* the page's translator refused the key */ }
      }
      if (!uiIsZh()) return key
      return {
        'Used up': '已用完',
        'In use': '使用中',
        'No allowance reported': '暂无额度数据',
      }[key] || key
    }
    /** The host writes its own quota alerts in Chinese; mirror them in English. */
    function localizeAlertText(value) {
      const text = asText(value)
      if (text === '' || uiIsZh()) return text
      let m = /^预算已用尽（(.+) \/ (.+)）$/.exec(text)
      if (m) return 'Budget used up (' + m[1] + ' / ' + m[2] + ')'
      m = /^预算已用 (\d+)%$/.exec(text)
      if (m) return 'Budget at ' + m[1] + '%'
      m = /^(.+) 已用 (\d+)%$/.exec(text)
      if (m) return m[1] + ' at ' + m[2] + '%'
      return text
    }
    /** Translate the host's skip reasons in the MCP sync summary. */
    function localizeReasonText(value) {
      const text = asText(value)
      if (text === '该 id 已被其他行占用，未覆盖') return pickText(text, 'This id is already used by another row; not overwritten')
      if (text === 'serverName 已被其他 MCP 行占用，未覆盖') return pickText(text, 'This serverName is already used by another MCP row; not overwritten')
      if (text === 'serverName 重复，未写入') return pickText(text, 'Duplicate serverName; not written')
      return text
    }
    function buildQuotaTitle(quota) {
      const q = asObject(quota)
      // In the multi-gateway contract a quota block is named after its gateway;
      // `key` is still read first so a single-gateway host half stays readable.
      const key = asText(q.key) || asText(q.name)
      const lines = ['Magpie' + (key === '' ? '' : ' · ' + key)]
      const usage = asObject(q.usage)
      const today = asObject(usage.today)
      const parts = []
      if (asNum(today.calls) !== null) parts.push(pickText(fmtCount(today.calls) + ' 次调用', fmtCount(today.calls) + ' calls'))
      if (asNum(today.cost) !== null) parts.push(fmtCost(today.cost))
      if (asNum(today.credits) !== null) parts.push(pickText(fmtCredits(today.credits) + ' 积分', fmtCredits(today.credits) + ' credits'))
      lines.push(parts.length === 0 ? pickText('今日暂无调用记录', 'No calls today') : pickText('今日 ', 'Today ') + parts.join(' · '))
      const windows = [[pickText('7 天', '7 days'), '7d'], [pickText('30 天', '30 days'), '30d']]
      for (const pair of windows) {
        const window = asObject(usage[pair[1]])
        const bits = []
        if (asNum(window.calls) !== null) bits.push(pickText(fmtCount(window.calls) + ' 次', fmtCount(window.calls) + ' calls'))
        if (asNum(window.cost) !== null) bits.push(fmtCost(window.cost))
        if (bits.length > 0) lines.push(pair[0] + ' ' + bits.join(' · '))
      }
      lines.push(budgetLine(q))
      const alerts = asArray(q.alerts)
      if (alerts.length > 0) {
        const text = localizeAlertText(asText(asObject(alerts[0]).text))
        if (text !== '') lines.push(text)
      } else if (asText(q.lastError) !== '') {
        lines.push(pickText('额度读取失败：', 'Quota read failed: ') + asText(q.lastError))
      }
      return lines.join('\n')
    }
    //#endregion
    //#region transport
    /**     * One call into the host half.     *     * The `x-dsh-plugin` header is required — the host refuses every request     * without it (403), which is what keeps another page from reading this key's     * quota. A non-JSON body is turned into a readable error rather than a     * `SyntaxError` about `fetch`.     */
    async function call(op, args) {
      const body = { op: op, lang: uiIsZh() ? 'zh' : 'en' }
      if (args !== null && typeof args === 'object') {
        for (const key of Object.keys(args)) body[key] = args[key]
      }
      const response = await fetch('/' + NS + '/api', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-dsh-plugin': NS },
        body: JSON.stringify(body),
      })
      const raw = await response.text()
      let payload = null
      try {
        payload = raw === '' ? null : JSON.parse(raw)
      } catch {
        throw new Error(pickText('网关插件没有应答（HTTP ' + response.status + '）', 'The gateway plugin did not answer (HTTP ' + response.status + ')'))
      }
      if (payload === null || payload.ok !== true) {
        throw new Error(asText(asObject(payload).error) || pickText('请求失败（HTTP ' + response.status + '）', 'Request failed (HTTP ' + response.status + ')'))
      }
      return payload.value
    }
    //#endregion
    //#region routing groups
    /*
     * The gateway's route groups, fetched once and kept for a while.
     *
     * A model whose id names a group is served by several upstreams; the caption
     * needs to know which ones to agree with the gateway's own console. The read
     * is admin-only, so a profile without an admin key gets nothing and the caption
     * falls back to the whole gateway.
     */
    // One cache per gateway: the groups are a gateway's own, and asking the
    // host without a gateway id answered with the first gateway's groups —
    // the wrong membership for every other gateway's models.
    const groupsCache = new Map()
    const GROUPS_TTL = 5 * 60 * 1000
    function loadRouteGroups(gatewayId) {
      const key = asText(gatewayId)
      let entry = groupsCache.get(key)
      if (entry === undefined) {
        entry = { at: 0, loading: null, value: null }
        groupsCache.set(key, entry)
      }
      const now = Date.now()
      if (entry.value !== null && now - entry.at < GROUPS_TTL) return Promise.resolve(entry.value)
      if (entry.loading !== null) return entry.loading
      entry.loading = call('routeGroups', key === '' ? {} : { gatewayId: key })
        .then(value => {
          entry.value = Array.isArray(asObject(value).groups) ? asArray(asObject(value).groups) : []
          entry.at = Date.now()
          return entry.value
        })
        .catch(() => {
          entry.value = []
          entry.at = Date.now()
          return []
        })
        .then(list => { entry.loading = null; return list })
      return entry.loading
    }
    /**
     * The group that serves one model, found by the upstream that answered for it.
     *
     * Matching on `provider/model` rather than on an id convention: the group id is
     * a slug (`auto-minimax-m3-1-flash`) and the model id is not always its inverse
     * (`group/free` lives in group `free`, `@` and `:` survive in neither), but the
     * member list carries the exact pair.
     */
    function groupForModel(groups, provider, modelId, routingGroup) {
      const id = asText(modelId)
      const owner = asText(provider).toLowerCase()
      // The host marks routing-group models (`routingGroup: true`). A direct
      // model with the same tail as a group member must never be claimed by
      // that group: `l-smallbearrr/deepseek-v4.1-flash-1017` is served by
      // l-smallbearrr alone, while the group `auto-deepseek-v4-1-flash-1017`
      // happens to list the same provider/model pair as one of its members.
      if (routingGroup === false) return null
      const at = id.indexOf('/')
      if (at > 0) {
        const prefix = id.slice(0, at).toLowerCase()
        if (owner !== '' && prefix === owner) return null
      }
      const tail = id.slice(id.lastIndexOf('/') + 1).toLowerCase()
      // A group is named after the model it routes, slugged: the model
      // "auto/deepseek-v4.1-flash" is the group "auto-deepseek-v4-1-flash".
      // That is the one match that always holds. The catalogue's `owned_by`
      // names whichever upstream answered last, and that upstream's own model
      // id is often not the model's ("l-smallbearrr/deepseek-4.1-flash-1017"),
      // so matching on the upstream alone found nothing — and the card then
      // fell back to the whole gateway, answering with another model's quota.
      const slug = id.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
      for (const raw of groups) {
        const group = asObject(raw)
        if (asText(group.id).toLowerCase() === slug) return group
      }
      // Otherwise: the group that lists the model's own upstream under the
      // same model tail.
      for (const raw of groups) {
        const group = asObject(raw)
        for (const rawMember of asArray(group.members)) {
          const member = asObject(rawMember)
          if (asText(member.model).toLowerCase() !== tail) continue
          if (owner !== '' && asText(member.provider).toLowerCase() !== owner) continue
          return group
        }
      }
      return null
    }
    //#endregion
    //#region shared store
    /**     * The one place both React trees read the host half's data from.     *     * `status` is the expensive read (catalogue + quota) and is loaded when a     * page mounts or after an edit; `quota` alone is the cheap read the slow     * clock repeats. The snapshot object is replaced on every change rather than     * mutated, because `useSyncExternalStore` compares it by identity.     */
    const store = (() => {
      let state = { status: null, quota: null, error: '', updatedAt: 0 }
      let inflight = null
      const listeners = new Set()
      const publish = next => {
        state = next
        for (const listener of [...listeners]) {
          try {
            listener()
          } catch {
            /* a listener must never break the others */
          }
        }
      }
      const setStatus = value => {
        if (value === null || typeof value !== 'object') return
        /**         * Keep the fresher quota.         *         * `status` embeds the host half's cached quota, and every model edit         * answers with a status — so adopting it blindly would roll the panel         * back to whatever the cached copy said at that moment, undoing a         * "refresh quota" the user pressed a second earlier. The two are         * compared by `fetchedAt`; the newer one wins.         */
        const incoming = value.quota !== undefined && value.quota !== null ? value.quota : null
        const current = state.quota
        let nextQuota = current
        if (incoming !== null) {
          const incomingAt = quotaNewest(incoming)
          const currentAt = quotaNewest(current)
          if (current === null || incomingAt === null || currentAt === null || incomingAt >= currentAt) nextQuota = incoming
        }
        publish({
          status: value,
          quota: nextQuota,
          error: '',
          updatedAt: Date.now(),
        })
      }
      const setQuota = value => {
        if (value === null || typeof value !== 'object') return
        publish({
          status: state.status,
          quota: value,
          error: '',
          updatedAt: Date.now(),
        })
      }
      /** A failure keeps the last good snapshot and its timestamp: the numbers       *  on screen are still what the gateway last said, not zero. */
      const setError = message => {
        publish({
          status: state.status,
          quota: state.quota,
          error: message,
          updatedAt: state.updatedAt,
        })
      }
      /** Serialised so a poll and a button press cannot interleave. */
      const guard = task => {
        if (inflight !== null) return inflight
        inflight = Promise.resolve()
          .then(task)
          .catch(error => {
            setError(errText(error))
            return undefined
          })
          .then(result => {
            inflight = null
            return result
          })
        return inflight
      }
      const loadStatus = () =>
        guard(async () => {
          const value = await call('status')
          setStatus(value)
          return value
        })
      const loadQuota = () =>
        guard(async () => {
          const value = await call('quota')
          setQuota(value)
          return value
        })
      /** Status when it has never been read, quota otherwise. */
      const tick = () => (state.status === null ? loadStatus() : loadQuota())
      /**       * Start the clock and the visibility gate, returning one disposer.       *       * A hidden tab polls nothing: the caption is not on screen, and the       * gateway should not be asked on behalf of a page nobody is looking at.       * When the tab comes back, a stale snapshot is refreshed at once so the       * caption is never a two-minute-old number.       *       * The first read is fired here rather than awaited, so mounting never       * blocks on the host half; the pages render an empty state until it lands.       */
      const start = intervalMs => {
        tick()
        const timer = setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          tick()
        }, intervalMs)
        const onVisible = () => {
          if (typeof document === 'undefined' || document.visibilityState === 'hidden') return
          if (Date.now() - state.updatedAt < intervalMs) return
          tick()
        }
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
        return () => {
          clearInterval(timer)
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
        }
      }
      return {
        subscribe(listener) {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
        getSnapshot() {
          return state
        },
        setStatus: setStatus,
        setQuota: setQuota,
        setError: setError,
        loadStatus: loadStatus,
        loadQuota: loadQuota,
        tick: tick,
        start: start,
      }
    })()
    const subscribeStore = listener => store.subscribe(listener)
    const readStore = () => store.getSnapshot()
    /**     * Subscribe a component to the shared store.     *     * `useSyncExternalStore` is chosen once, at module scope, so the two hooks     * are never swapped between renders — a conditional hook would violate the     * rules of hooks outright.     */
    const useStore = typeof react.useSyncExternalStore === 'function'
      ? function useStore() {
        return react.useSyncExternalStore(subscribeStore, readStore, readStore)
      }
      : function useStoreFallback() {
        const [snapshot, setSnapshot] = react.useState(readStore)
        react.useEffect(() => store.subscribe(() => setSnapshot(readStore())), [])
        return snapshot
      }
    //#endregion
    //#region DSH language
    /**
     * Map DSH's active locale to the locale tables the vendored console ships.
     * The vendored kernel i18n keeps only the complete zh table; the usage page
     * adds zh-TW / ja / de, and English is the key language. Every zh variant
     * therefore uses zh (the only complete Chinese table), ja and de use their
     * usage-page tables, and all other DSH locales (en, es, fr, ru, pt, ...) use "en".
     */
    function consoleLocaleOf(active) {
      const tag = typeof active === 'string' ? active.trim().toLowerCase().replace(/_/g, '-') : ''
      if (tag === '') return ''
      if (tag === 'zh' || tag.startsWith('zh-')) return 'zh'
      if (tag === 'ja' || tag.startsWith('ja-')) return 'ja'
      if (tag === 'de' || tag.startsWith('de-')) return 'de'
      return 'en'
    }
    let dshLanguage = 'zh'
    let dshLocaleService = null
    const dshLanguageListeners = new Set()
    const readDshLanguage = () => dshLanguage
    const subscribeDshLanguage = listener => {
      dshLanguageListeners.add(listener)
      return () => { dshLanguageListeners.delete(listener) }
    }
    const publishDshLanguage = next => {
      if (next === '' || next === dshLanguage) return
      dshLanguage = next
      for (const listener of [...dshLanguageListeners]) {
        try { listener() } catch { /* one listener must not break the others */ }
      }
    }
    const syncDshLanguage = () => {
      if (dshLocaleService === null) return
      let active = ''
      try {
        const snapshot = typeof dshLocaleService.getSnapshot === 'function' ? dshLocaleService.getSnapshot() : null
        if (snapshot && typeof snapshot.active === 'string') active = snapshot.active
        else if (snapshot && typeof snapshot.id === 'string') active = snapshot.id
      } catch { active = '' }
      publishDshLanguage(consoleLocaleOf(active))
    }
    /** Watch ctx.locale: sync immediately and follow later language switches. */
    const watchDshLocale = service => {
      dshLocaleService = service
      syncDshLanguage()
      let unsubscribe = null
      if (service && typeof service.subscribe === 'function') {
        try { unsubscribe = service.subscribe(syncDshLanguage) } catch { unsubscribe = null }
      }
      return () => {
        if (typeof unsubscribe === 'function') { try { unsubscribe() } catch { /* already gone */ } }
        if (dshLocaleService === service) dshLocaleService = null
      }
    }
    const useDshLanguage = typeof react.useSyncExternalStore === 'function'
      ? function useDshLanguageSync() {
        return react.useSyncExternalStore(subscribeDshLanguage, readDshLanguage, readDshLanguage)
      }
      : function useDshLanguageFallback() {
        const [, bump] = react.useState(0)
        react.useEffect(() => subscribeDshLanguage(() => bump(n => n + 1)), [])
        return dshLanguage
      }
    /**
     * Pick the plugin's own wording for the active DSH locale.
     *
     * Chinese DSH locales (zh / zh-TW / ...) keep the Chinese text; every other
     * locale falls back to English. Reads the same module-scoped state the
     * console language uses; every top-level surface subscribes with
     * useDshLanguage() so a language switch re-renders it.
     */
    function pickText(zh, en) {
      return dshLanguage === 'zh' ? zh : en
    }
    function uiIsZh() {
      return dshLanguage === 'zh'
    }
    //#endregion
    //#region styles
    /*     * Built only from the harness's own `--dsw-alias-*` tokens, so the section     * follows the active theme instead of guessing at greys. Card, switch and     * pill shapes mirror the sibling model-management plugin so the two pages     * read as parts of the same settings screen.     */
    const STYLES = [
      '/* dsh-magpie: settings page, composer caption, sidebar action. */',
      '.dsh-magpie { display: flex; flex-direction: column; gap: 16px; }',
      '.dsh-magpie-head { display: flex; flex-direction: column; gap: 6px; }',
      '.dsh-magpie-title { margin: 0; font-size: 15px; font-weight: 650; color: var(--dsw-alias-label-primary); }',
      '.dsh-magpie-sub { margin: 0; font-size: 12.5px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-card {',
      '  display: flex; flex-direction: column; gap: 12px; padding: 14px;',
      '  border: 1px solid var(--dsw-alias-border-l1);',
      '  background: var(--dsw-alias-bg-layer-1);',
      '  border-radius: 10px;',
      '}',
      '.dsh-magpie-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }',
      '.dsh-magpie-card-title { font-size: 13.5px; font-weight: 600; color: var(--dsw-alias-label-primary); }',
      '.dsh-magpie-card-hint { font-size: 11.5px; color: var(--dsw-alias-label-secondary); }',
      // Models-page card. It sits inside the host's own provider card, so it
      // carries no border of its own and only adds the state line the host's
      // card does not have.
      '.dsh-magpie-card-state { font-size: 11.5px; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-card-ok .dsh-magpie-card-state { color: var(--dsw-alias-state-success-primary); border-color: var(--dsw-alias-state-success-primary); }',
      '.dsh-magpie-card-warn .dsh-magpie-card-state { color: var(--dsw-alias-state-warn-primary); border-color: var(--dsw-alias-state-warn-primary); }',
      '.dsh-magpie-card-body { font-size: 12.5px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-card-meta { display: flex; flex-direction: column; gap: 5px; }',
      '.dsh-magpie-card-meta-row { display: flex; gap: 10px; font-size: 11.5px; min-width: 0; }',
      '.dsh-magpie-card-meta-label { flex: 0 0 auto; min-width: 44px; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-card-meta-value { color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }',
      // One base shape for every control on these surfaces: same height, same
      // padding, same radius. Mixing pills and rectangles at different heights
      // is what made the card rows look uneven.
      '.dsh-magpie-button {',
      '  align-self: flex-start; height: 28px; padding: 0 12px; font-size: 12.5px; line-height: 26px;',
      '  font-family: inherit; cursor: pointer; border-radius: 8px;',
      '  border: 1px solid var(--dsw-alias-border-l1);',
      '  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary);',
      '}',
      '.dsh-magpie-button:hover { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }',
      // A folded card hides its form, not its summary rows. !important because
      // .dsh-magpie-grid sets display:grid further down this same sheet: equal
      // specificity, and the later rule would win.
      '.dsh-magpie-folded { display: none !important; }',
      // Master-detail: a rail of gateways beside one gateway's detail. The rail
      // is fixed width and the detail takes the rest, so nothing scrolls sideways.
      '.dsh-magpie-split {',
      '  display: grid; grid-template-columns: 152px minmax(0, 1fr); gap: 12px;',
      '  align-items: start; min-height: 0;',
      '}',
      // One gateway is not a list: the rail would only repeat the page's own header, so the
      // page gets the full width.
      '.dsh-magpie-split:has(.dsh-magpie-rail-item:only-child) { grid-template-columns: minmax(0, 1fr); }',
      '.dsh-magpie-split:has(.dsh-magpie-rail-item:only-child) .dsh-magpie-rail { display: none; }',
            // The panel is a drawer: the window stays wide while the panel does not, so
      // these rules have to measure the panel. Container queries do; media queries
      // would keep a two-column layout in a 330px drawer.
      '@container magpie-panel (max-width: 760px) { .dsh-magpie-split { grid-template-columns: minmax(0, 1fr); } .dsh-magpie-rail { flex-direction: row; overflow-x: auto; padding-bottom: 4px; } .dsh-magpie-rail-item { width: auto; } }',
      '@supports not (container-type: inline-size) { @media (max-width: 760px) { .dsh-magpie-split { grid-template-columns: minmax(0, 1fr); } .dsh-magpie-rail { flex-direction: row; overflow-x: auto; } } }',
      '.dsh-magpie-rail { display: flex; flex-direction: column; gap: 4px; position: sticky; top: 0; }',
      '.dsh-magpie-rail-item {',
      '  display: flex; align-items: center; gap: 8px; width: 100%; text-align: left;',
      '  height: 30px; padding: 0 10px; font-size: 12.5px; font-family: inherit; cursor: pointer;',
      '  border-radius: 8px; border: 1px solid transparent; background: transparent;',
      '  color: var(--dsw-alias-label-secondary);',
      '}',
      '.dsh-magpie-rail-item:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }',
      '.dsh-magpie-rail-item.is-on { background: var(--dsw-alias-bg-layer-2); border-color: var(--dsw-alias-border-l1); color: var(--dsw-alias-label-primary); font-weight: 600; }',
      '.dsh-magpie-rail-dot { width: 6px; height: 6px; border-radius: 50%; flex: 0 0 auto; background: var(--dsw-alias-state-idle-primary); }',
      '.dsh-magpie-rail-dot.is-ok { background: var(--dsw-alias-state-success-primary); }',
      '.dsh-magpie-rail-text { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.dsh-magpie-rail-meta { flex: 0 0 auto; font-size: 11.5px; color: var(--dsw-alias-label-secondary); }',
      // A drawer's slot has a fixed height, so `height: 100%` on the panel resolves
      // against an auto parent and the rest is clipped with no scrollbar. The cap is
      // in viewport units, which the drawer cannot defeat.
      '.dsh-magpie-detail { min-width: 0; display: flex; flex-direction: column; gap: 12px; overflow: visible;',
  // The console's .view is laid out by the console's own page shell; here it must size by
  // content, or the last row of cards is cut off at the bottom.
  '.dsh-magpie-usage-host .view { height: auto; max-height: none; min-height: 0; overflow: visible; }',
  '.dsh-magpie-usage-host { min-width: 0; }',
      '  max-height: none; padding-right: 4px; }',
      '.dsh-magpie-split { height: 100%; min-height: 0; }',
      // The period switch reads like the console's pills, and reuses the button
      // metrics so the row stays level with the actions beside it.
      '.dsh-magpie-periods { display: inline-flex; gap: 4px; padding: 2px; border-radius: 9px; background: var(--dsw-alias-bg-layer-2); }',
      '.dsh-magpie-period { height: 24px; padding: 0 10px; font-size: 12px; font-family: inherit; cursor: pointer; border-radius: 7px; border: 1px solid transparent; background: transparent; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-period:hover { color: var(--dsw-alias-label-primary); }',
      '.dsh-magpie-period.is-on { background: var(--dsw-alias-bg-base); border-color: var(--dsw-alias-border-l1); color: var(--dsw-alias-label-primary); }',
      '.dsh-magpie-table { width: 100%; border-collapse: collapse; font-size: 12px; }',
      '.dsh-magpie-table th { text-align: right; font-weight: 500; color: var(--dsw-alias-label-secondary); padding: 4px 8px; border-bottom: 1px solid var(--dsw-alias-border-l1); }',
      '.dsh-magpie-table th:first-child, .dsh-magpie-table td:first-child { text-align: left; }',
      '.dsh-magpie-table td { text-align: right; padding: 5px 8px; color: var(--dsw-alias-label-primary); border-bottom: 1px solid var(--dsw-alias-border-l1); }',
      '.dsh-magpie-table tr:last-child td { border-bottom: none; }',
      '.dsh-magpie-table-name { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      // The console switches its sections with a tab strip; the same affordance
      // keeps 概览 / 请求 / Agent from competing for one scroll.
      '.dsh-magpie-tabs { display: flex; gap: 2px; border-bottom: 1px solid var(--dsw-alias-border-l1); }',
      '.dsh-magpie-tab {',
      '  height: 30px; padding: 0 12px; font-size: 12.5px; font-family: inherit; cursor: pointer;',
      '  background: transparent; border: none; border-bottom: 2px solid transparent;',
      '  color: var(--dsw-alias-label-secondary);',
      '}',
      '.dsh-magpie-tab:hover { color: var(--dsw-alias-label-primary); }',
      '.dsh-magpie-tab.is-on { color: var(--dsw-alias-brand-primary); border-bottom-color: var(--dsw-alias-brand-primary); }',
      '.dsh-magpie-detail-body { display: flex; flex-direction: column; gap: 12px; }',
      // A request log has twelve columns; it scrolls inside its own box rather
      // than widening the page.
      '.dsh-magpie-table.is-wide { font-size: 11.5px; }',
      '.dsh-magpie-table.is-wide th, .dsh-magpie-table.is-wide td { padding: 4px 6px; white-space: nowrap; }',
      '.dsh-magpie-subsection:has(.dsh-magpie-table.is-wide) { overflow-x: auto; }',
      // The console's own charts are drawn from divs, not a chart library: a
      // daily bar row and a 53-week intensity grid are a handful of boxes each.
      '.dsh-magpie-chart { display: flex; align-items: flex-end; gap: 4px; height: 96px; padding: 6px 2px 0; }',
      '.dsh-magpie-chart-col { flex: 1 1 0; min-width: 6px; height: 100%; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; gap: 4px; }',
      '.dsh-magpie-chart-bar { width: 100%; border-radius: 3px 3px 0 0; background: var(--dsw-alias-brand-primary); opacity: 0.65; }',
      '.dsh-magpie-chart-col:hover .dsh-magpie-chart-bar { opacity: 1; }',
      '.dsh-magpie-chart-label { font-size: 10px; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-heat { display: grid; grid-auto-flow: column; grid-template-rows: repeat(7, 1fr); gap: 3px; }',
      '.dsh-magpie-heat-cell { width: 10px; height: 10px; border-radius: 2px; background: var(--dsw-alias-bg-layer-2); }',
      '.dsh-magpie-heat-cell.is-1 { background: var(--dsw-alias-brand-primary); opacity: 0.25; }',
      '.dsh-magpie-heat-cell.is-2 { background: var(--dsw-alias-brand-primary); opacity: 0.45; }',
      '.dsh-magpie-heat-cell.is-3 { background: var(--dsw-alias-brand-primary); opacity: 0.7; }',
      '.dsh-magpie-heat-cell.is-4 { background: var(--dsw-alias-brand-primary); opacity: 1; }',
      // ---- console-aligned values, copied from its app.css ----
      '.dsh-magpie-panel, .dsh-magpie-gw-panel {',
      '  --mp-bg: #1a1a1e; --mp-card: #232327; --mp-card-2: #1f1f23; --mp-pill: #2d2d33;',
      '  --mp-line: #333339; --mp-line-2: #2c2c32; --mp-fg: #ededf1; --mp-fg-2: #b9b9c1;',
      '  --mp-muted: #8b8b94; --mp-accent: #a5b4fc; --mp-green: #6fd99b; --mp-amber: #f2b544;',
      '  color: var(--mp-fg);',
      '}',
      '.dsh-magpie-gw-panel {',
      '  background: var(--mp-card); border: 1px solid var(--mp-line); border-radius: 8px;',
      '  padding: 12px 14px;',
      '}',
      '.dsh-magpie-subsection { background: var(--mp-card-2); border-radius: 8px; padding: 10px 12px; }',
      '.dsh-magpie-subsection-title { font-size: 12.5px; font-weight: 600; color: var(--mp-fg); margin: 0 0 8px; }',
      '.dsh-magpie-stat { background: var(--mp-card-2); border-radius: 8px; padding: 10px 12px; }',
      '.dsh-magpie-stat-label { font-size: 11px; color: var(--mp-muted); letter-spacing: .02em; }',
      '.dsh-magpie-stat-value { font-size: 20px; font-weight: 600; color: var(--mp-fg); line-height: 1.25; }',
      '.dsh-magpie-stat-sub { font-size: 11px; color: var(--mp-muted); }',
      '.dsh-magpie-table th { font-size: 11.5px; color: var(--mp-muted); padding: 5px 8px; border-bottom: 1px solid var(--mp-line); }',
      '.dsh-magpie-table td { font-size: 12px; color: var(--mp-fg-2); padding: 5px 8px; border-bottom: 1px solid var(--mp-line-2); }',
      '.dsh-magpie-tab { color: var(--mp-muted); }',
      '.dsh-magpie-tab.is-on { color: var(--mp-accent); border-bottom-color: var(--mp-accent); }',
      '.dsh-magpie-tabs { border-bottom-color: var(--mp-line); }',
      '.dsh-magpie-periods { background: var(--mp-card-2); }',
      '.dsh-magpie-period { color: var(--mp-muted); }',
      '.dsh-magpie-period.is-on { background: var(--mp-pill); border-color: var(--mp-line); color: var(--mp-fg); }',
      '.dsh-magpie-button { background: var(--mp-pill); border-color: var(--mp-line); color: var(--mp-fg-2); }',
      '.dsh-magpie-pill { border-radius: 999px; font-size: 11px; }',
      '.dsh-magpie-pill.is-ok { color: var(--mp-green); border-color: var(--mp-green); }',
      '.dsh-magpie-tag { background: var(--mp-pill); color: var(--mp-muted); border-radius: 6px; font-size: 11px; padding: 1px 6px; }',
      '.dsh-magpie-tag.is-hold { color: var(--mp-amber); background: rgba(242, 181, 68, .12); }',
      '.dsh-magpie-note, .dsh-magpie-sub, .dsh-magpie-hint { color: var(--mp-muted); font-size: 11.5px; }',
      '.dsh-magpie-title { font-size: 15px; font-weight: 600; color: var(--mp-fg); }',
      '.dsh-magpie-gw-name { font-size: 13px; font-weight: 600; color: var(--mp-fg); }',
      '.dsh-magpie-card-meta-label { color: var(--mp-muted); font-size: 11.5px; }',
      '.dsh-magpie-card-meta-value { color: var(--mp-fg-2); font-size: 12px; }',
      '.dsh-magpie-rail-item { color: var(--mp-muted); }',
      '.dsh-magpie-rail-item.is-on { background: var(--mp-card); border-color: var(--mp-line); color: var(--mp-fg); }',
      // Geometry copied from the console's own quota rules (app.css), so a card
      // lines up with the page it summarises.
      '.dsh-magpie-accounts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px 14px; }',
      '.dsh-magpie-bar { height: 4px; border-radius: 2px; background: var(--mp-pill); overflow: hidden; }',
      '.dsh-magpie-window-foot { display: flex; flex-wrap: wrap; column-gap: 4px; margin-top: 4px; font-size: 10px; color: var(--mp-muted); font-variant-numeric: tabular-nums; }',
      '.dsh-magpie-bar { background: var(--mp-line); border-radius: 3px; height: 4px; }',
      '.dsh-magpie-bar-fill { background: var(--mp-accent); border-radius: 3px; }',
      '.dsh-magpie-fields { display: flex; flex-direction: column; gap: 10px; }',
      '.dsh-magpie-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }',
      '.dsh-magpie-field-label { font-size: 12.5px; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-input {',
      '  box-sizing: border-box; width: 100%; height: 34px; padding: 0 10px;',
      '  font-size: 13px; font-family: inherit; outline: none;',
      '  border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2);',
      '  background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);',
      '}',
      '.dsh-magpie-input:focus { border-color: var(--dsw-alias-brand-primary); }',
      '.dsh-magpie-input::placeholder { color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-hint { font-size: 11.5px; line-height: 1.55; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }',
      '.dsh-magpie-btn {',
      '  height: 30px; padding: 0 13px; font-size: 12.5px; font-family: inherit; cursor: pointer;',
      '  border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1);',
      '  background: transparent; color: var(--dsw-alias-label-primary);',
      '}',
      '.dsh-magpie-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); }',
      '.dsh-magpie-btn:disabled { opacity: .4; cursor: not-allowed; }',
      '.dsh-magpie-btn.is-primary {',
      '  border-color: var(--dsw-alias-brand-primary);',
      '  background: var(--dsw-alias-brand-primary);',
      '  color: var(--dsw-alias-bg-base);',
      '}',
      '.dsh-magpie-btn.is-primary:hover:not(:disabled) { opacity: .88; background: var(--dsw-alias-brand-primary); }',
      '.dsh-magpie-count { margin-left: auto; font-size: 12px; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-search { flex: 1 1 220px; min-width: 150px; }',
      '.dsh-magpie-list { display: flex; flex-direction: column; }',
      '.dsh-magpie-row {',
      '  display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 4px 6px;',
      '  border-top: 1px solid var(--dsw-alias-border-l1); border-radius: 8px;',
      '}',
      '.dsh-magpie-row:first-child { border-top: none; }',
      '.dsh-magpie-row:hover { background: var(--dsw-alias-bg-layer-2); }',
      '.dsh-magpie-row.is-off .dsh-magpie-row-name { color: var(--dsw-alias-label-secondary); text-decoration: line-through; }',
      '.dsh-magpie-arrows { display: inline-flex; gap: 3px; flex-shrink: 0; }',
      '.dsh-magpie-arrow {',
      '  display: inline-flex; align-items: center; justify-content: center;',
      '  width: 22px; height: 22px; padding: 0; cursor: pointer; line-height: 1;',
      '  font-size: 10px; border-radius: 6px;',
      '  border: 1px solid var(--dsw-alias-border-l1);',
      '  background: transparent; color: var(--dsw-alias-label-secondary);',
      '}',
      '.dsh-magpie-arrow:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }',
      '.dsh-magpie-arrow:disabled { opacity: .25; cursor: not-allowed; }',
      '.dsh-magpie-row-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1 1 auto; }',
      '.dsh-magpie-row-name {',
      '  font-size: 13px; color: var(--dsw-alias-label-primary);',
      '  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;',
      '}',
      '.dsh-magpie-row-sub { font-size: 11px; line-height: 1.5; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-row-sub code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; }',
      '.dsh-magpie-tag {',
      '  margin-left: 6px; padding: 0 6px; font-size: 10.5px; line-height: 15px;',
      '  border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1);',
      '  color: var(--dsw-alias-label-secondary);',
      '}',
      '.dsh-magpie-switch {',
      '  position: relative; flex-shrink: 0; width: 38px; height: 21px; padding: 0; cursor: pointer;',
      '  border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1);',
      '  background: var(--dsw-alias-bg-layer-2);',
      '  transition: background .15s ease, border-color .15s ease;',
      '}',
      '.dsh-magpie-switch:disabled { opacity: .4; cursor: not-allowed; }',
      '.dsh-magpie-switch.is-on {',
      '  border-color: var(--dsw-alias-brand-primary);',
      '  background: var(--dsw-alias-brand-primary);',
      '}',
      '.dsh-magpie-switch-thumb {',
      '  position: absolute; top: 50%; left: 2px; transform: translateY(-50%);',
      '  width: 15px; height: 15px; border-radius: 50%;',
      '  background: var(--dsw-alias-bg-base); transition: left .15s ease;',
      '}',
      '.dsh-magpie-switch.is-on .dsh-magpie-switch-thumb { left: 20px; }',
      '.dsh-magpie-table { width: 100%; border-collapse: collapse; font-size: 12px; }',
      '.dsh-magpie-table th, .dsh-magpie-table td {',
      '  padding: 4px 8px; text-align: right; border-bottom: 1px solid var(--dsw-alias-border-l1);',
      '}',
      '.dsh-magpie-table th:first-child, .dsh-magpie-table td:first-child { text-align: left; }',
      '.dsh-magpie-table th { font-weight: 500; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-table td { color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; }',
      '.dsh-magpie-table tr:last-child td { border-bottom: none; }',
      '.dsh-magpie-bar { height: 6px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); overflow: hidden; }',
      '.dsh-magpie-bar-fill { height: 100%; border-radius: 999px; background: var(--dsw-alias-brand-primary); }',
      '.dsh-magpie-bar-fill.is-warn { background: var(--dsw-alias-state-warn-primary); }',
      '.dsh-magpie-bar-fill.is-error { background: var(--dsw-alias-state-error-primary); }',
      '.dsh-magpie-meter { display: flex; flex-direction: column; gap: 4px; padding: 4px 0; }',
      '.dsh-magpie-meter-head { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; }',
      '.dsh-magpie-meter-label { color: var(--dsw-alias-label-primary); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.dsh-magpie-meter-value { color: var(--dsw-alias-label-secondary); flex-shrink: 0; font-variant-numeric: tabular-nums; }',
      '.dsh-magpie-alert { font-size: 12px; line-height: 1.55; }',
      '.dsh-magpie-alert.is-error { color: var(--dsw-alias-state-error-primary); }',
      '.dsh-magpie-alert.is-warn { color: var(--dsw-alias-state-warn-primary); }',
      '.dsh-magpie-alert.is-ok { color: var(--dsw-alias-state-success-primary); }',
      '.dsh-magpie-alert.is-idle { color: var(--dsw-alias-state-idle-primary); }',
      '.dsh-magpie-note { font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-kv { display: flex; flex-direction: column; gap: 6px; }',
      '.dsh-magpie-kv-row { display: flex; gap: 10px; font-size: 12.5px; }',
      '.dsh-magpie-kv-key { flex-shrink: 0; width: 96px; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-kv-value { min-width: 0; color: var(--dsw-alias-label-primary); word-break: break-all; }',
      // ---- settings: one editable block per gateway ----
      '.dsh-magpie-gw { display: flex; flex-direction: column; gap: 10px; padding: 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-base); }',
      '.dsh-magpie-gw.is-off { border-style: dashed; }',
      '.dsh-magpie-gw-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; flex-wrap: wrap; }',
      '.dsh-magpie-gw-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }',
      '.dsh-magpie-gw-name { font-size: 13.5px; font-weight: 600; color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }',
      '.dsh-magpie-gw-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }',
      '.dsh-magpie-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 10px; }',
      '.dsh-magpie-pill { display: inline-flex; align-items: center; gap: 4px; padding: 0 8px; font-size: 11px; line-height: 18px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); white-space: nowrap; }',
      '.dsh-magpie-pill.is-ok { color: var(--dsw-alias-state-success-primary); border-color: var(--dsw-alias-state-success-primary); }',
      '.dsh-magpie-pill.is-idle { color: var(--dsw-alias-state-idle-primary); border-color: var(--dsw-alias-state-idle-primary); }',
      '.dsh-magpie-select { box-sizing: border-box; height: 30px; padding: 0 8px; font-size: 12.5px; font-family: inherit; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); }',
      '.dsh-magpie-select:focus { outline: none; border-color: var(--dsw-alias-brand-primary); }',
      '.dsh-magpie-btn.is-danger { color: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-primary); }',
      // ---- model tabs: routing group first, then one tab per direct supplier ----
      '.dsh-magpie-tabs { display: flex; flex-wrap: wrap; gap: 6px; }',
      '.dsh-magpie-tab { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 10px; font-size: 12px; font-family: inherit; cursor: pointer; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); background: transparent; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-tab:hover { color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-brand-primary); }',
      '.dsh-magpie-tab.is-active { color: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-bg-layer-2); }',
      '.dsh-magpie-tab-count { font-size: 11px; opacity: .75; font-variant-numeric: tabular-nums; }',
      // ---- provider quota cards: provider → accounts → windows ----
      '.dsh-magpie-provider-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 10px; }',
      '.dsh-magpie-provider-card { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-2); }',
      '.dsh-magpie-provider-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }',
      '.dsh-magpie-provider-title { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }',
      '.dsh-magpie-provider-name { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }',
      '.dsh-magpie-accounts { display: flex; flex-direction: column; gap: 8px; }',
      '.dsh-magpie-account { display: flex; flex-direction: column; gap: 7px; padding-top: 8px; border-top: 1px solid var(--dsw-alias-border-l1); }',
      '.dsh-magpie-account:first-child { padding-top: 0; border-top: none; }',
      '.dsh-magpie-account-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }',
      '.dsh-magpie-account-title { font-size: 11.5px; font-weight: 600; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-account-user { font-size: 11px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; min-width: 0; }',
      '.dsh-magpie-window { display: flex; flex-direction: column; gap: 3px; }',
      '.dsh-magpie-window-head { display: flex; align-items: baseline; gap: 6px; min-width: 0; }',
      '.dsh-magpie-window-name { font-size: 12px; color: var(--dsw-alias-label-primary); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.dsh-magpie-window-value { margin-left: auto; flex-shrink: 0; font-size: 11.5px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }',
      '.dsh-magpie-window-foot { font-size: 10.5px; line-height: 1.5; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-tag.is-hold { color: var(--dsw-alias-state-warn-primary); border-color: var(--dsw-alias-state-warn-primary); }',
      '.dsh-magpie-fold { align-self: flex-start; height: 24px; padding: 0 10px; font-size: 11.5px; font-family: inherit; cursor: pointer; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); background: transparent; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-fold:hover { color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-brand-primary); }',
      // ---- collapsible blocks (MCP lists live behind these) ----
      '.dsh-magpie-fold-block { display: flex; flex-direction: column; gap: 6px; }',
      '.dsh-magpie-fold-head { display: flex; align-items: center; gap: 8px; width: 100%; padding: 0; font-size: 12px; font-family: inherit; text-align: left; cursor: pointer; border: none; background: transparent; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-fold-head:hover { color: var(--dsw-alias-label-primary); }',
      '.dsh-magpie-fold-arrow { flex-shrink: 0; width: 12px; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-fold-title { font-weight: 600; color: var(--dsw-alias-label-primary); }',
      '.dsh-magpie-fold-summary { margin-left: auto; font-size: 11.5px; color: var(--dsw-alias-label-secondary); white-space: nowrap; }',
      '.dsh-magpie-fold-body { display: flex; flex-direction: column; gap: 8px; padding-left: 20px; }',
      // ---- management panel: one block per gateway ----
      // The panel is the whole main column, so it owns its own scrolling: a
      // gateway with many providers is taller than any window.
      '.dsh-magpie-panel {',
      '  container-type: inline-size; container-name: magpie-panel;',
      '  display: flex; flex-direction: column; gap: 16px; padding: 18px 18px 40px;',
      '  box-sizing: border-box; height: 100%; min-height: 0; overflow: visible;',
      '}',
      // The console's sheet is scoped to this same element and its page rule sets
      // overflow: hidden, which is what cut the page at the bottom edge. Doubling the class
      // and !important is what it takes to outrank a scoped page rule.
      '.dsh-magpie-panel.dsh-magpie-console { overflow-y: auto !important; overflow-x: hidden !important; }',
      // The Sessions page is not carried: hidden from the start, so it cannot flash while the
      // page redraws its tabs (dropping the button after the redraw is a visible flicker).
      '.dsh-magpie-console #usageTab .opt[data-seg="sessions"], .dsh-magpie-console .segs .opt[data-seg="sessions"] { display: none !important; }',
      '.dsh-magpie-panel-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }',
      '.dsh-magpie-gw-panel { display: flex; flex-direction: column; gap: 12px; padding: 14px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); }',
      '.dsh-magpie-gw-panel.is-off { border-style: dashed; }',
      '.dsh-magpie-subsection { display: flex; flex-direction: column; gap: 8px; }',
      '.dsh-magpie-subsection-title { margin: 0; font-size: 12.5px; font-weight: 600; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-stats { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 10px; }',
      '.dsh-magpie-stat { display: flex; flex-direction: column; gap: 2px; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-base); }',
      '.dsh-magpie-stat-label { font-size: 11px; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-stat-value { font-size: 14px; font-weight: 600; color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; }',
      '.dsh-magpie-stat-sub { font-size: 10.5px; line-height: 1.45; color: var(--dsw-alias-label-secondary); }',
      '.dsh-magpie-broken {',
      '  padding: 10px 12px; font-size: 12px; border-radius: 8px;',
      '  border: 1px solid var(--dsw-alias-state-error-primary);',
      '  color: var(--dsw-alias-state-error-primary);',
      '}',
      '.dsh-magpie-loading { padding: 16px 2px; font-size: 13px; color: var(--dsw-alias-label-secondary); }',
      '/* Composer model caption: a dot plus the catalog name, inline. */',
      '.dsh-magpie-label { display: inline-flex; align-items: center; gap: 5px; min-width: 0; }',
      '.dsh-magpie-label-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      // The hover card: a real element so it can be laid out, wrapped and
      // themed, unlike the browser's native title bubble.
      '.dsh-magpie-label { position: relative; }',
      '.dsh-magpie-tip {',
      '  display: none; position: absolute; left: 0; bottom: calc(100% + 8px); z-index: 60;',
      '  min-width: 200px; max-width: 300px; padding: 9px 11px; text-align: left;',
      '  font-size: 11.5px; line-height: 1.55; font-weight: 400; white-space: pre-wrap;',
      '  color: var(--dsw-alias-label-primary);',
      // one layer up: at layer 1 the card is the same tone as the page behind it, which is
      // why it looked as though no card appeared at all
      '  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1));',
      '  border: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1)); border-radius: 8px;',
      '  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32); pointer-events: none;',
      '}',
      '.dsh-magpie-label:hover .dsh-magpie-tip, .dsh-magpie-label:focus-within .dsh-magpie-tip { display: block; }',
      '.dsh-magpie-tip.is-below { top: calc(100% + 8px); bottom: auto; }',
      // The card on `document.body`: fixed, so no ancestor's overflow can clip it
      '.dsh-magpie-tip.is-portal {',
      '  display: block; position: fixed; left: 0; top: 0; bottom: auto; z-index: 2147483000;',
      '}',
      // Its insides: a name line, then a window's name and state over a full-width bar
      '.dsh-magpie-tip-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 2px; }',
      '.dsh-magpie-tip-head b { font-size: 12px; font-weight: 600; }',
      '.dsh-magpie-tip-row { margin-top: 8px; }',
      '.dsh-magpie-tip-line { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 11px; }',
      '.dsh-magpie-tip-state { color: var(--dsw-alias-label-secondary, rgba(255, 255, 255, 0.62)); }',
      // The routing group's own state: how many of its upstreams can still
      // answer for this model. It sits above the rows because it is the answer
      // to "can I use this model at all", which the percentages below do not say.
      '.dsh-magpie-tip-status { margin-top: 6px; font-size: 11px; color: var(--dsw-alias-label-secondary, rgba(255, 255, 255, 0.62)); }',
      '.dsh-magpie-tip-status.is-low { color: var(--dsw-alias-state-error-primary, #f85149); }',
      '.dsh-magpie-tip-status.is-ok { color: var(--dsw-alias-state-success-primary, #3fb950); }',
      '.dsh-magpie-tip-track { display: block; width: 100%; height: 4px; margin-top: 4px; border-radius: 999px; background: var(--dsw-alias-bg-layer-3, rgba(255, 255, 255, 0.10)); overflow: hidden; }',
      '.dsh-magpie-tip-track i { display: block; height: 100%; border-radius: 999px; background: var(--dsw-alias-state-success-primary, #3fb950); }',
      '.dsh-magpie-tip-track i.is-warn { background: var(--dsw-alias-state-warning-primary, #d29922); }',
      '.dsh-magpie-tip-track i.is-low { background: var(--dsw-alias-state-error-primary, #f85149); }',
      // The day's usage under the allowance rows: a quieter block, one figure
      // emphasized (the token total) and the cost in the brand colour, so it
      // reads as a footnote to the rows above rather than a second card.
      '.dsh-magpie-tip-usage { margin-top: 9px; padding-top: 8px; border-top: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,.10)); }',
      '.dsh-magpie-tip-usage-title { font-size: 11px; font-weight: 600; color: var(--dsw-alias-label-secondary, rgba(255,255,255,.62)); margin-bottom: 2px; }',
      '.dsh-magpie-tip-usage-line { font-size: 11px; color: var(--dsw-alias-label-secondary, rgba(255,255,255,.62)); line-height: 1.6; }',
      '.dsh-magpie-tip-usage-line b { color: var(--dsw-alias-label-primary, #fff); font-weight: 600; }',
      '.dsh-magpie-tip-usage-cost { color: var(--dsw-alias-state-success-primary, #3fb950); font-weight: 600; }',
      '.dsh-magpie-tip-usage-dim { color: var(--dsw-alias-label-tertiary, rgba(255,255,255,.45)); }',
      '.dsh-magpie-panel-icon { display: inline-flex; align-items: center; justify-content: center; color: inherit; }',
      '.dsh-magpie-label-dot {',
      '  width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0;',
      '  background: var(--dsw-alias-state-success-primary);',
      '}',
      '.dsh-magpie-label-dot.is-warn { background: var(--dsw-alias-state-warn-primary); }',
      '.dsh-magpie-label-dot.is-error { background: var(--dsw-alias-state-error-primary); }',
      '.dsh-magpie-label-dot.is-idle { background: var(--dsw-alias-state-idle-primary); }',
    ].join('\n')
    /** Inject the sheet once; a re-mount or a second instance lands on the id. */
    function ensureStyles() {
      if (typeof document === 'undefined') return
      if (document.getElementById(STYLE_ID) !== null) return
      const tag = document.createElement('style')
      tag.id = STYLE_ID
      tag.textContent = STYLES
      if (document.head) document.head.appendChild(tag)
    }
    //#endregion
    //#region view preferences
    /*
     * Small view preferences (which fold is open) are remembered per browser,
     * not per profile: they describe how this page is being read, not what the
     * gateway holds. Storage can be blocked or full, so every access is guarded
     * and a failure only means the view starts folded again.
     */
    const PREF_MCP_SERVERS = 'dsh-magpie-mcp-open'
    const PREF_MCP_ROWS = 'dsh-magpie-mcp-rows-open'
    const PREF_SKILL_CONFLICTS = 'dsh-magpie-skill-conflicts-open'
    const PREF_SKILL_SKILLS = 'dsh-magpie-skill-skills-open'
    const PREF_SKILL_SKIPPED = 'dsh-magpie-skill-skipped-open'
    function readPref(key, fallback) {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return fallback
        const raw = window.localStorage.getItem(key)
        if (raw === null || raw === '') return fallback
        return raw === '1' || raw === 'true'
      } catch (error) {
        return fallback
      }
    }
    function writePref(key, value) {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return
        window.localStorage.setItem(key, value === true ? '1' : '0')
      } catch (error) {
        /* a blocked or full store is not something the user can act on */
      }
    }
    //#endregion
    //#region primitives
    /**     * Error boundary around every registered component.     *     * A component that throws takes the whole seat down, so the boundary is the     * one guarantee worth repeating: it names the failure in place and leaves     * the rest of the harness intact.     */
    class Boundary extends react.Component {
      constructor(props) {
        super(props)
        this.state = { failed: false, message: '', tick: 0 }
      }
      static getDerivedStateFromError(error) {
        return { failed: true, message: errText(error) }
      }
      componentDidMount() {
        this.unsubscribeLanguage = subscribeDshLanguage(() => {
          this.setState(previous => ({ tick: (previous.tick || 0) + 1 }))
        })
      }
      componentWillUnmount() {
        if (typeof this.unsubscribeLanguage === 'function') this.unsubscribeLanguage()
      }
      componentDidCatch(error, info) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('dsh-magpie: 界面渲染失败', error, info)
        }
      }
      render() {
        if (this.state.failed) {
          return h('div', { className: 'dsh-magpie-broken' }, pickText('Magpie 界面渲染失败：', 'Magpie failed to render: ') + this.state.message)
        }
        return this.props.children === undefined ? null : this.props.children
      }
    }
    /** Wrap a component so a throw stays inside its own seat. */
    function guarded(Component) {
      return function Guarded(props) {
        return h(Boundary, null, h(Component, props))
      }
    }
    function Switch(props) {
      const on = props.on === true
      const label = props.label === undefined ? '' : props.label
      const attrs = {
        type: 'button',
        role: 'switch',
        'aria-checked': on,
        'aria-label': label,
        disabled: props.disabled === true,
        className: on ? 'dsh-magpie-switch is-on' : 'dsh-magpie-switch',
        onClick: () => {
          if (typeof props.onChange === 'function') props.onChange(!on)
        },
      }
      if (label !== '') attrs.title = label
      return h('button', attrs, h('span', { className: 'dsh-magpie-switch-thumb' }))
    }
    function Card(props) {
      const children = []
      children.push(
        h(
          'div',
          { className: 'dsh-magpie-card-head', key: 'head' },
          h('span', { className: 'dsh-magpie-card-title' }, props.title === undefined ? '' : props.title),
          props.extra === undefined || props.extra === null
            ? null
            : h('span', { className: 'dsh-magpie-actions' }, props.extra),
        ),
      )
      if (props.hint !== undefined && props.hint !== '') {
        children.push(h('div', { className: 'dsh-magpie-card-hint', key: 'hint' }, props.hint))
      }
      children.push(h('div', { key: 'body' }, props.children))
      return h('section', { className: 'dsh-magpie-card' }, children)
    }
    function Field(props) {
      return h(
        'label',
        { className: 'dsh-magpie-field' },
        h('span', { className: 'dsh-magpie-field-label' }, props.label === undefined ? '' : props.label),
        props.children,
        props.hint === undefined || props.hint === '' ? null : h('span', { className: 'dsh-magpie-hint' }, props.hint),
      )
    }
    function Button(props) {
      const className = 'dsh-magpie-btn' + (props.primary === true ? ' is-primary' : '') + (props.danger === true ? ' is-danger' : '')
      const attrs = {
        type: 'button',
        className: className,
        disabled: props.disabled === true,
        onClick: () => {
          if (typeof props.onClick === 'function') props.onClick()
        },
      }
      // Only attached when there is something to say: `title=""` would make an
      // empty tooltip appear on hover in some browsers.
      if (props.title !== undefined && props.title !== '') attrs.title = props.title
      return h('button', attrs, props.children)
    }
    function Meter(props) {
      const pct = props.pct === null || props.pct === undefined || !Number.isFinite(props.pct) ? null : props.pct
      const tone = barTone(pct)
      return h(
        'div',
        { className: 'dsh-magpie-meter' },
        h(
          'div',
          { className: 'dsh-magpie-meter-head' },
          h('span', { className: 'dsh-magpie-meter-label', title: props.label === undefined ? '' : props.label }, props.label === undefined ? '' : props.label),
          h('span', { className: 'dsh-magpie-meter-value' }, props.value === undefined ? pctText(pct) : props.value),
        ),
        h(
          'div',
          { className: 'quota-track' },
          h('div', {
            className: 'quota-bar' + tone,
            style: { width: (pct === null ? 0 : Math.round(pct)) + '%' },
          }),
        ),
      )
    }
    function Alert(props) {
      const level = props.level === 'error' ? 'is-error' : props.level === 'warn' ? 'is-warn' : props.level === 'ok' ? 'is-ok' : 'is-idle'
      return h('div', { className: 'dsh-magpie-alert ' + level }, props.text === undefined ? '' : props.text)
    }
    /*
     * A collapsible block: title row with an arrow, a count/overview on the
     * right, and the body only when open.
     *
     * The open state is remembered in localStorage, because a list that is
     * always folded is only useful if it stays folded on the next visit. The
     * header is a real button with `aria-expanded`, so it is reachable and
     * legible to a screen reader; nothing inside the body is focusable while
     * the fold is closed.
     */
    function FoldSection(props) {
      const storageKey = asText(props.storageKey)
      const state = react.useState(() => readPref(storageKey, false))
      const open = state[0]
      const setOpen = state[1]
      react.useEffect(() => {
        if (storageKey !== '') writePref(storageKey, open)
      }, [open, storageKey])
      return h(
        'div',
        { className: 'dsh-magpie-fold-block' },
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-magpie-fold-head',
            'aria-expanded': open ? 'true' : 'false',
            onClick: () => setOpen(!open),
          },
          h('span', { className: 'dsh-magpie-fold-arrow', 'aria-hidden': 'true' }, open ? '▾' : '▸'),
          h('span', { className: 'dsh-magpie-fold-title' }, props.title === undefined ? '' : props.title),
          h('span', { className: 'dsh-magpie-fold-summary' }, props.summary === undefined ? '' : props.summary),
        ),
        open ? h('div', { className: 'dsh-magpie-fold-body' }, props.children) : null,
      )
    }
    //#endregion
    //#region quota view
    /**     * The quota block, shared by the settings page.     *     * Every list is read through `asArray`, every number through `asNum`, and     * the three "nothing here" cases are handled explicitly: an unconstrained     * key, a key whose cards were hidden by the gateway, and a key that has     * simply not been asked yet.     */
    /*
     * The account list of a provider card.
     *
     * v2 groups quota as provider → account → window, mirroring the gateway's
     * own usage console. The older two-level snapshot put the windows straight
     * on the card; it degrades to a single unnamed account here rather than
     * disappearing, so a host half that has not been restarted yet still draws.
     */
    function accountsOf(card) {
      const row = asObject(card)
      const accounts = asArray(row.accounts)
      if (accounts.length > 0) return accounts
      const windows = asArray(row.windows)
      if (windows.length > 0) {
        return [{ user: asText(row.user), plan: asText(row.plan), windows: windows }]
      }
      return []
    }
    /** A short local time for a millisecond stamp, or a dash. */
    function stampText(value) {
      const n = asNum(value)
      if (n === null || n <= 0) return '—'
      try {
        const date = new Date(n)
        if (Number.isNaN(date.getTime())) return '—'
        const pad = text => (text < 10 ? '0' + text : String(text))
        return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
      } catch {
        return '—'
      }
    }
    //#endregion
    //#region settings page
    /** `busy` labels double as the disabled state for every mutating button. */
    function MagpieSettings() {
      react.useEffect(() => {
        ensureStyles()
      }, [])
      const snapshot = useStore()
      useDshLanguage()
      const status = asObject(snapshot.status)
      const [drafts, setDrafts] = react.useState({})
      const [creating, setCreating] = react.useState(null)
      const [query, setQuery] = react.useState('')
      const [tabKey, setTabKey] = react.useState('')
      const [busy, setBusy] = react.useState('')
      const [notice, setNotice] = react.useState(null)
      const [probe, setProbe] = react.useState(null)
      const [mcp, setMcp] = react.useState(null)
      const [syncResult, setSyncResult] = react.useState(null)
      const [mcpBusy, setMcpBusy] = react.useState('')
      const [skillData, setSkillData] = react.useState(null)
      const [skillBusy, setSkillBusy] = react.useState('')
      const [skillNotice, setSkillNotice] = react.useState(null)
      const [confirmId, setConfirmId] = react.useState('')
      const [activeId, setActiveId] = react.useState('')
      // Which gateway forms are folded. Absent means "decide from the row": a
      // gateway that needs setup opens, a healthy one folds.
      const [folded, setFolded] = react.useState({})
      const seeded = react.useRef({})
      // Seed one draft per gateway the first time its row is seen. Later statuses
      // must not overwrite what the user is typing; "还原" re-reads a row on
      // demand, and a save updates the draft the user already typed.
      react.useEffect(() => {
        if (snapshot.status === null) return
        const patch = {}
        let changed = false
        for (const row of gatewayRows(status)) {
          const id = asText(row.id)
          if (seeded.current[id] === true) continue
          seeded.current[id] = true
          patch[id] = { name: asText(row.name), baseUrl: asText(row.baseUrl), adminKey: '', adminBaseUrl: asText(row.adminBaseUrl), hasAdminKey: row.adminKeyConfigured === true, apiKey: '' }
          changed = true
        }
        if (!changed) return
        setDrafts(previous => {
          const next = { ...previous }
          for (const id of Object.keys(patch)) next[id] = patch[id]
          return next
        })
      }, [snapshot.status])
      // First read: the status op brings baseUrl and quota together.
      react.useEffect(() => {
        void store.loadStatus()
      }, [])
      const run = async (label, task) => {
        setBusy(label)
        setNotice(null)
        try {
          await task()
        } catch (error) {
          setNotice({ kind: 'error', text: errText(error) })
        } finally {
          setBusy('')
        }
      }
      /**       * The `status` document out of whatever a write returned.       *       * CONTRACT.md documents `save` as `{ saved: true, status }` while the       * mutating ops return the status itself; both are accepted here so the       * page does not depend on which shape the host half settled on.       */
      const statusFrom = value => {
        const payload = asObject(value)
        if (payload.status !== undefined && payload.status !== null && typeof payload.status === 'object') return payload.status
        if (payload.ok === true && payload.value !== undefined) return statusFrom(payload.value)
        return payload
      }
      const applyStatus = value => {
        const next = statusFrom(value)
        if (Object.keys(next).length > 0) store.setStatus(next)
      }
      // How a routing-group model's allowance is shown on the caption: one summary
      // for the group ('whole', the default) or one line per member upstream
      // ('provider'). Stored in the plugin's own settings document.
      const groupQuotaView = asText(status.groupQuotaView) === 'provider' ? 'provider' : 'whole'
      const saveGroupQuotaView = value => run('groupQuotaView', async () => {
        applyStatus(await call('setGroupQuotaView', { value }))
      })
      // Native web search bridge: replace DSH's providers automatically, or
      // only register the Magpie provider for manual selection.
      const webSearchMode = asText(status.webSearchMode) === 'register' ? 'register' : 'replace'
      const saveWebSearchMode = value => run('webSearchMode', async () => {
        applyStatus(await call('setWebSearchMode', { value }))
      })
      // Pure virtual skill sync: the host caches gateway Library skills in
      // memory and registers only SKILL.md text with ctx.skills. Every
      // same-name conflict has its own local-first / gateway-first choice.
      const loadSkillDetail = async () => {
        setSkillBusy('list')
        setSkillNotice(null)
        try {
          setSkillData(asObject(await call('skillList', {})))
        } catch (error) {
          setSkillNotice({ kind: 'error', text: errText(error) })
        } finally {
          setSkillBusy('')
        }
      }
      const syncSkillsNow = async () => {
        setSkillBusy('sync')
        setSkillNotice(null)
        try {
          const value = asObject(await call('skillSync', { force: false }))
          setSkillData(value)
          const lastError = asText(value.lastError)
          setSkillNotice({
            kind: lastError === '' ? 'ok' : 'warn',
            text: lastError !== ''
              ? lastError
              : value.notModified === true
                ? pickText('网关 Library 未变化（304），沿用缓存。', 'Gateway Library unchanged (304); cache kept.')
                : pickText('同步完成：已缓存 ' + fmtCount(value.skillCount) + ' 个虚拟 Skill，跳过 ' + fmtCount(value.skippedCount) + ' 个。', 'Sync finished: ' + fmtCount(value.skillCount) + ' virtual skills cached, ' + fmtCount(value.skippedCount) + ' skipped.'),
          })
          void store.loadStatus()
        } catch (error) {
          setSkillNotice({ kind: 'error', text: errText(error) })
        } finally {
          setSkillBusy('')
        }
      }
      const saveSkillEnabled = next => run('skillSyncEnabled', async () => {
        const value = await call('setSkillSyncEnabled', { value: next })
        applyStatus(value)
        await loadSkillDetail()
      })
      const saveSkillChoice = (name, value) => run('skillChoice:' + name, async () => {
        const payload = await call('setSkillConflictChoice', { name: name, value: value })
        applyStatus(payload)
        const next = statusFrom(payload)
        setSkillData(previous => previous === null ? null : { ...asObject(previous), conflicts: asArray(asObject(next.skillSync).conflicts) })
      })
      const saveSkillItemEnabled = (name, enabled) => run('skillEnabled:' + name, async () => {
        applyStatus(await call('setSkillEnabled', { name: name, enabled: enabled }))
        await loadSkillDetail()
      })
      // ---- gateways: the list this page edits, and the drafts being typed ----
      const gateways = gatewayRows(status)
      /** The gateway the model and MCP cards below are scoped to. */
      const selectedId = gateways.some(row => asText(row.id) === activeId)
        ? activeId
        : gateways.length > 0
          ? asText(gateways[0].id)
          : ''
      const selected = findGateway(status, selectedId)
      const selectedOff = selected !== null && selected.enabled === false
      const blocked = busy !== ''
      /** A row's draft, falling back to the saved row before the draft lands. */
      const draftFor = row => {
        const source = asObject(row)
        const local = asObject(drafts[asText(source.id)])
        return {
          name: local.name === undefined ? asText(source.name) : asText(local.name),
          baseUrl: local.baseUrl === undefined ? asText(source.baseUrl) : asText(local.baseUrl),
          adminKey: local.adminKey === undefined ? '' : asText(local.adminKey),
        adminBaseUrl: local.adminBaseUrl === undefined ? asText(source.adminBaseUrl) : asText(local.adminBaseUrl),
        hasAdminKey: local.hasAdminKey === undefined ? source.adminKeyConfigured === true : local.hasAdminKey === true,
          apiKey: asText(local.apiKey),
        }
      }
      const updateDraft = (id, patch) => setDrafts(previous => {
        const next = { ...previous }
        next[id] = { ...draftFor(findGateway(status, id)), ...patch }
        return next
      })
      const updateNew = patch => setCreating(previous => ({ ...draftFor({}), ...(previous === null ? {} : previous), ...patch }))
      const resetDraft = id => setDrafts(previous => {
        const row = asObject(findGateway(status, id))
        const next = { ...previous }
        next[id] = { name: asText(row.name), baseUrl: asText(row.baseUrl), adminKey: '', adminBaseUrl: asText(row.adminBaseUrl), hasAdminKey: row.adminKeyConfigured === true, apiKey: '' }
        return next
      })
      /** The four connection fields of one gateway, or of the one being added. */
      const gatewayFields = (id, draft, isNew) => {
        const write = patch => (isNew ? updateNew(patch) : updateDraft(id, patch))
        const knownKey = isNew ? false : asObject(findGateway(status, id)).keyConfigured === true
        return [
          h(
            Field,
            {
              key: 'name',
              label: pickText('名称', 'Name'),
              hint: pickText(
                '注册为 ' + displayNameOf({ name: draft.name.trim() || '网关名称' }) + '，这就是模型选择器里显示的名字。',
                'Registered as ' + displayNameOf({ name: draft.name.trim() || 'gateway name' }) + '; this is the name shown in the model picker.',
              ),
            },
            h('input', {
              className: 'dsh-magpie-input',
              type: 'text',
              spellCheck: false,
              value: draft.name,
              placeholder: pickText('例如 Runic', 'e.g. Runic'),
              onChange: event => write({ name: event.target.value }),
            }),
          ),
          h(
            Field,
            { key: 'base', label: pickText('API 地址', 'API URL'), hint: pickText('可带或不带 /v1，插件会自动补全。', 'With or without /v1; the plugin fills it in.') },
            h('input', {
              className: 'dsh-magpie-input',
              type: 'text',
              spellCheck: false,
              value: draft.baseUrl,
              placeholder: 'http://127.0.0.1:3425',
              onChange: event => write({ baseUrl: event.target.value }),
            }),
          ),
          h(
            Field,
            {
              key: 'key',
              label: pickText('网关密钥', 'Gateway key'),
              hint: isNew
                ? pickText('密钥只进不出：宿主持有它，之后不会再回显。', 'Write-only: the host keeps it and never echoes it back.')
                : pickText('留空表示保持原密钥不变；填写新值才会覆盖。', 'Leave blank to keep the current key; a new value replaces it.'),
            },
            h('input', {
              className: 'dsh-magpie-input',
              type: 'password',
              autoComplete: 'off',
              value: draft.apiKey,
              placeholder: knownKey
                ? pickText('已设置（留空即保持不变）', 'Configured (leave blank to keep)')
                : pickText('粘贴网关密钥', 'Paste the gateway key'),
              onChange: event => write({ apiKey: event.target.value }),
            }),
          ),
          h(
            Field,
            {
              key: 'admin',
              label: pickText('管理密钥', 'Admin key'),
              hint: pickText(
                '管理页地址里的 k 参数。它独立于网关密钥，只用来打开管理页面、换取登录；插件不会拿它请求模型。留空则内嵌控制台与额度卡只使用网关密钥可读的数据。',
                'The k parameter in the admin page URL. It is separate from the gateway key and only opens the admin page and exchanges a login session; the plugin never uses it for model calls. Leave blank and the embedded console and quota cards use only what the gateway key can read.',
              ),
            },
            h('input', {
              className: 'dsh-magpie-input',
              type: 'password',
              spellCheck: false,
              autoComplete: 'off',
              value: draft.adminKey,
              placeholder: draft.hasAdminKey && draft.adminKey === ''
                ? pickText('已设置（留空即保持不变）', 'Configured (leave blank to keep)')
                : pickText('管理页 ?k= 后面的那串', 'The value after ?k= on the admin page'),
              onChange: event => write({ adminKey: event.target.value }),
            }),
            h(
              Field,
              {
                key: 'adminBase',
                label: pickText('管理页地址（可选）', 'Admin page URL (optional)'),
                hint: pickText(
                  '管理页与网关不在同一个地址时填这里，例如 http://192.168.2.16:8000。留空则用网关地址。',
                  'Fill this in when the admin page lives at a different address from the gateway, e.g. http://192.168.2.16:8000. Leave blank to use the gateway address.',
                ),
              },
              h('input', {
                className: 'dsh-magpie-input',
                type: 'text',
                spellCheck: false,
                value: draft.adminBaseUrl || '',
                placeholder: pickText('留空 = 与网关同地址', 'Blank = same address as the gateway'),
                onChange: event => write({ adminBaseUrl: event.target.value }),
              }),
            ),
          ),
        ]
      }
      // ---- writes: one op each, and the full status back as the answer ----
      const saveRow = row =>
        run('save:' + asText(row.id), async () => {
          const id = asText(row.id)
          const draft = draftFor(row)
          const name = draft.name.trim()
          const baseUrl = draft.baseUrl.trim()
          if (name === '') throw new Error(pickText('网关名称不能为空。', 'Gateway name is required.'))
          if (baseUrl === '') throw new Error(pickText('API 地址不能为空。', 'API URL is required.'))
          const args = { id: id, name: name, baseUrl: baseUrl }
          if (draft.adminKey.trim() !== '') args.adminKey = draft.adminKey.trim()
          args.adminBaseUrl = draft.adminBaseUrl.trim()
          if (draft.apiKey.trim() !== '') args.apiKey = draft.apiKey.trim()
          applyStatus(await call('saveGateway', args))
          updateDraft(id, { apiKey: '' })
          setNotice({
            kind: 'ok',
            text: pickText(
              '已保存，注册为 ' + displayNameOf({ name: name }) + '。',
              'Saved, registered as ' + displayNameOf({ name: name }) + '.',
            ),
          })
        })
      const createRow = () =>
        run('create', async () => {
          const draft = draftFor(creating === null ? {} : creating)
          const name = draft.name.trim()
          const baseUrl = draft.baseUrl.trim()
          if (name === '') throw new Error(pickText('网关名称不能为空。', 'Gateway name is required.'))
          if (baseUrl === '') throw new Error(pickText('API 地址不能为空。', 'API URL is required.'))
          const args = { name: name, baseUrl: baseUrl, enabled: true }
          if (draft.adminKey.trim() !== '') args.adminKey = draft.adminKey.trim()
          args.adminBaseUrl = (draft.adminBaseUrl || '').trim()
          if (draft.apiKey.trim() !== '') args.apiKey = draft.apiKey.trim()
          applyStatus(await call('saveGateway', args))
          setCreating(null)
          setNotice({
            kind: 'ok',
            text: pickText(
              '已新增网关，注册为 ' + displayNameOf({ name: name }) + '。',
              'Gateway added, registered as ' + displayNameOf({ name: name }) + '.',
            ),
          })
        })
      const toggleRow = (row, enabled) =>
        run('toggle:' + asText(row.id), async () => {
          applyStatus(await call('setGatewayEnabled', { id: asText(row.id), enabled: enabled }))
          setNotice({
            kind: 'ok',
            text: enabled
              ? pickText(
                '已启用，' + displayNameOf(row) + ' 会重新出现在模型选择器里（可能需要重启 DSH）。',
                'Enabled; ' + displayNameOf(row) + ' will reappear in the model picker (DSH may need a restart).',
              )
              : pickText('已停用，配置保留，但不再注册进 DSH。', 'Disabled; the configuration is kept, but it is no longer registered in DSH.'),
          })
        })
      const removeRow = row =>
        run('remove:' + asText(row.id), async () => {
          applyStatus(await call('removeGateway', { id: asText(row.id) }))
          setConfirmId('')
          setNotice({
            kind: 'ok',
            text: pickText(
              '已删除「' + (asText(row.name) || asText(row.id)) + '」。',
              'Deleted "' + (asText(row.name) || asText(row.id)) + '".',
            ),
          })
        })
      const probeRow = row =>
        run('probe:' + asText(row.id), async () => {
          const draft = draftFor(row)
          const args = {}
          if (asText(row.id) !== '') args.gatewayId = asText(row.id)
          if (draft.baseUrl.trim() !== '') args.baseUrl = draft.baseUrl.trim()
          if (draft.apiKey.trim() !== '') args.apiKey = draft.apiKey.trim()
          if (draft.adminKey.trim() !== '') args.adminKey = draft.adminKey.trim()
          if (draft.adminBaseUrl !== undefined) args.adminBaseUrl = String(draft.adminBaseUrl || '').trim()
          const value = asObject(await call('probe', args))
          setProbe({
            name: asText(row.name) || asText(row.id),
            models: value.models,
            modelError: value.modelError,
            quota: value.quota,
            mcpServers: value.mcpServers,
            mcpError: value.mcpError,
            checkedAt: value.checkedAt,
          })
          setNotice({ kind: 'ok', text: pickText('连接测试完成。', 'Connection test finished.') })
          void store.loadQuota()
        })
      // ---- the selected gateway's catalogue, split into tabs ----
      const models = asArray(selected === null ? [] : selected.models).filter(raw => {
        const model = asObject(raw)
        return asText(model.id) !== '' || asText(model.name) !== ''
      })
      /*
       * Tabs: the routing groups first, then one tab per direct supplier.
       *
       * The same model commonly arrives twice — once through a routing group
       * that moves between accounts, once straight off a single channel — and
       * the supplier tab is where a user decides to drop that channel's copy.
       * Tab names come from the rows themselves (`owner`), so a gateway that
       * adds a supplier needs no change here.
       */
      const tabs = []
      {
        const groups = []
        for (const raw of models) {
          const model = asObject(raw)
          if (model.routingGroup === true) {
            groups.push(raw)
            continue
          }
          const owner = asText(model.owner).trim() || '直连'
          const ownerLabel = owner === '直连' ? pickText('直连', 'Direct') : asText(model.owner).trim() || pickText('直连', 'Direct')
          const key = 'owner:' + owner
          const at = tabs.findIndex(entry => entry.key === key)
          if (at === -1) tabs.push({ key: key, label: ownerLabel, models: [raw] })
          else tabs[at].models.push(raw)
        }
        if (groups.length > 0) tabs.unshift({ key: 'group', label: pickText('路由组', 'Routing groups'), models: groups })
      }
      const tab = tabs.some(entry => entry.key === tabKey) ? tabKey : tabs.length > 0 ? tabs[0].key : ''
      const activeTab = tabs.find(entry => entry.key === tab)
      const tabModels = activeTab === undefined ? [] : activeTab.models
      const shown = tabModels.filter(model => asObject(model).visible !== false).length
      const needle = query.trim().toLowerCase()
      const matches = needle === ''
        ? tabModels
        : tabModels.filter(raw => {
          const model = asObject(raw)
          const haystack = [asText(model.id), asText(model.name), asText(model.wireId), asText(model.group), asText(model.owner)]
            .join(' ')
            .toLowerCase()
          return haystack.indexOf(needle) !== -1
        })
      const tabTitle = activeTab === undefined ? '' : activeTab.label
      const onRefreshModels = () =>
        run('refreshModels', async () => {
          if (selectedId === '') return
          applyStatus(await call('refreshModels', { gatewayId: selectedId }))
        })
      const onResetOrder = () =>
        run('resetOrder', async () => {
          if (selectedId === '') return
          applyStatus(await call('resetOrder', { gatewayId: selectedId }))
        })
      // One click to offer only the routing groups: the same models usually
      // arrive twice, once through a group that moves between accounts and once
      // straight off a single channel. Deliberately gateway-wide, not tab-wide.
      const onKeepGroups = () =>
        run('keepRoutingGroups', async () => {
          if (selectedId === '') return
          const value = asObject(await call('keepRoutingGroups', { gatewayId: selectedId }))
          applyStatus(value)
          setNotice({
            kind: 'ok',
            text: pickText(
              '已保留 ' + fmtCount(value.kept) + ' 个路由组，隐藏 ' + fmtCount(value.hid) + ' 个直连模型。',
              'Kept ' + fmtCount(value.kept) + ' routing groups, hid ' + fmtCount(value.hid) + ' direct models.',
            ),
          })
        })
      /*
       * "全部显示 / 全部隐藏" belongs to the tab, not the gateway: hiding the
       * `corecode` tab must not also hide the routing groups. `setAllVisible`
       * takes an optional `ids` list that narrows the op exactly that way — a
       * `visible:false` call merges into hidden, a `visible:true` call drops only
       * these ids from hidden — so the tab is one call, and every other tab is
       * left exactly as it was.
       */
      const setTabVisible = visible =>
        run(visible ? 'showTab' : 'hideTab', async () => {
          if (selectedId === '') return
          const ids = tabModels.map(raw => asText(asObject(raw).id)).filter(id => id !== '')
          if (ids.length === 0) return
          applyStatus(await call('setAllVisible', { gatewayId: selectedId, visible: visible, ids: ids }))
        })
      const onToggleModel = (id, visible) =>
        run('toggle:' + id, async () => {
          applyStatus(await call('setVisible', { gatewayId: selectedId, id: id, visible: visible }))
        })
      /*
       * Arrows move a model inside its own tab, which is what a row means there.
       * `setOrder` is the op that can express it: the two tab rows swap places
       * and every other row keeps the slot it had.
       */
      const onMove = (id, dir) =>
        run('move:' + id, async () => {
          if (selectedId === '') return
          const tabIds = tabModels.map(raw => asText(asObject(raw).id)).filter(modelId => modelId !== '')
          const at = tabIds.indexOf(id)
          if (at < 0) return
          const target = dir === 'up' ? at - 1 : at + 1
          if (target < 0 || target >= tabIds.length) return
          const swapped = tabIds.slice()
          swapped[at] = tabIds[target]
          swapped[target] = tabIds[at]
          const inTab = new Set(tabIds)
          const order = []
          let cursor = 0
          for (const raw of models) {
            const modelId = asText(asObject(raw).id)
            if (modelId === '') continue
            order.push(inTab.has(modelId) ? swapped[cursor++] : modelId)
          }
          applyStatus(await call('setOrder', { gatewayId: selectedId, order: order }))
        })
      /**       * MCP reads are kept local to the card: unlike status and quota they are       * not needed by any other surface, and a big gateway answers slowly.       */
      const loadMcp = async id => {
        setMcpBusy('list')
        setSyncResult(null)
        try {
          const payload = asObject(await call('mcpList', { gatewayId: id }))
          setMcp({
            gatewayId: id,
            servers: asArray(payload.servers),
            hub: payload.hub && typeof payload.hub === 'object' ? payload.hub : null,
            rows: asArray(payload.rows),
            lastError: asText(payload.lastError),
          })
        } catch (error) {
          setMcp({ gatewayId: id, servers: [], hub: null, rows: [], lastError: errText(error) })
        } finally {
          setMcpBusy('')
        }
      }
      const onMcpSync = async id => {
        setMcpBusy('sync')
        setSyncResult(null)
        try {
          const value = asObject(await call('mcpSync', { gatewayId: id }))
          setSyncResult({
            added: asArray(value.added),
            replaced: asArray(value.replaced),
            removed: asArray(value.removed),
            skipped: asArray(value.skipped),
            restartRequired: value.restartRequired === true,
          })
          await loadMcp(id)
        } catch (error) {
          setMcp({ gatewayId: id, servers: asArray(asObject(mcp).servers), hub: asObject(mcp).hub || null, rows: asArray(asObject(mcp).rows), lastError: errText(error) })
        } finally {
          setMcpBusy('')
        }
      }
      const onMcpToggle = async (id, enabled) => {
        setMcpBusy('toggle:' + id)
        try {
          const current = asObject(mcp)
          const gatewayId = asText(current.gatewayId) || selectedId
          const value = asObject(await call('mcpSetEnabled', { gatewayId: gatewayId, id: id, enabled: enabled }))
          const rows = asArray(value.rows)
          setMcp({
            gatewayId: current.gatewayId,
            servers: asArray(current.servers),
            hub: current.hub || null,
            rows: rows.length === 0 ? asArray(current.rows) : rows,
            lastError: asText(current.lastError),
          })
        } catch (error) {
          setNotice({ kind: 'error', text: errText(error) })
        } finally {
          setMcpBusy('')
        }
      }
      /** One editable gateway in the list. */
      const gatewayNode = row => {
        const id = asText(row.id)
        const draft = draftFor(row)
        const enabled = row.enabled !== false
        // Needs attention: no key yet, or the last read failed. Those are the
        // two reasons a person came to this page, so they start open.
        const needsConfig = row.keyConfigured !== true || asText(row.lastError) !== ''
        const foldKey = 'fold:' + id
        const isFolded = folded[foldKey] === undefined ? needsConfig === false : folded[foldKey] === true
        const counts = asObject(row.counts)
        const meta = [
          [pickText('供应商', 'Provider'), providerIdOf(row)],
          [pickText('密钥', 'Key'), row.keyConfigured === true ? pickText('已配置', 'Configured') : pickText('未配置', 'Not configured')],
          [
            pickText('模型', 'Models'),
            asNum(counts.total) === null
              ? '—'
              : pickText(
                fmtCount(counts.total) + ' 个 · 已显示 ' + fmtCount(counts.visible) +
                  (asNum(counts.routingGroups) > 0 ? ' · 路由组 ' + fmtCount(counts.routingGroups) : ''),
                fmtCount(counts.total) + ' · shown ' + fmtCount(counts.visible) +
                  (asNum(counts.routingGroups) > 0 ? ' · routing groups ' + fmtCount(counts.routingGroups) : ''),
              ),
          ],
        ]
        if (asText(row.version) !== '') meta.push([pickText('版本', 'Version'), asText(row.version)])
        if (asText(row.keyName) !== '') meta.push([pickText('密钥名', 'Key name'), asText(row.keyName)])
        if (asText(row.lastError) !== '') meta.push([pickText('错误', 'Error'), asText(row.lastError)])
        const actions = [
          h(Switch, {
            key: 'switch',
            on: enabled,
            disabled: blocked,
            label: (enabled ? pickText('停用 ', 'Disable ') : pickText('启用 ', 'Enable ')) + (asText(row.name) || id),
            onChange: next => void toggleRow(row, next),
          }),
        ]
        actions.push(h(
          Button,
          { key: 'fold', onClick: () => setFolded({ ...folded, [foldKey]: isFolded === false }) },
          isFolded ? pickText('展开', 'Expand') : pickText('收起', 'Collapse'),
        ))
        if (confirmId === id) {
          actions.push(h(Button, { key: 'do-remove', danger: true, disabled: blocked, onClick: () => void removeRow(row) }, pickText('确认删除', 'Confirm delete')))
          actions.push(h(Button, { key: 'cancel-remove', disabled: blocked, onClick: () => setConfirmId('') }, pickText('取消', 'Cancel')))
        } else {
          actions.push(h(Button, { key: 'remove', disabled: blocked, onClick: () => setConfirmId(id) }, pickText('删除', 'Delete')))
        }
        return h(
          'div',
          { className: 'dsh-magpie-gw' + (enabled ? '' : ' is-off'), key: id },
          h(
            'div',
            { className: 'dsh-magpie-gw-head' },
            h(
              'div',
              { className: 'dsh-magpie-gw-title' },
              h('span', { className: 'dsh-magpie-gw-name' }, asText(row.name) || pickText('未命名网关', 'Unnamed gateway')),
              enabled
                ? h('span', { className: 'dsh-magpie-pill is-ok', title: pickText('模型选择器里显示的名字', 'The name shown in the model picker') }, pickText('注册为 ' + displayNameOf(row), 'Registered as ' + displayNameOf(row)))
                : h('span', { className: 'dsh-magpie-pill is-idle' }, pickText('已停用 · 不注册', 'Disabled · not registered')),
            ),
            h('div', { className: 'dsh-magpie-gw-actions' }, actions),
          ),
          h(
            'div',
            { className: 'dsh-magpie-card-meta' },
            meta.map(pair =>
              h(
                'div',
                { className: 'dsh-magpie-card-meta-row', key: pair[0] },
                h('span', { className: 'dsh-magpie-card-meta-label' }, pair[0]),
                h('span', { className: 'dsh-magpie-card-meta-value' }, pair[1]),
              )),
          ),
          h('div', { className: 'dsh-magpie-grid' + (isFolded ? ' dsh-magpie-folded' : '') }, gatewayFields(id, draft, false)),
          h(
            'div',
            { className: 'dsh-magpie-actions' + (isFolded ? ' dsh-magpie-folded' : '') },
            h(
              Button,
              { key: 'save', primary: true, disabled: blocked, onClick: () => void saveRow(row) },
              busy === 'save:' + id ? pickText('保存中…', 'Saving…') : pickText('保存', 'Save'),
            ),
            h(
              Button,
              { key: 'probe', disabled: blocked, onClick: () => void probeRow(row) },
              busy === 'probe:' + id ? pickText('测试中…', 'Testing…') : pickText('测试连接', 'Test connection'),
            ),
            h(
              Button,
              {
                key: 'models',
                disabled: blocked,
                title: pickText('从该网关重新拉取模型目录', 'Re-fetch the model catalogue from this gateway'),
                onClick: () =>
                  void run('fetch:' + id, async () => {
                    applyStatus(await call('refreshModels', { gatewayId: id }))
                  }),
              },
              busy === 'fetch:' + id ? pickText('刷新中…', 'Refreshing…') : pickText('刷新模型', 'Refresh models'),
            ),
            h(Button, { key: 'reset', disabled: blocked, onClick: () => resetDraft(id) }, pickText('还原', 'Revert')),
          ),
        )
      }
      /** The row that creates a gateway; it exists only while `creating` is set. */
      const newGatewayNode = () => {
        const draft = draftFor(creating === null ? {} : creating)
        const name = draft.name.trim()
        return h(
          'div',
          { className: 'dsh-magpie-gw', key: 'new-gateway' },
          h(
            'div',
            { className: 'dsh-magpie-gw-head' },
            h(
              'div',
              { className: 'dsh-magpie-gw-title' },
              h('span', { className: 'dsh-magpie-gw-name' }, pickText('新增网关', 'Add gateway')),
              h(
                'span',
                { className: 'dsh-magpie-pill' },
                name === ''
                  ? pickText('填上名称后注册', 'Enter a name to register')
                  : pickText('注册为 ' + displayNameOf({ name: name }), 'Registered as ' + displayNameOf({ name: name })),
              ),
            ),
            h(
              'div',
              { className: 'dsh-magpie-gw-actions' },
              h(
                Button,
                { key: 'create', primary: true, disabled: blocked, onClick: () => void createRow() },
                busy === 'create' ? pickText('创建中…', 'Creating…') : pickText('创建', 'Create'),
              ),
              h(Button, { key: 'cancel', disabled: blocked, onClick: () => setCreating(null) }, pickText('取消', 'Cancel')),
            ),
          ),
          h('div', { className: 'dsh-magpie-grid' }, gatewayFields('', draft, true)),
        )
      }
      const body = []
      if (snapshot.status === null) {
        body.push(h('div', { className: 'dsh-magpie-loading', key: 'loading' }, pickText('正在读取 Magpie 网关状态…', 'Reading Magpie gateway status…')))
      }
      if (snapshot.error !== '') {
        body.push(h(Alert, { key: 'store-error', level: 'error', text: pickText('与宿主半通信失败：', 'Failed to reach the host half: ') + snapshot.error }))
      }
      // ---- A. gateways: the list, one editable block each ----
      body.push(
        h(
          Card,
          {
            key: 'gateways',
            title: pickText('网关列表', 'Gateways'),
            hint: gateways.length === 0
              ? pickText('一个网关都还没有。新增一条，填上 API 地址与网关密钥。', 'No gateways yet. Add one with its API URL and gateway key.')
              : pickText(
                '每个启用的网关注册成一个供应商，名字是「Magpie-网关名称」；停用只停止注册，配置照旧保留。',
                'Each enabled gateway is registered as a provider named "Magpie-<gateway>"; disabling stops registration but keeps the configuration.',
              ),
            extra: [
              h(
                Button,
                {
                  key: 'add',
                  primary: creating === null,
                  disabled: blocked || creating !== null,
                  onClick: () => {
                    setConfirmId('')
                    setNotice(null)
                    setCreating({ name: '', baseUrl: '', apiKey: '', adminKey: '', adminBaseUrl: '', hasAdminKey: false })
                  },
                },
                pickText('新增网关', 'Add gateway'),
              ),
            ],
          },
          h(
            'div',
            { className: 'dsh-magpie-fields' },
            gateways.length === 0 && creating === null
              ? h('div', { className: 'dsh-magpie-note', key: 'empty' }, pickText('还没有配置任何网关。', 'No gateways configured yet.'))
              : null,
            gateways.map(row => gatewayNode(row)),
            creating === null ? null : newGatewayNode(),
          ),
        ),
      )
      if (notice !== null) {
        body.push(h(Alert, { key: 'notice', level: notice.kind === 'error' ? 'error' : 'ok', text: notice.text }))
      }
      if (probe !== null) {
        const probeQuota = asObject(probe.quota)
        const rows = [
          [pickText('模型', 'Models'), pickText(fmtCount(countOf(probe.models)) + ' 个', fmtCount(countOf(probe.models))), asText(probe.modelError)],
          [pickText('密钥', 'Key'), asText(probeQuota.key) || asText(probeQuota.name) || '—', localizeAlertText(asText(probeQuota.lastError))],
          [pickText('MCP 服务', 'MCP services'), pickText(fmtCount(countOf(probe.mcpServers)) + ' 个', fmtCount(countOf(probe.mcpServers))), asText(probe.mcpError)],
          [pickText('检查时间', 'Checked at'), stampText(probe.checkedAt), ''],
        ]
        body.push(
          h(
            Card,
            { key: 'probe', title: pickText('连接测试结果', 'Connection test result') + (asText(probe.name) === '' ? '' : ' · ' + asText(probe.name)) },
            h(
              'div',
              { className: 'dsh-magpie-kv' },
              rows.map(row =>
                h(
                  'div',
                  { className: 'dsh-magpie-kv-row', key: row[0] },
                  h('span', { className: 'dsh-magpie-kv-key' }, row[0]),
                  h('span', { className: 'dsh-magpie-kv-value' }, row[1] + (row[2] === '' ? '' : ' · ' + row[2])),
                ),
              ),
            ),
            asArray(asObject(probeQuota).alerts).length === 0
              ? null
              : h(
                'div',
                { className: 'dsh-magpie-fields' },
                asArray(asObject(probeQuota).alerts).map((item, index) =>
                  h(Alert, { key: 'probe-alert-' + index, level: asText(asObject(item).level), text: localizeAlertText(asText(asObject(item).text)) }),
                ),
              ),
          ),
        )
      }
      // ---- B. models: tabs per supplier, visibility and order inside a tab ----
      const offHint = selectedOff ? pickText('该网关已停用，启用后才能调整模型。', 'This gateway is disabled; enable it before adjusting models.') : ''
      body.push(
        h(
          Card,
          {
            key: 'models',
            title: pickText('模型（显隐与顺序）', 'Models (visibility and order)'),
            hint: pickText(
              '按标签页分开管理：先是路由组，之后每个直连供应商一页。搜索、全部显示/隐藏、上下移动都只作用于当前标签页；「只保留路由组」与「恢复默认顺序」是整个网关的操作。',
              'Managed per tab: routing groups first, then one tab per direct supplier. Search, show/hide all, and move up/down only affect the current tab; "Keep routing groups" and "Reset to default order" apply to the whole gateway.',
            ),
            extra: [
              h(
                Button,
                {
                  key: 'groups',
                  disabled: blocked || models.length === 0,
                  onClick: onKeepGroups,
                  title: pickText('整网关操作：保留所有路由组，隐藏全部直连模型', 'Whole-gateway action: keep all routing groups and hide every direct model'),
                },
                busy === 'keepRoutingGroups' ? pickText('应用中…', 'Applying…') : pickText('只保留路由组', 'Keep routing groups'),
              ),
              h(
                Button,
                {
                  key: 'order',
                  disabled: blocked || models.length === 0,
                  onClick: onResetOrder,
                  title: pickText('整网关操作：恢复该网关的默认顺序', 'Whole-gateway action: restore this gateway\'s default order'),
                },
                pickText('恢复默认顺序', 'Reset to default order'),
              ),
              h(
                Button,
                {
                  key: 'refresh',
                  disabled: blocked,
                  onClick: onRefreshModels,
                  title: pickText('从该网关重新拉取模型目录', 'Re-fetch the model catalogue from this gateway'),
                },
                busy === 'refreshModels' ? pickText('刷新中…', 'Refreshing…') : pickText('刷新模型', 'Refresh models'),
              ),
            ],
          },
          h(
            'div',
            { className: 'dsh-magpie-fields' },
            gateways.length > 1
              ? h(
                'div',
                { className: 'dsh-magpie-actions' },
                h('span', { className: 'dsh-magpie-field-label' }, pickText('网关', 'Gateway')),
                h(
                  'select',
                  {
                    className: 'dsh-magpie-select',
                    value: selectedId,
                    'aria-label': pickText('选择要管理的网关', 'Select a gateway to manage'),
                    onChange: event => {
                      setActiveId(event.target.value)
                      setTabKey('')
                      setQuery('')
                      setMcp(null)
                      setSyncResult(null)
                    },
                  },
                  gateways.map(row =>
                    h(
                      'option',
                      { value: asText(row.id), key: asText(row.id) },
                      (asText(row.name) || asText(row.id)) + (row.enabled === false ? pickText('（已停用）', ' (disabled)') : ''),
                    )),
                ),
                offHint === '' ? null : h('span', { className: 'dsh-magpie-hint' }, offHint),
              )
              : null,
            // Applies to every gateway's routing groups, so it sits above the tabs
            // rather than inside one gateway's form.
            h(
              'div',
              { className: 'dsh-magpie-actions', key: 'group-quota-view' },
              h('span', { className: 'dsh-magpie-field-label' }, pickText('路由组额度显示', 'Routing-group quota display')),
              h(
                'select',
                {
                  className: 'dsh-magpie-select',
                  value: groupQuotaView,
                  disabled: blocked,
                  'aria-label': pickText('路由组模型的额度显示方式', 'How routing-group model quotas are shown'),
                  onChange: event => { void saveGroupQuotaView(event.target.value) },
                },
                h('option', { value: 'whole', key: 'whole' }, pickText('整体汇总', 'Combined summary')),
                h('option', { value: 'provider', key: 'provider' }, pickText('按供应商分别显示', 'Per provider')),
              ),
              h('span', { className: 'dsh-magpie-hint' }, pickText('路由组会跨多个供应商，选「整体汇总」只给一行合计，选「按供应商」逐个列出。', 'Routing groups span multiple providers: "Combined summary" shows one total line, "Per provider" lists each one.')),
            ),
            h(
              'div',
              { className: 'dsh-magpie-actions', key: 'web-search-mode' },
              h('span', { className: 'dsh-magpie-field-label' }, pickText('原生搜索桥接', 'Native web search bridge')),
              h(
                'select',
                {
                  className: 'dsh-magpie-select',
                  value: webSearchMode,
                  disabled: blocked,
                  'aria-label': pickText('网关搜索 MCP 与 DSH 原生搜索的桥接方式', 'How the gateway search MCP bridges to DSH native web search'),
                  onChange: event => { void saveWebSearchMode(event.target.value) },
                },
                h('option', { value: 'replace', key: 'replace' }, pickText('替换原生搜索', 'Replace native search')),
                h('option', { value: 'register', key: 'register' }, pickText('仅注册 provider', 'Register provider only')),
              ),
              h('span', { className: 'dsh-magpie-hint' }, pickText('替换模式让 DSH 的 web_search / web_fetch 直接走网关的 magpie-web-search MCP，无需手动选择；仅注册模式只把它注册为可选 provider。', 'Replace mode makes DSH web_search / web_fetch use the gateway magpie-web-search MCP without manual selection; register-only just registers it as a selectable provider.')),
            ),
            h(
              'div',
              { className: 'dsh-magpie-tabs' },
              tabs.map(entry =>
                h(
                  'button',
                  {
                    type: 'button',
                    key: entry.key,
                    className: 'dsh-magpie-tab' + (entry.key === tab ? ' is-active' : ''),
                    'aria-pressed': entry.key === tab,
                    onClick: () => {
                      setTabKey(entry.key)
                      setQuery('')
                    },
                  },
                  h('span', null, entry.label),
                  h('span', { className: 'dsh-magpie-tab-count' }, fmtCount(entry.models.length)),
                )),
            ),
            models.length === 0
              ? h('div', { className: 'dsh-magpie-note' }, pickText('这个网关的目录是空的。填好地址与密钥后点「测试连接」或「刷新模型」。', 'This gateway\'s catalogue is empty. Fill in the address and key, then click "Test connection" or "Refresh models".'))
              : h(
                'div',
                { className: 'dsh-magpie-actions' },
                h('input', {
                  className: 'dsh-magpie-input dsh-magpie-search',
                  type: 'search',
                  value: query,
                  placeholder: pickText('在「' + tabTitle + '」里搜索模型名、分组或来源', 'Search model names, groups or sources in "' + tabTitle + '"'),
                  'aria-label': pickText('搜索模型', 'Search models'),
                  onChange: event => setQuery(event.target.value),
                }),
                h(
                  Button,
                  {
                    key: 'show',
                    disabled: blocked || selectedOff || tabModels.length === 0,
                    onClick: () => setTabVisible(true),
                    title: pickText('只作用于当前标签页：显示这一页的全部模型', 'Current tab only: show every model on this tab'),
                  },
                  pickText('全部显示', 'Show all'),
                ),
                h(
                  Button,
                  {
                    key: 'hide',
                    disabled: blocked || selectedOff || tabModels.length === 0,
                    onClick: () => setTabVisible(false),
                    title: pickText('只作用于当前标签页：隐藏这一页的全部模型', 'Current tab only: hide every model on this tab'),
                  },
                  pickText('全部隐藏', 'Hide all'),
                ),
                h('span', { className: 'dsh-magpie-count' }, pickText('本页已显示 ' + shown + ' / ' + tabModels.length, 'Showing ' + shown + ' / ' + tabModels.length + ' on this page')),
              ),
            models.length === 0
              ? null
              : matches.length === 0
                ? h('div', { className: 'dsh-magpie-note' }, pickText('这个标签页里没有匹配的模型。', 'No models match on this tab.'))
                : h(
                  'div',
                  { className: 'dsh-magpie-list' },
                  matches.map(raw => {
                    const model = asObject(raw)
                    const id = asText(model.id)
                    const wireId = asText(model.wireId)
                    const visible = model.visible !== false
                    const tabIndex = tabModels.indexOf(raw)
                    const sub = []
                    if (id !== '') sub.push(h('code', { key: 'id' }, id))
                    if (wireId !== '' && wireId !== id) sub.push(h('span', { key: 'wire' }, ' → ' + wireId))
                    return h(
                      'div',
                      { className: 'dsh-magpie-row' + (visible ? '' : ' is-off'), key: id === '' ? 'model-' + tabIndex : id },
                      h(
                        'span',
                        { className: 'dsh-magpie-arrows' },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'dsh-magpie-arrow',
                            title: pickText('在当前标签页内上移', 'Move up within this tab'),
                            'aria-label': pickText('上移 ', 'Move up ') + asText(model.name),
                            disabled: blocked || selectedOff || tabIndex <= 0,
                            onClick: () => onMove(id, 'up'),
                          },
                          '▲',
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'dsh-magpie-arrow',
                            title: pickText('在当前标签页内下移', 'Move down within this tab'),
                            'aria-label': pickText('下移 ', 'Move down ') + asText(model.name),
                            disabled: blocked || selectedOff || tabIndex === -1 || tabIndex >= tabModels.length - 1,
                            onClick: () => onMove(id, 'down'),
                          },
                          '▼',
                        ),
                      ),
                      h(
                        'span',
                        { className: 'dsh-magpie-row-main' },
                        h(
                          'span',
                          { className: 'dsh-magpie-row-name', title: asText(model.name) },
                          asText(model.name) || id,
                          model.image === true ? h('span', { className: 'dsh-magpie-tag' }, pickText('图片', 'Image')) : null,
                          model.reasoning === true ? h('span', { className: 'dsh-magpie-tag' }, pickText('推理', 'Reasoning')) : null,
                          model.fromGateway === false ? h('span', { className: 'dsh-magpie-tag' }, pickText('本地快照', 'Local snapshot')) : null,
                        ),
                        h('span', { className: 'dsh-magpie-row-sub' }, sub.length === 0 ? '—' : sub),
                      ),
                      h(Switch, {
                        on: visible,
                        disabled: blocked || selectedOff,
                        label: (visible ? pickText('隐藏 ', 'Hide ') : pickText('显示 ', 'Show ')) + asText(model.name),
                        onChange: next => onToggleModel(id, next),
                      }),
                    )
                  }),
                ),
          ),
        ),
      )
      // ---- C. MCP servers ----
      const mcpData = asObject(mcp)
      const mcpServers = asArray(mcpData.servers)
      const mcpHub = mcpData.hub && typeof mcpData.hub === 'object' ? mcpData.hub : null
      const mcpRows = asArray(mcpData.rows)
      // Shown on the folded header, so the state is readable without expanding.
      const mcpEnabled = mcpRows.filter(item => asObject(item).enabled !== false).length
      // MCP is read per gateway, so a list loaded for another gateway is not a
      // list for this one: name mismatch means "not read yet".
      const mcpReady = mcp !== null && asText(mcpData.gatewayId) === selectedId
      const scopeName = selected === null ? '' : asText(selected.name) || selectedId
      body.push(
        h(
          Card,
          {
            key: 'mcp',
            title: pickText('MCP 服务', 'MCP services') + (scopeName === '' ? '' : ' · ' + scopeName),
            hint: pickText(
              '网关自己提供的 MCP 服务可以一键注册成本 profile 里的普通 MCP 行，之后由 MCP 管理器统一启停。MCP 列表按网关读取。',
              'MCP services offered by the gateway can be registered as ordinary MCP rows in this profile with one click, then managed by the MCP manager. The list is read per gateway.',
            ),
            extra: [
              h(
                Button,
                { key: 'list', disabled: mcpBusy !== '' || selectedId === '', onClick: () => void loadMcp(selectedId) },
                mcpBusy === 'list' ? pickText('读取中…', 'Loading…') : pickText('读取网关 MCP 列表', 'Read gateway MCP list'),
              ),
              h(
                Button,
                { key: 'sync', disabled: mcpBusy !== '' || selectedId === '', onClick: () => void onMcpSync(selectedId) },
                mcpBusy === 'sync' ? pickText('同步中…', 'Syncing…') : pickText('同步到 DSH', 'Sync to DSH'),
              ),
            ],
          },
          h(
            'div',
            { className: 'dsh-magpie-fields' },
            !mcpReady || asText(mcpData.lastError) === '' ? null : h(Alert, { level: 'warn', text: mcpData.lastError }),
            !mcpReady
              ? h(
                'div',
                { className: 'dsh-magpie-note' },
                selectedId === ''
                  ? pickText('先在上面的网关列表里选一个网关。', 'Select a gateway in the list above first.')
                  : pickText('还没有读取这个网关的 MCP 列表。', 'This gateway\'s MCP list has not been read yet.'),
              )
              : h(
                'div',
                { className: 'dsh-magpie-fields' },
                mcpHub === null
                  ? null
                  : h(
                    'div',
                    { className: 'dsh-magpie-note' },
                    pickText('网关已配置 MCP Hub，只同步 hub：', 'Gateway MCP hub is configured; only the hub is synced: ') + asText(mcpHub.url),
                  ),
                h(
                  FoldSection,
                  {
                    storageKey: PREF_MCP_SERVERS,
                    title: pickText('网关提供（' + mcpServers.length + '）', 'Offered by the gateway (' + mcpServers.length + ')'),
                    summary: mcpServers.length === 0 ? pickText('空', 'Empty') : pickText('可同步到 DSH', 'Can sync to DSH'),
                  },
                  mcpServers.length === 0
                    ? h('div', { className: 'dsh-magpie-note' }, pickText('网关没有列出 MCP 服务。', 'The gateway lists no MCP services.'))
                    : h(
                      'div',
                      { className: 'dsh-magpie-list' },
                      mcpServers.map((item, index) => {
                        const server = asObject(item)
                        return h(
                          'div',
                          { className: 'dsh-magpie-row', key: 'srv-' + index },
                          h(
                            'span',
                            { className: 'dsh-magpie-row-main' },
                            h('span', { className: 'dsh-magpie-row-name' }, asText(server.title) || asText(server.name) || '—'),
                            h('span', { className: 'dsh-magpie-row-sub' }, asText(server.url)),
                          ),
                        )
                      }),
                    ),
                ),
                h(
                  FoldSection,
                  {
                    storageKey: PREF_MCP_ROWS,
                    title: pickText('已注册到 DSH（' + mcpRows.length + '）', 'Registered in DSH (' + mcpRows.length + ')'),
                    summary: mcpRows.length === 0 ? pickText('空', 'Empty') : pickText('已启用 ' + mcpEnabled + ' / ' + mcpRows.length, mcpEnabled + ' / ' + mcpRows.length + ' enabled'),
                  },
                  mcpRows.length === 0
                    ? h('div', { className: 'dsh-magpie-note' }, pickText('还没有注册任何网关 MCP 行。', 'No gateway MCP rows are registered yet.'))
                    : h(
                      'div',
                      { className: 'dsh-magpie-list' },
                      mcpRows.map((item, index) => {
                        const row = asObject(item)
                        const id = asText(row.id)
                        const enabled = row.enabled !== false
                        return h(
                          'div',
                          { className: 'dsh-magpie-row' + (enabled ? '' : ' is-off'), key: id === '' ? 'row-' + index : id },
                          h(
                            'span',
                            { className: 'dsh-magpie-row-main' },
                            h('span', { className: 'dsh-magpie-row-name' }, asText(row.serverName) || id || '—'),
                            h('span', { className: 'dsh-magpie-row-sub' }, h('code', null, id === '' ? '—' : id)),
                          ),
                          h(Switch, {
                            on: enabled,
                            disabled: mcpBusy !== '',
                            label: (enabled ? pickText('停用 ', 'Disable ') : pickText('启用 ', 'Enable ')) + (asText(row.serverName) || id),
                            onChange: next => void onMcpToggle(id, next),
                          }),
                        )
                      }),
                    ),
                ),
              ),
            syncResult === null
              ? null
              : h(
                'div',
                { className: 'dsh-magpie-fields' },
                h(
                  'div',
                  { className: 'dsh-magpie-alert is-ok' },
                  pickText(
                    '同步完成：新增 ' + asArray(syncResult.added).length + ' 行，替换 ' + asArray(syncResult.replaced).length + ' 行，清理 ' + asArray(syncResult.removed).length + ' 行，跳过 ' + asArray(syncResult.skipped).length + ' 行。',
                    'Sync finished: ' + asArray(syncResult.added).length + ' added, ' + asArray(syncResult.replaced).length + ' replaced, ' + asArray(syncResult.removed).length + ' removed, ' + asArray(syncResult.skipped).length + ' skipped.',
                  ),
                ),
                asArray(syncResult.added).length === 0
                  ? null
                  : h('div', { className: 'dsh-magpie-note' }, pickText('新增：', 'Added: ') + asArray(syncResult.added).join(pickText('、', ', '))),
                asArray(syncResult.replaced).length === 0
                  ? null
                  : h('div', { className: 'dsh-magpie-note' }, pickText('替换：', 'Replaced: ') + asArray(syncResult.replaced).join(pickText('、', ', '))),
                asArray(syncResult.removed).length === 0
                  ? null
                  : h('div', { className: 'dsh-magpie-note' }, pickText('清理：', 'Removed: ') + asArray(syncResult.removed).join(pickText('、', ', '))),
                asArray(syncResult.skipped).length === 0
                  ? null
                  : h(
                    'div',
                    { className: 'dsh-magpie-note' },
                    pickText('跳过：', 'Skipped: ') + asArray(syncResult.skipped).map(item => {
                      const row = asObject(item)
                      return asText(row.id) + (asText(row.reason) === '' ? '' : pickText('（' + localizeReasonText(asText(row.reason)) + '）', ' (' + localizeReasonText(asText(row.reason)) + ')'))
                    }).join(pickText('、', ', ')),
                  ),
                syncResult.restartRequired
                  ? h(Alert, { level: 'warn', text: pickText('配置已写入 profile；DSH 通常会自动重载，若连接器未刷新请重启 DSH。', 'Configuration written to the profile; DSH usually reloads it. Restart DSH if the connectors list does not refresh.') })
                  : null,
              ),
          ),
        ),
      )
      // ---- D. Magpie Library skills (virtual; no files written) ----
      const skillSummary = asObject(status.skillSync)
      const skillDetail = asObject(skillData)
      const skillEnabled = skillSummary.enabled !== false
      const skillConflicts = skillData === null ? asArray(skillSummary.conflicts) : asArray(skillDetail.conflicts)
      const skillRows = asArray(skillDetail.skills)
      const skillSkipped = asArray(skillDetail.skipped)
      const skillGatewayName = asText(skillSummary.gatewayName) || asText(skillSummary.gatewayId)
      const skillLastError = asText(skillSummary.lastError)
      const skillDisabledCount = asNum(skillSummary.disabledCount) === null ? 0 : asNum(skillSummary.disabledCount)
      const skillEnabledCount = asNum(skillSummary.enabledCount) === null
        ? (asNum(skillSummary.skillCount) === null ? null : asNum(skillSummary.skillCount) - skillDisabledCount)
        : asNum(skillSummary.enabledCount)
      body.push(
        h(
          Card,
          {
            key: 'skill',
            title: pickText('Magpie Skill 虚拟同步', 'Magpie skill virtual sync'),
            hint: pickText(
              '把网关 Library 里 agents 含 dsh 的 Skill 以纯虚拟方式接入 DSH：只注册 SKILL.md 正文，不写 DSH_HOME/skills，也不改 profile。同名 Skill 默认本地优先，可在下方逐个改为远程优先（网关覆盖本地）；每个已同步 Skill 也可单独启用或停用。',
              'Expose skills in the gateway Library whose agents include dsh to DSH virtually: only SKILL.md text is registered, nothing is written to DSH_HOME/skills or the profile. Same-name skills prefer the local copy by default; switch each one to gateway-first (gateway overrides local) below, and enable or disable each synced skill individually.',
            ),
            extra: [
              h(
                Button,
                { key: 'list', disabled: skillBusy !== '' || blocked, onClick: () => void loadSkillDetail() },
                skillBusy === 'list' ? pickText('读取中…', 'Loading…') : pickText('读取 Skill 状态', 'Read skill status'),
              ),
              h(
                Button,
                { key: 'sync', disabled: skillBusy !== '' || blocked || gateways.length === 0, onClick: () => void syncSkillsNow() },
                skillBusy === 'sync' ? pickText('同步中…', 'Syncing…') : pickText('立即同步', 'Sync now'),
              ),
            ],
          },
          h(
            'div',
            { className: 'dsh-magpie-fields' },
            skillNotice === null
              ? null
              : h(Alert, { level: skillNotice.kind === 'error' ? 'error' : skillNotice.kind === 'warn' ? 'warn' : 'ok', text: skillNotice.text }),
            skillLastError === ''
              ? null
              : h(Alert, { level: 'warn', text: skillLastError }),
            h(
              'div',
              { className: 'dsh-magpie-actions' },
              h(Switch, {
                on: skillEnabled,
                disabled: blocked || skillBusy !== '',
                label: skillEnabled ? pickText('停用 Skill 虚拟同步', 'Disable virtual skill sync') : pickText('启用 Skill 虚拟同步', 'Enable virtual skill sync'),
                onChange: next => void saveSkillEnabled(next),
              }),
              h('span', { className: 'dsh-magpie-field-label' }, skillEnabled ? pickText('已启用虚拟 Skill 同步', 'Virtual skill sync enabled') : pickText('已停用虚拟 Skill 同步', 'Virtual skill sync disabled')),
            ),
            h(
              'div',
              { className: 'dsh-magpie-note' },
              pickText(
                '来源网关：' + (skillGatewayName === '' ? '—' : skillGatewayName) +
                  ' · Library 条目 ' + fmtCount(skillSummary.libraryCount) +
                  ' · 含 dsh 条目 ' + fmtCount(skillSummary.eligibleCount) +
                  ' · 已缓存 ' + fmtCount(skillSummary.skillCount) +
                  ' · 已启用 ' + fmtCount(skillEnabledCount) + ' / 已停用 ' + fmtCount(skillDisabledCount) +
                  ' · 跳过 ' + fmtCount(skillSummary.skippedCount) +
                  ' · 活跃 Agent 作用域 ' + fmtCount(skillSummary.activeAgentScopes) +
                  ' · 最近拉取 ' + stampText(skillSummary.loadedAt) +
                  ' · 最近检查 ' + stampText(skillSummary.checkedAt) +
                  (skillSummary.syncing === true ? ' · 正在同步' : ''),
                'Source gateway: ' + (skillGatewayName === '' ? '—' : skillGatewayName) +
                  ' · Library entries ' + fmtCount(skillSummary.libraryCount) +
                  ' · dsh-eligible ' + fmtCount(skillSummary.eligibleCount) +
                  ' · cached ' + fmtCount(skillSummary.skillCount) +
                  ' · enabled ' + fmtCount(skillEnabledCount) + ' / disabled ' + fmtCount(skillDisabledCount) +
                  ' · skipped ' + fmtCount(skillSummary.skippedCount) +
                  ' · active agent scopes ' + fmtCount(skillSummary.activeAgentScopes) +
                  ' · last fetch ' + stampText(skillSummary.loadedAt) +
                  ' · last check ' + stampText(skillSummary.checkedAt) +
                  (skillSummary.syncing === true ? ' · syncing' : ''),
              ),
            ),
            h(
              FoldSection,
              {
                storageKey: PREF_SKILL_CONFLICTS,
                title: pickText('同名冲突（' + skillConflicts.length + '）', 'Same-name conflicts (' + skillConflicts.length + ')'),
                summary: skillConflicts.length === 0 ? pickText('无', 'None') : pickText('逐个选择本地优先 / 远程优先', 'Choose local-first / gateway-first per skill'),
              },
              skillConflicts.length === 0
                ? h('div', { className: 'dsh-magpie-note' }, pickText('没有与本地 Skill 同名的网关 Skill。', 'No gateway skills share a name with a local skill.'))
                : h(
                  'div',
                  { className: 'dsh-magpie-list' },
                  h(
                    'div',
                    { className: 'dsh-magpie-note' },
                    pickText(
                      '「本地优先」保留 DSH 原有同名 Skill；「远程优先（网关覆盖本地）」在活跃 Agent 的模型目录与 /名称 调用里用网关虚拟 Skill 覆盖本地。纯虚拟只同步 SKILL.md 正文，其他文件不可读。',
                      'Local-first keeps DSH\'s own skill of the same name; gateway-first (gateway overrides local) makes active agents\' model catalogue and /name invocation use the gateway virtual skill. Only SKILL.md text is synced; other files stay unreadable.',
                    ),
                  ),
                  skillConflicts.map((item, index) => {
                    const row = asObject(item)
                    const name = asText(row.name)
                    const choice = asText(row.choice) === 'gateway-first' ? 'gateway-first' : 'local-first'
                    return h(
                      'div',
                      { className: 'dsh-magpie-row', key: name === '' ? 'conflict-' + index : name },
                      h(
                        'span',
                        { className: 'dsh-magpie-row-main' },
                        h('span', { className: 'dsh-magpie-row-name' }, name === '' ? '—' : name),
                        h(
                          'span',
                          { className: 'dsh-magpie-row-sub' },
                          pickText('本地来源：', 'Local source: ') + (asText(row.localSource) || asText(row.localProvider) || '—'),
                        ),
                      ),
                      h(
                        'select',
                        {
                          className: 'dsh-magpie-select',
                          value: choice,
                          disabled: blocked || skillBusy !== '',
                          'aria-label': pickText('选择 ' + name + ' 的同名冲突策略', 'Policy for same-name skill ' + name),
                          onChange: event => void saveSkillChoice(name, event.target.value),
                        },
                        h('option', { value: 'local-first', key: 'local-first' }, pickText('本地优先', 'Local first')),
                        h('option', { value: 'gateway-first', key: 'gateway-first' }, pickText('远程优先（网关覆盖本地）', 'Gateway first (override local)')),
                      ),
                    )
                  }),
                ),
            ),
            h(
              FoldSection,
              {
                storageKey: PREF_SKILL_SKILLS,
                title: pickText('已同步 Skill（' + skillRows.length + '）', 'Synced skills (' + skillRows.length + ')'),
                summary: skillData === null
                  ? pickText('尚未读取明细', 'Detail not loaded')
                  : pickText('已启用 ' + fmtCount(skillEnabledCount) + ' / 已停用 ' + fmtCount(skillDisabledCount), 'Enabled ' + fmtCount(skillEnabledCount) + ' / disabled ' + fmtCount(skillDisabledCount)),
              },
              skillData === null
                ? h('div', { className: 'dsh-magpie-note' }, pickText('点「读取 Skill 状态」查看当前缓存的虚拟 Skill 与跳过原因。', 'Click "Read skill status" to inspect cached virtual skills and skip reasons.'))
                : skillRows.length === 0
                  ? h('div', { className: 'dsh-magpie-note' }, pickText('当前没有缓存的虚拟 Skill。', 'No virtual skills are cached.'))
                  : h(
                    'div',
                    { className: 'dsh-magpie-list' },
                    skillRows.map((item, index) => {
                      const row = asObject(item)
                      const name = asText(row.name)
                      const enabled = row.enabled !== false
                      return h(
                        'div',
                        { className: 'dsh-magpie-row' + (enabled ? '' : ' is-off'), key: name === '' ? 'skill-' + index : name },
                        h(
                          'span',
                          { className: 'dsh-magpie-row-main' },
                          h(
                            'span',
                            { className: 'dsh-magpie-row-name' },
                            name === '' ? '—' : name,
                            enabled ? null : h('span', { className: 'dsh-magpie-tag' }, pickText('已停用', 'Disabled')),
                            row.modelInvocable === false ? h('span', { className: 'dsh-magpie-tag' }, pickText('仅用户调用', 'User only')) : null,
                            row.userInvocable === false ? h('span', { className: 'dsh-magpie-tag' }, pickText('仅模型调用', 'Model only')) : null,
                            asNum(row.fileCount) === null ? null : h('span', { className: 'dsh-magpie-tag' }, pickText('库内 ' + fmtCount(row.fileCount) + ' 个文件', fmtCount(row.fileCount) + ' files in library')),
                          ),
                          h('span', { className: 'dsh-magpie-row-sub' }, asText(row.description) === '' ? '—' : asText(row.description)),
                        ),
                        h(Switch, {
                          on: enabled,
                          disabled: blocked || skillBusy !== '' || name === '',
                          label: (enabled ? pickText('停用 ', 'Disable ') : pickText('启用 ', 'Enable ')) + (name === '' ? 'skill' : name),
                          onChange: next => void saveSkillItemEnabled(name, next),
                        }),
                      )
                    }),
                  ),
            ),
            skillSkipped.length === 0
              ? null
              : h(
                FoldSection,
                {
                  storageKey: PREF_SKILL_SKIPPED,
                  title: pickText('跳过（' + skillSkipped.length + '）', 'Skipped (' + skillSkipped.length + ')'),
                  summary: pickText('未注册到 DSH', 'Not registered in DSH'),
                },
                h(
                  'div',
                  { className: 'dsh-magpie-list' },
                  skillSkipped.map((item, index) => {
                    const row = asObject(item)
                    return h(
                      'div',
                      { className: 'dsh-magpie-row', key: 'skipped-' + index },
                      h(
                        'span',
                        { className: 'dsh-magpie-row-main' },
                        h('span', { className: 'dsh-magpie-row-name' }, asText(row.name) || '—'),
                        h('span', { className: 'dsh-magpie-row-sub' }, asText(row.reason) === '' ? '—' : asText(row.reason)),
                      ),
                    )
                  }),
                ),
              ),
          ),
        ),
      )
      return h(
        'div',
        { className: 'dsh-magpie' },
        h(
          'div',
          { className: 'dsh-magpie-head' },
          h('h2', { className: 'dsh-magpie-title' }, pickText('Magpie 网关', 'Magpie Gateway')),
          h(
            'p',
            { className: 'dsh-magpie-sub' },
            pickText(
              '把一个或多个 Magpie 网关接进 DSH：每个启用的网关注册成一个供应商，在模型选择器里显示为「Magpie-网关名称」。这里管理网关连接、模型标签页与 MCP 服务；用量与订阅情况在左侧栏的「网关管理」面板里看。',
              'Connect one or more Magpie gateways to DSH: each enabled gateway is registered as a provider shown in the model picker as "Magpie-<gateway>". Manage connections, model tabs and MCP services here; usage and subscriptions live in the Gateway Manager panel in the sidebar.',
            ),
          ),
        ),
        body,
      )
    }
    //#endregion
    //#region composer model caption
    /**     * The model label seat, decorated for the gateway that owns the model.     *     * The seat is inline, non-interactive content owned by the selector's own     * buttons, so the quota goes into the native `title` of a wrapper span: it is     * still just text, it cannot fight the menu's focus handling, and it works in     * the trigger, the current value and every option row.     *     * In v2 there is one provider per gateway (`dsh-magpie-<id>`), so the     * caption first resolves which gateway row this model belongs to and then     * shows THAT gateway's quota — two gateways must never share one caption.     *     * Foreign providers pass through untouched: the catalog name, nothing else.     */
    function MagpieModelLabel(props) {
      const snapshot = useStore()
      useDshLanguage()
      // The composer's chip is often the first thing of ours on screen, so it is the one that
      // has to ask for both. The quota is fetched unconditionally: an empty document is not
      // `null`, so a `=== null` guard left the card on 「额度读取中…」 while the host had the
      // data all along.
      react.useEffect(() => {
        if (store.getSnapshot().status === null) void store.loadStatus()
        void store.loadQuota()
        // Route-group membership decides whether the card summarises a group or one
        // upstream; primed here so the first hover already has it.
        void loadRouteGroups()
      }, [])
      const provider = asObject(props.provider)
      const model = asObject(props.model)
      const name = asText(model.name) || asText(model.id)
      const providerId = asText(provider.id)
      const modelId = asText(model.id)
      const status = asObject(snapshot.status)
      const gateways = gatewayRows(status)
      // Ours when the provider id carries this plugin's prefix; the catalogue
      // match below is the fallback for a host half that registers one plain id.
      let ours = providerId === DEFAULT_PROVIDER || (providerId !== '' && providerId.indexOf(NS + '-') === 0)
      let gateway = null
      for (const row of gateways) {
        if (providerId !== '' && providerIdOf(row) === providerId) {
          gateway = row
          break
        }
      }
      if (gateway === null && modelId !== '') {
        for (const row of gateways) {
          if (asArray(row.models).some(raw => asText(asObject(raw).id) === modelId)) {
            gateway = row
            ours = true
            break
          }
        }
      }
      if (!ours) return name
      if (gateway === null && gateways.length === 1) gateway = gateways[0]
      // The seat decides whether this copy may draw a card at all. DSH renders the
      // same label twice: once on the composer's chip (placement "trigger") and once
      // inside the picker (placement "menu"). Only the chip gets one — inside the list
      // the reader is already looking at the choices, and a card there sat on top of
      // the picker's 推理等级 submenu, which made that submenu unusable. An empty
      // placement means a host that does not say; the old behaviour is kept for it.
      const seat = asText(props.placement)
      const allowTip = seat === '' || seat === 'trigger'
      // The upstream that serves this exact model, as a slug. The gateway tags every
      // catalogue entry with owner and keys every allowance card by the same slug, so
      // this is what lets the caption show the model's own provider instead of the
      // gateway-wide tightest four. Empty when the catalogue does not list the model,
      // which falls back to the whole gateway.
      let upstream = ''
      let routingGroup
      for (const rawEntry of gateway === null ? [] : asArray(gateway.models)) {
        const entry = asObject(rawEntry)
        if (asText(entry.id) !== modelId) continue
        upstream = asText(entry.owner)
        routingGroup = typeof entry.routingGroup === 'boolean' ? entry.routingGroup : undefined
        break
      }
      const quotaDoc = snapshot.quota !== null ? snapshot.quota : asObject(status.quota)
      let quota = gateway === null ? null : findQuota(quotaDoc, gateway)
      // A host half that has not picked up the multi-gateway contract still
      // answers with one flat quota block; attribute it while there is only one.
      if (quota === null && gateways.length <= 1 && asNum(asObject(quotaDoc).fetchedAt) !== null) {
        quota = asObject(quotaDoc)
      }
      const known = quota !== null && asNum(asObject(quota).fetchedAt) !== null && asNum(asObject(quota).fetchedAt) > 0
      const title = known ? buildQuotaTitle(quota) : pickText('Magpie 网关额度读取中…', 'Reading Magpie gateway quota…')
      const alerts = quota === null ? [] : asArray(asObject(quota).alerts)
      // The dot says something about *this* model, so it may only reflect the gateway:
      // an alert on one provider ("Loomy 积分合计 已用 100%") belongs to that provider's
      // allowance card, not to a routing group that spreads over every provider.
      let tone = ''
      if (!known) tone = ' is-idle'
      else if (asText(asObject(quota).lastError) !== '') tone = ' is-error'
      // The card is mounted on `document.body` and positioned in viewport coordinates: drawn
      // inside the label it sat under `overflow: hidden` (the composer's own label box) and
      // measured 0×0, so nothing appeared at all.
      const tipSelector = '.dsh-magpie-tip.is-portal'
      /**
       * The tightest windows the gateway reported, for the card's rows.
       *
       * `want` is the upstream slug of the model this label belongs to. The
       * gateway keys a catalogue entry's `owned_by` and an allowance card's
       * `provider` with the *same* slug, so the two can be matched: a label for
       * a model served by github-copilot shows that provider's windows, not the
       * tightest four of every provider the gateway knows. When the model names
       * an upstream the gateway holds no card for — a routing group, which
       * spreads over whichever upstream answers — the whole gateway is the
       * honest scope, and `scoped` says which of the two happened.
       */
      /**
       * What one allowance measures: tokens, credits, money, requests, or a bare
       * time-window share.
       *
       * The gateway names windows freely ("积分合计", "Total credits", "5 hours"),
       * and its `unit` is missing on windows that do carry one (commandcode's
       * Credits has none), so the name is read first and the unit only second.
       */
      const DIMENSIONS = ['额度(token)', '额度(token·估算)', '积分', '金额', '请求次数', '限流窗口']
      const DIMENSION_EN = {
        '额度(token)': 'Tokens',
        '额度(token·估算)': 'Tokens (est.)',
        '积分': 'Credits',
        '金额': 'Amount',
        '请求次数': 'Requests',
        '限流窗口': 'Rate-limit window',
      }
      function dimensionLabel(key) {
        return pickText(key, DIMENSION_EN[key] || key)
      }
      function dimensionOf(rawWindow) {
        const name = asText(asObject(rawWindow).name)
        const unit = asText(asObject(rawWindow).unit).toLowerCase()
        const low = name.toLowerCase()
        // The gateway calls its token window an estimate ("tokens (est.)"):
        // it reckons the tokens an account has spent today against a soft
        // daily cap. It is not money left, and the row says so.
        if (low.indexOf('token') >= 0) return low.indexOf('est') >= 0 ? '额度(token·估算)' : '额度(token)'
        if (/credit|积分|pool/.test(low) || unit === 'credits') return '积分'
        if (/usd|dollar|美元|[$]/.test(low) || unit === 'usd') return '金额'
        if (/request|chat|completion/.test(low) || unit === 'requests') return '请求次数'
        return '限流窗口'
      }

      /**
       * The gateway's allowances, one row per dimension.
       *
       * The figure is the weighted mean of the windows' remaining percentages,
       * each weighted by its own limit (1 when it has none): an allowance with
       * 4000 credits left counts for more than one with 50, and an exhausted
       * window cannot drag a whole dimension to zero on its own. It is never
       * hidden, though — the row carries how many of its windows are used up, so
       * a spent account stays visible without pretending to be the dimension.
       */
      function dimensionRows(windows) {
        const buckets = new Map()
        const wallets = new Map()
        for (const entry of windows) {
          const info = entry.rawWindow === null ? null : windowInfo(entry.rawWindow)
          if (info === null || !info.shared || info.remainingPct === null) {
            // No scale to weigh: a wallet's balance has none. It is reported on
            // its own row instead of pulling a dimension down to nothing — that
            // is how "there is money left" was read as "nothing left".
            const balance = asText(entry.balance)
            if (balance !== '' && !wallets.has(asText(entry.owner))) {
              wallets.set(asText(entry.owner), { owner: entry.ownerName || entry.owner, balance: balance })
            }
            // A wallet reported as a window (the gateway's own balance rows)
            // is money left too, and it belongs on the same row.
            const money = info === null ? null : info.balance
            if (money !== null && !wallets.has(asText(entry.owner))) {
              const unit = asText(asObject(entry.rawWindow).unit)
              wallets.set(asText(entry.owner), {
                owner: entry.ownerName || entry.owner,
                balance: fmtCount(money) + (unit === '' ? '' : ' ' + unit),
              })
            }
            continue
          }
          const remainingPct = info.remainingPct
          const key = dimensionOf(entry.rawWindow)
          let bucket = buckets.get(key)
          if (bucket === undefined) {
            bucket = { weight: 0, weighted: 0, count: 0, used: 0, providers: new Set() }
            buckets.set(key, bucket)
          }
          const limit = asNum(info.limit)
          const weight = limit !== null && limit > 0 ? limit : 1
          bucket.weight += weight
          bucket.weighted += remainingPct * weight
          bucket.count += 1
          if (remainingPct <= 0) bucket.used += 1
          bucket.providers.add(asText(entry.owner))
        }
        const rows = []
        // The canonical dimensions first, then any other the gateway named
        // (the token estimate has a name of its own).
        const keys = [...DIMENSIONS]
        for (const key of buckets.keys()) if (!keys.includes(key)) keys.push(key)
        for (const key of keys) {
          const bucket = buckets.get(key)
          if (bucket === undefined || bucket.weight <= 0) continue
          const left = Math.max(0, Math.min(100, bucket.weighted / bucket.weight))
          const shown = Math.round(left * 10) / 10
          rows.push({
            name: dimensionLabel(key),
            left: left,
            percent: left,
            state: pickText(
              '剩余 ' + (Number.isInteger(shown) ? shown : shown.toFixed(1)) + '%' + (bucket.used > 0 ? ' · ' + bucket.used + ' 项用尽' : ''),
              (Number.isInteger(shown) ? shown : shown.toFixed(1)) + '% left' + (bucket.used > 0 ? ' · ' + bucket.used + ' used up' : ''),
            ),
            title: pickText(
              key + ' · ' + bucket.count + ' 项 / ' + bucket.providers.size + ' 家上游 · 加权剩余 ' + shown + '%',
              dimensionLabel(key) + ' · ' + bucket.count + ' items / ' + bucket.providers.size + ' upstreams · weighted left ' + shown + '%',
            ),
          })
        }
        if (wallets.size > 0) {
          const list = [...wallets.values()]
          // The summary names what an allowance measures, not who owns it: the
          // provider names belong to the per-upstream view, where they are the
          // row labels. Here a wallet is just an amount.
          const shown = list.slice(0, 2).map(wallet => wallet.balance).join(' · ')
          rows.push({
            name: pickText('余额', 'Balance'),
            left: null,
            percent: null,
            state: shown + (list.length > 2 ? pickText(' 等 ' + list.length + ' 项', ' (+' + list.length + ' items)') : ''),
            title: list.map(wallet => wallet.balance).join('\n'),
          })
        }
        return rows
      }
      /**
       * One row per upstream in a routing group: that upstream's own allowance,
       * pooled across its accounts.
       *
       * This is the shape the gateway console lists (`Trae CN（2 个账号）…`): a
       * group spreads over several upstreams, so a single figure would have to
       * pick one of them. The figure is the weighted mean of that upstream's
       * windows, weighted by each window's limit, exactly as the group summary
       * averages within a dimension — only here the split is by upstream.
       */
      function providerRows(windows, memberAccounts) {
        const buckets = new Map()
        const wallets = new Map()
        for (const entry of windows) {
          const info = entry.rawWindow === null ? null : windowInfo(entry.rawWindow)
          if (info === null || !info.shared || info.remainingPct === null) {
            // A wallet (or a refusal) has no scale to weigh: it is an amount,
            // and it belongs in the list beside the percentages.
            const balance = asText(entry.balance)
            const error = asText(entry.error)
            if (balance === '' && error === '') continue
            const known = wallets.get(entry.owner)
            if (known === undefined) wallets.set(entry.owner, { name: entry.ownerName || entry.owner, balance: balance, error: error })
            else {
              if (known.balance === '') known.balance = balance
              if (known.error === '') known.error = error
            }
            continue
          }
          const remainingPct = info.remainingPct
          let bucket = buckets.get(entry.owner)
          if (bucket === undefined) {
            bucket = { weight: 0, weighted: 0, used: 0, count: 0, tightest: null, name: entry.ownerName || entry.owner }
            buckets.set(entry.owner, bucket)
          }
          const limit = asNum(info.limit)
          const weight = limit !== null && limit > 0 ? limit : 1
          bucket.weight += weight
          bucket.weighted += remainingPct * weight
          bucket.count += 1
          if (remainingPct <= 0) bucket.used += 1
          if (bucket.tightest === null || remainingPct < bucket.tightest) bucket.tightest = remainingPct
        }
        // An upstream with only a wallet still belongs in the list: it is one of
        // the group's members, and its money is the reader's money.
        for (const [provider, wallet] of wallets) {
          if (buckets.has(provider)) continue
          buckets.set(provider, { weight: 0, weighted: 0, used: 0, count: 0, name: wallet.name, wallet: wallet })
        }
        const rows = []
        for (const [provider, bucket] of buckets) {
          const accounts = memberAccounts.get(provider)
          const who = accounts !== null && accounts !== undefined && accounts > 0
            ? pickText(accounts + ' 个账号', accounts + (accounts === 1 ? ' account' : ' accounts'))
            : ''
          const wallet = bucket.wallet
          if (bucket.weight <= 0) {
            if (wallet === undefined) continue
            const text = wallet.balance !== ''
              ? pickText('余额 ', 'Balance ') + wallet.balance
              : (wallet.error !== '' ? wallet.error : pickText('无额度数据', 'No allowance data'))
            rows.push({
              name: bucket.name,
              left: null,
              percent: null,
              state: text + (who !== '' ? ' · ' + who : ''),
              title: bucket.name + (who !== '' ? ' · ' + who : '') + ' · ' + text,
            })
            continue
          }
          const mean = Math.max(0, Math.min(100, bucket.weighted / bucket.weight))
          const meanShown = Math.round(mean * 10) / 10
          // The figure a reader needs is the tightest window: that is what
          // gates the upstream, and it is what the console gates it on. A
          // weighted mean can read as a healthy green bar while the account
          // that pays for the requests is spent.
          const tightest = bucket.tightest === null ? mean : bucket.tightest
          const shown = Math.round(tightest * 10) / 10
          const money = wallet !== undefined && wallet.balance !== '' ? pickText(' · 余额 ', ' · Balance ') + wallet.balance : ''
          rows.push({
            name: bucket.name,
            left: tightest,
            percent: tightest,
            state: pickText(
              '剩余 ' + (Number.isInteger(shown) ? shown : shown.toFixed(1)) + '%' + (bucket.used > 0 ? ' · 用尽' : '') + (who !== '' ? ' · ' + who : '') + money,
              (Number.isInteger(shown) ? shown : shown.toFixed(1)) + '% left' + (bucket.used > 0 ? ' · used up' : '') + (who !== '' ? ' · ' + who : '') + money,
            ),
            title: pickText(
              bucket.name + ' · ' + bucket.count + ' 项' + (who !== '' ? ' / ' + who : '') + ' · 最紧窗口剩余 ' + shown + '%（加权 ' + meanShown + '%）' + (money === '' ? '' : money),
              bucket.name + ' · ' + bucket.count + ' items' + (who !== '' ? ' / ' + who : '') + ' · tightest window left ' + shown + '% (weighted ' + meanShown + '%)' + (money === '' ? '' : money),
            ),
          })
        }
        return rows.sort((a, b) => (a.left === null ? 999 : a.left) - (b.left === null ? 999 : b.left))
      }

      /**
       * What the group's own upstreams can still do.
       *
       * A routing group is a set of upstreams that answer for one model, so the
       * question the reader has is not "how much is left in the gateway" but
       * "can any of them still serve this model". Each member is counted from
       * the allowance data: one whose account the gateway could not read
       * (余额不足, 额度用尽, 401) cannot serve it, one whose windows are all
       * used up cannot either, and one that still has a window left or a
       * balance can.
       */
      function groupStatus(group, inGroup, memberAccounts, modelId) {
        const id = asText(modelId)
        const tail = id.slice(id.lastIndexOf('/') + 1).toLowerCase()
        const rows = []
        const seenProviders = new Set()
        for (const member of asArray(asObject(group).members).map(asObject).filter(memberEnabled)) {
          const provider = asText(member.provider)
          // One upstream can answer for several models in the same group (raccoon
          // holds two here). It is still one upstream: counting each member entry
          // reported 14 upstreams out of 13 and doubled a usable one.
          if (seenProviders.has(provider)) continue
          seenProviders.add(provider)
          const own = inGroup.filter(entry => entry.owner === provider)
          // One upstream can hold several accounts, and each account is judged
          // on its own: an upstream with one spent account and one usable one
          // can still answer.
          const accounts = new Map()
          for (const entry of own) {
            // One account per user; a card without a user is one account of
            // that upstream, so all of its windows belong together. Splitting
            // them made a spent window look like a spare one.
            const key = asText(entry.user)
            if (!accounts.has(key)) accounts.set(key, { windows: [], balance: '', error: '' })
            const account = accounts.get(key)
            if (asText(entry.balance) !== '') account.balance = asText(entry.balance)
            if (asText(entry.error) !== '') account.error = asText(entry.error)
            if (entry.rawWindow === null) continue
            const info = windowInfo(entry.rawWindow)
            // A window names the models it covers; one that covers other
            // models says nothing about this one.
            if (!windowCoversModel(entry.rawWindow, id, tail)) continue
            account.windows.push(info)
          }
          let usable = 0
          let spent = 0
          let failed = 0
          let money = 0
          let error = ''
          for (const account of accounts.values()) {
            if (account.error !== '') {
              failed += 1
              if (error === '') error = account.error
              continue
            }
            const left = account.windows.filter(info => info.shared && info.remainingPct !== null && info.remainingPct > 0)
            const gone = account.windows.filter(info => info.shared && info.remainingPct !== null && info.remainingPct <= 0)
            if (account.balance !== '') money += 1
            // The tightest window is the one that gates an account, exactly as
            // the console gates it: an upstream whose 7-day window is spent
            // cannot answer for the model until that window renews, however
            // much of its monthly allowance is left.
            if (gone.length > 0) spent += 1
            else if (left.length > 0 || account.balance !== '') usable += 1
          }
          const state = usable > 0 || money > 0 ? '可用' : failed > 0 || spent > 0 ? '用尽' : '无数据'
          rows.push({
            provider: provider,
            name: asText(member.name) || provider,
            accounts: memberAccounts.has(provider) ? memberAccounts.get(provider) : null,
            ready: member.ready !== false,
            state: state,
            usable: usable,
            spent: spent,
            failed: failed,
            balance: own.length === 0 ? '' : [...accounts.values()].map(account => account.balance).filter(text => text !== '').join(' · '),
            error: error,
          })
        }
        return {
          rows: rows,
          total: rows.length,
          usable: rows.filter(row => row.state === '可用').length,
          spent: rows.filter(row => row.state === '用尽').length,
          unknown: rows.filter(row => row.state === '无数据').length,
        }
      }

      /**
       * Whether a window covers the model in question.
       *
       * The gateway names the models a window is for (`forModels`); a window
       * that covers other models says nothing about this one, and counting it
       * would call an upstream spent over another model's window.
       */
      function windowCoversModel(rawWindow, modelId, tail) {
        const list = asArray(asObject(rawWindow).forModels).map(text => asText(text).toLowerCase())
        if (list.length === 0) return true
        // Without a model to judge by, every window is taken as covering it.
        if (asText(modelId) === '') return true
        const id = asText(modelId).toLowerCase()
        return list.some(name => name === id || name === tail || (name === 'auto' && id.indexOf('auto/') === 0))
      }

      // A routing group's member is counted only when the gateway enables it:
      // `providerOff` is the gateway's own off switch, and `ready === false`
      // marks a member that cannot serve (older hosts send ready without
      // providerOff). Disabled members are neither upstream count nor quota.
      const memberEnabled = rawMember => {
        const member = asObject(rawMember)
        if (asText(member.provider) === '') return false
        if (member.providerOff === true) return false
        if (member.ready === false) return false
        return true
      }

      const tipWindows = (source, want, options) => {
        const rows = []
        const windows = []
        const source0 = asObject(source)
        // `budgetLine` reads both places, so the card does too: the per-account cards when the
        // gateway reported them, and the flat limits when it did not.
        for (const rawCard of asArray(source0.cards)) {
          const card = asObject(rawCard)
          const cardOwner = asText(card.provider) || asText(card.name)
          const cardName = asText(card.name) || cardOwner
          for (const rawAccount of accountsOf(card)) {
            const account = asObject(rawAccount)
            const list = asArray(account.windows)
            for (const rawWindow of list) {
              windows.push({
                rawWindow: rawWindow,
                owner: cardOwner,
                ownerName: cardName,
                user: asText(account.user),
                error: asText(account.error),
                balance: asText(account.balance),
              })
            }
            // An account that has a wallet but no window is an allowance too:
            // the console draws it as one line of its own, and dropping it here
            // is how "there is money left" turned into "nothing left".
            if (list.length === 0 && (asText(account.balance) !== '' || asText(account.error) !== '')) {
              windows.push({
                rawWindow: null,
                owner: cardOwner,
                ownerName: cardName,
                user: asText(account.user),
                error: asText(account.error),
                balance: asText(account.balance),
              })
            }
          }
        }
        for (const rawLimit of asArray(source0.limits)) windows.push({ rawWindow: rawLimit, owner: '', ownerName: '' })
        if (source0.limit !== null && typeof source0.limit === 'object') windows.push({ rawWindow: source0.limit, owner: '', ownerName: '' })
        // A routing-group model: show the group, either as one summary or one line
        // per member upstream, per the reader's setting.
        const group = asObject(asObject(options).group)
        const groupView = asText(asObject(options).view) === 'provider' ? 'provider' : 'whole'
        const groupMembers = asArray(group.members).map(asObject).filter(memberEnabled)
        const memberProviders = new Set(groupMembers.map(member => asText(member.provider)).filter(id => id !== ''))
        const memberAccounts = new Map()
        for (const member of groupMembers) {
          const id = asText(member.provider)
          if (id !== '' && !memberAccounts.has(id)) memberAccounts.set(id, asNum(member.accounts))
        }
        const inGroup = memberProviders.size >= 2 ? windows.filter(entry => memberProviders.has(entry.owner)) : []
        // A routing group is this model's own scope, even when the gateway
        // holds no allowance for it yet. Falling back to the whole gateway
        // answers with another model's quota — which is how a model with no
        // allowance left was shown a full 额度(token).
        if (memberProviders.size >= 2) {
          const status = groupStatus(group, inGroup, memberAccounts, asText(asObject(options).modelId))
          if (groupView === 'provider') {
            return { rows: providerRows(inGroup, memberAccounts), scoped: true, label: asText(group.name), summary: false, status: status }
          }
          return { rows: dimensionRows(inGroup), scoped: false, label: '', summary: true, status: status }
        }
        const mine = asText(want) === '' ? [] : windows.filter(entry => entry.owner === asText(want))
        const scoped = mine.length > 0
        const scopeName = scoped ? (mine[0].ownerName || asText(want)) : ''
        // A model whose own upstream holds no allowance card — a routing group
        // spreads over whichever upstream answers — has no single provider to
        // name. Listing the gateway's four tightest windows then reads as "your
        // model is used up" while every one of them belongs to another provider.
        // What is honest is the whole gateway summarised by what each allowance
        // actually measures: one row per dimension.
        if (!scoped) return { rows: dimensionRows(windows), scoped: false, label: '', summary: true }
        for (const entry of mine) {
          const rawWindow = entry.rawWindow
          // A directly served upstream may report only a wallet (no window):
          // that is money left, not an empty allowance row.
          if (rawWindow === null) {
            const balance = asText(entry.balance)
            const error = asText(entry.error)
            if (balance !== '' || error !== '') {
              rows.push({
                name: balance !== '' ? pickText('余额', 'Balance') : pickText('额度', 'Allowance'),
                left: null,
                percent: null,
                state: balance !== '' ? balance : error,
              })
            }
            continue
          }
          const info = windowInfo(rawWindow)
          const usedPct = asNum(info.usedPct)
          const remainingPct = asNum(info.remainingPct)
          const left = remainingPct === null ? (usedPct === null ? 100 : 100 - usedPct) : remainingPct
          rows.push({
            name: asText(info.label) || asText(asObject(rawWindow).name) || pickText('额度', 'Allowance'),
            percent: Math.max(0, Math.min(100, left)),
            left: Math.max(0, Math.min(100, left)),
            // Both the judgement and the words come from the console: a window is used up when
            // the gateway's own remaining figure says so, and the line is the console's own
            // `quotaText(window)` — which lives in the page's scope, so it is used when that
            // page has loaded and mirrored here only as a fallback.
            state: (() => {
              const remaining = asNum(info.remaining)
              if (remainingPct !== null && remainingPct <= 0) return tipWords('Used up')
              if (remainingPct === null && remaining !== null && remaining <= 0) return tipWords('Used up')
              if (typeof window.quotaText === 'function') {
                try {
                  const text = String(window.quotaText(rawWindow))
                  if (text !== '') return text
                } catch (error) { /* the page's own helper refused this row */ }
              }
              const used = asNum(asObject(rawWindow).used)
              const limitNum = asNum(asObject(rawWindow).limit)
              if (used !== null && limitNum !== null && limitNum > 0) {
                return used >= limitNum ? tipWords('Used up') : pickText('已用 ', 'Used ') + Math.round(Math.min(100, (used / limitNum) * 100)) + '%'
              }
              return asText(asObject(rawWindow).display) || pickText('暂无额度数据', 'No allowance data')
            })(),
          })
        }
        return { rows: rows.sort((left, right) => left.left - right.left).slice(0, 4), scoped: scoped, label: scopeName }
      }
      // A test seam: the card's pure parts, so they can be driven without a
      // browser. The card itself is drawn on document.body, which no headless
      // run has — the numbers it shows do not need one.
      if (typeof window !== 'undefined' && window !== null) {
        window.__dshMagpieQuota = {
          tipWindows: tipWindows,
          groupForModel: groupForModel,
          dimensionRows: dimensionRows,
          providerRows: providerRows,
          windowInfo: windowInfo,
        }
      }
      /**
       * Whether the composer's own picker is open around this label.
       *
       * The picker states its own state, so it is read from there instead of
       * guessed from a class: the trigger carries `aria-haspopup="menu"` and
       * `aria-expanded`. While it is open the card is not drawn at all — the
       * picker (and the 推理等级 submenu inside it) opens right where the card
       * sits, and a card on top of the control the reader just reached for is
       * worse than no card.
       */
      const pickerOpen = node => {
        for (let n = node; n && n !== document.body; n = n.parentElement) {
          if (typeof n.getAttribute !== 'function') continue
          if (n.getAttribute('aria-haspopup') === 'menu' && n.getAttribute('aria-expanded') === 'true') return true
        }
        return false
      }
      /** The day's usage, for the footnote under the allowance rows. */
      function tipUsage(source) {
        const usage = asObject(asObject(source).usage)
        let bucket = asObject(usage.today)
        if (Object.keys(bucket).length === 0) bucket = asObject(usage['24h'])
        if (Object.keys(bucket).length === 0) {
          const keys = Object.keys(usage)
          if (keys.length > 0) bucket = asObject(usage[keys[0]])
        }
        const pick = (...names) => {
          for (const name of names) {
            const value = asNum(bucket[name])
            if (value !== null) return value
          }
          return null
        }
        const input = pick('input', 'inputTokens', 'prompt')
        const output = pick('output', 'outputTokens', 'completion')
        const cacheRead = pick('cacheRead', 'cache_read')
        const cacheWrite = pick('cacheWrite', 'cache_write')
        const cost = pick('cost', 'totalCost')
        const calls = pick('calls', 'requests')
        const cache = (cacheRead === null ? 0 : cacheRead) + (cacheWrite === null ? 0 : cacheWrite)
        const total = (input === null ? 0 : input) + (output === null ? 0 : output) + cache
        if (total <= 0 && cost === null && calls === null) return null
        return { total: total, input: input, output: output, cache: cache, cost: cost, calls: calls }
      }

      // The card is drawn after the routing groups arrive: a group model
      // whose membership is not known yet would answer with the whole
      // gateway's allowances — another model's quota. The run counter keeps
      // the newest hover and drops the ones that were overtaken.
      let tipRun = 0
      const placeTip = async event => {
        const run = ++tipRun
        for (const stale of document.querySelectorAll(tipSelector)) stale.remove()
        if (title === '' || pickerOpen(event.currentTarget)) return
        // Kept for later: the node may be replaced by a re-render while the
        // routing groups are on their way.
        const target = event.currentTarget
        const box = target.getBoundingClientRect()
        // Which windows this card may show is settled before anything is drawn: the
        // model's own upstream when the gateway holds a card for it, the whole
        // gateway otherwise (see tipWindows).
        const groups = await loadRouteGroups(gateway === null ? '' : gateway.id)
        if (run !== tipRun) return
        const groupDoc = groupForModel(groups, upstream, modelId, routingGroup)
        const groupView = asText(status.groupQuotaView) === 'provider' ? 'provider' : 'whole'
        const scope = tipWindows(quota, upstream, { group: groupDoc, view: groupView, modelId: modelId })
        const scopedName = scope.label
        const card = document.createElement('div')
        card.className = 'dsh-magpie-tip is-portal'
        // head: the summary, then the pills the answer itself carries
        const head = document.createElement('div')
        head.className = 'dsh-magpie-tip-head'
        const name = document.createElement('b')
        name.textContent = title.split('\n')[0]
        head.append(name)
        const pills = document.createElement('span')
        pills.className = 'dsh-magpie-pills'
        const key = asText(asObject(quota).key) || asText(asObject(quota).name)
        const headline = asText(title.split('\n')[0]).toLowerCase()
        // The scope rides first: it names the provider these windows belong to, so a
        // card scoped to one upstream cannot be read as the whole gateway's, and a
        // card that fell back to the whole gateway says nothing rather than guessing.
        for (const pillText of [scopedName, key, asText(asObject(quota).gatewayVersion) === '' ? '' : 'v' + asText(asObject(quota).gatewayVersion)]) {
          // the gateway's name is already the head; a pill would only repeat it
          if (pillText === '' || headline.includes(pillText.toLowerCase())) continue
          const pill = document.createElement('span')
          pill.className = 'dsh-magpie-pill'
          pill.textContent = pillText
          pills.append(pill)
        }
        if (pills.children.length > 0) head.append(pills)
        card.append(head)
        // A routing group: how many of its upstreams can still answer for this
        // model. The rows below are allowances; this is whether the model can
        // be served at all — "剩余 100%" on its own never said that.
        // Named apart from the host's `status` on purpose: this function is
        // async now (it waits for the routing groups), and a `const` declared
        // later in the same block would still be in its temporal dead zone
        // when the continuation runs — "Cannot access 'status' before
        // initialization", and no card at all.
        const groupState = asObject(scope.status)
        const statusTotal = asNum(groupState.total)
        if (statusTotal !== null && statusTotal > 0) {
          const line = document.createElement('div')
          const usable = asNum(groupState.usable) || 0
          const spent = asNum(groupState.spent) || 0
          const unknown = asNum(groupState.unknown) || 0
          line.className = 'dsh-magpie-tip-status' + (usable > 0 ? ' is-ok' : ' is-low')
          const bits = [pickText(statusTotal + ' 家上游', statusTotal + (statusTotal === 1 ? ' upstream' : ' upstreams'))]
          if (usable > 0) bits.push(pickText('可用 ' + usable, 'usable ' + usable))
          if (spent > 0) bits.push(pickText('用尽 ' + spent, 'used up ' + spent))
          if (unknown > 0) bits.push(pickText('无数据 ' + unknown, 'no data ' + unknown))
          line.textContent = bits.join(' · ')
          line.title = pickText('这个模型的路由组成员里，还有几家上游能接单', 'How many upstreams in this model\'s routing group can still serve requests')
          card.append(line)
        }
        // rows: a window's name and state, then its bar — the reference's layout
        for (const window of scope.rows) {
          const row = document.createElement('div')
          row.className = 'dsh-magpie-tip-row'
          const line = document.createElement('div')
          line.className = 'dsh-magpie-tip-line'
          const label = document.createElement('span')
          label.textContent = window.name
          const state = document.createElement('span')
          state.className = 'dsh-magpie-tip-state'
          state.textContent = window.state
          line.append(label, state)
          // A wallet has no scale: there is nothing to fill a bar with, and a
          // bar at 0% would read as "nothing left" when the money is there.
          if (window.left !== null && window.left !== undefined) {
            const track = document.createElement('span')
            track.className = 'dsh-magpie-tip-track'
            const fill = document.createElement('i')
            fill.className = window.left > 30 ? 'is-ok' : window.left > 10 ? 'is-warn' : 'is-low'
            // The bar shows what the row states: the share still left.
            const width = asNum(window.percent)
            fill.style.width = Math.max(0, Math.min(100, width === null ? 0 : width)).toFixed(1) + '%'
            track.append(fill)
            row.append(line, track)
          } else {
            row.append(line)
          }
          // The dimension rows carry their detail (window count, upstream count,
          // exact weighted mean) on the native title, where it costs no space.
          if (asText(window.title) !== '') row.title = asText(window.title)
          card.append(row)
        }
        // The day's usage, as a quiet footnote under the rows.
        const dayUsage = tipUsage(quota)
        if (dayUsage !== null) {
          const box = document.createElement('div')
          box.className = 'dsh-magpie-tip-usage'
          // No heading: the two lines say what they are, and a title only took
          // space above them.
          const line1 = document.createElement('div')
          line1.className = 'dsh-magpie-tip-usage-line'
          line1.append(pickText('今天：', 'Today: '))
          const total = document.createElement('b')
          total.textContent = fmtCount(dayUsage.total)
          line1.append(total, ' token ')
          const parts = []
          if (dayUsage.input !== null) parts.push(pickText('输入 ', 'In ') + fmtCount(dayUsage.input))
          if (dayUsage.output !== null) parts.push(pickText('输出 ', 'Out ') + fmtCount(dayUsage.output))
          if (dayUsage.cache > 0) parts.push(pickText('缓存 ', 'Cache ') + fmtCount(dayUsage.cache))
          if (parts.length > 0) {
            const dim = document.createElement('span')
            dim.className = 'dsh-magpie-tip-usage-dim'
            dim.textContent = pickText('（' + parts.join(' · ') + '）', '(' + parts.join(' · ') + ')')
            line1.append(dim)
          }
          box.append(line1)
          const line2 = document.createElement('div')
          line2.className = 'dsh-magpie-tip-usage-line'
          if (dayUsage.cost !== null) {
            const cost = document.createElement('span')
            cost.className = 'dsh-magpie-tip-usage-cost'
            cost.textContent = '≈$' + (dayUsage.cost >= 1 ? dayUsage.cost.toFixed(2) : dayUsage.cost.toFixed(3))
            line2.append(cost)
          }
          if (dayUsage.calls !== null) {
            const calls = document.createElement('span')
            calls.className = 'dsh-magpie-tip-usage-dim'
            calls.textContent = (dayUsage.cost !== null ? ' · ' : '') + pickText(fmtCount(dayUsage.calls) + ' 个请求', fmtCount(dayUsage.calls) + (dayUsage.calls === 1 ? ' call' : ' calls'))
            line2.append(calls)
          }
          if (line2.childNodes.length > 0) box.append(line2)
          card.append(box)
        }
        document.body.append(card)
        // Measured only once it is in the document: offsetHeight is 0 on a detached
        // node, which is how the old fixed-side placement ended up pinned to the top
        // edge and covering the trigger.
        const GAP = 8
        const EDGE = 8
        const width = card.offsetWidth
        const height = card.offsetHeight
        const roomAbove = box.top - GAP - EDGE
        const roomBelow = window.innerHeight - box.bottom - GAP - EDGE
        // Above by default (the composer sits near the bottom), flipped below when
        // above cannot hold the card and below can. When neither side fits, the
        // roomier one wins, so the card is merely clipped by the viewport edge
        // instead of retracting from the top edge back over the trigger.
        const below = roomAbove >= height
          ? false
          : roomBelow >= height
            ? true
            : roomBelow > roomAbove
        card.classList.toggle('is-below', below)
        const left = Math.max(EDGE, Math.min(window.innerWidth - width - EDGE, box.left))
        const rawTop = below ? box.bottom + GAP : box.top - height - GAP
        const top = Math.max(EDGE, Math.min(window.innerHeight - height - EDGE, rawTop))
        card.style.left = Math.round(left) + 'px'
        card.style.top = Math.round(top) + 'px'
        // The pointer may have left while the routing groups were on their
        // way (and a re-render may have replaced the node it came from): a
        // card nobody is pointing at is worse than no card.
        const stillWanted = typeof target.matches === 'function'
          ? target.matches(':hover') || document.activeElement === target || target.contains(document.activeElement)
          : true
        if (!stillWanted || target.isConnected === false) card.remove()
      }
      const dropTip = () => {
        // The run counter is deliberately NOT bumped here: the pointer leaving
        // is not a reason to cancel a card that is already on its way — the
        // card checks the pointer itself once it is drawn. Bumping it here
        // killed every card whose drawing was still waiting for the routing
        // groups (a blur from a re-render was enough).
        for (const card of document.querySelectorAll(tipSelector)) card.remove()
      }
      return h(
        'span',
        // No `title`: the browser's native bubble would appear next to the card and it is
        // the unstyled box people were seeing. `aria-label` keeps the text for screen
        // readers without drawing anything.
        // onClick drops the card: pressing the trigger opens the picker right where
        // the card sits, and the trigger keeps focus afterwards, so neither
        // mouseleave nor blur arrives to take it away.
        {
          className: 'dsh-magpie-label',
          'aria-label': title,
          onMouseEnter: allowTip ? placeTip : undefined,
          onMouseLeave: allowTip ? dropTip : undefined,
          onFocus: allowTip ? placeTip : undefined,
          onBlur: allowTip ? dropTip : undefined,
          onClick: allowTip ? dropTip : undefined,
        },
        h('span', { className: 'dsh-magpie-label-dot' + tone, 'aria-hidden': 'true' }),
        h('span', { className: 'dsh-magpie-label-name' }, name),
      )
    }
    //#endregion
    //#region models page card
    /**     * The card Settings → Models shows for one Magpie provider.     *     * That page lists one card per directory row, and the directory is the     * host's own `registerConfigurableProviders`. In v2 the host declares one     * configurable provider per gateway, so the card is dispatched for a     * `dsh-magpie-<id>` row: it resolves that row and reports only it. When the     * dispatch carries no row of ours (a stale registration, or the single plain     * id of the old contract) it falls back to a summary of the whole list,     * which is still the honest answer to "what is Magpie here?".     *     * Its job is a placeholder with an honest state: where the gateway is,     * whether the key is in, how many models it serves, and one button that     * leads to the page where all of it is edited.     */
    function MagpieProviderCard(props) {
      react.useEffect(() => {
        ensureStyles()
      }, [])
      react.useEffect(() => {
        if (store.getSnapshot().status === null) void store.loadStatus()
      }, [])
      const snapshot = useStore()
      useDshLanguage()
      const status = asObject(snapshot.status)
      const provider = asObject(props.provider)
      const providerId = asText(provider.id)
      const gateways = gatewayRows(status)
      let row = null
      for (const cand of gateways) {
        if (providerId !== '' && providerIdOf(cand) === providerId) {
          row = cand
          break
        }
      }
      // One gateway means every Magpie card belongs to it, whatever id the host
      // dispatched with; with several, a card must find its own row or summarise.
      if (row === null && gateways.length === 1) row = gateways[0]
      const openSettings = () => {
        // The page's own editor owns the row; this is a shortcut to the plugin
        // page, which can edit every field including the ones this card only
        // reports.
        try {
          const open = window.__DSH_OPEN_SETTINGS__
          if (typeof open === 'function') {
            open(NS)
            return
          }
        } catch (error) {
          console.warn('dsh-magpie: 无法跳转设置页', error)
        }
        console.warn('dsh-magpie: 请打开 设置 → Magpie 网关')
      }
      if (row === null) {
        const on = gateways.filter(cand => cand.enabled !== false).length
        return h(
          'div',
          { className: 'dsh-magpie-card' + (gateways.length > 0 ? ' dsh-magpie-card-ok' : ' dsh-magpie-card-warn') },
          h(
            'div',
            { className: 'dsh-magpie-card-head' },
            h('span', { className: 'dsh-magpie-card-title' }, pickText('Magpie 网关', 'Magpie Gateway')),
            h(
              'span',
              { className: 'dsh-magpie-card-state' },
              gateways.length === 0
                ? pickText('未配置', 'Not configured')
                : pickText(gateways.length + ' 个网关 · 已启用 ' + on, gateways.length + (gateways.length === 1 ? ' gateway' : ' gateways') + ' · ' + on + ' enabled'),
            ),
          ),
          h(
            'div',
            { className: 'dsh-magpie-card-body' },
            gateways.length === 0
              ? pickText('还没有配置任何网关。', 'No gateways configured yet.')
              : pickText(
                '每个启用的网关是一个独立供应商，在模型选择器里显示为「Magpie-网关名称」。在「设置 → Magpie 网关」里新增、编辑或停用。',
                'Each enabled gateway is a separate provider shown in the model picker as "Magpie-<gateway>". Add, edit or disable them in Settings → Magpie Gateway.',
              ),
          ),
          gateways.length === 0
            ? null
            : h(
              'div',
              { className: 'dsh-magpie-list' },
              gateways.map(cand => {
                const enabled = cand.enabled !== false
                const counts = asObject(cand.counts)
                return h(
                  'div',
                  { className: 'dsh-magpie-row' + (enabled ? '' : ' is-off'), key: asText(cand.id) },
                  h(
                    'span',
                    { className: 'dsh-magpie-row-main' },
                    h('span', { className: 'dsh-magpie-row-name' }, displayNameOf(cand)),
                    h(
                      'span',
                      { className: 'dsh-magpie-row-sub' },
                      asNum(counts.total) === null
                        ? pickText('模型 —', 'Models —')
                        : pickText('模型 ' + fmtCount(counts.total) + ' · 已显示 ' + fmtCount(counts.visible), 'Models ' + fmtCount(counts.total) + ' · shown ' + fmtCount(counts.visible)),
                    ),
                  ),
                  h('span', { className: 'dsh-magpie-tag' }, enabled ? pickText('已启用', 'Enabled') : pickText('已停用', 'Disabled')),
                )
              }),
            ),
          h('button', { type: 'button', className: 'dsh-magpie-button', onClick: openSettings }, pickText('打开 Magpie 网关设置', 'Open Magpie Gateway settings')),
        )
      }
      const enabled = row.enabled !== false
      const counts = asObject(row.counts)
      const lines = [[pickText('供应商', 'Provider'), providerIdOf(row)]]
      if (asText(row.baseUrl) !== '') lines.push([pickText('地址', 'Address'), asText(row.baseUrl)])
      lines.push([pickText('模型', 'Models'), asNum(counts.total) === null ? '—' : pickText(fmtCount(counts.total) + ' 个', fmtCount(counts.total))])
      lines.push([pickText('密钥', 'Key'), row.keyConfigured === true ? pickText('已配置', 'Configured') : pickText('未配置', 'Not configured')])
      if (asText(row.lastError) !== '') lines.push([pickText('错误', 'Error'), asText(row.lastError)])
      return h(
        'div',
        { className: 'dsh-magpie-card' + (enabled ? ' dsh-magpie-card-ok' : ' dsh-magpie-card-warn') },
        h(
          'div',
          { className: 'dsh-magpie-card-head' },
          h('span', { className: 'dsh-magpie-card-title' }, displayNameOf(row)),
          h(
            'span',
            { className: 'dsh-magpie-card-state' },
            !enabled ? pickText('已停用', 'Disabled') : asText(row.lastError) !== '' ? pickText('有错误', 'Error') : pickText('已连接', 'Connected'),
          ),
        ),
        h(
          'div',
          { className: 'dsh-magpie-card-body' },
          enabled
            ? pickText(
              '网关模型已注册到模型选择器，可在这里或 Magpie 网关设置页按标签页调整显隐与顺序。',
              'Gateway models are registered in the model picker; adjust visibility and order per tab here or on the Magpie Gateway settings page.',
            )
            : pickText('该网关已停用：配置保留，但不会注册进 DSH 的模型选择器。', 'This gateway is disabled: its configuration is kept, but it is not registered in the DSH model picker.'),
        ),
        h(
          'div',
          { className: 'dsh-magpie-card-meta' },
          lines.map(([label, value]) =>
            h(
              'div',
              { className: 'dsh-magpie-card-meta-row', key: label },
              h('span', { className: 'dsh-magpie-card-meta-label' }, label),
              h('span', { className: 'dsh-magpie-card-meta-value' }, value),
            )),
        ),
        h(
          'button',
          { type: 'button', className: 'dsh-magpie-button', onClick: openSettings },
          enabled ? pickText('打开 Magpie 网关设置', 'Open Magpie Gateway settings') : pickText('去启用或修改该网关', 'Enable or edit this gateway'),
        ),
      )
    }
    //#endregion
    //#region sidebar action
    /**
     * The sidebar icon for the gateway panel.
     *
     * `sidebar.panellist` owns the row and its label; what a registrant supplies
     * is the icon, sized by the owner (`size`) and told whether the panel is
     * selected (`active`). It must therefore draw nothing but the mark.
     */
    function MagpieConsoleIcon(props) {
      const size = asNum(props.size) || 18
      return h(
        'span',
        {
          className: 'dsh-magpie-panel-icon' + (props.active === true ? ' dsh-magpie-panel-icon-active' : ''),
          style: { width: size + 'px', height: size + 'px' },
          'aria-hidden': 'true',
        },
        h(
          'svg',
          { viewBox: '0 0 24 24', width: size, height: size, focusable: 'false' },
          h('path', {
            d: 'M4 15.5c0-2.4 1.6-4.4 3.9-5.1L9.6 4h2.2l.9 3.1 3.2 1.5-2.6.7 2.2 2.6c1.9.5 3.3 1.9 3.9 3.6l1.6.4-2.3 1.6c-.7 2.3-2.9 3.9-5.4 3.9-1.3 0-2.5-.4-3.5-1.2L4 22l1.6-4.1C4.6 17.1 4 16.4 4 15.5Z',
            fill: 'currentColor',
          }),
        ),
      )
    }

    /**
     * The gateway panel: a rail of gateways on the left, one gateway's detail on
     * the right.
     *
     * A rail rather than a stack because the panel's content is now tall — a
     * detail view with five numbers, a model table and provider cards never fits
     * beside another gateway. Reading down one gateway at a time is also what the
     * console does.
     */
  // The console usage page, mounted inside the panel.
  //
  // Everything the page needs is evaluated in ONE function scope: the globals it expects
  // (generated in tools/page-globals.js and shipped as lib/usage-globals.js), a minimal
  // kernel that hands it a page slot, and an api() that goes through the host bridge.
  // Nothing is written to the app's own globals.
  const USAGE_CSS_ID = 'dsh-magpie-usage-css'
  // The vendored assets are a singleton downloaded once per window; the compiled
  // runner factory is a pure function of that bundle, so it is cached by identity.
  const usageCompiledRunners = new WeakMap()
  let usageVendorPromise = null
  let usageBundle = null
  function loadUsageVendor() {
    if (usageVendorPromise === null) {
      usageVendorPromise = call('vendorBundle').catch(error => {
        usageVendorPromise = null
        throw error
      })
    }
    return usageVendorPromise
  }

  function usageRunnerSource(bundle) {
    const head = [
      '"use strict";',
      // Timers and observers the ported console page creates are tracked in this
      // scope so dispose() can stop them; otherwise the old page keeps polling
      // through its old bridge and paints into the next gateway's DOM (shared ids).
      'var __mpIntervals = new Set(); var __mpTimeouts = new Set(); var __mpFrames = new Set(); var __mpObservers = [];',
      // app.js declares this overview summary; without it page.js writes it to window
      // and the next gateway's mount renders the previous gateway's numbers.
      'var usage = null;',
      'function setInterval(fn, ms) { var id = window.setInterval(fn, ms); __mpIntervals.add(id); return id; }',
      'function clearInterval(id) { __mpIntervals.delete(id); window.clearInterval(id); }',
      'function setTimeout(fn, ms) {',
      '  var rest = Array.prototype.slice.call(arguments, 2);',
      '  var id = window.setTimeout(function () { __mpTimeouts.delete(id); if (typeof fn === "function") fn.apply(window, rest); }, ms);',
      '  __mpTimeouts.add(id);',
      '  return id;',
      '}',
      'function clearTimeout(id) { __mpTimeouts.delete(id); window.clearTimeout(id); }',
      'function requestAnimationFrame(fn) { if (typeof window.requestAnimationFrame !== "function") return setTimeout(fn, 16); var id = window.requestAnimationFrame(fn); __mpFrames.add(id); return id; }',
      'function cancelAnimationFrame(id) { __mpFrames.delete(id); if (typeof window.cancelAnimationFrame === "function") window.cancelAnimationFrame(id); }',
      'var __mpRealMutationObserver = window.MutationObserver;',
      'function MutationObserver(cb) {',
      '  if (typeof __mpRealMutationObserver !== "function") return { observe: function () {}, disconnect: function () {}, takeRecords: function () { return []; } };',
      '  var observer = new __mpRealMutationObserver(cb);',
      '  __mpObservers.push(observer);',
      '  return observer;',
      '}',
      'if (__mpRealMutationObserver) MutationObserver.prototype = __mpRealMutationObserver.prototype;',
      bundle.globals || '',
      'var __bridge = arguments[0]; var __lang = arguments[1]; var __strings = arguments[2];',
      'window.__magpieLang = __lang;',
      'window.__magpieStrings = window.__magpieStrings || {};',
      // __strings carries the plugin's zh-only extra words (lib/vendor/i18n-extra.json):
      // keep them under zh so an English page never renders Chinese strings.
      'if (__lang === "zh") window.__magpieStrings.zh = Object.assign(window.__magpieStrings.zh || {}, __strings || {});',
      'function api(path, body) {',
    '  return __bridge.api(path, body).then(function (answer) {',
    '    // the accounts the API names, so masking knows what to hide (app.js does this too)',
    '    try { if (window.noteAccounts) window.noteAccounts(answer) } catch (error) {}',
    '    // and the state pages read: the agents a context card learns its icon from, and the',
    '    // providers a masking rule asks for',
    '    try {',
    '      if (window.state) {',
    '        if (answer && Array.isArray(answer.agents)) window.state.agents = answer.agents;',
    '        if (answer && Array.isArray(answer.clients)) window.state.clients = answer.clients;',
    '        if (answer && Array.isArray(answer.settings)) window.state.settings = answer.settings;',
    '      }',
    '      if (window.providers && answer && Array.isArray(answer.providers)) window.providers.providers = answer.providers;',
    '      // app.js keeps `quotas` as an array and the masking walks it; fed here so it is real',
    '      if (answer && Array.isArray(answer.quotas)) window.quotas = answer.quotas;',
    '      else if (answer && Array.isArray(answer.rows) && String(path).indexOf("quotas") >= 0) window.quotas = answer.rows;',
    '    } catch (error) {}',
    '    return answer;',
    '  });',
    '}',
      'var __pages = {};',
      'window.__magpiePages = __pages;',
      'window.magpie = {',
      '  strings: function (table) {',
      '    for (var lang of Object.keys(table || {})) {',
      '      window.__magpieStrings[lang] = Object.assign(window.__magpieStrings[lang] || {}, table[lang]);',
      '    }',
      '  },',
      '  plugin: function (id, setup) {',
      '    var ctx = {',
      '      slots: {',
      '        add: function (kind, descriptor) {',
      '          if (kind !== "page") return;',
      '          __pages[descriptor.key] = descriptor;',
      '          var section = document.createElement("main");',
      '          section.className = "view";',
      '          section.id = "view-" + descriptor.key;',
      '          section.innerHTML = descriptor.html || "";',
      '          __bridge.host.append(section);',
      '        },',
      '      },',
      '    };',
      '    try { setup(ctx) } catch (error) { console.warn("dsh-magpie: usage plugin setup", error) }',
      '  },',
      '  ui: {},',
      '};',
    ]
    const tail = [
      // i18n.js first: it defines I18N and t(), and the plugin's words below
      // merge *into* I18N. Loaded after them (as it once was), magpie.strings()
      // had no table to write to, so every key the plugin adds was dropped and
      // anything written through t() after mount fell back to English - a
      // dynamic note carries no [data-t] for the static pass to catch.
      bundle.i18n || '',
      // usage/i18n.js runs magpie.strings(...) at load. The kernel's own copy writes to a
      // shelf the page's t() never reads, and is not always reachable this early; this shim
      // points both at the table the page actually translates from.
      'try { window.magpie = window.magpie || {}; window.magpie.strings = function (dict) { for (var lang in dict) { I18N[lang] = Object.assign(I18N[lang] || {}, dict[lang]); window.__magpieStrings = window.__magpieStrings || {}; window.__magpieStrings[lang] = Object.assign(window.__magpieStrings[lang] || {}, dict[lang]) } return true } } catch (error) {}',
      bundle.usageI18n || '',
      bundle.client || '',
      // the vendored i18n defines I18N in this scope: its Chinese table is the page's words
      'try { if (typeof I18N === "object" && I18N.zh) { window.__magpieStrings.zh = Object.assign(window.__magpieStrings.zh || {}, I18N.zh) } } catch (error) {}',
      // The console's own table lacks 181 keys the page asks for (its `t()` returns the key
      // unchanged), and a few of its strings are plain literals. Ours ride in `strings`: they
      // are merged into the table before the static labels are translated.
      'try { if (typeof I18N === "object" && __strings) I18N.zh = Object.assign(I18N.zh || {}, __strings) } catch (error) {}',
      // magpie.strings() writes into the kernel's own strings shelf, which the page's t()
      // does not read (it reads I18N[locale]). Everything the plugin's words added is in
      // window.__magpieStrings: fold it into I18N so t() finds it too.
      'try { if (typeof I18N === "object" && window.__magpieStrings) { for (var __l in window.__magpieStrings) { I18N[__l] = Object.assign(I18N[__l] || {}, window.__magpieStrings[__l]) } } } catch (error) {}',
      // The vendored i18n keeps `let locale` at "en" and reads the system language: point
      // it at the DSH language passed by the client, then translate the static labels —
      // the order matters, since t()/translateStatic() read the language they are given.
      'var __mpLang = (__lang === "zh" || __lang === "zh-TW" || __lang === "ja" || __lang === "de" || __lang === "en") ? __lang : "zh";',
      'try { locale = __mpLang } catch (error) {}',
      // translateStatic() scans the whole document; embedded in DSH that would include the
      // host UI, so translate only the console's own subtree (and skip its fitTop pass).
      'function __mpTranslateStatic() {',
      '  var root = __bridge && __bridge.host;',
      '  if (!root || typeof root.querySelectorAll !== "function") return;',
      '  var nodes = root.querySelectorAll("[data-t]");',
      '  for (var i = 0; i < nodes.length; i += 1) {',
      '    var node = nodes[i];',
      '    if (typeof node.getAttribute !== "function") continue;',
      '    var en = node.getAttribute("data-en");',
      '    if (en === null) { en = node.textContent || ""; node.setAttribute("data-en", en); }',
      '    node.textContent = t(en);',
      '  }',
      '  nodes = root.querySelectorAll("[data-tt]");',
      '  for (var i = 0; i < nodes.length; i += 1) {',
      '    var node = nodes[i];',
      '    if (typeof node.getAttribute !== "function") continue;',
      '    var enTitle = node.getAttribute("data-en-title");',
      '    if (enTitle === null) { enTitle = node.getAttribute("data-tt") || node.getAttribute("title") || ""; node.setAttribute("data-en-title", enTitle); }',
      '    node.setAttribute("title", t(enTitle));',
      '  }',
      '  nodes = root.querySelectorAll("[data-tp]");',
      '  for (var i = 0; i < nodes.length; i += 1) {',
      '    var node = nodes[i];',
      '    if (typeof node.getAttribute !== "function") continue;',
      '    var enPlaceholder = node.getAttribute("data-en-placeholder");',
      '    if (enPlaceholder === null) { enPlaceholder = node.getAttribute("placeholder") || ""; node.setAttribute("data-en-placeholder", enPlaceholder); }',
      '    node.setAttribute("placeholder", t(enPlaceholder));',
      '  }',
      '}',
      // the page's markup is mounted a moment later, so one pass translates nothing;
      // it is retried briefly (the timer is tracked and cleared on dispose).
      'try { var __tickCount = 0; var __tick = function () { try { __mpTranslateStatic() } catch (error) {} __tickCount += 1; if (__tickCount < 10) setTimeout(__tick, 150) }; __tick() } catch (error) {}',
      // temporary: what the page's own translator sees, for a CDP check of the labels
      'try { window.__magpieDbg = { get locale() { return locale }, t: function (text) { return t(text) }, hasScope: !!(I18N.zh && I18N.zh["Gateway calls only; session-log calls are in Requests. Local rejections are excluded from totals."]), lineCount: (I18N.zh ? Object.keys(I18N.zh).length : 0) } } catch (error) {}',
      bundle.app || '',
      bundle.context || '',
      bundle.page || '',
      'var __descriptor = __pages.usage;',
      // The console boots by reading /api/state into its `state`; the context page looks an
      // agent's mark up there (`agentMeta(id)?.icon`), so without it every agent got the
      // generic cube. Fetch it once and redraw the page that depends on it.
      'api("state").then(function (s) {',
      '  if (!s || typeof s !== "object" || !window.state) return;',
      '  for (var k in s) if (Object.prototype.hasOwnProperty.call(s, k)) window.state[k] = s[k];',
      '  if (typeof window.renderContext === "function") { try { window.renderContext() } catch (e) {} }',
      '}).catch(function () {});',
    // the switches live in the page's markup, registered by the client above
    'if (typeof installHideAccounts === "function") installHideAccounts();',
      'return {',
      '  descriptor: __descriptor,',
      '  renderUsage: typeof renderUsage === "function" ? renderUsage : null,',
      '  renderPeriod: typeof renderPeriod === "function" ? renderPeriod : null,',
      '  renderUsageTab: typeof renderUsageTab === "function" ? renderUsageTab : null,',
      '  loadQuotas: typeof loadQuotas === "function" ? loadQuotas : null,',
        '  translate: function () {',
        '    var root = __bridge && __bridge.host;',
        '    if (!root || typeof root.querySelectorAll !== "function") return true;',
        '    var nodes = root.querySelectorAll("[data-t], [data-tp], .opt, .segs button, .seg");',
        '    for (var i = 0; i < nodes.length; i += 1) {',
        '      var node = nodes[i];',
        '      var attr = node.getAttribute("data-t") || node.getAttribute("data-tp");',
        '      var key = attr || (node.textContent || "").trim();',
        '      if (!key) continue;',
        '      var out = t(key);',
        '      if (out && out !== key) node.textContent = out;',
        '    }',
        '    return true;',
        '  },',
        '  debug: function () { window.__magpieT = t; window.__magpieApi = api; return true; },',
      '  dispose: function () {',
      '    for (var __i = 0; __i < __mpObservers.length; __i += 1) { try { __mpObservers[__i].disconnect() } catch (error) {} }',
      '    __mpObservers.length = 0;',
      '    __mpIntervals.forEach(function (id) { try { window.clearInterval(id) } catch (error) {} }); __mpIntervals.clear();',
      '    __mpTimeouts.forEach(function (id) { try { window.clearTimeout(id) } catch (error) {} }); __mpTimeouts.clear();',
      '    __mpFrames.forEach(function (id) { try { if (typeof window.cancelAnimationFrame === "function") window.cancelAnimationFrame(id) } catch (error) {} }); __mpFrames.clear();',
      '  },',
      '};',
    ]
    return head.concat(tail).join('\n')
  }

  function mountUsagePage(host, bundle, language, strings, gatewayId) {
    // diagnosis: how much of the bundle actually arrived
    window.__magpieBundle = { sizes: bundle.sizes || null, strings: Object.keys(strings || {}).length, globals: (bundle.globals || '').length }
    const bridge = {
      host,
      api: (path, body) => {
        const raw = String(path || '')
        const resolved = raw.startsWith('/api/') ? raw : '/api/' + raw.replace(/^\/?/, '')
        return call('consoleApi', {
          gatewayId: gatewayId,
          path: resolved,
          method: body === undefined ? 'GET' : 'POST',
          body,
        })
      },
    }
    let factory = usageCompiledRunners.get(bundle)
    if (factory === undefined) {
      factory = new Function(usageRunnerSource(bundle))
      usageCompiledRunners.set(bundle, factory)
    }
    // Listeners the page adds to the shared document/window during setup are
    // collected while the factory runs, then removed on dispose the same way.
    const listeners = []
    const originalWindowAdd = typeof window !== 'undefined' && typeof window.addEventListener === 'function' ? window.addEventListener : null
    const originalDocumentAdd = typeof document !== 'undefined' && typeof document.addEventListener === 'function' ? document.addEventListener : null
    const track = (target, original) => function (type, fn, opts) {
      listeners.push([target, type, fn, opts])
      return original.call(target, type, fn, opts)
    }
    if (originalWindowAdd !== null) window.addEventListener = track(window, originalWindowAdd)
    if (originalDocumentAdd !== null) document.addEventListener = track(document, originalDocumentAdd)
    let runner
    try {
      runner = factory(bridge, language, strings)
    } finally {
      if (originalWindowAdd !== null) window.addEventListener = originalWindowAdd
      if (originalDocumentAdd !== null) document.addEventListener = originalDocumentAdd
    }
    const descriptor = runner.descriptor
    if (descriptor && typeof descriptor.mount === 'function') {
      try { descriptor.mount() } catch (error) { console.warn('dsh-magpie: usage mount', error) }
    }
    if (runner.renderUsageTab) {
      try { runner.renderUsageTab() } catch (error) { console.warn('dsh-magpie: usage tabs', error) }
    }
    if (runner.renderPeriod) {
      try { runner.renderPeriod() } catch (error) { console.warn('dsh-magpie: usage period', error) }
    }
    if (runner.renderUsage) {
      try { runner.renderUsage() } catch (error) { console.warn('dsh-magpie: usage draw', error) }
    }
    if (runner.loadQuotas) {
      Promise.resolve(runner.loadQuotas('all')).catch(error => console.warn('dsh-magpie: usage quotas', error))
    }
    // the Sessions tab is not part of this panel
        if (runner.debug) {
          try { runner.debug() } catch (error) { console.warn('dsh-magpie: usage debug', error) }
        }
      if (runner.translate) {
        try { runner.translate() } catch (error) { console.warn('dsh-magpie: usage translate', error) }
      }
    dropSessionsTab(host)
    // The page paints its marks after its own data arrives, so the icons are filled a few
    // times rather than once at mount: whoever asks last wins, and the pictures are cached.
    let disposed = false
    const paintIcons = async () => {
      for (let attempt = 0; attempt < 12; attempt += 1) {
        await new Promise(done => setTimeout(done, 500))
        if (disposed) return
        try {
          await fillUsageIcons(host, gatewayId)
        } catch (error) {
          console.warn('dsh-magpie: icons', error)
          return
        }
        const pending = [...host.querySelectorAll('.ic[data-icon]')]
          .filter(node => (node.dataset.icon || '') !== '' && node.dataset.icon !== 'generic')
        if (pending.length > 0 && pending.every(node => node.children.length > 0 && !node.classList.contains('generic'))) return
      }
    }
    void paintIcons()
    // The page redraws its rows on every refresh, which replaces the marks and drops the
    // pictures with them (the console keeps a shelf for the same reason, #1847). Watch the
    // subtree and repaint whatever came back.
    let observer = null
    let pending = null
    if (typeof MutationObserver === 'function') {
      let queued = false
      observer = new MutationObserver(() => {
        if (disposed || queued) return
        queued = true
        pending = setTimeout(() => {
          queued = false
          pending = null
          if (disposed) return
          dropSessionsTab(host)
          void fillUsageIcons(host, gatewayId)
        }, 200)
      })
      observer.observe(host, { childList: true, subtree: true })
    }
    const dispose = () => {
      disposed = true
      if (observer !== null) { observer.disconnect(); observer = null }
      if (pending !== null) { clearTimeout(pending); pending = null }
      if (runner && typeof runner.dispose === 'function') {
        try { runner.dispose() } catch (error) { console.warn('dsh-magpie: usage dispose', error) }
      }
      for (const [target, type, fn, opts] of listeners) {
        try { target.removeEventListener(type, fn, opts) } catch (error) { /* already gone */ }
      }
    }
    return { runner: runner, dispose: dispose }
  }

  /**
   * Fill the page's icon marks the way the console does: a colour logo is an image, a mono
   * logo is a CSS mask over the SVG, and anything that cannot be fetched falls back to the
   * generic mark. The assets arrive as data URIs from the host.
   */
  /**
   * Drop the chrome this panel does not carry.
   *
   * The Sessions page is not ported, and 「设置」 opens the console's own settings dialog, which
   * spans every plugin. Both are redrawn with the page, so this runs on every repaint.
   */
  function dropSessionsTab(host) {
    for (const button of host.querySelectorAll('#usageTab .opt, .segs .opt')) {
      if (button.dataset.seg === 'sessions') button.remove()
    }
    // 「设置」 opens the console's own settings dialog, which this panel does not carry;
    // 「账号打码」 is wired by the ported masking module, so it stays.
    for (const id of ['#usageToSet']) {
      const button = host.querySelector(id)
      if (button !== null) button.remove()
    }
  }

  async function fillUsageIcons(host, gatewayId) {
    const marks = [...host.querySelectorAll('.ic[data-icon]')]
      .filter(node => (node.dataset.icon || '') !== '' && node.dataset.icon !== 'generic')
    if (marks.length === 0) return
    const id = gatewayId || host.dataset.gatewayId || ''
    for (const name of [...new Set(marks.map(node => node.dataset.icon))]) {
      let answer = null
      try {
        answer = await call('consoleIcon', { gatewayId: id, name })
      } catch (error) {
        console.warn('dsh-magpie: icon ' + name, error)
      }
      const painted = marks.filter(node => node.dataset.icon === name)
      if (answer === null || answer.found !== true || typeof answer.data !== 'string') {
        console.warn('dsh-magpie: icon ' + name + ' 未取到', answer && answer.error ? answer.error : answer)
        for (const node of painted) node.classList.add('generic')
        continue
      }
      for (const node of painted) {
        node.classList.remove('generic')
        if (answer.kind === 'img') {
          const image = document.createElement('img')
          image.src = answer.data
          image.alt = ''
          image.draggable = false
          node.replaceChildren(image)
        } else {
          // a mask loads silently, so the picture is kept alive on the mark itself
          const mark = document.createElement('span')
          mark.className = 'mask'
          mark.style.setProperty('--i', 'url("' + answer.data + '")')
          node.replaceChildren(mark)
        }
      }
    }
  }

  
function MagpieUsagePage(props) {
    const hostRef = react.useRef(null)
    const disposerRef = react.useRef(null)
    const [error, setError] = react.useState('')
    const gatewayId = props.gatewayId || ''
    const language = consoleLocaleOf(props.language) || 'zh'

    react.useEffect(() => {
      let live = true
      const host = hostRef.current
      if (host === null) return undefined
      setError('')
      const load = async () => {
        try {
          let id = gatewayId
          if (id === '') {
            // the rail may still be loading; the first gateway is the one to show
            const status = await call('status')
            const rows = (status && status.gateways) || []
            id = rows.length > 0 ? String(rows[0].id || '') : ''
          }
          const vendor = await loadUsageVendor()
          if (!live) return
          // the vendored files are the console's own; the kernel is the head, app.js runs after
          // the client that registers the page, exactly as the console orders them
          let bundle = usageBundle
          if (bundle === null) {
            bundle = {
              // the kernel, then the generated shim that stands in for app.js's helpers: the
              // page runs with the shim, not with the whole console application
              globals: (vendor.kernel || '') + String.fromCharCode(10) + (vendor.globals || ''),
              kernel: '',
              usageI18n: vendor.usageI18n || '',
              client: vendor.client || '',
              i18n: vendor.i18n || '',
              app: '',
              context: vendor.context || '',
              page: vendor.page || '',
              css: vendor.css || '',
              strings: vendor.extra || {},
            }
            usageBundle = bundle
          }
          if (!bundle.page) throw new Error(pickText('缺少 vendor 资源', 'Missing vendor assets'))
          // consoleCss answers { id, css }; reading it as a bare string skipped every style
          const styleDoc = { css: bundle.css || '' }
          if (!live) return
          const css = String((styleDoc && styleDoc.css) || (typeof styleDoc === 'string' ? styleDoc : ''))
          if (css !== '') {
            let style = document.getElementById(USAGE_CSS_ID)
            if (style === null) {
              style = document.createElement('style')
              style.id = USAGE_CSS_ID
              document.head.append(style)
            }
            style.textContent = css
          }
          if (typeof bundle.sprite === 'string' && bundle.sprite !== '') {
          // the icons the page references; without it every mark falls back to a placeholder
          let sprite = document.getElementById('dsh-magpie-usage-sprite')
          if (sprite === null) {
            sprite = document.createElement('div')
            sprite.id = 'dsh-magpie-usage-sprite'
            sprite.setAttribute('aria-hidden', 'true')
            host.append(sprite)
          }
          sprite.innerHTML = bundle.sprite
        }
        host.dataset.gatewayId = id
        if (disposerRef.current !== null) { disposerRef.current(); disposerRef.current = null }
        const mounted = mountUsagePage(host, bundle, language, bundle.strings || {}, id)
        disposerRef.current = mounted.dispose
        } catch (failure) {
          if (live) setError(failure && failure.message ? failure.message : String(failure))
        }
      }
      void load()
      return () => {
        live = false
        if (disposerRef.current !== null) { disposerRef.current(); disposerRef.current = null }
        if (host !== null) host.replaceChildren()
      }
    }, [gatewayId, language])

    return h(
      'div',
      { className: 'dsh-magpie-usage' },
      error === '' ? null : h('p', { className: 'dsh-magpie-usage-error' }, error),
      h('div', { className: 'dsh-magpie-usage-host', ref: hostRef }),
    )
  }

    function MagpieConsolePanel() {
      react.useEffect(() => {
        ensureStyles()
      }, [])
      // Quota every five seconds, the full status (catalogues included) only on
      // mount and every minute; a hidden tab polls nothing.
      react.useEffect(() => {
        let live = true
        let lastStatus = Date.now()
        const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'
        const readOnce = async () => {
          lastStatus = Date.now()
          await store.loadStatus()
          if (!live) return
          await store.loadQuota()
        }
        void readOnce()
        const timer = setInterval(() => {
          if (!live || !visible()) return
          if (Date.now() - lastStatus >= 60000) {
            lastStatus = Date.now()
            void store.loadStatus()
          } else {
            void store.loadQuota()
          }
        }, 5000)
        const onVisible = () => {
          if (!live || !visible()) return
          const snap = store.getSnapshot()
          if (Date.now() - snap.updatedAt < 5000) return
          if (snap.status === null) void store.loadStatus()
          else void store.loadQuota()
        }
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
        return () => {
          live = false
          clearInterval(timer)
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
        }
      }, [])
      const snapshot = useStore()
      const language = useDshLanguage()
      const status = asObject(snapshot.status)
      const gateways = gatewayRows(status)
      const quotaDoc = asObject(snapshot.quota)
      const quotaFor = row => {
        const found = findQuota(quotaDoc, row)
        if (found !== null) return found
        if (gateways.length <= 1 && asNum(quotaDoc.fetchedAt) !== null) return quotaDoc
        return null
      }
      const [busy, setBusy] = react.useState('')
      const [notice, setNotice] = react.useState(null)
      const [picked, setPicked] = react.useState('')
      const enabledCount = gateways.filter(row => row.enabled !== false).length
      const selected = gateways.find(row => asText(row.id) === picked) || gateways[0] || null

      const refresh = async () => {
        setBusy('quota')
        setNotice(null)
        try {
          const status = await call('status')
          const quota = await call('quota', { force: true })
          store.setStatus(status)
          store.setQuota(quota)
          setNotice({ kind: 'ok', text: pickText('状态与额度已刷新。', 'Status and quota refreshed.') })
        } catch (error) {
          setNotice({ kind: 'error', text: errText(error) })
        } finally {
          setBusy('')
        }
      }

      return h(
        'div',
        { className: 'dsh-magpie-panel dsh-magpie-console' },
        h(
          'div',
          { className: 'dsh-magpie-panel-head' },
          h(
            'div',
            null,
            h('h2', { className: 'dsh-magpie-title' }, pickText('网关管理', 'Gateway Manager')),
            h(
              'p',
              { className: 'dsh-magpie-sub' },
              gateways.length === 0
                ? pickText('还没有配置任何网关。', 'No gateways configured yet.')
                : pickText(
                  '共 ' + gateways.length + ' 个网关，已启用 ' + enabledCount + ' 个。用量与额度由各网关自己的密钥汇报。',
                  gateways.length + (gateways.length === 1 ? ' gateway, ' : ' gateways, ') + enabledCount + ' enabled. Usage and quota come from each gateway\'s own key.',
                ),
            ),
          ),
          h(
            'div',
            { className: 'dsh-magpie-actions' },
            h(
              Button,
              { key: 'refresh', disabled: busy !== '' || gateways.length === 0, onClick: () => void refresh() },
              busy === 'quota' ? pickText('刷新中…', 'Refreshing…') : pickText('刷新', 'Refresh'),
            ),
          ),
        ),
        snapshot.status === null
          ? h('div', { className: 'dsh-magpie-loading' }, pickText('正在读取网关状态…', 'Reading gateway status…'))
          : null,
        asText(snapshot.error) === ''
          ? null
          : h(Alert, { level: 'error', text: pickText('与宿主半通信失败：', 'Failed to reach the host half: ') + asText(snapshot.error) }),
        notice === null ? null : h(Alert, { level: notice.kind === 'error' ? 'error' : 'ok', text: notice.text }),
        gateways.length === 0
          ? h(
            'div',
            { className: 'dsh-magpie-note' },
            pickText(
              '还没有配置任何网关。到「设置 → Magpie 网关」新增一个，填好地址与密钥后模型就会出现在选择器里。',
              'No gateways configured yet. Add one in Settings → Magpie Gateway: once its address and key are filled in, its models appear in the picker.',
            ),
          )
          : h(
            'div',
            { className: 'dsh-magpie-split' },
            h(
              'nav',
              { className: 'dsh-magpie-rail', 'aria-label': pickText('网关', 'Gateways') },
              gateways.map(row => {
                const id = asText(row.id)
                const on = selected !== null && asText(selected.id) === id
                const rowCounts = asObject(row.counts)
                return h(
                  'button',
                  {
                    key: id,
                    type: 'button',
                    className: 'dsh-magpie-rail-item' + (on ? ' is-on' : ''),
                    'aria-current': on ? 'true' : 'false',
                    'aria-label': (asText(row.name) || displayNameOf(row)) +
                      (row.enabled !== false ? pickText(' · 已启用', ' · enabled') : pickText(' · 已停用', ' · disabled')) +
                      (asNum(rowCounts.total) === null ? '' : pickText(' · ' + fmtCount(rowCounts.total) + ' 个模型', ' · ' + fmtCount(rowCounts.total) + ' models')) +
                      (asText(row.lastError) === '' ? '' : pickText(' · 错误：', ' · error: ') + asText(row.lastError)),
                    title: asText(row.lastError) === '' ? undefined : asText(row.lastError),
                    onClick: () => setPicked(id),
                  },
                  h('span', { className: 'dsh-magpie-rail-dot' + (row.enabled !== false ? ' is-ok' : '') }),
                  h('span', { className: 'dsh-magpie-rail-text' }, asText(row.name) || displayNameOf(row)),
                  h(
                    'span',
                    { className: 'dsh-magpie-rail-meta' },
                    asNum(rowCounts.total) === null ? '—' : fmtCount(rowCounts.total),
                  ),
                )
              }),
            ),
            h(
              'div',
              { className: 'dsh-magpie-detail' },
              // the console's own usage page, ported: Overview / Requests / Context
              selected === null
                ? null
                : h(MagpieUsagePage, {
                  key: 'usage-' + asText(selected.id),
                  gatewayId: asText(selected.id),
                  language: language,
                }),
            ),
          ),
      )
    }
    //#endregion
    //#region registration
    const Settings = guarded(MagpieSettings)
    const ModelLabel = guarded(MagpieModelLabel)
    const ConsoleIcon = guarded(MagpieConsoleIcon)
    const ConsolePanel = guarded(MagpieConsolePanel)
    const ProviderCard = guarded(MagpieProviderCard)
    /**     * Mount the three surfaces and the shared clock.     *     * The clock lives here rather than in a component because the caption must     * have data before its first hover and the sidebar button must know whether     * it has a destination before its first click — both of which can happen     * while no component that owns the poll is mounted.     */
    /*
     * No build-version check, on purpose: this used to notice that the plugin on
     * disk was newer than the bundle this window had loaded and call
     * `window.location.reload()` to pick it up. That reloaded the whole harness,
     * so merely installing or upgrading the plugin threw away what the user was
     * doing. The page is left alone now; a new bundle is picked up the next time
     * the window is opened or reloaded by the user.
     */

function apply(ctx) {
      ensureStyles()
      ctx.effect(() => store.start(POLL_MS), 'dsh-magpie: quota clock')
      if (ctx.locale && typeof ctx.locale.getSnapshot === 'function') {
        ctx.effect(() => watchDshLocale(ctx.locale), 'dsh-magpie: dsh locale')
      }
      ctx.effect(
        () =>
          ctx.slots.inject('settings.section', () =>
            ctx.slots.register(
              {
                name: 'settings.section',
                id: NS,
                order: 13,
                label: () => pickText('Magpie 网关', 'Magpie Gateway'),
              },
              Settings,
            ),
          ),
        'dsh-magpie: settings section',
      )
      // The label seat is a session-scoped `single` slot, and it is already
      // taken at priority 0 by the shipped model-label package. A single slot
      // renders exactly one occupant and refuses a second registration at the
      // same priority, so taking it over has to be explicit: a *lower* priority
      // shadows the existing one.
      //

      // This is a deliberate, bounded trade. The shipped occupant is a
      // presentation badge; the caption is the only place inside the model
      // selector where the key's remaining quota can be shown, which is what
      // was asked for. Anything this component cannot draw (another provider's
      // model, a model the catalogue no longer lists) falls back to the plain
      // catalog name, so no provider loses its label.
      ctx.effect(
        () =>
          ctx.slots.inject('conversation.input.model.label', () =>
            ctx.slots.register(
              { name: 'conversation.input.model.label', priority: -1 },
              ModelLabel,
            ),
          ),
        'dsh-magpie: model label caption',
      )
      ctx.effect(
        () =>
          ctx.slots.inject('settings.models.provider-card', () =>
            ctx.slots.register({ name: 'settings.models.provider-card', key: NS }, ProviderCard),
          ),
        'dsh-magpie: models page card',
      )
      // The gateway surfaces as a first-class panel, not a footer button: a
      // `sidebar.panellist` row selects a `main` key, so it sits beside the
      // harness's own panels and gets its label and selection state from the
      // sidebar. The two registrations are a pair — the row's id is the panel's
      // key — so they are installed together and both torn down together.
      ctx.effect(
        () => {
          let offPanel
          let offRow
          try {
            offPanel = ctx.slots.inject('main', () =>
              ctx.slots.register({ name: 'main', key: CONSOLE_ID }, ConsolePanel))
            offRow = ctx.slots.inject('sidebar.panellist', () =>
              ctx.slots.register(
                {
                  name: 'sidebar.panellist',
                  id: CONSOLE_ID,
                  order: 40,
                  label: () => pickText('网关管理', 'Gateway Manager'),
                },
                ConsoleIcon,
              ))
          } catch (error) {
            console.warn('dsh-magpie: 无法注册网关管理面板', error)
          }
          return () => {
            try {
              offRow?.()
            } catch { /* already gone */ }
            try {
              offPanel?.()
            } catch { /* already gone */ }
          }
        },
        'dsh-magpie: gateway panel',
      )
    }
    exports.apply = apply
    exports.inject = ['slots', 'locale']
    exports.name = NS
    return module.exports  },})