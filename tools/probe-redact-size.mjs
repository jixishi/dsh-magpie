/**
 * How big is the console's redact plugin, and where does the Copilot wording come from?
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
const sheets = [...html.matchAll(/<link[^>]+href="([^"]+\.css[^"]*)"/g)].map(match => match[1])
const withSlash = path => (path.startsWith('/') ? path : '/' + path)

console.log('redact scripts:')
for (const src of sources.filter(s => /redact/.test(s))) {
  const text = await (await fetch(`${origin}${withSlash(src)}`, { headers: { cookie } })).text()
  console.log('  ' + src.split('/').pop().split('?')[0].padEnd(16) + text.length + ' bytes')
}
for (const href of sheets.filter(s => /redact/.test(s))) {
  const text = await (await fetch(`${origin}${withSlash(href)}`, { headers: { cookie } })).text()
  console.log('  ' + href.split('/').pop().split('?')[0].padEnd(16) + text.length + ' bytes')
}

// the Copilot wording: is it in the global table, or built by the console?
const i18nSrc = sources.find(s => /^\/?i18n\.js/.test(s))
const i18n = await (await fetch(`${origin}${withSlash(i18nSrc)}`, { headers: { cookie } })).text()
for (const needle of ['requests used', 'remaining', 'Chat', '"Completions"', 'Signed in']) {
  const at = i18n.indexOf(needle)
  console.log('\ni18n "' + needle + '" @' + at + (at > 0 ? ' → ' + i18n.slice(at, at + 70).replace(/\s+/g, ' ') : ''))
}

// and how app.js renders a window's text
const app = await (await fetch(`${origin}/app.js`, { headers: { cookie } })).text()
const at = app.indexOf('quota-n')
console.log('\napp.js around the window number @' + at + ':')
console.log(app.slice(Math.max(0, at - 700), at + 300).replace(/\s+/g, ' '))
