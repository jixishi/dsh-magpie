/**
 * Capture the review set in one session: the three pages, the settings fold before and after,
 * and the model hover card.
 */
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { writeFileSync } from 'node:fs'

const url = process.argv[2]
const port = Number(process.argv[3] || 9880)
const prefix = process.argv[4] || 'review'
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'

const child = spawn(edge, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=' + port,
  '--user-data-dir=' + process.env.TEMP + '\\edge-rev-' + port, '--window-size=1600,1500', url], { stdio: 'ignore' })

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

const clickMatch = pattern => evaluate(`(() => {
  const nodes = [...document.querySelectorAll('button, [role="button"], a, li, div')]
  const hit = nodes.filter(node => ${pattern}.test(node.textContent || '') && (node.textContent || '').length < 30).pop()
  if (!hit) return 'not found'
  hit.click()
  return 'clicked: ' + (hit.textContent || '').trim().slice(0, 24)
})()`)

const shoot = async name => {
  const picture = await send('Page.captureScreenshot', { format: 'png' })
  if (picture.result?.data) {
    const file = prefix + '-' + name + '.png'
    writeFileSync(file, Buffer.from(picture.result.data, 'base64'))
    console.log('shot', file)
  }
}

await clickExact('继续')
await delay(1000)
console.log('panel:', await clickExact('网关管理'))
await delay(7000)
await shoot('1-overview')

console.log('请求:', await clickExact('请求'))
await delay(4000)
await shoot('2-requests')

console.log('上下文:', await clickExact('上下文'))
await delay(4000)
await shoot('3-context')

// settings: the gateway form, folded and unfolded
console.log('更多:', await clickExact('更多'))
await delay(1000)
console.log('设置:', await clickExact('设置'))
await delay(2000)
console.log('Magpie 网关:', await clickMatch('/Magpie/'))
await delay(2500)
await shoot('4-settings-folded')
console.log('展开:', await clickExact('展开'))
await delay(1500)
await shoot('5-settings-expanded')

// the model hover card, away from the open menu
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
await delay(800)
const box = await evaluate(`(() => {
  const label = document.querySelector('.dsh-magpie-label')
  if (!label) return null
  const rect = label.getBoundingClientRect()
  return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) }
})()`)
console.log('label:', JSON.stringify(box))
if (box !== null) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y, buttons: 0 })
  await delay(900)
  console.log('tip:', JSON.stringify(await evaluate(`(() => {
    const tip = document.querySelector('.dsh-magpie-tip')
    if (!tip) return 'no tip'
    const style = getComputedStyle(tip)
    const rect = tip.getBoundingClientRect()
    return { display: style.display, bg: style.backgroundColor, radius: style.borderTopLeftRadius, w: Math.round(rect.width), h: Math.round(rect.height) }
  })()`)))
  await shoot('6-hover-card')
}

socket.close()
child.kill()
