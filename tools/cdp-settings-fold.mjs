/**
 * Does the settings page's gateway form actually unfold when its button is pressed?
 */
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { writeFileSync } from 'node:fs'

const url = process.argv[2]
const port = Number(process.argv[3] || 9830)
const shot = process.argv[4] || 'settings-fold.png'
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'

const child = spawn(edge, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=' + port,
  '--user-data-dir=' + process.env.TEMP + '\\edge-set-' + port, '--window-size=1500,1400', url], { stdio: 'ignore' })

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
await delay(15000)

const evaluate = async expression => {
  const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (reply.result?.exceptionDetails) return 'THREW: ' + (reply.result.exceptionDetails.exception?.description || '').split('\n')[0]
  return reply.result?.result?.value
}

const clickText = async text => evaluate(`(() => {
  const nodes = [...document.querySelectorAll('button, [role="button"], a, li, span, div')]
  const hit = nodes.filter(node => (node.textContent || '').trim() === ${JSON.stringify(text)}).pop()
  if (!hit) return 'not found'
  hit.click()
  return 'clicked'
})()`)

console.log('继续:', await clickText('继续'))
await delay(800)
console.log('更多:', await clickText('更多'))
await delay(1200)
// whatever opens next, look for a settings entry
console.log('设置:', await clickText('设置'))
await delay(2500)

console.log('Magpie 网关:', await evaluate(`(() => {
  const nodes = [...document.querySelectorAll('button, [role="button"], li, a, div')]
  const hit = nodes.filter(node => /Magpie/.test(node.textContent || '') && (node.textContent || '').length < 24).pop()
  if (!hit) return 'not found'
  hit.click()
  return 'clicked: ' + (hit.textContent || '').trim()
})()`))
await delay(2500)

console.log('magpie section present:', JSON.stringify(await evaluate(
  "!!document.querySelector('.dsh-magpie-folded') || /Magpie/.test(document.body.innerText)")))

const before = await evaluate(`(() => {
  const folded = document.querySelector('.dsh-magpie-folded')
  return JSON.stringify({ folded: !!folded, formFields: document.querySelectorAll('.dsh-magpie-grid input, .dsh-magpie-grid select').length, visible: [...document.querySelectorAll('.dsh-magpie-grid input, .dsh-magpie-grid select')].filter(n => n.getBoundingClientRect().height > 0).length, foldButtons: [...document.querySelectorAll('button')].filter(b => /展开|收起/.test(b.textContent || '')).length })
})()`)
console.log('before:', before)

console.log('press 展开:', await evaluate(`(() => {
  const button = [...document.querySelectorAll('button')].find(b => /展开/.test(b.textContent || ''))
  if (!button) return 'no fold button'
  button.click()
  return 'pressed'
})()`))
await delay(1200)

console.log('after:', await evaluate(`(() => {
  const folded = document.querySelector('.dsh-magpie-folded')
  return JSON.stringify({ folded: !!folded, formFields: document.querySelectorAll('.dsh-magpie-grid input, .dsh-magpie-grid select').length, visible: [...document.querySelectorAll('.dsh-magpie-grid input, .dsh-magpie-grid select')].filter(n => n.getBoundingClientRect().height > 0).length, label: ([...document.querySelectorAll('button')].find(b => /展开|收起/.test(b.textContent || '')) || {}).textContent || '' })
})()`))

const picture = await send('Page.captureScreenshot', { format: 'png' })
if (picture.result?.data) {
  writeFileSync(shot, Buffer.from(picture.result.data, 'base64'))
  console.log('screenshot:', shot)
}

socket.close()
child.kill()
