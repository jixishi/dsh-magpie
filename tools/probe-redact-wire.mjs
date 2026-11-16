/**
 * Does redact/page.js self-run (wiring #usageMask at load), or does app.js call into it?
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
const sources = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map(match => match[1])
const withSlash = path => (path.startsWith('/') ? path : '/' + path)
const src = sources.find(s => /plugins\/redact\/page\.js/.test(s))
const page = await (await fetch(`${origin}${withSlash(src)}`, { headers: { cookie } })).text()

console.log('bytes:', page.length)
for (const needle of ['usageMask', 'maskOn', 'maskOff', 'maskActive', 'applyMask', 'maskAll', 'renderMask']) {
  let at = page.indexOf(needle)
  let count = 0
  while (at >= 0 && count < 2) {
    console.log('\n--- ' + needle + ' @' + at + ' ---')
    console.log(page.slice(Math.max(0, at - 240), at + 300).replace(/\s+/g, ' '))
    at = page.indexOf(needle, at + 1)
    count += 1
  }
}

// where does the page wire its own button state?
const lastBrace = page.lastIndexOf('\n}')
console.log('\n--- last 500 chars ---')
console.log(page.slice(-500))
