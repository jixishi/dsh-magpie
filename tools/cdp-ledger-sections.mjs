/**
 * Which block on the Requests page is header-only?
 *
 * Lists every heading in the ledger pane with the element that follows it and how many
 * children it has, so an empty block is visible instead of guessed at.
 */
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

const url = process.argv[2] || 'http://127.0.0.1:7848/?lang=zh&tab=requests'
const port = Number(process.argv[3] || 9510)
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
await delay(18000)

const evaluate = async expression => {
  const reply = await send('Runtime.evaluate', { expression, returnByValue: true })
  if (reply.result?.exceptionDetails) return 'THREW: ' + (reply.result.exceptionDetails.exception?.description || '').split('\n')[0]
  return reply.result?.result?.value
}

console.log(await evaluate(`(() => {
  const pane = document.getElementById('ledgerPane')
  if (!pane) return 'MISSING'
  const out = []
  for (const head of pane.querySelectorAll('.row-head')) {
    let next = head.nextElementSibling
    const label = head.textContent.trim().replace(/\\s+/g, ' ').slice(0, 28)
    const desc = next === null ? 'NOTHING AFTER IT'
      : next.tagName.toLowerCase() + '.' + (next.className || '-') + ' children=' + next.childElementCount
        + ' text=' + next.textContent.trim().replace(/\\s+/g, ' ').slice(0, 40)
    out.push(label.padEnd(30) + ' -> ' + desc)
  }
  return out.join('\\n')
})()`))

console.log('\nchart / table areas:', JSON.stringify(await evaluate(`(() => {
  const ids = ['ledChart', 'ledRank', 'ledWrap', 'ledHeat', 'ledSpeed', 'ledKpi', 'ledDash']
  return ids.map(id => {
    const node = document.getElementById(id)
    return id + '=' + (node === null ? 'MISSING' : (node.hidden ? 'hidden' : 'shown') + '/' + node.querySelectorAll('*').length)
  }).join(' ')
})()`)))

socket.close()
child.kill()