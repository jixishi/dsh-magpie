/**
 * The console's own packing for the Usage cards, taken from app.js
 * (packUsage, usagePlace, packUsageNow, fitQuota). It lays the cards in 260px columns, each to
 * the column that ends highest, and repacks on a ResizeObserver — which is why a card that
 * grows (an account unfolded) is moved instead of overlapping the card below it.
 *
 * Source: github.com/yetone/magpie internal/gui/assets/app.js lines 16476-16574, 18495.
 *
 * Its working state (`packed`, `frame`, `observer`) lives on `window` rather than in a
 * top-level binding: the build inlines the functions into the page, and a stray top-level
 * declaration would not survive that.
 */

export function packState() {
  if (!window.__magpiePack) window.__magpiePack = { packed: null, frame: 0, observer: null }
  return window.__magpiePack
}

export function packUsage() {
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
}

/** usagePlace packs heights hs into n columns: [column, top, height] each. */
export function usagePlace(n, hs) {
  const ends = Array(n).fill(0), at = []
  for (const h of hs.map(Math.ceil)) {
    const low = Math.min(...ends), c = ends.findIndex((e) => e <= low + 1)
    at.push([c, ends[c], h])
    ends[c] += h + 7
  }
  return { at, ends }
}

export function packUsageNow(list) {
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
}

// created on first use: the build imports this module where ResizeObserver does not exist
export function usageWatch() {
  if (packState().observer === null) {
    packState().observer = new ResizeObserver(() => {
      if (!packState().frame) packState().frame = requestAnimationFrame(packUsage)
    })
  }
  return packState().observer
}

export function fitQuota(groups) {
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
}

