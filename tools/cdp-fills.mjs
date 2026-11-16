/**
 * Are the column fills resolvable? A `fill="var(--c1)"` with no such variable renders
 * nothing, which looks exactly like "bars missing".
 */
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

const url = process.argv[2] || 'http://127.0.0.1:7859/?lang=zh&tab=requests'
const port = Number(process.argv[3] || 9543)
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'

const child = spawn(edge, ['--headless=new', '--disable-gpu', '--remote-debugging-port=' + port,
  '--user-data-dir=' + process.env.TEMP + '\\edge-cdp-' + port, '--window-size=1500,2100', url], { stdio: 'ignore' })

let target = null
for (let attempt = 0; attempt < 60 && target === null; attempt += 1) {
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
socket.addEventListener('message', event => {
  const message = JSON.parse(event.data)
  if (message.id !== undefined && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
  }
})
const send = (method, params = {}) => new Promise(resolve => {
  const mine = id++
  pending.set(mine, resolve)
  socket.send(JSON.stringify({ id: mine, method, params }))
})
await new Promise(resolve => socket.addEventListener('open', resolve))
await send('Runtime.enable')
await delay(16000)

const evaluate = async expression => {
  const reply = await send('Runtime.evaluate', { expression, returnByValue: true })
  if (reply.result?.exceptionDetails) return 'THREW: ' + (reply.result.exceptionDetails.exception?.description || '').split('\n')[0]
  return reply.result?.result?.value
}

console.log('--c1 on root:', JSON.stringify(await evaluate(
  "getComputedStyle(document.documentElement).getPropertyValue('--c1').trim()")))
console.log('--c1 on chart:', JSON.stringify(await evaluate(
  "(() => { const c = document.getElementById('ledChart'); return c ? getComputedStyle(c).getPropertyValue('--c1').trim() : 'no chart' })()")))
console.log('rect.col count:', JSON.stringify(await evaluate(
  "document.querySelectorAll('#ledChart rect.col').length")))
console.log('first rect:', JSON.stringify(await evaluate(`(() => {
  const r = document.querySelector('#ledChart rect.col')
  if (!r) return 'none'
  const box = r.getBoundingClientRect()
  return 'fill=' + r.getAttribute('fill') + ' y=' + Math.round(box.y) + ' h=' + Math.round(box.height)
    + ' w=' + Math.round(box.width) + ' computedFill=' + getComputedStyle(r).fill
})()`)))

socket.close()
child.kill()