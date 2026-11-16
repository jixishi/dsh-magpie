/**
 * Verify all four tabs against the panes they actually draw into.
 *
 * `#ledReqPane` is the single-request detail view, not the list: the Requests tab draws
 * into `#ledgerPane`. Sessions draws into `#sessionsPane`, Context into `#contextPane`.
 */
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

const url = process.argv[2] || 'http://127.0.0.1:7808/'
const port = Number(process.argv[3] || 9380)
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'

const child = spawn(edge, ['--headless=new', '--disable-gpu', '--remote-debugging-port=' + port,
  '--user-data-dir=' + process.env.TEMP + '\\edge-cdp-' + port, '--window-size=1500,1600', url], { stdio: 'ignore' })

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
const exceptions = []
socket.addEventListener('message', event => {
  const message = JSON.parse(event.data)
  if (message.id !== undefined && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
    return
  }
  if (message.method === 'Runtime.exceptionThrown') {
    const detail = message.params.exceptionDetails
    exceptions.push((detail.url || '?').split('/').pop() + ':' + (detail.lineNumber + 1) + ' ' + (detail.exception?.description || detail.text).split('\n')[0])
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
  const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (reply.result?.exceptionDetails) return 'THREW: ' + (reply.result.exceptionDetails.exception?.description || '').split('\n')[0]
  return reply.result?.result?.value
}

console.log('tabs:', JSON.stringify(await evaluate("[...document.querySelectorAll('#usageTab .opt')].map(b => b.textContent.trim())")))

for (const name of ['Overview', 'Requests', 'Sessions', 'Context']) {
  const clicked = await evaluate(`(() => {
    const button = [...document.querySelectorAll('#usageTab .opt')].find(b => b.textContent.trim() === '${name}')
    if (!button) return 'no button'
    button.click()
    return 'clicked'
  })()`)
  await delay(9000)
  const state = await evaluate(`(() => {
    const pane = id => {
      const node = document.getElementById(id)
      if (node === null) return id + '=MISSING'
      return id + '=' + (node.hidden ? 'hidden' : 'shown') + '/' + node.querySelectorAll('*').length
    }
    return [pane('usagePane'), pane('ledgerPane'), pane('ledReqPane'), pane('sessionsPane'), pane('contextPane')].join(' ')
      + ' || ledgerRows=' + document.querySelectorAll('#ledWrap .led-row').length
      + ' sessCards=' + document.querySelectorAll('#sessionsPane > *').length
      + ' ctxNodes=' + (document.getElementById('contextPane')?.querySelectorAll('*').length ?? -1)
  })()`)
  console.log('\n[' + name + '] ' + clicked)
  console.log('   ' + state)
}

console.log('\nexceptions:', exceptions.length === 0 ? '(none)' : exceptions.slice(-5).join('\n  '))
socket.close()
child.kill()