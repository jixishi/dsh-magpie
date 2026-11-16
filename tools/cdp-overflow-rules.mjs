/**
 * Which rule wins on the panel's overflow, and does the hover card sit inside a clipper?
 */
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

const url = process.argv[2]
const port = Number(process.argv[3] || 9940)
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'

const child = spawn(edge, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=' + port,
  '--user-data-dir=' + process.env.TEMP + '\\edge-ov-' + port, '--window-size=1600,1500', url], { stdio: 'ignore' })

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
await delay(700)
await clickExact('网关管理')
await delay(9000)

console.log('== rules that set overflow on .dsh-magpie-panel ==\n' + await evaluate(`(() => {
  const node = document.querySelector('.dsh-magpie-panel')
  if (!node) return '  no panel'
  const hits = []
  for (const sheet of document.styleSheets) {
    let rules = null
    try { rules = sheet.cssRules } catch { continue }
    for (const rule of rules) {
      const text = rule.selectorText || ''
      if (rule.cssText && rule.cssText.indexOf('overflow') === -1) continue
      if (text === '') continue
      let matches = false
      try { matches = node.matches(text) } catch { matches = false }
      if (matches) hits.push('  ' + text.slice(0, 70) + '  →  ' + String(rule.style.overflowY || rule.style.overflow || '-'))
    }
  }
  const style = getComputedStyle(node)
  return '  computed=' + style.overflowY + ' client=' + node.clientHeight + ' scroll=' + node.scrollHeight + '\\n' + hits.join('\\n')
})()`))

console.log('\n== can it scroll if forced? ==\n' + JSON.stringify(await evaluate(`(() => {
  const node = document.querySelector('.dsh-magpie-panel')
  if (!node) return 'no panel'
  const before = node.scrollTop
  node.style.overflowY = 'auto'
  node.scrollTop = 99999
  const moved = node.scrollTop
  node.scrollTop = before
  return { forcedOverflow: getComputedStyle(node).overflowY, scrolledTo: moved, maxScroll: node.scrollHeight - node.clientHeight }
})()`)))

// The card, measured without a synthetic hover: setting display:block is exactly what :hover does.
await evaluate(`(() => {
  const nodes = [...document.querySelectorAll('button, [role="button"]')]
  const hit = nodes.filter(node => /routing group|选择模型/i.test(node.textContent || '')).pop()
  if (hit) hit.click()
  return true
})()`)
await delay(2200)

console.log('\n== labels present ==\n' + JSON.stringify(await evaluate(
  "[...document.querySelectorAll('.dsh-magpie-label')].map(n => { const r = n.getBoundingClientRect(); return Math.round(r.left) + ',' + Math.round(r.top) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) })")))

console.log('\n== card rect vs ancestors (display forced block) ==\n' + await evaluate(`(() => {
  const label = document.querySelector('.dsh-magpie-label')
  if (!label) return '  no label'
  const tip = label.querySelector('.dsh-magpie-tip')
  if (!tip) return '  no tip'
  tip.style.display = 'block'
  const rect = tip.getBoundingClientRect()
  const lines = ['  TIP rect=' + [rect.left, rect.top, rect.right, rect.bottom].map(Math.round).join(',')]
  let node = tip.parentElement
  for (let i = 0; i < 8 && node; i += 1) {
    const s = getComputedStyle(node)
    const r = node.getBoundingClientRect()
    const clips = (s.overflowY !== 'visible' || s.overflowX !== 'visible')
      && (r.top > rect.top || r.bottom < rect.bottom || r.left > rect.left || r.right < rect.right)
    lines.push('  ^ ' + node.tagName.toLowerCase() + '.' + String(node.className || '-').slice(0, 26)
      + ' ov=' + s.overflowY + '/' + s.overflowX + ' rect=' + [r.left, r.top, r.right, r.bottom].map(Math.round).join(',')
      + (clips ? '   <-- CLIPS THE CARD' : ''))
    node = node.parentElement
  }
  tip.style.display = ''
  return lines.join('\\n')
})()`))

socket.close()
child.kill()