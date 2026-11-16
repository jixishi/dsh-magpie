/**
 * Read whatever the boot caught (it renders errors into a <pre>).
 */
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

const url = process.argv[2] || 'http://127.0.0.1:7800/'
const port = Number(process.argv[3] || 9351)
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'

const child = spawn(edge, ['--headless=new', '--disable-gpu', '--remote-debugging-port=' + port,
  '--user-data-dir=' + process.env.TEMP + '\\edge-cdp-' + port, url], { stdio: 'ignore' })

let target = null
for (let attempt = 0; attempt < 40 && target === null; attempt += 1) {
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
await delay(13000)

const evaluate = async expression => {
  const reply = await send('Runtime.evaluate', { expression, returnByValue: true })
  if (reply.result?.exceptionDetails) return 'THREW: ' + reply.result.exceptionDetails.text
  return reply.result?.result?.value
}

console.log('error boxes:', JSON.stringify(await evaluate("[...document.querySelectorAll('pre')].map(p => p.textContent.slice(0, 400))")))
console.log('stats html:', JSON.stringify(await evaluate("document.getElementById('stats').outerHTML.slice(0, 120)")))

socket.close()
child.kill()