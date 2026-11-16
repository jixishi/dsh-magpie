/**
 * Verify the three fixes and reproduce the red settings warning:
 *  E  the Sessions tab must stay gone after switching pages
 *  C  a provider with several accounts must open folded
 *  A  its 「展开其余 N 个账号」 button must unfold them
 *  F  read whatever red line the settings card shows
 */
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { writeFileSync } from 'node:fs'

const url = process.argv[2]
const port = Number(process.argv[3] || 10030)
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'

const child = spawn(edge, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=' + port,
  '--user-data-dir=' + process.env.TEMP + '\\edge-v-' + port, '--window-size=1600,1500', url], { stdio: 'ignore' })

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

const clickExact = text => evaluate('(() => {'
  + 'const nodes = [...document.querySelectorAll("button, [role=button], a, li, span, div")];'
  + 'const hit = nodes.filter(n => (n.textContent || "").trim() === ' + JSON.stringify(text) + ').pop();'
  + 'if (!hit) return "not found"; hit.click(); return "clicked" })()')

const tabs = () => evaluate('[...document.querySelectorAll("#usageTab .opt, .segs .opt")]'
  + '.map(b => b.dataset.seg + ":" + b.textContent).join(" | ")')

const cards = () => evaluate('(() => {'
  + 'const out = [];'
  + 'for (const card of document.querySelectorAll(".subscription-card")) {'
  + '  const accts = [...card.querySelectorAll(".subscription-account")];'
  + '  out.push((card.dataset.key || "?") + " accounts=" + accts.length'
  + '    + " brief=" + accts.filter(a => a.classList.contains("brief")).length'
  + '    + " masked=" + [...card.querySelectorAll(".pii")].filter(p => p.textContent.includes("***")).length);'
  + '}'
  + 'return out.slice(0, 6).join("\\n"); })()')

await clickExact('继续')
await delay(700)
console.log('panel:', await clickExact('网关管理'))
await delay(10000)

console.log('\n-- E: tabs on entry --\n' + await tabs())
console.log('请求:', await clickExact('请求'))
await delay(2500)
console.log('-- after switching to 请求 --\n' + await tabs())
console.log('概览:', await clickExact('概览'))
await delay(2500)
console.log('-- back on 概览 --\n' + await tabs())

console.log('\n-- C: folded by default --\n' + await cards())

const more = await evaluate('(() => {'
  + 'const b = [...document.querySelectorAll(".quota-more")][0];'
  + 'if (!b) return "no quota-more button";'
  + 'const before = b.textContent;'
  + 'b.click();'
  + 'return "pressed: " + before + " -> " + b.textContent; })()')
console.log('\n-- A: unfold button --\n' + more)
await delay(700)
console.log(await cards())

const eye = await evaluate('(() => {'
  + 'const b = document.querySelector(".acct-eye");'
  + 'if (!b) return "no eye";'
  + 'const pii = b.parentElement.querySelector(".pii");'
  + 'const before = pii.textContent;'
  + 'b.click();'
  + 'return "eye: " + before + " -> " + pii.textContent; })()')
console.log('\n-- D: eye reveals --\n' + eye)

// F: the settings card's own message
await clickExact('更多')
await delay(900)
await clickExact('设置')
await delay(1800)
await evaluate('(() => {'
  + 'const nodes = [...document.querySelectorAll("button, [role=button], li, a, div")];'
  + 'const hit = nodes.filter(n => /Magpie/.test(n.textContent || "") && (n.textContent || "").length < 24).pop();'
  + 'if (hit) hit.click(); return true })()')
await delay(2500)
console.log('\n-- F: settings card text --\n' + await evaluate(
  '(document.querySelector(".dsh-magpie-panel") || document.body).innerText.replace(/\\n+/g, " | ").slice(0, 700)'))

const picture = await send('Page.captureScreenshot', { format: 'png' })
if (picture.result?.data) {
  writeFileSync('verify-fold.png', Buffer.from(picture.result.data, 'base64'))
  console.log('\nscreenshot: verify-fold.png')
}

socket.close()
child.kill()
