/**
 * The preview's boot script.
 *
 * The console opens a page by calling the hook the plugin registered (`open()`), and
 * that is what builds the tab strip and loads the data. Calling `renderUsage()` alone
 * drew the Overview but left `#usageTab` empty, so Requests/Sessions/Context could not
 * be reached. This prefers `open()` and falls back to the renderer.
 */
(function () {
  // The page's words and number formats follow this; the plugin sets it from the host's
  // locale service instead.
  window.__magpieLang = new URLSearchParams(location.search).get('lang') || 'zh'

  document.querySelectorAll('.view').forEach(function (view) {
    view.hidden = view.id !== 'view-usage'
  })
  const view = document.getElementById('view-usage')
  if (view) view.hidden = false

  const show = function (label, error) {
    const box = document.createElement('pre')
    box.style.cssText = 'position:fixed;left:8px;bottom:8px;right:8px;max-height:40%;overflow:auto;background:#2a1b1b;color:#f28b82;border:1px solid #f28b82;border-radius:8px;padding:10px;font-size:12px;z-index:99'
    box.textContent = label + ': ' + error.message + '\n' + (error.stack || '')
    document.body.appendChild(box)
  }

  window.addEventListener('error', function (event) {
    show('PAGE ERROR', { message: event.message || '', stack: event.error && event.error.stack ? event.error.stack : '' })
  })

  // Only Overview, Requests and Context are wanted: the Sessions tab is dropped from
  // the strip the page builds (its data comes from the agent's own session files).
  const dropSessions = function () {
    for (const button of document.querySelectorAll('#usageTab .opt')) {
      // by the page's own segment id: the label is translated (会话), the id is not
      if (button.dataset.seg === 'sessions') {
        button.remove()
        return true
      }
    }
    return false
  }

  // app.js translates [data-t] labels after each render; this port has to do the same.
  const translate = function () {
    if (typeof t !== 'function') return
    for (const node of document.querySelectorAll('[data-t]')) {
      const key = node.dataset.t || node.textContent
      if (!key) continue
      const words = t(key)
      if (words !== node.textContent) node.textContent = words
    }
    for (const node of document.querySelectorAll('[data-tp]')) {
      const key = node.dataset.tp || node.placeholder
      if (!key) continue
      node.placeholder = t(key)
    }
  }

  // Wrap the page's own tab renderer so Sessions never comes back.
  const wrapTabRenderer = function () {
    if (typeof window.renderUsageTab !== 'function' || window.__usageTabWrapped) return
    const original = window.renderUsageTab
    window.renderUsageTab = function () {
      const result = original.apply(this, arguments)
      dropSessions()
      return result
    }
    window.__usageTabWrapped = true
  }

  const run = function () {
    const descriptor = window.magpiePages && window.magpiePages.usage
    try {
      if (descriptor && typeof descriptor.mount === 'function') {
        try { descriptor.mount() } catch (error) { console.log('mount threw', error) }
      }
      // Draw from the data injected with the page (state/usage) rather than through the
      // page's own loader: the loader leaves skeletons until its fetches settle, and the
      // data it would fetch is already here.
      wrapTabRenderer()
      if (typeof renderUsageTab === 'function') renderUsageTab()
      if (typeof renderPeriod === 'function') renderPeriod()
      if (typeof renderUsage === 'function') renderUsage()
      dropSessions()
      translate()
      // The Overview's allowances come from their own endpoint.
      if (typeof loadQuotas === 'function') {
        Promise.resolve(loadQuotas('all')).then(function () { translate() }).catch(function (error) { console.log('loadQuotas threw', error) })
      }
    } catch (error) {
      show('BOOT ERROR', error)
    }
  }

  setTimeout(run, 500)
  setTimeout(run, 2500)

  // ?tab=requests|sessions|context opens that tab, so each pane can be checked (and
  // screenshotted) on its own.
  const wanted = new URLSearchParams(location.search).get('tab')
  if (wanted) {
    setTimeout(function () {
      const button = [...document.querySelectorAll('#usageTab .opt')]
        .find(item => item.dataset.seg === wanted.toLowerCase())
      if (button) button.click()
    }, 3000)
  }
})()