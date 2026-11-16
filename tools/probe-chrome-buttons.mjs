/**
 * What do the page header's 「设置」 and 「账号打码」 buttons actually call? They belong to the
 * console's own chrome, so the handler names tell us what has to exist for them to work.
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

const usageClient = await (await fetch(`${origin}${withSlash(sources.find(s => /plugins\/usage\/client\.js/.test(s)))}`, { headers: { cookie } })).text()
const usagePage = await (await fetch(`${origin}${withSlash(sources.find(s => /plugins\/usage\/page\.js/.test(s)))}`, { headers: { cookie } })).text()

for (const [label, text] of [['usage/client.js', usageClient], ['usage/page.js', usagePage]]) {
  for (const needle of ['打码', 'mask', 'privacy', 'redact', 'accountToggle', 'usageSettings']) {
    const at = text.indexOf(needle)
    if (at < 0) continue
    console.log('=== ' + label + ' :: ' + needle + ' @' + at + ' ===')
    console.log(text.slice(Math.max(0, at - 260), at + 260).replace(/\s+/g, ' '))
    console.log('')
  }
}
