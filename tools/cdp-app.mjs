/**
 * Open the isolated instance in Edge and read what actually happened.
 *
 * Reports every console error (the boot dialog's text comes from there), and whether the
 * page shows the "entry did not activate" dialog at all.
 */
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

const url = process.argv[2]
if (!url) {
  console.log('usage: node tools/cdp-app.mjs <url> [port]')
  process.exit(1)
}
const port = Number(process.argv[3] || 9600)
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'

const child = spawn(edge, ['--headless=new', '--disable-gpu', '--remote-debugging-port=' + port,
  '--user-data-dir=' + process.env.TEMP + '\\edge-app-' + port, '--window-size=1500,1200', url], { stdio: 'ignore' })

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
await delay(18000)

const evaluate = async expression => {
  const reply = await send('Runtime.evaluate', { expression, returnByValue: true })
  if (reply.result?.exceptionDetails) return 'THREW: ' + (reply.result.exceptionDetails.exception?.description || '').split('\n')[0]
  return reply.result?.result?.value
}

console.log('title:', JSON.stringify(await evaluate('document.title')))
console.log('body text (first 300):', JSON.stringify(await evaluate("document.body.innerText.replace(/\\s+/g,' ').slice(0,300)")))
console.log('has boot dialog text:', JSON.stringify(await evaluate("/entry did not activate|import failed/.test(document.body.innerText)")))
console.log('\nconsole (last 12):')
for (const line of logs.slice(-12)) console.log('  ' + line)

socket.close()
child.kill()
