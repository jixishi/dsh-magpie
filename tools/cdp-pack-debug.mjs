/**
 * What did the packer actually compute?
 */
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

const url = process.argv[2] || 'http://127.0.0.1:7836/'
const port = Number(process.argv[3] || 9480)
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'

const child = spawn(edge, ['--headless=new', '--disable-gpu', '--remote-debugging-port=' + port,
  '--user-data-dir=' + process.env.TEMP + '\\edge-cdp-' + port, '--window-size=1500,2200', url], { stdio: 'ignore' })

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
await delay(14000)

const evaluate = async expression => {
  const reply = await send('Runtime.evaluate', { expression, returnByValue: true })
  if (reply.result?.exceptionDetails) return 'THREW: ' + (reply.result.exceptionDetails.exception?.description || '').split('\n')[0]
  return reply.result?.result?.value
}

console.log('host style:', JSON.stringify(await evaluate(`(() => {
  const host = document.getElementById('subscriptionUsage')
  const s = getComputedStyle(host)
  return 'display=' + s.display + ' cols=' + s.gridTemplateColumns + ' autoRows=' + s.gridAutoRows
    + ' gap=' + s.gap + ' height=' + Math.round(host.getBoundingClientRect().height)
})()`)))

console.log('\ncards:', JSON.stringify(await evaluate(`(() => {
  const host = document.getElementById('subscriptionUsage')
  return [...host.children].slice(0, 5).map(card => {
    const rect = card.getBoundingClientRect()
    return (card.dataset.key || '?') + ' area=' + (card.style.gridArea || '-')
      + ' h=' + Math.round(rect.height) + ' top=' + Math.round(rect.top) + ' left=' + Math.round(rect.left)
  })
})()`)))

console.log('\nusagePane height:', JSON.stringify(await evaluate(
  "Math.round(document.getElementById('usagePane').getBoundingClientRect().height)")))
console.log('stats visible:', JSON.stringify(await evaluate(
  "(() => { const s = document.getElementById('stats'); const r = s.getBoundingClientRect(); return 'top=' + Math.round(r.top) + ' h=' + Math.round(r.height) + ' children=' + s.childElementCount })()")))

socket.close()
child.kill()