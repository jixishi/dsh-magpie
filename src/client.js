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
      if (error === null || error === undefined) return '未知错误'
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
    /**     * Bar fill tone for a *remaining* percentage.     *     * Quota windows are drawn the way the gateway's own console draws them —     * the bar is what is left — so only a low remainder is bad news. A used-up     * window is still the same bar at 0%, no separate "danger" state needed.     */
    function remainingTone(pct) {
      if (pct === null || !Number.isFinite(pct)) return ''
      if (pct <= 10) return ' is-error'
      if (pct <= 30) return ' is-warn'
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
        label: asText(entry.label) || asText(entry.name) || asText(entry.kind) || asText(entry.id) || '预算',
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
        else if (remaining !== null) main = '剩 ' + fmtCount(remaining)
        else if (used !== null) main = fmtCount(used)
        if (main !== '' && unit !== '') main = main + ' ' + unit
      }
      const bits = []
      if (main !== '') bits.push(main)
      if (shared && remainingPct !== null) bits.push('剩余 ' + pctText(remainingPct))
      return {
        label: asText(entry.name) || asText(entry.label) || asText(entry.window) || '窗口',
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
      if (when !== '') bits.push('重置于 ' + when)
      const soon = asText(row.resetsIn)
      if (soon !== '') bits.push(soon)
      const pace = asText(row.pace)
      if (pace !== '') bits.push('配速 ' + pace)
      return bits.join(' · ')
    }
    /** `M月D日 HH:mm` for an ISO stamp, or an empty string when unparseable. */
    function momentText(value) {
      const text = asText(value)
      if (text === '') return ''
      const at = Date.parse(text)
      if (Number.isNaN(at)) return ''
      try {
        const date = new Date(at)
        const pad = n => (n < 10 ? '0' + n : String(n))
        return (date.getMonth() + 1) + '月' + date.getDate() + '日 ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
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
        return '额度：最紧的「' + tightest.label + '」剩余 ' + pctText(remainingOf(tightest)) + '（' + detail + '）'
      }
      if (rows.length === 0) return '额度：无限制'
      return '额度：见左侧栏「网关管理」'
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
      return {
        'Used up': '已用完',
        'In use': '使用中',
        'No allowance reported': '暂无额度数据',
      }[key] || key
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
      if (asNum(today.calls) !== null) parts.push(fmtCount(today.calls) + ' 次调用')
      if (asNum(today.cost) !== null) parts.push(fmtCost(today.cost))
      if (asNum(today.credits) !== null) parts.push(fmtCredits(today.credits) + ' 积分')
      lines.push(parts.length === 0 ? '今日暂无调用记录' : '今日 ' + parts.join(' · '))
      const windows = [['7 天', '7d'], ['30 天', '30d']]
      for (const pair of windows) {
        const window = asObject(usage[pair[1]])
        const bits = []
        if (asNum(window.calls) !== null) bits.push(fmtCount(window.calls) + ' 次')
        if (asNum(window.cost) !== null) bits.push(fmtCost(window.cost))
        if (bits.length > 0) lines.push(pair[0] + ' ' + bits.join(' · '))
      }
      lines.push(budgetLine(q))
      const alerts = asArray(q.alerts)
      if (alerts.length > 0) {
        const text = asText(asObject(alerts[0]).text)
        if (text !== '') lines.push(text)
      } else if (asText(q.lastError) !== '') {
        lines.push('额度读取失败：' + asText(q.lastError))
      }
      return lines.join('\n')
    }
    //#endregion
    //#region transport
    /**     * One call into the host half.     *     * The `x-dsh-plugin` header is required — the host refuses every request     * without it (403), which is what keeps another page from reading this key's     * quota. A non-JSON body is turned into a readable error rather than a     * `SyntaxError` about `fetch`.     */
    async function call(op, args) {
      const body = { op: op }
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
        throw new Error('网关插件没有应答（HTTP ' + response.status + '）')
      }
      if (payload === null || payload.ok !== true) {
        throw new Error(asText(asObject(payload).error) || '请求失败（HTTP ' + response.status + '）')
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
    function groupForModel(groups, provider, modelId) {
      const id = asText(modelId)
      const tail = id.slice(id.lastIndexOf('/') + 1).toLowerCase()
      const owner = asText(provider).toLowerCase()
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
        this.state = { failed: false, message: '' }
      }
      static getDerivedStateFromError(error) {
        return { failed: true, message: errText(error) }
      }
      componentDidCatch(error, info) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('dsh-magpie: 界面渲染失败', error, info)
        }
      }
      render() {
        if (this.state.failed) {
          return h('div', { className: 'dsh-magpie-broken' }, 'Magpie 界面渲染失败：' + this.state.message)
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
    /*
     * One window row: name and its numbers on one line, a bar of what is LEFT,
     * and the reset footer the gateway's console prints under it.
     *
     * `holdsWhy` is not decoration: when it is set, this tier is the reason the
     * provider is being held, so it is shown as a small tag next to the name.
     */
    function QuotaWindow(props) {
      const info = windowInfo(props.window)
      const head = [
        h('span', { className: 'quota-n', key: 'name', title: info.label }, info.label),
      ]
      if (info.holdsWhy !== '') {
        head.push(
          h(
            'span',
            { className: 'dsh-magpie-tag is-hold', key: 'hold', title: '这一档额度正在限制这家供应商' },
            '受限 ' + info.holdsWhy,
          ),
        )
      }
      // A wallet has an amount left, not a share of a limit: nothing to draw a bar
      // against, so its figure stands alone.
      const window = asObject(props.window)
      const isBalance = asText(window.kind) === 'balance'
      const balance = asNum(window.balance)
      const value = isBalance && balance !== null ? String(Math.round(balance * 100) / 100) : info.value
      head.push(h('span', { className: 'quota-of', key: 'value' }, value))
      const width = info.remainingPct === null ? 0 : Math.max(0, Math.min(100, Math.round(info.remainingPct)))
      const children = [h('div', { className: 'quota-labels', key: 'head' }, head)]
      // Only a capped window has a real share to draw. A plain window (no limit,
      // no balance) would otherwise render a bar pinned at 0, which reads as an
      // empty quota rather than as missing data.
      const isCapped = asText(window.kind) === 'capped'
      if (isCapped) {
        children.push(
          h(
            'div',
            { className: 'quota-track', key: 'bar' },
            h('div', { className: 'quota-bar' + remainingTone(info.remainingPct), style: { width: width + '%' } }),
          ),
        )
      }
      if (info.resetLine !== '') {
        children.push(h('div', { className: 'quota-reset', key: 'foot' }, info.resetLine))
      }
      return h('div', { className: 'dsh-magpie-window' }, children)
    }
    /** One account inside a provider card: its identity line and its windows. */
    function QuotaAccount(props) {
      const account = asObject(props.account)
      const windows = asArray(account.windows)
      const head = [h('span', { className: 'dsh-magpie-account-title', key: 'no' }, '账号 ' + props.index)]
      const user = asText(account.user)
      // Masked: these are account identities, and a panel that gets
      // screen-shared should not read them out in full.
      if (user !== '') head.push(h('span', { className: 'dsh-magpie-account-user', key: 'user' }, maskAccount(user)))
      const plan = asText(account.plan)
      if (plan !== '') head.push(h('span', { className: 'dsh-magpie-tag', key: 'plan' }, plan))
      return h(
        'div',
        { className: 'dsh-magpie-account' },
        h('div', { className: 'dsh-magpie-account-head' }, head),
        windows.length === 0
          ? h('div', { className: 'dsh-magpie-note' }, '这个账号没有窗口数据。')
          : windows.map((win, index) => h(QuotaWindow, { key: 'w-' + index, window: win })),
      )
    }
    /*
     * One provider card: a supplier's identity line, "全部 N 个账号" on the
     * right, and its accounts.
     *
     * The fold is local state, not a page-level decision: the console shows one
     * account by default and hides the rest behind a button, and a gateway may
     * carry four accounts per supplier — rendering all of them would make the
     * panel a wall of bars. The count on the right still says how many exist.
     */
    /**
     * Vendored from magpie's own console: internal/gui/assets/quotaall.js, function
     * mergeQuotas, kept verbatim so accounts are grouped exactly as the console
     * groups them — the "全部 N 个账号" figure and the wallet balances come from here,
     * not from a re-derivation that can disagree with the page beside it.
     *
     * Only this function is taken: the rest of that file is console DOM code.
     */

    /** Clamp a share to a percentage; from the console's app.js, kept as-is. */
    function to100(v) { return Math.max(0, Math.min(100, v)); }

    function mergeQuotas(subs, now = Date.now()) {
      const read = subs.filter((q) => !q.error && (q.windows?.length || q.balance));
      const unknown = subs.length - read.length;
      const plans = new Set(read.map((q) => q.plan || ""));
      const by = new Map();
      for (const q of read) {
        for (const w of q.windows || []) {
          if (w.text) continue;
          const kind = w.unlimited ? "u" : w.limit > 0 ? "c" : w.balance != null ? "b" : w.used != null ? "p:" + (q.plan || "") : "";
          if (!kind) continue;
          const k = JSON.stringify([w.name, w.family || "", w.pool || "", w.unit || "", kind]);
          let m = by.get(k);
          if (!m) by.set(k, (m = { w, kind, plan: q.plan || "", n: 0, stale: 0, held: 0, amount: 0, limit: 0, balance: 0, used: 0, soon: null }));
          if (q.asOf && w.resetsAt && Date.parse(w.resetsAt) <= now) { m.stale++; continue; }
          m.n++;
          const held = w.heldBy && kind !== "u" && kind !== "b";
          if (held) m.held++;
          if (kind === "c") { m.amount += held ? w.limit : Math.max(0, w.amount || 0); m.limit += w.limit; }
          else if (kind === "b") m.balance += w.balance;
          else if (kind !== "u") m.used += held ? 100 : to100(w.used);
          const at = w.resetsAt && Date.parse(w.resetsAt);
          if (at > now && (m.soon == null || at < m.soon)) m.soon = at;
        }
      }
      const windows = [];
      for (const m of by.values()) {
        if (m.n < 2) continue; // one account's is already below
        if (m.kind === "u" && m.n < read.length) continue;
        const { w } = m;
        const out = { name: w.name, family: w.family, pool: w.pool, unit: w.unit, accounts: m.n, unknown: m.stale, held: m.held, how: m.kind[0] };
        if (m.kind === "u") out.unlimited = true;
        else if (m.kind === "c") Object.assign(out, { amount: m.amount, limit: m.limit, used: (100 * m.amount) / m.limit });
        else if (m.kind === "b") out.balance = m.balance;
        else {
          out.used = Math.round((10 * m.used) / m.n) / 10;
          if (plans.size > 1) out.plan = m.plan;
        }
        if (m.soon) out.firstReset = new Date(m.soon).toISOString();
        windows.push(out);
      }
      return { accounts: read.length, unknown, windows };
    }

    function QuotaProviderCard(props) {
      const card = asObject(props.card)
      const expanded = react.useState(false)
      const open = expanded[0]
      const setOpen = expanded[1]
      const accounts = accountsOf(card)
      const name = asText(card.name) || asText(card.provider) || '供应商'
      // A wallet has no accounts to read: the amount comes from the console's own
      // probe route, keyed by provider id.
      const wallet = asObject(asObject(props.balances)[asText(card.provider)])
      const walletAmount = asText(wallet.amount)
      const provider = asText(card.provider)
      const plan = asText(card.plan)
      const total = asNum(card.accountCount) === null ? accounts.length : Math.round(asNum(card.accountCount))
      // The console merges the accounts before showing them: one figure per window
      // across every account on it, which is what settles a provider's real standing.
      // A wallet has no windows at all, so its balance travels on the account.
      const merged = mergeQuotas(
        accounts.map(account => ({
          plan: asText(account.plan),
          windows: asArray(account.windows).map(window => ({
            name: asText(window.name),
            unit: asText(window.unit),
            amount: asNum(window.used),
            limit: asNum(window.limit),
            used: asNum(window.usedPercent),
            balance: asNum(window.balance),
            unlimited: asText(window.kind) === 'unlimited',
            heldBy: asText(window.holdsWhy),
            resetsAt: asText(window.resetsAt),
          })),
          balance: asNum(account.balance),
        })),
      )
      const mergedRows = asArray(merged.windows).map((window, index) => {
        const entry = asObject(window)
        const how = asText(entry.how)
        const label = asText(entry.name) || '额度'
        const amount = asNum(entry.amount)
        const limit = asNum(entry.limit)
        const balance = asNum(entry.balance)
        const used = asNum(entry.used)
        let value = ''
        if (how === 'b') {
          value = '余额 ' + (balance === null ? '—' : String(Math.round(balance * 100) / 100))
        } else if (entry.unlimited === true) {
          value = '不限'
        } else if (limit !== null && limit > 0) {
          const remaining = used === null ? null : Math.round(Math.max(0, Math.min(100, 100 - used)) * 10) / 10
          value = (amount === null ? '—' : String(Math.round(amount * 100) / 100)) + ' / ' + String(Math.round(limit * 100) / 100) +
            (remaining === null ? '' : ' · 剩余 ' + remaining + '%')
        } else if (used !== null) {
          value = '剩余 ' + Math.round(Math.max(0, Math.min(100, 100 - used)) * 10) / 10 + '%'
        }
        const count = asNum(entry.accounts)
        return h(
          'div',
          { className: 'dsh-magpie-window', key: 'merged-' + index },
          h(
            'div',
            { className: 'quota-labels' },
            h('span', { className: 'quota-n' }, label),
            count === null ? null : h('span', { className: 'dsh-magpie-card-hint' }, '合计 ' + count + ' 账号'),
            h('span', { className: 'quota-of' }, value),
          ),
        )
      })

      const title = [h('span', { className: 'dsh-magpie-provider-name', key: 'name' }, name)]
      if (provider !== '' && provider !== name) {
        title.push(h('span', { className: 'dsh-magpie-tag', key: 'provider' }, provider))
      }
      if (plan !== '') title.push(h('span', { className: 'dsh-magpie-tag', key: 'plan' }, plan))
      // Collapsed shows the first account, like the console: enough to identify
      // the provider, with the rest behind the count. An empty list here would
      // make a card with accounts render its "no account data" branch.
      const shown = open ? accounts : accounts.slice(0, 1)
      const children = [
        h(
          'div',
          { className: 'dsh-magpie-provider-head', key: 'head' },
          h('div', { className: 'dsh-magpie-provider-title' }, title),
          total > 0 ? h('span', { className: 'dsh-magpie-card-hint' }, '全部 ' + total + ' 个账号') : null,
        ),
        h(
          'div',
          { className: 'quota-windows', key: 'accounts' },
          mergedRows.length > 0 ? h('div', { className: 'dsh-magpie-merged', key: 'merged' }, mergedRows) : null,
        accounts.length === 0 && walletAmount !== ''
          ? h(
            'div',
            { className: 'dsh-magpie-window', key: 'wallet' },
            h(
              'div',
              { className: 'quota-labels' },
              h('span', { className: 'quota-n' }, '钱包余额'),
              h('span', { className: 'quota-of' }, walletAmount),
            ),
          )
          : null,
          shown.length === 0 && walletAmount === ''
            ? h('div', { className: 'dsh-magpie-note' }, '这家供应商没有账号数据。')
            : shown.map((account, index) => h(QuotaAccount, { key: 'acc-' + index, account: account, index: index + 1 })),
        ),
      ]
      if (accounts.length > 1) {
        children.push(
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-magpie-fold',
              'aria-expanded': open ? 'true' : 'false',
              key: 'fold',
              onClick: () => setOpen(!open),
            },
            open ? '收起其余账号' : '展开其余 ' + (accounts.length - 1) + ' 个账号',
          ),
        )
      }
      return h('div', { className: 'dsh-magpie-provider-card' }, children)
    }
    function QuotaBody(props) {
      const quota = asObject(props.quota)
      const usage = asObject(quota.usage)
      const limits = asArray(quota.limits)
      const cards = asArray(quota.cards)
      const alerts = asArray(quota.alerts)
      const topModels = asArray(quota.topModels)
      const speeds = asArray(quota.speeds)
      const tightest = quota.limit !== null && quota.limit !== undefined && typeof quota.limit === 'object' ? quota.limit : null
      const hasAnyBudget = limits.length > 0 || cards.length > 0 || tightest !== null || quota.limited === true
      /**       * Whether the gateway has actually been asked yet.       *       * "This key has no quota" is a claim, and it must not be made before the       * first successful read — an empty snapshot and an unconstrained key look       * identical otherwise. A answered `fetchedAt`, a key name, or any budget       * row is proof that the read happened.       */
      const quotaData = props.quota !== null && props.quota !== undefined &&
        ((asNum(quota.fetchedAt) !== null && asNum(quota.fetchedAt) > 0) ||
          asText(quota.key) !== '' ||
          hasAnyBudget ||
          alerts.length > 0)
      const blocks = []
      if (props.loading === true) {
        blocks.push(h('div', { className: 'dsh-magpie-note', key: 'loading' }, '正在读取额度…'))
      }
      if (alerts.length > 0 && props.showAlerts !== false) {
        blocks.push(
          h(
            'div',
            { className: 'dsh-magpie-fields', key: 'alerts' },
            alerts.map((item, index) => {
              const entry = asObject(item)
              return h(Alert, {
                key: 'alert-' + index,
                level: asText(entry.level),
                text: asText(entry.text),
              })
            }),
          ),
        )
      }
      // Usage: three columns, one per window the gateway reports.
      const columns = [['今日', 'today'], ['7 天', '7d'], ['30 天', '30d']]
      const anyUsage = columns.some(pair => asObject(usage[pair[1]]).calls !== undefined)
      if (anyUsage && props.showUsage !== false) {
        const header = h(
          'tr',
          { key: 'head' },
          h('th', null, '用量'),
          columns.map(pair => h('th', { key: pair[1] }, pair[0])),
        )
        const rows = []
        const metrics = [['调用', 'calls', fmtCount], ['费用', 'cost', fmtCost], ['积分', 'credits', fmtCredits]]
        for (const metric of metrics) {
          const cells = columns.map(pair => {
            const window = asObject(usage[pair[1]])
            return h('td', { key: pair[1] }, metric[2](window[metric[1]]))
          })
          rows.push(h('tr', { key: metric[1] }, h('td', null, metric[0]), cells))
        }
        blocks.push(
          h(
            'div',
            { key: 'usage', className: 'dsh-magpie-fields' },
            h(
              'div',
              { className: 'dsh-magpie-card-hint' },
              '密钥：' + (asText(quota.key) || asText(quota.name) || '—'),
            ),
            h('table', { className: 'dsh-magpie-table' }, h('thead', null, header), h('tbody', null, rows)),
          ),
        )
      }
      // The tightest budget, then every individual limit, as meters.
      const meters = []
      if (tightest !== null) {
        const info = limitInfo(tightest)
        meters.push(
          h(Meter, {
            key: 'tightest',
            label: info.label,
            pct: info.pct,
            value: info.used === null || info.limit === null
              ? pctText(info.pct)
              : fmtCount(info.used) + ' / ' + fmtCount(info.limit) + ' · ' + pctText(info.pct),
          }),
        )
      }
      for (let index = 0; index < limits.length; index += 1) {
        const info = limitInfo(limits[index])
        meters.push(
          h(Meter, {
            key: 'limit-' + index,
            label: info.label,
            pct: info.pct,
            value: info.used === null || info.limit === null
              ? pctText(info.pct)
              : fmtCount(info.used) + ' / ' + fmtCount(info.limit) + ' · ' + pctText(info.pct),
          }),
        )
      }
      if (meters.length > 0) {
        blocks.push(h('div', { className: 'dsh-magpie-fields', key: 'limits' }, meters))
      }
      // Provider cards: one card per supplier, its accounts inside, each account's
      // windows inside that. The grouping is the host half's job; this only draws it.
      if (cards.length > 0) {
        blocks.push(
          h(
            'div',
            { className: 'dsh-magpie-provider-grid', key: 'cards' },
            cards.map((item, index) => h(QuotaProviderCard, { key: 'card-' + index, card: item, balances: props.balances })),
          ),
        )
      }
      if (quota.cardsHidden === true) {
        blocks.push(
          h(
            'div',
            { className: 'dsh-magpie-note', key: 'cards-hidden' },
            '该 key 被限制为只能看自己的调用量，订阅卡不可见。',
          ),
        )
      }
      if (!hasAnyBudget && quotaData && quota.cardsHidden !== true) {
        blocks.push(h('div', { className: 'dsh-magpie-note', key: 'unlimited' }, '这个 key 没有配额限制。'))
      }
      if (topModels.length > 0) {
        // The console also prints its two aggregate tables (models by calls, models
      // by speed); keeping them here means the panel answers the same questions.
      const rows = topModels.slice(0, 5).map((item, index) => {
          const entry = asObject(item)
          return h(
            'tr',
            { key: 'top-' + index },
            h('td', null, asText(entry.id) || asText(entry.model) || '—'),
            h('td', null, fmtCount(entry.calls)),
            h('td', null, fmtCost(entry.cost)),
          )
        })
        blocks.push(
          h(
            'div',
            { key: 'top-models', className: 'dsh-magpie-fields' },
            h('div', { className: 'dsh-magpie-card-hint' }, '调用最多的模型'),
            h(
              'table',
              { className: 'dsh-magpie-table' },
              h('thead', null, h('tr', null, h('th', null, '模型'), h('th', null, '调用'), h('th', null, '费用'))),
              h('tbody', null, rows),
            ),
          ),
        )
      }
      if (speeds.length > 0) {
        const rows = speeds.map((item, index) => {
          const entry = asObject(item)
          const tps = asNum(entry.tps)
          const ttft = asNum(entry.ttft_ms !== undefined ? entry.ttft_ms : entry.ttftMs)
          return h(
            'tr',
            { key: 'speed-' + index },
            h('td', null, asText(entry.model) || asText(entry.id) || '—'),
            h('td', null, tps === null ? '—' : tps.toFixed(1) + ' tok/s'),
            h('td', null, ttft === null ? '—' : Math.round(ttft / 100) / 10 + ' s'),
          )
        })
        blocks.push(
          h(
            'div',
            { key: 'speeds', className: 'dsh-magpie-fields' },
            h('div', { className: 'dsh-magpie-card-hint' }, '速度'),
            h(
              'table',
              { className: 'dsh-magpie-table' },
              h('thead', null, h('tr', null, h('th', null, '模型'), h('th', null, '吞吐'), h('th', null, '首字'))),
              h('tbody', null, rows),
            ),
          ),
        )
      }
      const fetchedAt = asNum(quota.fetchedAt)
      if (fetchedAt !== null && fetchedAt > 0) {
        blocks.push(h('div', { className: 'dsh-magpie-hint', key: 'fetched' }, '上次读取：' + stampText(fetchedAt)))
      }
      if (asText(quota.lastError) !== '') {
        blocks.push(h(Alert, { key: 'error', level: 'warn', text: '部分数据读取失败：' + asText(quota.lastError) }))
      }
      if (blocks.length === 0) {
        blocks.push(h('div', { className: 'dsh-magpie-note', key: 'empty' }, '还没有读取额度。'))
      }
      return h('div', { className: 'dsh-magpie-fields' }, blocks)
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
      // First read: the status op brings baseUrl, adminUrl and quota together.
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
              label: '名称',
              hint: '注册为 ' + displayNameOf({ name: draft.name.trim() || '网关名称' }) + '，这就是模型选择器里显示的名字。',
            },
            h('input', {
              className: 'dsh-magpie-input',
              type: 'text',
              spellCheck: false,
              value: draft.name,
              placeholder: '例如 Runic',
              onChange: event => write({ name: event.target.value }),
            }),
          ),
          h(
            Field,
            { key: 'base', label: 'API 地址', hint: '可带或不带 /v1，插件会自动补全。' },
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
              label: '网关密钥',
              hint: isNew ? '密钥只进不出：宿主持有它，之后不会再回显。' : '留空表示保持原密钥不变；填写新值才会覆盖。',
            },
            h('input', {
              className: 'dsh-magpie-input',
              type: 'password',
              autoComplete: 'off',
              value: draft.apiKey,
              placeholder: knownKey ? '已设置（留空即保持不变）' : '粘贴网关密钥',
              onChange: event => write({ apiKey: event.target.value }),
            }),
          ),
          h(
            Field,
            {
              key: 'admin',
              label: '管理密钥',
              hint: '管理页地址里的 k 参数。它独立于网关密钥，只用来打开管理页面、换取登录；'
                + '插件不会拿它请求模型。留空则「打开管理界面」置灰。',
            },
            h('input', {
              className: 'dsh-magpie-input',
              type: 'password',
              spellCheck: false,
              autoComplete: 'off',
              value: draft.adminKey,
              placeholder: draft.hasAdminKey && draft.adminKey === '' ? '已设置（留空即保持不变）' : '管理页 ?k= 后面的那串',
              onChange: event => write({ adminKey: event.target.value }),
            }),
            h(
              Field,
              {
                key: 'adminBase',
                label: '管理页地址（可选）',
                hint: '管理页与网关不在同一个地址时填这里，例如 http://192.168.2.16:8000。留空则用网关地址。',
              },
              h('input', {
                className: 'dsh-magpie-input',
                type: 'text',
                spellCheck: false,
                value: draft.adminBaseUrl || '',
                placeholder: '留空 = 与网关同地址',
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
          if (name === '') throw new Error('网关名称不能为空。')
          if (baseUrl === '') throw new Error('API 地址不能为空。')
          const args = { id: id, name: name, baseUrl: baseUrl }
          if (draft.adminKey.trim() !== '') args.adminKey = draft.adminKey.trim()
          args.adminBaseUrl = draft.adminBaseUrl.trim()
          if (draft.apiKey.trim() !== '') args.apiKey = draft.apiKey.trim()
          applyStatus(await call('saveGateway', args))
          updateDraft(id, { apiKey: '' })
          setNotice({ kind: 'ok', text: '已保存，注册为 ' + displayNameOf({ name: name }) + '。' })
        })
      const createRow = () =>
        run('create', async () => {
          const draft = draftFor(creating === null ? {} : creating)
          const name = draft.name.trim()
          const baseUrl = draft.baseUrl.trim()
          if (name === '') throw new Error('网关名称不能为空。')
          if (baseUrl === '') throw new Error('API 地址不能为空。')
          const args = { name: name, baseUrl: baseUrl, enabled: true }
          if (draft.adminKey.trim() !== '') args.adminKey = draft.adminKey.trim()
          args.adminBaseUrl = (draft.adminBaseUrl || '').trim()
          if (draft.apiKey.trim() !== '') args.apiKey = draft.apiKey.trim()
          applyStatus(await call('saveGateway', args))
          setCreating(null)
          setNotice({ kind: 'ok', text: '已新增网关，注册为 ' + displayNameOf({ name: name }) + '。' })
        })
      const toggleRow = (row, enabled) =>
        run('toggle:' + asText(row.id), async () => {
          applyStatus(await call('setGatewayEnabled', { id: asText(row.id), enabled: enabled }))
          setNotice({
            kind: 'ok',
            text: enabled
              ? '已启用，' + displayNameOf(row) + ' 会重新出现在模型选择器里（可能需要重启 DSH）。'
              : '已停用，配置保留，但不再注册进 DSH。',
          })
        })
      const removeRow = row =>
        run('remove:' + asText(row.id), async () => {
          applyStatus(await call('removeGateway', { id: asText(row.id) }))
          setConfirmId('')
          setNotice({ kind: 'ok', text: '已删除「' + (asText(row.name) || asText(row.id)) + '」。' })
        })
      const probeRow = row =>
        run('probe:' + asText(row.id), async () => {
          const draft = draftFor(row)
          const args = {}
          if (draft.baseUrl.trim() !== '') args.baseUrl = draft.baseUrl.trim()
          if (draft.apiKey.trim() !== '') args.apiKey = draft.apiKey.trim()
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
          setNotice({ kind: 'ok', text: '连接测试完成。' })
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
          const key = 'owner:' + owner
          const at = tabs.findIndex(entry => entry.key === key)
          if (at === -1) tabs.push({ key: key, label: owner, models: [raw] })
          else tabs[at].models.push(raw)
        }
        if (groups.length > 0) tabs.unshift({ key: 'group', label: '路由组', models: groups })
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
            text: '已保留 ' + fmtCount(value.kept) + ' 个路由组，隐藏 ' + fmtCount(value.hid) + ' 个直连模型。',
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
            rows: asArray(payload.rows),
            lastError: asText(payload.lastError),
          })
        } catch (error) {
          setMcp({ gatewayId: id, servers: [], rows: [], lastError: errText(error) })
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
            skipped: asArray(value.skipped),
            restartRequired: value.restartRequired === true,
          })
          await loadMcp(id)
        } catch (error) {
          setMcp({ gatewayId: id, servers: asArray(asObject(mcp).servers), rows: asArray(asObject(mcp).rows), lastError: errText(error) })
        } finally {
          setMcpBusy('')
        }
      }
      const onMcpToggle = async (id, enabled) => {
        setMcpBusy('toggle:' + id)
        try {
          const value = asObject(await call('mcpSetEnabled', { id: id, enabled: enabled }))
          const current = asObject(mcp)
          const rows = asArray(value.rows)
          setMcp({
            gatewayId: current.gatewayId,
            servers: asArray(current.servers),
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
          ['供应商', providerIdOf(row)],
          ['密钥', row.keyConfigured === true ? '已配置' : '未配置'],
          [
            '模型',
            asNum(counts.total) === null
              ? '—'
              : fmtCount(counts.total) + ' 个 · 已显示 ' + fmtCount(counts.visible) +
                (asNum(counts.routingGroups) > 0 ? ' · 路由组 ' + fmtCount(counts.routingGroups) : ''),
          ],
        ]
        if (asText(row.version) !== '') meta.push(['版本', asText(row.version)])
        if (asText(row.keyName) !== '') meta.push(['密钥名', asText(row.keyName)])
        if (asText(row.lastError) !== '') meta.push(['错误', asText(row.lastError)])
        const actions = [
          h(Switch, {
            key: 'switch',
            on: enabled,
            disabled: blocked,
            label: (enabled ? '停用 ' : '启用 ') + (asText(row.name) || id),
            onChange: next => void toggleRow(row, next),
          }),
        ]
        actions.push(h(
          Button,
          { key: 'fold', onClick: () => setFolded({ ...folded, [foldKey]: isFolded === false }) },
          isFolded ? '展开' : '收起',
        ))
        if (confirmId === id) {
          actions.push(h(Button, { key: 'do-remove', danger: true, disabled: blocked, onClick: () => void removeRow(row) }, '确认删除'))
          actions.push(h(Button, { key: 'cancel-remove', disabled: blocked, onClick: () => setConfirmId('') }, '取消'))
        } else {
          actions.push(h(Button, { key: 'remove', disabled: blocked, onClick: () => setConfirmId(id) }, '删除'))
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
              h('span', { className: 'dsh-magpie-gw-name' }, asText(row.name) || '未命名网关'),
              enabled
                ? h('span', { className: 'dsh-magpie-pill is-ok', title: '模型选择器里显示的名字' }, '注册为 ' + displayNameOf(row))
                : h('span', { className: 'dsh-magpie-pill is-idle' }, '已停用 · 不注册'),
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
              busy === 'save:' + id ? '保存中…' : '保存',
            ),
            h(
              Button,
              { key: 'probe', disabled: blocked, onClick: () => void probeRow(row) },
              busy === 'probe:' + id ? '测试中…' : '测试连接',
            ),
            h(
              Button,
              {
                key: 'models',
                disabled: blocked,
                title: '从该网关重新拉取模型目录',
                onClick: () =>
                  void run('fetch:' + id, async () => {
                    applyStatus(await call('refreshModels', { gatewayId: id }))
                  }),
              },
              busy === 'fetch:' + id ? '刷新中…' : '刷新模型',
            ),
            h(Button, { key: 'reset', disabled: blocked, onClick: () => resetDraft(id) }, '还原'),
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
              h('span', { className: 'dsh-magpie-gw-name' }, '新增网关'),
              h(
                'span',
                { className: 'dsh-magpie-pill' },
                name === '' ? '填上名称后注册' : '注册为 ' + displayNameOf({ name: name }),
              ),
            ),
            h(
              'div',
              { className: 'dsh-magpie-gw-actions' },
              h(
                Button,
                { key: 'create', primary: true, disabled: blocked, onClick: () => void createRow() },
                busy === 'create' ? '创建中…' : '创建',
              ),
              h(Button, { key: 'cancel', disabled: blocked, onClick: () => setCreating(null) }, '取消'),
            ),
          ),
          h('div', { className: 'dsh-magpie-grid' }, gatewayFields('', draft, true)),
        )
      }
      const body = []
      if (snapshot.status === null) {
        body.push(h('div', { className: 'dsh-magpie-loading', key: 'loading' }, '正在读取 Magpie 网关状态…'))
      }
      if (snapshot.error !== '') {
        body.push(h(Alert, { key: 'store-error', level: 'error', text: '与宿主半通信失败：' + snapshot.error }))
      }
      // ---- A. gateways: the list, one editable block each ----
      body.push(
        h(
          Card,
          {
            key: 'gateways',
            title: '网关列表',
            hint: gateways.length === 0
              ? '一个网关都还没有。新增一条，填上 API 地址与网关密钥。'
              : '每个启用的网关注册成一个供应商，名字是「Magpie-网关名称」；停用只停止注册，配置照旧保留。',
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
                '新增网关',
              ),
            ],
          },
          h(
            'div',
            { className: 'dsh-magpie-fields' },
            gateways.length === 0 && creating === null
              ? h('div', { className: 'dsh-magpie-note', key: 'empty' }, '还没有配置任何网关。')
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
          ['模型', fmtCount(countOf(probe.models)) + ' 个', asText(probe.modelError)],
          ['密钥', asText(probeQuota.key) || asText(probeQuota.name) || '—', asText(probeQuota.lastError)],
          ['MCP 服务', fmtCount(countOf(probe.mcpServers)) + ' 个', asText(probe.mcpError)],
          ['检查时间', stampText(probe.checkedAt), ''],
        ]
        body.push(
          h(
            Card,
            { key: 'probe', title: '连接测试结果' + (asText(probe.name) === '' ? '' : ' · ' + asText(probe.name)) },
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
                  h(Alert, { key: 'probe-alert-' + index, level: asText(asObject(item).level), text: asText(asObject(item).text) }),
                ),
              ),
          ),
        )
      }
      // ---- B. models: tabs per supplier, visibility and order inside a tab ----
      const offHint = selectedOff ? '该网关已停用，启用后才能调整模型。' : ''
      body.push(
        h(
          Card,
          {
            key: 'models',
            title: '模型（显隐与顺序）',
            hint:
              '按标签页分开管理：先是路由组，之后每个直连供应商一页。搜索、全部显示/隐藏、上下移动都只作用于当前标签页；' +
              '「只保留路由组」与「恢复默认顺序」是整个网关的操作。',
            extra: [
              h(
                Button,
                {
                  key: 'groups',
                  disabled: blocked || models.length === 0,
                  onClick: onKeepGroups,
                  title: '整网关操作：保留所有路由组，隐藏全部直连模型',
                },
                busy === 'keepRoutingGroups' ? '应用中…' : '只保留路由组',
              ),
              h(
                Button,
                {
                  key: 'order',
                  disabled: blocked || models.length === 0,
                  onClick: onResetOrder,
                  title: '整网关操作：恢复该网关的默认顺序',
                },
                '恢复默认顺序',
              ),
              h(
                Button,
                {
                  key: 'refresh',
                  disabled: blocked,
                  onClick: onRefreshModels,
                  title: '从该网关重新拉取模型目录',
                },
                busy === 'refreshModels' ? '刷新中…' : '刷新模型',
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
                h('span', { className: 'dsh-magpie-field-label' }, '网关'),
                h(
                  'select',
                  {
                    className: 'dsh-magpie-select',
                    value: selectedId,
                    'aria-label': '选择要管理的网关',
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
                      (asText(row.name) || asText(row.id)) + (row.enabled === false ? '（已停用）' : ''),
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
              h('span', { className: 'dsh-magpie-field-label' }, '路由组额度显示'),
              h(
                'select',
                {
                  className: 'dsh-magpie-select',
                  value: groupQuotaView,
                  disabled: blocked,
                  'aria-label': '路由组模型的额度显示方式',
                  onChange: event => { void saveGroupQuotaView(event.target.value) },
                },
                h('option', { value: 'whole', key: 'whole' }, '整体汇总'),
                h('option', { value: 'provider', key: 'provider' }, '按供应商分别显示'),
              ),
              h('span', { className: 'dsh-magpie-hint' }, '路由组会跨多个供应商，选「整体汇总」只给一行合计，选「按供应商」逐个列出。'),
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
              ? h('div', { className: 'dsh-magpie-note' }, '这个网关的目录是空的。填好地址与密钥后点「测试连接」或「刷新模型」。')
              : h(
                'div',
                { className: 'dsh-magpie-actions' },
                h('input', {
                  className: 'dsh-magpie-input dsh-magpie-search',
                  type: 'search',
                  value: query,
                  placeholder: '在「' + tabTitle + '」里搜索模型名、分组或来源',
                  'aria-label': '搜索模型',
                  onChange: event => setQuery(event.target.value),
                }),
                h(
                  Button,
                  {
                    key: 'show',
                    disabled: blocked || selectedOff || tabModels.length === 0,
                    onClick: () => setTabVisible(true),
                    title: '只作用于当前标签页：显示这一页的全部模型',
                  },
                  '全部显示',
                ),
                h(
                  Button,
                  {
                    key: 'hide',
                    disabled: blocked || selectedOff || tabModels.length === 0,
                    onClick: () => setTabVisible(false),
                    title: '只作用于当前标签页：隐藏这一页的全部模型',
                  },
                  '全部隐藏',
                ),
                h('span', { className: 'dsh-magpie-count' }, '本页已显示 ' + shown + ' / ' + tabModels.length),
              ),
            models.length === 0
              ? null
              : matches.length === 0
                ? h('div', { className: 'dsh-magpie-note' }, '这个标签页里没有匹配的模型。')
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
                            title: '在当前标签页内上移',
                            'aria-label': '上移 ' + asText(model.name),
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
                            title: '在当前标签页内下移',
                            'aria-label': '下移 ' + asText(model.name),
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
                          model.image === true ? h('span', { className: 'dsh-magpie-tag' }, '图片') : null,
                          model.reasoning === true ? h('span', { className: 'dsh-magpie-tag' }, '推理') : null,
                          model.fromGateway === false ? h('span', { className: 'dsh-magpie-tag' }, '本地快照') : null,
                        ),
                        h('span', { className: 'dsh-magpie-row-sub' }, sub.length === 0 ? '—' : sub),
                      ),
                      h(Switch, {
                        on: visible,
                        disabled: blocked || selectedOff,
                        label: (visible ? '隐藏 ' : '显示 ') + asText(model.name),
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
            title: 'MCP 服务' + (scopeName === '' ? '' : ' · ' + scopeName),
            hint: '网关自己提供的 MCP 服务可以一键注册成本 profile 里的普通 MCP 行，之后由 MCP 管理器统一启停。MCP 列表按网关读取。',
            extra: [
              h(
                Button,
                { key: 'list', disabled: mcpBusy !== '' || selectedId === '', onClick: () => void loadMcp(selectedId) },
                mcpBusy === 'list' ? '读取中…' : '读取网关 MCP 列表',
              ),
              h(
                Button,
                { key: 'sync', disabled: mcpBusy !== '' || selectedId === '', onClick: () => void onMcpSync(selectedId) },
                mcpBusy === 'sync' ? '同步中…' : '同步到 DSH',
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
                selectedId === '' ? '先在上面的网关列表里选一个网关。' : '还没有读取这个网关的 MCP 列表。',
              )
              : h(
                'div',
                { className: 'dsh-magpie-fields' },
                h(
                  FoldSection,
                  {
                    storageKey: PREF_MCP_SERVERS,
                    title: '网关提供（' + mcpServers.length + '）',
                    summary: mcpServers.length === 0 ? '空' : '可同步到 DSH',
                  },
                  mcpServers.length === 0
                    ? h('div', { className: 'dsh-magpie-note' }, '网关没有列出 MCP 服务。')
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
                    title: '已注册到 DSH（' + mcpRows.length + '）',
                    summary: mcpRows.length === 0 ? '空' : '已启用 ' + mcpEnabled + ' / ' + mcpRows.length,
                  },
                  mcpRows.length === 0
                    ? h('div', { className: 'dsh-magpie-note' }, '还没有注册任何网关 MCP 行。')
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
                            label: (enabled ? '停用 ' : '启用 ') + (asText(row.serverName) || id),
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
                  '同步完成：新增 ' + syncResult.added.length + ' 行，跳过 ' + syncResult.skipped.length + ' 行。',
                ),
                syncResult.added.length === 0
                  ? null
                  : h('div', { className: 'dsh-magpie-note' }, '新增：' + syncResult.added.join('、')),
                syncResult.skipped.length === 0
                  ? null
                  : h(
                    'div',
                    { className: 'dsh-magpie-note' },
                    '跳过：' + syncResult.skipped.map(item => {
                      const row = asObject(item)
                      return asText(row.id) + (asText(row.reason) === '' ? '' : '（' + asText(row.reason) + '）')
                    }).join('、'),
                  ),
                syncResult.restartRequired
                  ? h(Alert, { level: 'warn', text: '重启 DSH 后生效。' })
                  : null,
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
          h('h2', { className: 'dsh-magpie-title' }, 'Magpie 网关'),
          h(
            'p',
            { className: 'dsh-magpie-sub' },
            '把一个或多个 Magpie 网关接进 DSH：每个启用的网关注册成一个供应商，在模型选择器里显示为「Magpie-网关名称」。' +
              '这里管理网关连接、模型标签页与 MCP 服务；用量与订阅情况在左侧栏的「网关管理」面板里看。',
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
      for (const rawEntry of gateway === null ? [] : asArray(gateway.models)) {
        const entry = asObject(rawEntry)
        if (asText(entry.id) !== modelId) continue
        upstream = asText(entry.owner)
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
      const title = known ? buildQuotaTitle(quota) : 'Magpie 网关额度读取中…'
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
            name: key,
            left: left,
            percent: 100 - left,
            state: '剩余 ' + (Number.isInteger(shown) ? shown : shown.toFixed(1)) + '%' + (bucket.used > 0 ? ' · ' + bucket.used + ' 项用尽' : ''),
            title: key + ' · ' + bucket.count + ' 项 / ' + bucket.providers.size + ' 家上游 · 加权剩余 ' + shown + '%',
          })
        }
        if (wallets.size > 0) {
          const list = [...wallets.values()]
          // The summary names what an allowance measures, not who owns it: the
          // provider names belong to the per-upstream view, where they are the
          // row labels. Here a wallet is just an amount.
          const shown = list.slice(0, 2).map(wallet => wallet.balance).join(' · ')
          rows.push({
            name: '余额',
            left: null,
            percent: null,
            state: shown + (list.length > 2 ? ' 等 ' + list.length + ' 项' : ''),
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
          const who = accounts !== null && accounts !== undefined && accounts > 0 ? accounts + ' 个账号' : ''
          const wallet = bucket.wallet
          if (bucket.weight <= 0) {
            if (wallet === undefined) continue
            const text = wallet.balance !== '' ? '余额 ' + wallet.balance : (wallet.error !== '' ? wallet.error : '无额度数据')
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
          const money = wallet !== undefined && wallet.balance !== '' ? ' · 余额 ' + wallet.balance : ''
          rows.push({
            name: bucket.name,
            left: tightest,
            percent: 100 - tightest,
            state: '剩余 ' + (Number.isInteger(shown) ? shown : shown.toFixed(1)) + '%' + (bucket.used > 0 ? ' · 用尽' : '') + (who !== '' ? ' · ' + who : '') + money,
            title: bucket.name + ' · ' + bucket.count + ' 项' + (who !== '' ? ' / ' + who : '') + ' · 最紧窗口剩余 ' + shown + '%（加权 ' + meanShown + '%）' + (money === '' ? '' : money),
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
        for (const rawMember of asArray(asObject(group).members)) {
          const member = asObject(rawMember)
          const provider = asText(member.provider)
          if (provider === '') continue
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
        const memberProviders = new Set(asArray(group.members).map(rawMember => asText(asObject(rawMember).provider)).filter(id => id !== ''))
        const memberAccounts = new Map()
        for (const rawMember of asArray(group.members)) {
          const member = asObject(rawMember)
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
          const info = windowInfo(rawWindow)
          const usedPct = asNum(info.usedPct)
          const remainingPct = asNum(info.remainingPct)
          const left = remainingPct === null ? (usedPct === null ? 100 : 100 - usedPct) : remainingPct
          rows.push({
            name: asText(info.name) || asText(asObject(rawWindow).name) || '额度',
            percent: Math.max(0, Math.min(100, 100 - left)),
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
                return used >= limitNum ? tipWords('Used up') : '已用 ' + Math.round(Math.min(100, (used / limitNum) * 100)) + '%'
              }
              return asText(asObject(rawWindow).display) || '暂无额度数据'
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
        const groupDoc = groupForModel(groups, upstream, modelId)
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
          const bits = [statusTotal + ' 家上游']
          if (usable > 0) bits.push('可用 ' + usable)
          if (spent > 0) bits.push('用尽 ' + spent)
          if (unknown > 0) bits.push('无数据 ' + unknown)
          line.textContent = bits.join(' · ')
          line.title = '这个模型的路由组成员里，还有几家上游能接单'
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
            fill.style.width = window.percent.toFixed(1) + '%'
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
          line1.append('今天：')
          const total = document.createElement('b')
          total.textContent = fmtCount(dayUsage.total)
          line1.append(total, ' token ')
          const parts = []
          if (dayUsage.input !== null) parts.push('输入 ' + fmtCount(dayUsage.input))
          if (dayUsage.output !== null) parts.push('输出 ' + fmtCount(dayUsage.output))
          if (dayUsage.cache > 0) parts.push('缓存 ' + fmtCount(dayUsage.cache))
          if (parts.length > 0) {
            const dim = document.createElement('span')
            dim.className = 'dsh-magpie-tip-usage-dim'
            dim.textContent = '（' + parts.join(' · ') + '）'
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
            calls.textContent = (dayUsage.cost !== null ? ' · ' : '') + fmtCount(dayUsage.calls) + ' 个请求'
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
            h('span', { className: 'dsh-magpie-card-title' }, 'Magpie 网关'),
            h(
              'span',
              { className: 'dsh-magpie-card-state' },
              gateways.length === 0 ? '未配置' : gateways.length + ' 个网关 · 已启用 ' + on,
            ),
          ),
          h(
            'div',
            { className: 'dsh-magpie-card-body' },
            gateways.length === 0
              ? '还没有配置任何网关。'
              : '每个启用的网关是一个独立供应商，在模型选择器里显示为「Magpie-网关名称」。在「设置 → Magpie 网关」里新增、编辑或停用。',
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
                        ? '模型 —'
                        : '模型 ' + fmtCount(counts.total) + ' · 已显示 ' + fmtCount(counts.visible),
                    ),
                  ),
                  h('span', { className: 'dsh-magpie-tag' }, enabled ? '已启用' : '已停用'),
                )
              }),
            ),
          h('button', { type: 'button', className: 'dsh-magpie-button', onClick: openSettings }, '打开 Magpie 网关设置'),
        )
      }
      const enabled = row.enabled !== false
      const counts = asObject(row.counts)
      const lines = [['供应商', providerIdOf(row)]]
      if (asText(row.baseUrl) !== '') lines.push(['地址', asText(row.baseUrl)])
      lines.push(['模型', asNum(counts.total) === null ? '—' : fmtCount(counts.total) + ' 个'])
      lines.push(['密钥', row.keyConfigured === true ? '已配置' : '未配置'])
      if (asText(row.lastError) !== '') lines.push(['错误', asText(row.lastError)])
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
            !enabled ? '已停用' : asText(row.lastError) !== '' ? '有错误' : '已连接',
          ),
        ),
        h(
          'div',
          { className: 'dsh-magpie-card-body' },
          enabled
            ? '网关模型已注册到模型选择器，可在这里或 Magpie 网关设置页按标签页调整显隐与顺序。'
            : '该网关已停用：配置保留，但不会注册进 DSH 的模型选择器。',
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
          enabled ? '打开 Magpie 网关设置' : '去启用或修改该网关',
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
     * One gateway's block in the management panel.
     *
     * The panel is where usage lives, so every gateway gets its own block:
     * connection state, what its key spent, the provider → account → window
     * quota cards, and a button to that gateway's own console. MCP is not here
     * on purpose — models and MCP belong to the settings page, usage belongs to
     * this panel.
     */
/**
     * One gateway's detail: state, the console's numbers, models, then quota.
     *
     * The reference console leads with five numbers (tokens, requests, cost,
     * cache hit rate, output speed) and only then lists providers. This block
     * follows that order, because the first question about a gateway is "what is
     * it doing", not "which subscriptions does it hold".
     */
/** A clock time from either an epoch (ms or s) or an ISO string. */
/** A clock time from either an epoch (ms or s) or an ISO string. */
    function fmtClock(value) {
      const raw = asNum(value)
      const at = raw !== null ? (Math.abs(raw) > 1e12 ? raw : raw * 1000) : Date.parse(String(value || ''))
      if (!Number.isFinite(at)) return asText(value) === '' ? '—' : asText(value)
      const when = new Date(at)
      const pad = n => String(n).padStart(2, '0')
      return pad(when.getHours()) + ':' + pad(when.getMinutes()) + ':' + pad(when.getSeconds())
    }

    /** A duration in seconds, from milliseconds. Unknown is a dash, never 0. */
    function fmtSeconds(ms) {
      const n = asNum(ms)
      if (n === null || n <= 0) return '—'
      if (n < 1000) return Math.round(n) + ' 毫秒'
      return (n / 1000).toFixed(1) + ' 秒'
    }

    /** Output tokens per second, from a request row's own numbers. */
    function fmtRowSpeed(row) {
      const out = asNum(row.out)
      const ms = asNum(row.ms)
      if (out === null || ms === null || ms <= 0) return '—'
      return Math.round(out / (ms / 1000)) + ' token/秒'
    }

    /** Cache hit rate of one request: reads over reads plus fresh input. */
    function fmtRowCache(row) {
      const read = asNum(row.cache_read) || 0
      const input = asNum(row.in) || 0
      if (read + input === 0) return '—'
      return (Math.round((read / (read + input)) * 1000) / 10) + '%'
    }

    /** Mask an account identifier: keep it recognisable, not readable. */
    function maskAccount(value) {
      const text = asText(value)
      if (text === '') return ''
      // An email keeps its first character and its domain suffix; anything else
      // keeps its head and tail. Either way it stays distinguishable between
      // accounts, which is the point of showing it at all.
      const at = text.indexOf('@')
      if (at > 0) {
        const name = text.slice(0, at)
        const domain = text.slice(at + 1)
        const head = name.slice(0, Math.min(3, name.length))
        const tail = domain.slice(-4)
        return head + '***@***' + tail
      }
      if (text.length <= 4) return text.slice(0, 1) + '***'
      return text.slice(0, 3) + '***' + text.slice(-4)
    }

    /** "3 分钟前" from an ISO timestamp; blank when it is not a time. */
    function fmtAgo(value) {
      const at = Date.parse(String(value || ''))
      if (!Number.isFinite(at)) return '—'
      const seconds = Math.max(0, Math.round((Date.now() - at) / 1000))
      if (seconds < 60) return '刚刚'
      if (seconds < 3600) return Math.round(seconds / 60) + ' 分钟前'
      if (seconds < 86400) return Math.round(seconds / 3600) + ' 小时前'
      return Math.round(seconds / 86400) + ' 天前'
    }

    /**
     * A bar chart in the console's own shape: a `.chart` card holding `.bars`, each
     * `.bar` a column with an `<i>` fill whose height is the share of the peak.
     */
    function barChart(points) {
      const values = points.map(point => asNum(point.value) || 0)
      const peak = Math.max(1, ...values)
      return h(
        'div',
        { className: 'chart' },
        h('div', { className: 'peak' }, fmtCount(peak)),
        h(
          'div',
          { className: 'bars' },
          points.map(point =>
            h(
              'div',
              { className: 'bar', key: point.label, title: point.label + ' · ' + fmtCount(point.value) },
              h('i', {
                style: { height: Math.max(2, Math.round(((asNum(point.value) || 0) / peak) * 100)) + '%' },
              }),
            )),
        ),
        // One label every few bars, as the console does: a tick per hour would run
        // together long before the panel is narrow.
        h(
          'div',
          { className: 'heat-foot' },
          points
            .filter((point, index) => index % Math.max(1, Math.ceil(points.length / 6)) === 0)
            .map(point => h('span', { key: 'lab-' + point.label, className: 'heat-mo' }, point.label)),
        ),
      )
    }

    /**
     * The console's heat grid: `.heat-grid` of `<i>` cells, intensity in the fill's
     * opacity. One row here, because a month of days is a strip rather than a year.
     */
    function heatGrid(days) {
      const values = days.map(day => asNum(day.value) || 0)
      const peak = Math.max(1, ...values)
      return h(
        'div',
        {
          className: 'heat-grid',
          // Seven weekday rows, one column per week: the console's own arrangement.
          style: {
            gridTemplateColumns: 'repeat(' + Math.max(1, Math.ceil(days.length / 7)) + ', minmax(8px, 1fr))',
            gridTemplateRows: 'repeat(7, auto)',
            gridAutoFlow: 'column',
          },
        },
        days.map(day => {
          const value = asNum(day.value) || 0
          const share = value === 0 ? 0 : Math.min(1, value / peak)
          return h('i', {
            key: day.date,
            title: day.date + ' · ' + fmtCount(value),
            style: { background: 'var(--mp-accent)', opacity: String(value === 0 ? 0.08 : 0.25 + share * 0.75) },
          })
        }),
      )
    }

    /**
     * One gateway's detail, on the console's three pages.
     *
     * 概览 and 请求 and 上下文 all read the console API through `adminData`, which
     * signs in with the admin key: those documents are only served to a session,
     * and the gateway key cannot see them. Without an admin key the block says so
     * and falls back to what the key itself may read.
     */
    function MagpieGatewayBlock(props) {
      const row = asObject(props.gateway)
      const quota = props.quota === null || props.quota === undefined ? null : asObject(props.quota)
      const enabled = row.enabled !== false
      const adminUrl = asText(row.adminUrl).trim()
      const counts = asObject(row.counts)
      const spend = asObject(quota === null ? {} : quota.usage)
      const alerts = asArray(quota === null ? [] : quota.alerts)
      const topModels = asArray(quota === null ? [] : quota.topModels)
      const speeds = asArray(quota === null ? [] : quota.speeds)
      const gatewayId = asText(row.id)

      const [period, setPeriod] = react.useState('today')
      const [tab, setTab] = react.useState('overview')
      const [admin, setAdmin] = react.useState(null)
      // A wallet has no accounts to read, so its amount comes from the console's
      // own probe route, keyed by provider id.
      const [balances, setBalances] = react.useState(null)
      // The console's own stylesheet, scoped by the host to `.dsh-magpie-console`.
      // Fetched once per gateway and kept in a style element, so the cards are drawn
      // by the console's rules rather than by an imitation of them.
      react.useEffect(() => {
        if (gatewayId === '') return
        let live = true
        const sheetId = 'dsh-magpie-console-css'
        call('consoleCss', { gatewayId: gatewayId })
          .then(value => {
            if (!live) return
            const css = String((value && value.css) || '')
            if (css === '') return
            let element = document.getElementById(sheetId)
            if (element === null) {
              element = document.createElement('style')
              element.id = sheetId
              document.head.appendChild(element)
            }
            element.textContent = css
          })
          .catch(() => { /* no stylesheet is survivable; the base rules still apply */ })
        return () => { live = false }
      }, [gatewayId])
      const [adminError, setAdminError] = react.useState('')

      react.useEffect(() => {
        if (gatewayId === '') return undefined
        let live = true
        setAdminError('')
        // Read on mount, then every five seconds: a page left open should be a
        // live view of the gateway, not a snapshot of when it was opened.
        const read = () => {
          call('adminData', { gatewayId: gatewayId, period: period, limit: 50 })
            .then(value => { if (live) { setAdmin(value); setAdminError('') } })
            .catch(error => { if (live) setAdminError(errText(error)) })
          call('balances', { gatewayId: gatewayId })
            .then(value => { if (live) setBalances(value) })
            .catch(() => { /* a silent wallet must not blank the page */ })
        }
        read()
        const timer = setInterval(read, 5000)
        return () => { live = false; clearInterval(timer) }
      }, [gatewayId, period])

      const doc = admin === null ? {} : asObject(admin)
      const ready = doc.configured === true
      const summary = asObject(doc.summary)
      const traffic = asObject(doc.traffic)
      const heatmap = asObject(doc.heatmap)
      const requestsDoc = asObject(doc.requests)
      const sessionsDoc = asObject(doc.sessions)
      const history = asObject(doc.history)
      const spendBucket = asObject(spend[period])
      const num = (value, otherwise) => (asNum(value) === null ? otherwise : asNum(value))
      const requests = asArray(requestsDoc.rows)

      // ---- five numbers, from the console's own summary ----
      const tiles = []
      if (Object.keys(summary).length > 0) {
        const input = num(summary.input, 0)
        const output = num(summary.output, 0)
        const cacheRead = num(summary.cache_read, 0)
        const cacheBase = input + cacheRead
        tiles.push({
          key: 'tokens',
          label: 'Token',
          value: fmtCount(input + output),
          title: fmtExact(input + output) + ' token',
          sub: '输入 ' + fmtCount(input) + ' · 输出 ' + fmtCount(output) +
            (cacheRead > 0 ? ' · 缓存 ' + fmtCount(cacheRead) : ''),
        })
        tiles.push({
          key: 'calls',
          label: '请求',
          value: fmtCount(num(summary.calls, 0)),
          sub: '失败 ' + fmtCount(num(summary.errors, 0)) +
            ' · 取消 ' + fmtCount(num(summary.canceled, 0)) +
            ' · 重试后成功 ' + fmtCount(num(summary.retried, 0)),
        })
        if (asNum(spendBucket.cost) !== null) {
          tiles.push({ key: 'cost', label: '费用', value: fmtCost(spendBucket.cost), sub: '本密钥' })
        } else if (asNum(summary.cost) !== null) {
          tiles.push({ key: 'cost', label: '费用', value: fmtCost(summary.cost), sub: '本周期' })
        } else {
          tiles.push({ key: 'cost', label: '费用', value: '—', sub: '网关未提供计价' })
        }
        tiles.push({
          key: 'cache',
          label: '缓存命中率',
          value: cacheBase > 0 ? (Math.round((cacheRead / cacheBase) * 1000) / 10) + '%' : '—',
          sub: cacheRead > 0 ? '缓存读取 ' + fmtCount(cacheRead) : '尚无缓存累计',
        })
        tiles.push({
          key: 'speed',
          label: '输出速度',
          value: num(summary.reasoning, 0) > 0 ? fmtCount(summary.reasoning) + ' 推理' : '—',
          sub: '推理计入输出 · ' + fmtCount(num(summary.cache_write, 0)) + ' 缓存写入',
        })
      }

      const modelRows = topModels
        .map(model => ({
          name: asText(asObject(model).label) || asText(asObject(model).id) || '—',
          calls: num(asObject(model).calls, 0),
          input: num(asObject(model).input, 0),
          output: num(asObject(model).output, 0),
          cache: num(asObject(model).cache_read, 0),
          cost: asNum(asObject(model).cost),
        }))
        .sort((a, b) => (b.input + b.output + b.cache) - (a.input + a.output + a.cache))

      const table = (columns, rows) =>
        h(
          'table',
          { className: 'led-spd' },
          h('thead', null, h('tr', null, columns.map(title => h('th', { key: title }, title)))),
          h('tbody', null, rows),
        )

      const requestColumns = ['时间', 'Agent', '模型', '供应商', '输入', '输出', '缓存', '费用', '首字', '耗时', '速度', '状态']
      const requestRow = (item, index) => {
        const entry = asObject(item)
        const status = asNum(entry.status)
        return h(
          'tr',
          { key: asText(entry.rid) || 'row-' + index },
          h('td', { className: 'nm' }, fmtClock(entry.t)),
          h('td', null, asText(entry.agentName) || asText(entry.agent) || '—'),
          h('td', { className: 'nm' }, asText(entry.model) || '—'),
          h('td', null, asText(entry.providerName) || asText(entry.provider) || '—'),
          h('td', null, fmtCount(entry.in)),
          h('td', null, fmtCount(entry.out)),
          h('td', null, fmtRowCache(entry)),
          h('td', null, entry.priced === false ? '未计价' : fmtCost(entry.cost)),
          h('td', null, fmtSeconds(entry.ttft_ms)),
          h('td', null, fmtSeconds(entry.ms)),
          h('td', null, fmtRowSpeed(entry)),
          h('td', null, status === null ? '—' : String(status)),
        )
      }

      const historyPoints = asArray(history.days).map(day => ({
        label: asText(asObject(day).day).slice(5),
        value: asObject(day).requests,
      }))
      const heatDays = asArray(heatmap.days).map(day => ({
        date: asText(asObject(day).date),
        value: asObject(day).tokens === undefined ? asObject(day).calls : asObject(day).tokens,
      }))
      // The manager document describes sessions; the reads document only lists
      // which agents are being read, so it cannot fill a table.
      const sessionList = asObject(doc.sessionList)
      const sessions = asArray(sessionList.sessions)

      const open = () => {
        if (adminUrl === '') return
        try {
          window.open(adminUrl, '_blank', 'noopener')
        } catch (error) {
          console.warn('dsh-magpie: 打开管理界面失败', error)
        }
      }
      const meta = [
        ['注册为', displayNameOf(row)],
        ['供应商', providerIdOf(row)],
        ['密钥', row.keyConfigured === true ? '已配置' : '未配置'],
        ['管理密钥', row.adminKeyConfigured === true ? '已配置' : '未配置'],
        ['地址', asText(row.baseUrl) === '' ? '（未填写）' : asText(row.baseUrl)],
      ]
      if (asText(row.lastError) !== '') meta.push(['错误', asText(row.lastError)])

      const tabs = [['overview', '概览'], ['requests', '请求'], ['context', '上下文']]
      const tabStrip = h(
        'div',
        { className: 'dsh-magpie-tabs', role: 'tablist' },
        tabs.map(pair =>
          h(
            'button',
            {
              key: pair[0],
              type: 'button',
              role: 'tab',
              'aria-selected': tab === pair[0] ? 'true' : 'false',
              className: 'dsh-magpie-tab' + (tab === pair[0] ? ' is-on' : ''),
              onClick: () => setTab(pair[0]),
            },
            pair[1],
          )),
      )

      return h(
        'section',
        { className: 'dsh-magpie-gw-panel' + (enabled ? '' : ' is-off') },
        h(
          'div',
          { className: 'dsh-magpie-gw-head' },
          h(
            'div',
            { className: 'dsh-magpie-gw-title' },
            h('span', { className: 'dsh-magpie-gw-name' }, asText(row.name) || displayNameOf(row)),
            h('span', { className: 'dsh-magpie-pill' + (enabled ? ' is-ok' : ' is-idle') }, enabled ? '已启用' : '已停用'),
            asText(row.version) === '' ? null : h('span', { className: 'dsh-magpie-tag' }, 'v' + asText(row.version)),
            asNum(counts.total) === null ? null : h('span', { className: 'dsh-magpie-tag' }, fmtCount(counts.total) + ' 模型'),
          ),
          h(
            'div',
            { className: 'dsh-magpie-actions' },
            h(
              'div',
              { className: 'dsh-magpie-periods' },
              [['today', '今天'], ['7d', '7 天'], ['30d', '30 天']].map(pair =>
                h(
                  'button',
                  {
                    key: pair[0],
                    type: 'button',
                    className: 'dsh-magpie-period' + (period === pair[0] ? ' is-on' : ''),
                    onClick: () => setPeriod(pair[0]),
                  },
                  pair[1],
                )),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-magpie-button',
                disabled: adminUrl === '',
                title: adminUrl === '' ? '请先在「设置 → Magpie 网关」里填写这个网关的管理密钥' : adminUrl,
                onClick: open,
              },
              adminUrl === '' ? '未配置管理密钥' : '打开管理界面',
            ),
          ),
        ),
        enabled ? null : h('div', { className: 'dsh-magpie-note' }, '已停用：配置保留，但不会注册进 DSH 的模型选择器。'),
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
        tabStrip,
        admin !== null && doc.configured === false
          ? h(Alert, {
            level: 'warn',
            text: '这个网关没有管理密钥，控制台的用量、请求与上下文读不到。到「设置 → Magpie 网关」填上管理页 ?k= 那串即可。',
          })
          : null,
        adminError === '' ? null : h(Alert, { level: 'warn', text: '控制台读取失败：' + adminError }),
        admin !== null && asArray(doc.errors).length > 0
          ? h(Alert, { level: 'warn', text: '部分页面读取失败：' + asArray(doc.errors).join('；') })
          : null,
        alerts.length === 0
          ? null
          : h(
            'div',
            { className: 'dsh-magpie-fields' },
            alerts.map((item, index) =>
              h(Alert, { key: 'alert-' + index, level: asText(asObject(item).level), text: asText(asObject(item).text) })),
          ),

        tab === 'overview'
          ? h(
            'div',
            { className: 'dsh-magpie-detail-body' },
            tiles.length === 0
              ? null
              : h(
                'div',
                // The console's own KPI grid: cells separated by 1px of --line, so the
                // whole row reads as one card with dividers rather than five boxes.
                { className: 'stats', style: { gridTemplateColumns: 'repeat(' + tiles.length + ', minmax(0, 1fr))' } },
                tiles.map(tile =>
                  h(
                    'div',
                    { className: 'kpi', key: tile.key, title: tile.title },
                    h('b', null, tile.value),
                    h('span', null, tile.label),
                    tile.sub === '' ? null : h('small', null, tile.sub),
                  )),
              ),
            historyPoints.length === 0
              ? null
              : h(
                'div',
                { className: 'dsh-magpie-subsection' },
                h('h3', { className: 'dsh-magpie-subsection-title' }, '每天请求'),
                barChart(historyPoints),
              ),
            heatDays.length === 0
              ? null
              : h(
                'div',
                { className: 'dsh-magpie-subsection' },
                h('h3', { className: 'dsh-magpie-subsection-title' }, '用量热力图'),
                h(
                  'div',
                  { className: 'dsh-magpie-note' },
                  '最近 ' + heatDays.length + ' 天 · 上行 ' + fmtCount(traffic.up) + ' 字节 · 下行 ' + fmtCount(traffic.down) + ' 字节',
                ),
                heatGrid(heatDays),
              ),
            modelRows.length === 0
              ? null
              : h(
                'div',
                { className: 'dsh-magpie-subsection' },
                h('h3', { className: 'dsh-magpie-subsection-title' }, '模型用量'),
                table(['模型', '调用', '输入', '输出', '缓存', '费用'], modelRows.map(model =>
                  h(
                    'tr',
                    { key: model.name },
                    h('td', { className: 'nm' }, model.name),
                    h('td', null, fmtCount(model.calls)),
                    h('td', null, fmtCount(model.input)),
                    h('td', null, fmtCount(model.output)),
                    h('td', null, fmtCount(model.cache)),
                    h('td', null, model.cost === null ? '—' : fmtCost(model.cost)),
                  ))),
              ),
            requests.length === 0
              ? null
              : h(
                'div',
                { className: 'dsh-magpie-subsection' },
                h('h3', { className: 'dsh-magpie-subsection-title' }, '最近 5 条请求'),
                table(requestColumns, requests.slice(0, 5).map(requestRow)),
              ),
            modelRows.length === 0
              ? null
              : h(
                'div',
                { className: 'dsh-magpie-subsection' },
                h('h3', { className: 'dsh-magpie-subsection-title' }, '调用最多的模型'),
                table(['模型', '调用', '费用'], modelRows.slice(0, 5).map(model =>
                  h(
                    'tr',
                    { key: 'top-' + model.name },
                    h('td', { className: 'nm' }, model.name),
                    h('td', null, fmtCount(model.calls)),
                    h('td', null, model.cost === null ? '—' : fmtCost(model.cost)),
                  ))),
              ),
            speeds.length === 0
              ? null
              : h(
                'div',
                { className: 'dsh-magpie-subsection' },
                h('h3', { className: 'dsh-magpie-subsection-title' }, '速度'),
                table(['模型', '吞吐', '首字'], speeds.slice(0, 8).map((item, index) => {
                  const entry = asObject(item)
                  const tps = asNum(entry.tps)
                  const ttft = asNum(entry.ttftMs)
                  return h(
                    'tr',
                    { key: 'speed-' + (asText(entry.model) || index) },
                    h('td', { className: 'nm' }, asText(entry.model) || '—'),
                    h('td', null, tps === null ? '—' : Math.round(tps * 10) / 10 + ' tok/s'),
                    h('td', null, ttft === null ? '—' : (ttft / 1000).toFixed(1) + ' 秒'),
                  )
                })),
              ),
            // The quota belongs to this page, not to every page: it was rendered
            // after the tab switch, so it followed 请求 and 上下文 as well.
            h(
              'div',
              { className: 'dsh-magpie-subsection' },
              h('h3', { className: 'dsh-magpie-subsection-title' }, '额度'),
              quota === null
                ? h('div', { className: 'dsh-magpie-note' }, '还没有读取这个网关的额度。')
                : h(QuotaBody, { quota: quota, loading: false, showUsage: false, showAlerts: false, maskUser: true, balances: balances }),
            ),
          )
          : null,

        tab === 'requests'
          ? h(
            'div',
            { className: 'dsh-magpie-detail-body' },
            requests.length === 0
              ? h('div', { className: 'dsh-magpie-note' }, ready ? '这个周期还没有请求记录。' : '需要管理密钥才能读取请求记录。')
              : h(
                'div',
                { className: 'dsh-magpie-subsection' },
                h(
                  'h3',
                  { className: 'dsh-magpie-subsection-title' },
                  '最近 ' + requests.length + ' 条请求' + (asNum(requestsDoc.total) > requests.length ? '（共 ' + fmtCount(requestsDoc.total) + '）' : ''),
                ),
                table(requestColumns, requests.map(requestRow)),
              ),
          )
          : null,

        tab === 'context'
          ? h(
            'div',
            { className: 'dsh-magpie-detail-body' },
            sessions.length === 0
              ? h('div', { className: 'dsh-magpie-note' }, ready ? '这个周期还没有会话。' : '需要管理密钥才能读取会话。')
              : h(
                'div',
                { className: 'dsh-magpie-subsection' },
                h('h3', { className: 'dsh-magpie-subsection-title' }, '最近的会话'),
                table(['会话', 'Agent', '模型', '输入', '输出', '缓存', '费用', '最后活动'], sessions.slice(0, 50).map((item, index) => {
                  const entry = asObject(item)
                  const models = asArray(entry.models)
                  const first = models.length === 0 ? {} : asObject(models[0])
                  const priced = asNum(entry.cost)
                  return h(
                    'tr',
                    { key: asText(entry.id) || 'session-' + index },
                    h(
                      'td',
                      { className: 'nm', title: asText(entry.cwd) },
                      asText(entry.title) || asText(entry.id) || '—',
                    ),
                    h('td', null, asText(entry.agent) || '—'),
                    h('td', { className: 'nm' }, asText(first.model) || '—'),
                    h('td', null, fmtCount(entry.input)),
                    h('td', null, fmtCount(entry.output)),
                    h('td', null, fmtCount(entry.cache_read)),
                    h('td', null, asText(entry.unpriced) === 'true' || priced === null ? '未计价' : fmtCost(priced)),
                    h('td', null, fmtAgo(entry.last)),
                  )
                })),
                h(
                  'div',
                  { className: 'dsh-magpie-note' },
                  '会话由网关提供：标题、Agent、模型与用量。控制台那个「上下文占用 x%」是从每个会话的记录里现算的，网关没有按会话公开这份计算，所以这里不显示百分比——给了也是编的。',
                ),
              ),
          )
          : null,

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

  function usageRunnerSource(bundle, language, strings) {
    const head = [
      '"use strict";',
      bundle.globals || '',
      'var __bridge = arguments[0]; var __lang = arguments[1]; var __strings = arguments[2];',
      'window.__magpieLang = __lang;',
      'window.__magpieStrings = window.__magpieStrings || {};',
    'window.__magpieStrings[__lang] = Object.assign(window.__magpieStrings[__lang] || {}, __strings || {});',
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
      'try { if (typeof I18N === "object" && I18N.zh) { window.__magpieStrings.zh = Object.assign(window.__magpieStrings.zh || {}, I18N.zh); window.__magpieStrings[__lang] = Object.assign(window.__magpieStrings[__lang] || {}, I18N.zh) } } catch (error) {}',
      // The console's own table lacks 181 keys the page asks for (its `t()` returns the key
      // unchanged), and a few of its strings are plain literals. Ours ride in `strings`: they
      // are merged into the table before the static labels are translated.
      'try { if (typeof I18N === "object" && __strings) I18N.zh = Object.assign(I18N.zh || {}, __strings) } catch (error) {}',
      // magpie.strings() writes into the kernel's own strings shelf, which the page's t()
      // does not read (it reads I18N[locale]). Everything the plugin's words added is in
      // window.__magpieStrings: fold it into I18N so t() finds it too.
      'try { if (typeof I18N === "object" && window.__magpieStrings) { for (var __l in window.__magpieStrings) { I18N[__l] = Object.assign(I18N[__l] || {}, window.__magpieStrings[__l]) } } } catch (error) {}',
      // The vendored i18n keeps `let locale` at "en" and reads the system language: this page
      // is Chinese, so point it there first, then translate the static labels — the order
      // matters, since translateStatic() reads the language it is given.
      'try { locale = "zh"; document.documentElement.lang = "zh-CN" } catch (error) {}',
      // translateStatic() walks the document's `[data-t]` elements, and the page's markup is
      // mounted a moment later, so one pass translates nothing; it is retried briefly.
      'try { var __i = 0; var __tick = function () { try { if (typeof translateStatic === "function") translateStatic() } catch (error) {} __i += 1; if (__i < 10) setTimeout(__tick, 150) }; __tick() } catch (error) {}',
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
        '    var nodes = document.querySelectorAll("[data-t], [data-tp], .opt, .segs button, .seg");',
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
          path: resolved,
          method: body === undefined ? 'GET' : 'POST',
          body,
        })
      },
    }
    const factory = new Function(usageRunnerSource(bundle, language, strings))
    const runner = factory(bridge, language, strings)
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
    const paintIcons = async () => {
      for (let attempt = 0; attempt < 12; attempt += 1) {
        await new Promise(done => setTimeout(done, 500))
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
    if (typeof MutationObserver === 'function') {
      let queued = false
      const observer = new MutationObserver(() => {
        if (queued) return
        queued = true
        setTimeout(() => {
          queued = false
          dropSessionsTab(host)
          void fillUsageIcons(host, gatewayId)
        }, 200)
      })
      observer.observe(host, { childList: true, subtree: true })
    }
    return runner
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
    const [error, setError] = react.useState('')
    const gatewayId = props.gatewayId || ''
    const language = props.language || 'zh'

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
          const vendor = await call('vendorBundle')
          if (!live) return
          // the vendored files are the console's own; the kernel is the head, app.js runs after
          // the client that registers the page, exactly as the console orders them
          const bundle = {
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
          if (!bundle.page) throw new Error('缺少 vendor 资源')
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
        mountUsagePage(host, bundle, 'zh', bundle.strings || {}, id)
        } catch (failure) {
          if (live) setError(failure && failure.message ? failure.message : String(failure))
        }
      }
      void load()
      return () => {
        live = false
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
      // Status and quota every five seconds, so the rail's counts and the cards
      // keep up without anyone pressing anything.
      react.useEffect(() => {
        let live = true
        const read = async () => {
          try {
            await store.loadStatus()
            if (!live) return
            store.setQuota(await call('quota'))
          } catch (error) {
            if (live) console.warn('dsh-magpie: 刷新状态失败', error)
          }
        }
        void read()
        const timer = setInterval(() => void read(), 5000)
        return () => { live = false; clearInterval(timer) }
      }, [])
      const snapshot = useStore()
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
          store.setQuota(await call('quota'))
          setNotice({ kind: 'ok', text: '额度已刷新。' })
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
            h('h2', { className: 'dsh-magpie-title' }, '网关管理'),
            h(
              'p',
              { className: 'dsh-magpie-sub' },
              gateways.length === 0
                ? '还没有配置任何网关。'
                : '共 ' + gateways.length + ' 个网关，已启用 ' + enabledCount +
                  ' 个。用量与额度由各网关自己的密钥汇报。',
            ),
          ),
        ),
        snapshot.status === null
          ? h('div', { className: 'dsh-magpie-loading' }, '正在读取网关状态…')
          : null,
        asText(snapshot.error) === ''
          ? null
          : h(Alert, { level: 'error', text: '与宿主半通信失败：' + asText(snapshot.error) }),
        notice === null ? null : h(Alert, { level: notice.kind === 'error' ? 'error' : 'ok', text: notice.text }),
        gateways.length === 0
          ? h(
            'div',
            { className: 'dsh-magpie-note' },
            '还没有配置任何网关。到「设置 → Magpie 网关」新增一个，填好地址与密钥后模型就会出现在选择器里。',
          )
          : h(
            'div',
            { className: 'dsh-magpie-split' },
            h(
              'nav',
              { className: 'dsh-magpie-rail', 'aria-label': '网关' },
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
      ctx.effect(
        () =>
          ctx.slots.inject('settings.section', () =>
            ctx.slots.register(
              {
                name: 'settings.section',
                id: NS,
                order: 13,
                label: () => 'Magpie 网关',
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
                  label: () => '网关管理',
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
    exports.inject = ['slots']
    exports.name = NS
    return module.exports  },})