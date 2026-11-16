/**
 * Does the hover card survive inside the panel, and who clips it if not?
 *
 * The app only renders .dsh-magpie-label on its model surfaces, which the probe could not
 * always reach, so the same markup is injected into the panel and measured there: this tests
 * the card's own CSS and its clipping ancestors, which is what was in question.
 */
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { writeFileSync } from 'node:fs'

const url = process.argv[2]
const port = Number(process.argv[3] || 9980)
const shot = process.argv[4] || 'tip-probe.png'
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'

const child = spawn(edge, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=' + port,
  '--user-data-dir=' + process.env.TEMP + '\\edge-tip-' + port, '--window-size=1600,1500', url], { stdio: 'ignore' })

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
await send('Page.enable')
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

console.log(await evaluate(`(() => {
  const host = document.querySelector('.dsh-magpie-usage-host') || document.body
  const label = document.createElement('span')
  label.className = 'dsh-magpie-label'
  label.style.display = 'inline-flex'
  label.innerHTML = '<span class="dsh-magpie-label-dot"></span>'
    + '<span class="dsh-magpie-label-name">probe model</span>'
    + '<span class="dsh-magpie-tip">probe card line one 路 probe card line two</span>'
  host.prepend(label)
  const tip = label.querySelector('.dsh-magpie-tip')
  tip.style.display = 'block'
  const rect = tip.getBoundingClientRect()
  const style = getComputedStyle(tip)
  const lines = ['card style: display=' + style.display + ' bg=' + style.backgroundColor
    + ' radius=' + style.borderTopLeftRadius + ' shadow=' + (style.boxShadow !== 'none')
    + ' rect=' + [rect.left, rect.top, rect.right, rect.bottom].map(Math.round).join(','))]
  let node = tip.parentElement
  for (let i = 0; i < 7 && node; i += 1) {
    const s = getComputedStyle(node)
    const r = node.getBoundingClientRect()
    const clips = (s.overflowY !== 'visible' || s.overflowX !== 'visible')
      && (r.top > rect.top || r.bottom < rect.bottom || r.left > rect.left || r.right < rect.right)
    lines.push('  ^ ' + node.tagName.toLowerCase() + '.' + String(node.className || '-').slice(0, 26)
      + ' ov=' + s.overflowY + '/' + s.overflowX + ' rect=' + [r.left, r.top, r.right, r.bottom].map(Math.round).join(',')
      + (clips ? '   <-- CLIPS' : ''))
    node = node.parentElement
  }
  return lines.join('\\n')
})()`))

const picture = await send('Page.captureScreenshot', { format: 'png' })
if (picture.result?.data) {
  writeFileSync(shot, Buffer.from(picture.result.data, 'base64'))
  console.log('screenshot:', shot)
}

socket.close()
child.kill()
