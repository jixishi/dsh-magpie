/**
 * Open a URL in Edge and evaluate one expression, printing the value.
 *
 * usage: node tools/cdp-eval.mjs <url> <port> <clickText|-> "<expression>"
 * `clickText` (optional) is clicked before the expression runs.
 */
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

const [url, portArg, clickText, expression] = process.argv.slice(2)
const port = Number(portArg || 9640)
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
    logs.push('[' + message.params.type + '] ' + (message.params.args || []).map(a => a.value ?? a.description ?? a.type).join(' ').slice(0, 240))
  }
  if (message.method === 'Runtime.exceptionThrown') {
    logs.push('[exception] ' + (message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text).split('\n')[0])
  }
})
const send = (method, params = {}) => new Promise(resolve => {
  const mine = id++
  pending.set(mine, resolve)
  socket.send(JSON.stringify({ id: mine, method, params }))
})
await new Promise(resolve => socket.addEventListener('open', resolve))
await send('Runtime.enable')
await delay(15000)

const evaluate = async text => {
  const reply = await send('Runtime.evaluate', { expression: text, returnByValue: true, awaitPromise: true })
  if (reply.result?.exceptionDetails) return 'THREW: ' + (reply.result.exceptionDetails.exception?.description || '').split('\n')[0]
  return reply.result?.result?.value
}

const click = async text => evaluate(`(() => {
  const nodes = [...document.querySelectorAll('button, [role="button"], a, li, span, div')]
  const hit = nodes.filter(node => (node.textContent || '').trim() === ${JSON.stringify(text)}).pop()
  if (!hit) return 'not found'
  hit.click()
  return 'clicked'
})()`)

if (clickText && clickText !== '-') {
  console.log('click ' + clickText + ':', await click(clickText))
  await delay(1500)
}
if (clickText === '网关管理') {
  console.log('open panel:', await click('网关管理'))
  await delay(16000)
}

console.log(await evaluate(expression))
if (logs.length > 0) {
  console.log('\nconsole:')
  for (const line of logs.slice(-10)) console.log('  ' + line)
}

socket.close()
child.kill()
