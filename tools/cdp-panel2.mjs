/**
 * Click through: dismiss the preview dialog, open the magpie panel, report what it shows.
 */
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { writeFileSync } from 'node:fs'

const url = process.argv[2]
const port = Number(process.argv[3] || 9620)
const shot = process.argv[4] || 'panel-iso.png'
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'

const child = spawn(edge, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=' + port,
  '--user-data-dir=' + process.env.TEMP + '\\edge-app-' + port, '--window-size=1500,1400', url], { stdio: 'ignore' })

let target = null
for (let attempt = 0; attempt < 80 && target === null; attempt += 1) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    target = list.find(item => item.type === 'page' && item.webSocketDebuggerUrl) || null
  } catch {
    // not up yet
  }
  if (target === null) await delay(250)
}
if (target === null) {
  console.log('no target')
  child.kill()
  process.exit(1)
}

const socket = new WebSocket(target.webSocketDebuggerUrl)
let id = 1
const pending = new Map()
const logs = []
socket.addEventListener('message', event => {
  const message = JSON.parse(event.data)
  if (message.id !== undefined && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
    return
  }
  if (message.method === 'Runtime.consoleAPICalled') {
    const text = (message.params.args || []).map(arg => arg.value ?? arg.description ?? arg.type).join(' ')
    logs.push('[' + message.params.type + '] ' + text.slice(0, 300))
  }
  if (message.method === 'Runtime.exceptionThrown') {
    const detail = message.params.exceptionDetails
    logs.push('[exception] ' + (detail.exception?.description || detail.text).split('\n')[0])
  }
})
const send = (method, params = {}) => new Promise(resolve => {
  const mine = id++
  pending.set(mine, resolve)
  socket.send(JSON.stringify({ id: mine, method, params }))
})
await new Promise(resolve => socket.addEventListener('open', resolve))
await send('Runtime.enable')
await send('Page.enable')
await delay(15000)

const evaluate = async expression => {
  const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (reply.result?.exceptionDetails) return 'THREW: ' + (reply.result.exceptionDetails.exception?.description || '').split('\n')[0]
  return reply.result?.result?.value
}

const clickText = async text => evaluate(`(() => {
  const nodes = [...document.querySelectorAll('button, [role="button"], a, li, span, div')]
  const hit = nodes.filter(node => (node.textContent || '').trim() === ${JSON.stringify(text)}).pop()
  if (!hit) return 'not found'
  hit.click()
  return 'clicked'
})()`)

console.log('dismiss dialog:', await clickText('继续'))
await delay(1500)
console.log('open panel:', await clickText('网关管理'))
await delay(7000)

console.log('state:', JSON.stringify(await evaluate(`({
  panel: !!document.querySelector('.dsh-magpie-panel'),
  usage: !!document.querySelector('.dsh-magpie-usage'),
  host: !!document.querySelector('.dsh-magpie-usage-host'),
  view: !!document.getElementById('view-usage'),
  viewChildren: (document.getElementById('view-usage') || { children: [] }).children.length,
  error: (document.querySelector('.dsh-magpie-usage-error') || {}).textContent || '',
})`)))

console.log('diagnostics:', JSON.stringify(await evaluate(`({
  magpie: typeof window.magpie,
  pages: Object.keys(window.__magpiePages || {}),
  hostHtml: (document.querySelector('.dsh-magpie-usage-host') || { innerHTML: '' }).innerHTML.length,
  anyViewUsage: !!document.querySelector('#view-usage'),
  views: [...document.querySelectorAll('main.view')].map(v => v.id),
  lang: window.__magpieLang || '',
  strings: Object.keys(window.__magpieStrings || {}),
})`)))

console.log('\nconsole (last 16):')
for (const line of logs.slice(-16)) console.log('  ' + line)

console.log('scroll:', JSON.stringify(await evaluate(`(() => {
  const detail = document.querySelector('.dsh-magpie-panel')
  if (!detail) return 'no detail'
  detail.scrollTop = detail.scrollHeight
  const host = document.querySelector('.dsh-magpie-usage-host')
  const view = document.getElementById('view-usage')
  const last = view ? view.lastElementChild : null
  return {
    detailScroll: detail.scrollHeight + '/' + detail.clientHeight + ' top=' + detail.scrollTop,
    viewHeight: view ? Math.round(view.getBoundingClientRect().height) : -1,
    hostHeight: host ? Math.round(host.getBoundingClientRect().height) : -1,
    lastBottom: last ? Math.round(last.getBoundingClientRect().bottom) : -1,
    detailBottom: Math.round(detail.getBoundingClientRect().bottom),
  }
})()`)))
await new Promise(done => setTimeout(done, 800))

const picture = await send('Page.captureScreenshot', { format: 'png' })
if (picture.result?.data) {
  writeFileSync(shot, Buffer.from(picture.result.data, 'base64'))
  console.log('\nscreenshot:', shot)
}

socket.close()
child.kill()
