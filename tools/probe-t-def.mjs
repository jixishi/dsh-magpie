/**
 * The page defines its own t(); find the dictionary it reads, so the global table can be fed
 * into the same place.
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

for (const [label, text] of [
  ['usage/page.js', await read(/plugins\/usage\/page\.js/)],
  ['usage/client.js', await read(/plugins\/usage\/client\.js/)],
  ['usage/i18n.js', await read(/plugins\/usage\/i18n\.js/)],
  ['app.js', await (await fetch(`${origin}/app.js`, { headers: { cookie } })).text()],
]) {
  for (const pattern of [/function t\(/, /const t =/, /let t =/, /strings\s*[:=]\s*function/, /magpie\.strings/]) {
    const at = text.search(pattern)
    if (at < 0) continue
    console.log('=== ' + label + ' :: ' + pattern + ' @' + at + ' ===')
    console.log(text.slice(Math.max(0, at - 200), at + 320).replace(/\s+/g, ' '))
    console.log('')
  }
}
