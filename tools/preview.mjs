/**
 * Preview server: the console's own page code, rendered with helpers we implement.
 *
 * Serves the console's HTML (scripts stripped) and injects, in the console's own
 * order: our kernel, the globals it lacks, the data, the usage plugin's i18n and
 * client (which builds `#view-usage`), the page itself, then boot.
 *
 * Port comes from argv[2] (default 7797).
 */
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const port = Number(process.argv[2] || 7797)
const HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const settings = JSON.parse(readFileSync(join(HOME, 'storages', 'magpie', 'settings.json'), 'utf8'))
const gateway = (settings.gateways || [])[0] || {}
const key = /[?&]k=([^&]+)/.exec(String(gateway.adminUrl || ''))?.[1] || ''
const origin = new URL(String(gateway.adminUrl || 'https://magpie.starss.cc')).origin

const signIn = await fetch(`${origin}/?k=${key}`, { redirect: 'manual' })
const cookie = (signIn.headers.getSetCookie?.() ?? []).map(part => part.split(';')[0]).join('; ')
const pageHtml = await (await fetch(`${origin}/`, { headers: { cookie } })).text()
const srcs = [...pageHtml.matchAll(/<script[^>]+src="([^"]+)"/g)].map(m => m[1])
const load = async pattern => {
  const src = srcs.find(item => pattern.test(item))
  return src === undefined ? '' : (await fetch(`${origin}${src.startsWith('/') ? '' : '/'}${src}`, { headers: { cookie } })).text()
}

const usageI18n = await load(/plugins\/usage\/i18n\.js/)
const usageClient = await load(/plugins\/usage\/client\.js/)
const usagePage = await load(/plugins\/usage\/page\.js/)
// The Context tab's loader is `window.loadContext`, which this file provides; without
// it the tab draws nothing at all.
const contextJs = await load(/^context\.js/) || await load(/\/context\.js/)
const globals = readFileSync(join(process.cwd(), 'tools', 'page-globals.js'), 'utf8')
const boot = readFileSync(join(process.cwd(), 'tools', 'boot.js'), 'utf8')

const getJson = async path => {
  const response = await fetch(`${origin}${path}`, { headers: { cookie, accept: 'application/json' } })
  const text = await response.text()
  try {
    return JSON.parse(text)
  } catch {
    return { error: text.slice(0, 200), status: response.status }
  }
}

/** Extract the I18N table out of the console's i18n.js (data only, evaluated as an object). */
const i18nSource = await load(/^i18n\.js/) || await load(/\/i18n\.js/)
const i18nTableFor = wanted => {
  const at = i18nSource.indexOf('const I18N = {')
  if (at === -1) return {}
  const start = i18nSource.indexOf('{', at)
  let depth = 0
  let index = start
  for (; index < i18nSource.length; index += 1) {
    const char = i18nSource[index]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) break
    }
  }
  try {
    const table = new Function('return ' + i18nSource.slice(start, index + 1))()
    return table[wanted] || {}
  } catch (error) {
    console.log('i18n extract failed:', error.message)
    return {}
  }
}
const requestedLang = process.env.PREVIEW_LANG || 'zh'
const strings = { [requestedLang]: i18nTableFor(requestedLang) }
console.log('i18n entries for', requestedLang + ':', Object.keys(strings[requestedLang]).length)

const state = await getJson('/api/state')
const usage = await getJson('/api/usage?period=today')

const kernel = `
window.__magpieStrings = { zh: {}, 'zh-TW': {}, en: {} }
const magpiePages = {}
window.magpiePages = magpiePages
window.magpie = {
  strings(table) {
    for (const lang of Object.keys(table || {})) {
      window.__magpieStrings[lang] = Object.assign(window.__magpieStrings[lang] || {}, table[lang])
    }
  },
  plugin(id, setup) {
    const ctx = {
      slots: {
        add(kind, descriptor) {
          if (kind !== 'page') return
          magpiePages[descriptor.key] = descriptor
          const section = document.createElement('main')
          section.className = 'view'
          section.id = 'view-' + descriptor.key
          section.innerHTML = descriptor.html || ''
          const views = document.querySelectorAll('.view')
          const last = views.length > 0 ? views[views.length - 1] : null
          if (last !== null) last.insertAdjacentElement('afterend', section)
          else document.body.append(section)
        },
      },
    }
    try { setup(ctx) } catch (error) { console.log('plugin setup threw', error) }
  },
  ui: {},
}
`

