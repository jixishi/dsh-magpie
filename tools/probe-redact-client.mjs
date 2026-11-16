/**
 * The redact plugin's client half is small; read it to judge how much work "账号打码" is.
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

const client = sources.find(s => /plugins\/redact\/client\.js/.test(s))
const text = await (await fetch(`${origin}${withSlash(client)}`, { headers: { cookie } })).text()
console.log('=== redact/client.js (' + text.length + ' bytes) ===')
console.log(text)
