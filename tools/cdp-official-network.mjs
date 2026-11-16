/**
 * The official Usage page, inspected live: its composition *and* every request it makes.
 *
 * CDP is attached before navigation and the Network domain is on, so the resource list
 * is the page's real one — scripts in load order, stylesheets, and the /api/* calls the
 * page issues. Implementation follows this list, not guesses.
 */
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const settings = JSON.parse(readFileSync(join(HOME, 'storages', 'magpie', 'settings.json'), 'utf8'))
const gateway = (settings.gateways || [])[0] || {}
const adminUrl = String(gateway.adminUrl || '')

const port = Number(process.argv[2] || 9431)
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'

const child = spawn(edge, ['--headless=new', '--disable-gpu', '--remote-debugging-port=' + port,
  '--user-data-dir=' + process.env.TEMP + '\\edge-cdp-' + port, '--window-size=1500,2000', 'about:blank'], { stdio: 'ignore' })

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
const requests = []
const exceptions = []

socket.addEventListener('message', event => {
  const message = JSON.parse(event.data)
  if (message.id !== undefined && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
    return
  }
  if (message.method === 'Network.requestWillBeSent') {
    const request = message.params.request
    requests.push({ url: request.url, method: request.method, type: message.params.type, status: null })
  }
  if (message.method === 'Network.responseReceived') {
    const hit = requests.find(item => item.url === message.params.response.url && item.status === null)
    if (hit !== undefined) hit.status = message.params.response.status
  }
  if (message.method === 'Runtime.exceptionThrown') {
    const detail = message.params.exceptionDetails
    exceptions.push((detail.exception?.description || detail.text).split('\n')[0])
  }
})

const send = (method, params = {}) => new Promise(resolve => {
  const mine = id++
  pending.set(mine, resolve)
  socket.send(JSON.stringify({ id: mine, method, params }))
})

await new Promise(resolve => socket.addEventListener('open', resolve))
await send('Runtime.enable')
await send('Network.enable')
await send('Page.enable')
await send('Page.navigate', { url: adminUrl })
await delay(60000)

const evaluate = async expression => {
  const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (reply.result?.exceptionDetails) return 'THREW: ' + (reply.result.exceptionDetails.exception?.description || '').split('\n')[0]
  return reply.result?.result?.value
}

const short = url => url.replace(/^https?:\/\/[^/]+/, '').replace(/k=[^&]+/, 'k=***')

console.log('=== scripts, in the order the page requested them ===')
for (const item of requests.filter(request => request.type === 'Script')) {
  console.log('  ' + String(item.status).padEnd(4) + short(item.url))
}

console.log('\n=== stylesheets ===')
for (const item of requests.filter(request => request.type === 'Stylesheet')) {
  console.log('  ' + String(item.status).padEnd(4) + short(item.url))
}

console.log('\n=== api calls the page made ===')
for (const item of requests.filter(request => /\/api\//.test(request.url))) {
  console.log('  ' + String(item.status).padEnd(4) + item.method + ' ' + short(item.url))
}

console.log('\n=== other ===')
for (const item of requests.filter(request => !['Script', 'Stylesheet'].includes(request.type) && !/\/api\//.test(request.url))) {
  console.log('  ' + String(item.status).padEnd(4) + item.type + ' ' + short(item.url).slice(0, 100))
}

console.log('\nclick usage:', JSON.stringify(await evaluate(`(() => {
  const button = document.querySelector('#nav button[data-view="usage"]')
  if (!button) return 'no button'
  button.click()
  return 'clicked'
})()`)))
await delay(20000)

console.log('\n=== after opening Usage, new api calls ===')
for (const item of requests.filter(request => /\/api\//.test(request.url)).slice(-12)) {
  console.log('  ' + String(item.status).padEnd(4) + item.method + ' ' + short(item.url))
}

console.log('\n#view-usage children:')
console.log(await evaluate(`(() => {
  const view = document.getElementById('view-usage')
  if (view === null) return 'MISSING'
  return [...view.children].map(c => c.tagName.toLowerCase() + (c.id ? '#' + c.id : '') + (c.className ? '.' + String(c.className).split(' ').join('.') : '')).join('\\n')
})()`))

console.log('\nallowance block:')
console.log(await evaluate(`(() => {
  const host = document.getElementById('subscriptionUsage')
  if (host === null) return 'MISSING'
  return 'cards=' + host.querySelectorAll('.subscription-card').length + '\\n' + (host.querySelector('.subscription-card')?.outerHTML || '').slice(0, 1200)
})()`))

const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
if (shot.result?.data) {
  writeFileSync('preview-official-live.png', Buffer.from(shot.result.data, 'base64'))
  console.log('\nscreenshot: preview-official-live.png')
}
console.log('exceptions:', exceptions.length === 0 ? '(none)' : exceptions.slice(0, 3).join(' | '))

socket.close()
child.kill()