const dataScript = `window.__magpieLang = ${JSON.stringify(requestedLang)};\n`
  + `window.__magpieStrings = Object.assign(window.__magpieStrings || {}, ${JSON.stringify(strings)});\n`
  + `var state = ${JSON.stringify(state)};\nvar usage = ${JSON.stringify(usage)};\n`

const stripped = pageHtml
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
  .replace(/<script\b[^>]*\/>/gi, '')
  // The console's own chrome (title bar and top navigation) is not part of the page we
  // are porting: only what sits below it is.
  .replace(/<header\b[\s\S]*?<\/header>/i, '')
  .replace(/<nav\b[^>]*class="[^"]*\bptabs\b[^"]*"[^>]*>[\s\S]*?<\/nav>/i, '')
  // the footer holds the Profiles button and Quit, neither of which belongs here
  .replace(/<footer\b[\s\S]*?<\/footer>/i, '')

const injected = [
  '<script src="/kernel.js"></script>',
  '<script src="/globals.js"></script>',
  '<script src="/data.js"></script>',
  '<script src="/usage-i18n.js"></script>',
  '<script src="/usage-client.js"></script>',
  '<script src="/context.js"></script>',
  '<script src="/usage-page.js"></script>',
  '<script src="/boot.js"></script>',
].join('')

const document = stripped.includes('</body>')
  ? stripped.replace('</body>', injected + '</body>')
  : stripped + injected


// Injected only for /real: hide the console chrome, open Usage, drop the Sessions tab.
const realOverlay = `
<script>
(function () {
  const style = document.createElement('style')
  style.textContent = 'header, #nav, .ptabs { display: none !important } body { padding-top: 0 !important }'
  document.head.append(style)
  const wait = setInterval(function () {
    const item = [...document.querySelectorAll('button, a, .nav-sub, [data-page]')]
      .find(node => /^\s*Usage\s*$/.test(node.textContent || ''))
    if (item) {
      item.click()
      clearInterval(wait)
      setTimeout(function () {
        const tab = [...document.querySelectorAll('#usageTab .opt')]
          .find(node => /^\s*Sessions\s*$/.test(node.textContent || ''))
        if (tab) tab.remove()
      }, 1200)
    }
  }, 400)
})()
<\/script>
`
const realDocument = pageHtml.includes('</body>')
  ? pageHtml.replace('</body>', realOverlay + '</body>')
  : pageHtml + realOverlay

console.log('console html', pageHtml.length, '| page', usagePage.length, '| globals', globals.length, '| boot', boot.length)

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  const send = (type, body) => {
    response.writeHead(200, { 'content-type': type + '; charset=utf-8' })
    response.end(body)
  }
  if (url.pathname === '/') return send('text/html', document)
  if (url.pathname === '/real' || url.pathname === '/real/') return send('text/html', realDocument)
  if (url.pathname === '/kernel.js') return send('application/javascript', kernel)
  if (url.pathname === '/globals.js') return send('application/javascript', globals)
  if (url.pathname === '/data.js') return send('application/javascript', dataScript)
  if (url.pathname === '/usage-i18n.js') return send('application/javascript', usageI18n)
  if (url.pathname === '/usage-client.js') return send('application/javascript', usageClient)
  if (url.pathname === '/context.js') return send('application/javascript', contextJs)
  if (url.pathname === '/usage-page.js') return send('application/javascript', usagePage)
  if (url.pathname === '/boot.js') return send('application/javascript', boot)

  // Under /real/ the console's own assets must come from the gateway untouched.
  const upstreamPath = url.pathname.startsWith('/real/') ? url.pathname.slice('/real'.length) : url.pathname
  const upstream = await fetch(`${origin}${upstreamPath}${url.search}`, {
    method: request.method,
    headers: { cookie, 'content-type': request.headers['content-type'] || 'application/json' },
    body: request.method === 'GET' || request.method === 'HEAD' ? undefined : await new Promise(resolve => {
      const chunks = []
      request.on('data', chunk => chunks.push(chunk))
      request.on('end', () => resolve(Buffer.concat(chunks)))
    }),
  })
  response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') || 'application/octet-stream' })
  response.end(Buffer.from(await upstream.arrayBuffer()))
})

server.listen(port, '127.0.0.1', () => console.log('preview on http://127.0.0.1:' + port))