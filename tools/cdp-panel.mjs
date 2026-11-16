/**
 * Drive the isolated instance: open it, click into the magpie panel, and report what the
 * panel shows (plus a screenshot).
 */
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { writeFileSync } from 'node:fs'

const url = process.argv[2]
const port = Number(process.argv[3] || 9610)
const shot = process.argv[4] || 'panel.png'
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
    logs.push('[' + message.params.type + '] ' + text.slice(0, 260))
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

console.log('boot dialog:', JSON.stringify(await evaluate("/entry did not activate|import failed/.test(document.body.innerText)")))

// open Settings, then the magpie section
console.log('settings click:', JSON.stringify(await evaluate(`(() => {
  const nodes = [...document.querySelectorAll('button, [role="button"], a, [data-slot]')]
  const hit = nodes.find(node => /设置|Settings/.test(node.textContent || ''))
  if (!hit) return 'no settings control'
  hit.click()
  return 'clicked: ' + (hit.textContent || '').trim().slice(0, 30)
})()`)))
await delay(2500)

console.log('panel click:', JSON.stringify(await evaluate(`(() => {
  const nodes = [...document.querySelectorAll('button, [role="button"], a, li, div')]
  const hit = nodes.find(node => /网关管理|Magpie/.test(node.textContent || '') && (node.textContent || '').length < 40)
  if (!hit) return 'no magpie control'
  hit.click()
  return 'clicked: ' + (hit.textContent || '').trim().slice(0, 40)
})()`)))
await delay(6000)

console.log('panel present:', JSON.stringify(await evaluate(
  "({ panel: !!document.querySelector('.dsh-magpie-panel'), usage: !!document.querySelector('.dsh-magpie-usage'), host: !!document.querySelector('.dsh-magpie-usage-host'), view: !!document.getElementById('view-usage'), error: (document.querySelector('.dsh-magpie-usage-error')||{}).textContent || '' })")))
console.log('view-usage children:', JSON.stringify(await evaluate(
  "(() => { const v = document.getElementById('view-usage'); return v ? v.children.length + ' / ' + v.className : 'none' })()")))

console.log('\nconsole (last 14):')
for (const line of logs.slice(-14)) console.log('  ' + line)

const picture = await send('Page.captureScreenshot', { format: 'png' })
if (picture.result?.data) {
  writeFileSync(shot, Buffer.from(picture.result.data, 'base64'))
  console.log('\nscreenshot:', shot)
}

socket.close()
child.kill()
