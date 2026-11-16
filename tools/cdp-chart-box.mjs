/**
 * Why does the chart have no usable height?
 */
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

const url = process.argv[2] || 'http://127.0.0.1:7859/?lang=zh&tab=requests'
const port = Number(process.argv[3] || 9541)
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

const script = `(() => {
  const describe = node => {
    if (!node) return 'null'
    const style = getComputedStyle(node)
    const rect = node.getBoundingClientRect()
    return node.tagName.toLowerCase() + '.' + (node.className || '-')
      + ' h=' + Math.round(rect.height) + ' w=' + Math.round(rect.width)
      + ' cssH=' + style.height + ' display=' + style.display + ' overflow=' + style.overflow
      + ' position=' + style.position
  }
  const chart = document.getElementById('ledChart')
  const out = [describe(chart)]
  let node = chart
  for (let i = 0; i < 4 && node; i += 1) {
    node = node.parentElement
    out.push('  parent: ' + describe(node))
  }
  const plot = chart ? chart.querySelector('.plot') : null
  out.push('plot: ' + describe(plot))
  const svg = plot ? plot.querySelector('svg') : null
  out.push('svg: ' + describe(svg))
  return out.join('\\n')
})()`

console.log(await evaluate(script))

console.log('\nchart inline styles:', JSON.stringify(await evaluate(
  "(() => { const c = document.getElementById('ledChart'); return c ? c.getAttribute('style') : 'none' })()")))
console.log('plot inline styles:', JSON.stringify(await evaluate(
  "(() => { const p = document.querySelector('#ledChart .plot'); return p ? p.getAttribute('style') : 'none' })()")))
console.log('svg attrs:', JSON.stringify(await evaluate(
  "(() => { const s = document.querySelector('#ledChart .plot svg'); return s ? s.getAttribute('viewBox') + ' | h=' + s.getAttribute('height') : 'none' })()")))

socket.close()
child.kill()