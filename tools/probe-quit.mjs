/**
 * Where is the footer "Quit" in the console's markup (or is it built at runtime)?
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const settings = JSON.parse(readFileSync(join(HOME, 'storages', 'magpie', 'settings.json'), 'utf8'))
const gateway = (settings.gateways || [])[0] || {}
const key = /[?&]k=([^&]+)/.exec(String(gateway.adminUrl || ''))?.[1] || ''
const origin = new URL(String(gateway.adminUrl || 'https://magpie.starss.cc')).origin
const signIn = await fetch(`${origin}/?k=${key}`, { redirect: 'manual' })
const cookie = (signIn.headers.getSetCookie?.() ?? []).map(part => part.split(';')[0]).join('; ')
const html = await (await fetch(`${origin}/`, { headers: { cookie } })).text()

for (const pattern of ['<footer', 'id="quit"', 'class="quit', 'id="foot', 'class="foot', 'id="side"', 'class="rail"']) {
  const at = html.indexOf(pattern)
  console.log(pattern.padEnd(14) + ' -> ' + at + (at > 0 ? ' | ' + html.slice(at, at + 160).replace(/\s+/g, ' ') : ''))
}

// the client scripts may build it; check the usage client and app.js for a quit element
const srcs = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map(m => m[1])
for (const name of ['app.js', 'layout.js']) {
  const src = srcs.find(item => item.includes(name))
  if (src === undefined) continue
  const text = await (await fetch(`${origin}${src.startsWith('/') ? '' : '/'}${src}`, { headers: { cookie } })).text()
  for (const pattern of ['"quit"', "'quit'", 'quitBtn', 'quit(']) {
    const at = text.indexOf(pattern)
    if (at < 0) continue
    console.log(name + ' ' + pattern + ' -> ' + text.slice(Math.max(0, at - 80), at + 120).replace(/\s+/g, ' '))
  }
}