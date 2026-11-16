/**
 * How redact registers itself and what its page code expects to be called.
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
const read = async pattern => {
  const src = sources.find(s => pattern.test(s))
  return src === undefined ? '' : await (await fetch(`${origin}${withSlash(src)}`, { headers: { cookie } })).text()
}

const client = await read(/plugins\/redact\/client\.js/)
console.log('=== redact/client.js tail ===')
console.log(client.slice(-900))

const page = await read(/plugins\/redact\/page\.js/)
console.log('\n=== redact/page.js head (600) ===')
console.log(page.slice(0, 600))
console.log('\n=== redact/page.js tail (800) ===')
console.log(page.slice(-800))

for (const needle of ['usageMask', 'rt-mask', 'magpie.', 'hook', 'refresh', 'leave', 'focus']) {
  const at = page.indexOf(needle)
  if (at < 0) continue
  console.log('\n--- page.js :: ' + needle + ' @' + at + ' ---')
  console.log(page.slice(Math.max(0, at - 200), at + 260).replace(/\s+/g, ' '))
}
