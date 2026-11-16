/**
 * What does the console's i18n.js actually look like at its head, and does our extractor's
 * search pattern find it?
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
const i18nSrc = sources.find(src => /^\/?i18n\.js/.test(src))
console.log('i18n src:', i18nSrc)

const text = await (await fetch(origin + "/" + i18nSrc.replace(/^\//, ""), { headers: { cookie } })).text()
console.log('bytes:', text.length)
console.log('head 160:', JSON.stringify(text.slice(0, 160)))

for (const pattern of [/\bI18N\b\s*=/, /const\s+([A-Za-z_$][\w$]*)\s*=\s*\{/, /\bzh\s*:/]) {
  const at = text.search(pattern)
  console.log(String(pattern).padEnd(34), '->', at, at > 0 ? JSON.stringify(text.slice(at, at + 60)) : '')
}
