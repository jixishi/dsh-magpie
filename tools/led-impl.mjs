export function allTokens(x) {
  const item = x || {}
  return (Number(item.input) || 0) + (Number(item.output) || 0)
    + (Number(item.cache_read) || 0) + (Number(item.cache_write) || 0)
}

/**
 * The Requests page's trend chart and ranking, built to the console's own geometry and
 * markup.
 *
 * Taken from the console's app.js `drawLedColumns`/`drawLedRank`: a `div.plot` holding an
 * SVG whose margins are 44/6/8/22, one slot per bucket, stacked `rect.col[data-k]` segments
 * coloured `var(--c1…)`, a `rect.col.all` total, and a transparent `rect.led-day` per slot
 * for hovering. The ranking rows are `button.rk` with `div.rk-a` (dot, name, value),
 * `div.rk-bar > i`, and `div.rk-b` for the sub-line.
 */

const LED_SHOWN = 6

export function ledSpeed(x) {
  const item = x || {}
  return item.decode_ms > 0 ? (1000 * item.decode_out) / item.decode_ms : 0
}

export function ledPart(metric, x) {
  const item = x || {}
  if (metric === 'speed') return ledSpeed(item)
  if (metric === 'traffic') return (Number(item.up_bytes) || 0) + (Number(item.down_bytes) || 0)
  if (metric === 'cost') return Number(item.cost) || 0
  if (metric === 'calls') return Number(item.calls) || 0
  // a category entry carries input/output rather than a tokens total
  if (typeof item.tokens === 'number') return item.tokens
  return (Number(item.input) || 0) + (Number(item.output) || 0)
}

export function ledAxis(max) {
  if (!(max > 0)) return 4
  const step = 10 ** Math.floor(Math.log10(max / 4))
  for (const multiple of [1, 2, 2.5, 5, 10]) if (multiple * step * 4 >= max) return multiple * step * 4
  return 10 * step * 4
}

export function ledTick(point, bucket) {
  const date = new Date(point.time)
  if (bucket === 'hour') return date.toLocaleTimeString(intlLang(), { hour: '2-digit', minute: '2-digit' })
  return date.toLocaleDateString(intlLang(), { month: 'numeric', day: 'numeric' })
}

export function ledCategories(ledger, split, metric) {
  const list = ((ledger && ledger.by && ledger.by[split]) || []).slice()
  list.sort((a, b) => ledPart(metric, b) - ledPart(metric, a) || ledPart('tokens', b) - ledPart('tokens', a))
  const top = list.slice(0, LED_SHOWN).map((item, index) => ({ ...item, color: 'var(--c' + ((index % 8) + 1) + ')' }))
  return { top, rest: list.slice(LED_SHOWN), list }
}

export function drawLedColumns(box, ledger, split, metric, line, chooseDay) {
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
}

export function drawLedRank(host, ledger, split, metric, chooseKey) {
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
}