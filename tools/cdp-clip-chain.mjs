/**
 * Who clips what: the overflow chain above the ported page, and above the hover card.
 */
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

const url = process.argv[2]
const port = Number(process.argv[3] || 9910)
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'

const child = spawn(edge, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=' + port,
  '--user-data-dir=' + process.env.TEMP + '\\edge-clip-' + port, '--window-size=1600,1500', url], { stdio: 'ignore' })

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
  const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (reply.result?.exceptionDetails) return 'THREW: ' + (reply.result.exceptionDetails.exception?.description || '').split('\n')[0]
  return reply.result?.result?.value
}

const clickExact = text => evaluate(`(() => {
  const nodes = [...document.querySelectorAll('button, [role="button"], a, li, span, div')]
  const hit = nodes.filter(node => (node.textContent || '').trim() === ${JSON.stringify(text)}).pop()
  if (!hit) return 'not found'
  hit.click()
  return 'clicked'
})()`)

await clickExact('继续')
await delay(800)
await clickExact('网关管理')
await delay(9000)

console.log('page overflow chain (from the ported view up):\n' + await evaluate(`(() => {
  const lines = []
  let node = document.getElementById('view-usage')
  while (node && node !== document.body) {
    const style = getComputedStyle(node)
    const rect = node.getBoundingClientRect()
    lines.push('  ' + node.tagName.toLowerCase() + '.' + String(node.className || '-').slice(0, 28)
      + ' ov=' + style.overflowY + '/' + style.overflowX
      + ' h=' + Math.round(rect.height) + ' bottom=' + Math.round(rect.bottom) + ' scroll=' + node.scrollHeight)
    node = node.parentElement
  }
  return lines.join('\\n')
})()`))

// the last card and the page's own bottom
console.log('\nlast elements:', JSON.stringify(await evaluate(`(() => {
  const view = document.getElementById('view-usage')
  const panes = [...view.children].map(c => c.id + ':' + getComputedStyle(c).display + ':' + Math.round(c.getBoundingClientRect().height))
  const detail = document.querySelector('.dsh-magpie-detail')
  return { panes, viewScroll: view.scrollHeight, viewClient: view.clientHeight, detailScroll: detail.scrollHeight, detailClient: detail.clientHeight }
})()`)))

// the hover card: its chain and where it lands
await evaluate(`(() => {
  const nodes = [...document.querySelectorAll('button, [role="button"]')]
  const hit = nodes.filter(node => /routing group/i.test(node.textContent || '')).pop()
  if (hit) hit.click()
  return true
})()`)
await delay(2000)
const box = await evaluate(`(() => {
  const label = document.querySelector('.dsh-magpie-label')
  if (!label) return null
  const rect = label.getBoundingClientRect()
  return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) }
})()`)
if (box !== null) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y, buttons: 0 })
  await delay(700)
  console.log('\ncard chain (from the tip up):\n' + await evaluate(`(() => {
    const tip = document.querySelector('.dsh-magpie-tip')
    if (!tip) return '  no tip'
    const lines = []
    const tipRect = tip.getBoundingClientRect()
    lines.push('  TIP rect=' + Math.round(tipRect.left) + ',' + Math.round(tipRect.top) + ' ' + Math.round(tipRect.width) + 'x' + Math.round(tipRect.height) + ' display=' + getComputedStyle(tip).display)
    let node = tip
    for (let i = 0; i < 6 && node; i += 1) {
      node = node.parentElement
      if (!node) break
      const style = getComputedStyle(node)
      const rect = node.getBoundingClientRect()
      lines.push('  ^ ' + node.tagName.toLowerCase() + '.' + String(node.className || '-').slice(0, 26)
        + ' ov=' + style.overflowY + '/' + style.overflowX + ' h=' + Math.round(rect.height)
        + ' clip=' + (rect.top > tipRect.top || rect.bottom < tipRect.bottom ? 'CLIPS' : 'ok'))
    }
    return lines.join('\\n')
  })()`))
}

socket.close()
child.kill()
