/**
 * Ask the rendered page what it actually did, over CDP.
 *
 * Usage: node tools/cdp-probe.mjs <url> [port]
 */
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

const url = process.argv[2] || 'http://127.0.0.1:7796/'
const port = Number(process.argv[3] || 9337)
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'

const child = spawn(edge, [
  '--headless=new',
  '--disable-gpu',
  '--remote-debugging-port=' + port,
  '--user-data-dir=' + process.env.TEMP + '\\edge-cdp-' + port,
  '--window-size=1500,1300',
  url,
], { stdio: 'ignore' })

const waitForTargets = async () => {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`)
      const targets = await response.json()
      const page = targets.find(item => item.type === 'page' && item.webSocketDebuggerUrl)
      if (page !== undefined) return page
    } catch {
      // not listening yet
    }
    await delay(250)
  }
  return null
}

const target = await waitForTargets()
if (target === null) {
  console.log('CDP: no page target')
  child.kill()
  process.exit(1)
}
console.log('CDP target:', target.url)

const socket = new WebSocket(target.webSocketDebuggerUrl)
let nextId = 1
const pending = new Map()
const events = []

const send = (method, params = {}) =>
  new Promise(resolve => {
    const id = nextId++
    pending.set(id, resolve)
    socket.send(JSON.stringify({ id, method, params }))
  })

socket.addEventListener('message', event => {
  const message = JSON.parse(event.data)
  if (message.id !== undefined && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
    return
  }
  if (message.method === 'Runtime.consoleAPICalled') {
    const text = (message.params.args || []).map(arg => arg.value ?? arg.description ?? arg.type).join(' ')
    events.push('console.' + message.params.type + ': ' + text)
  }
  if (message.method === 'Runtime.exceptionThrown') {
    const detail = message.params.exceptionDetails
    const where = (detail.url || '?') + ':' + (detail.lineNumber === undefined ? '?' : detail.lineNumber + 1)
    events.push('EXCEPTION @' + where + ' — ' + (detail.exception?.description || detail.text))
  }
  if (message.method === 'Log.entryAdded') {
    events.push('log.' + message.params.entry.level + ': ' + message.params.entry.text)
  }
})

await new Promise(resolve => socket.addEventListener('open', resolve))
await send('Runtime.enable')
await send('Log.enable')
await delay(5000)

const evaluate = async expression => {
  const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (reply.result?.exceptionDetails !== undefined) {
    return 'THREW: ' + (reply.result.exceptionDetails.exception?.description || reply.result.exceptionDetails.text)
  }
  return reply.result?.result?.value
}

const answers = {
  views: await evaluate("document.querySelectorAll('.view').length"),
  viewIds: await evaluate("[...document.querySelectorAll('.view')].map(v => v.id + (v.hidden ? ':hidden' : ':shown')).join(', ')"),
  usageView: await evaluate("(() => { const v = document.getElementById('view-usage'); return v === null ? 'MISSING' : 'ok children=' + v.childElementCount + ' hidden=' + v.hidden })()"),
  statsChildren: await evaluate("(() => { const s = document.getElementById('stats'); return s === null ? 'MISSING' : String(s.childElementCount) })()"),
  renderUsage: await evaluate("typeof renderUsage"),
  hasState: await evaluate("typeof state"),
  hasUsage: await evaluate("typeof usage"),
  hasKernel: await evaluate("typeof window.magpie"),
  scripts: await evaluate("[...document.scripts].map(s => s.src ? s.src.split('/').pop() : 'inline').join(' | ').slice(0, 220)"),
  bodyText: await evaluate("document.body.innerText.replace(/\\s+/g, ' ').slice(0, 200)"),
}

console.log('\n=== page answers ===')
for (const [key, value] of Object.entries(answers)) console.log('  ' + key.padEnd(14) + value)

console.log('\n=== console / exceptions ===')
if (events.length === 0) console.log('  (none)')
for (const line of events.slice(-14)) console.log('  ' + line.slice(0, 240))

socket.close()
child.kill()