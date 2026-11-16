/**
 * Hover the model label with a synthesized mouse move and screenshot the card.
 *
 * CSS :hover needs a real pointer event in headless Chrome, so the move is dispatched through
 * Input.dispatchMouseEvent rather than by setting a class.
 */
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { writeFileSync } from 'node:fs'

const url = process.argv[2]
const port = Number(process.argv[3] || 9870)
const shot = process.argv[4] || 'hover-card.png'
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'

const child = spawn(edge, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=' + port,
  '--user-data-dir=' + process.env.TEMP + '\\edge-hov-' + port, '--window-size=1500,1200', url], { stdio: 'ignore' })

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

// dismiss the preview dialog, then open the model picker
await evaluate(`(() => {
  const nodes = [...document.querySelectorAll('button, [role="button"], span, div')]
  const hit = nodes.filter(node => (node.textContent || '').trim() === '继续').pop()
  if (hit) hit.click()
  return true
})()`)
await delay(1200)

console.log('picker:', JSON.stringify(await evaluate(`(() => {
  const nodes = [...document.querySelectorAll('button, [role="button"]')]
  const hit = nodes.filter(node => /选择模型|routing group|DeepSeek/i.test(node.textContent || '')).pop()
  if (!hit) return 'not found'
  hit.click()
  return 'clicked: ' + (hit.textContent || '').trim().slice(0, 40)
})()`)))
await delay(1800)

const box = await evaluate(`(() => {
  const label = document.querySelector('.dsh-magpie-label')
  if (!label) return null
  const rect = label.getBoundingClientRect()
  return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), w: Math.round(rect.width) }
})()`)
console.log('label box:', JSON.stringify(box))

// close the menu by picking the row, so the card is not drawn behind it
console.log('select:', await evaluate(`(() => {
  const rows = [...document.querySelectorAll('[role="option"], [role="menuitem"], button, li')]
  const hit = rows.filter(n => /routing group/i.test(n.textContent || '')).pop()
  if (!hit) return 'no row'
  hit.click()
  return 'picked'
})()`))
await delay(1500)
await evaluate(`(() => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); document.body.click(); return true })()`)
await delay(800)

const chip = await evaluate(`(() => {
  const labels = [...document.querySelectorAll('.dsh-magpie-label')]
  const label = labels.pop()
  if (!label) return null
  const rect = label.getBoundingClientRect()
  return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) }
})()`)
console.log('chip:', JSON.stringify(chip))

if (chip !== null) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: chip.x, y: chip.y, buttons: 0 })
  await delay(900)
  console.log('chip tip:', JSON.stringify(await evaluate(`(() => {
    const tip = document.querySelector('.dsh-magpie-tip')
    if (!tip) return 'no tip'
    const style = getComputedStyle(tip)
    return { display: style.display, bg: style.backgroundColor, h: Math.round(tip.getBoundingClientRect().height) }
  })()`)))
}

if (false) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y, buttons: 0 })
  await delay(900)
  console.log('tip visible:', JSON.stringify(await evaluate(`(() => {
    const tip = document.querySelector('.dsh-magpie-tip')
    if (!tip) return 'no tip'
    const style = getComputedStyle(tip)
    const rect = tip.getBoundingClientRect()
    return 'display=' + style.display + ' bg=' + style.backgroundColor + ' border=' + style.borderTopWidth + ' radius=' + style.borderTopLeftRadius + ' shadow=' + (style.boxShadow !== 'none') + ' h=' + Math.round(rect.height)
  })()`)))
}

const picture = await send('Page.captureScreenshot', { format: 'png' })
if (picture.result?.data) {
  writeFileSync(shot, Buffer.from(picture.result.data, 'base64'))
  console.log('screenshot:', shot)
}

socket.close()
child.kill()
