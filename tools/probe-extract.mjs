/**
 * Reproduce the host's string extraction against the real file, step by step, so the failing
 * step is named rather than guessed.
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
const bare = sources.filter(src => /^i18n\.js/.test(src))
console.log('candidate global i18n srcs:', bare)

const src = bare[0]
const path = src.startsWith('/') ? src : '/' + src
const response = await fetch(origin + path, { headers: { cookie } })
const text = await response.text()
console.log('fetch:', response.status, text.length, 'bytes')

// the host's extractor, verbatim
const named = text.search(/\bI18N\b\s*=/)
const start = named === -1 ? -1 : text.indexOf('{', named)
console.log('I18N at', named, '| object starts at', start)
let depth = 0
let index = start
for (; index < text.length; index += 1) {
  if (text[index] === '{') depth += 1
  else if (text[index] === '}') {
    depth -= 1
    if (depth === 0) break
  }
}
console.log('object ends at', index, '| length', index - start + 1)
try {
  const table = new Function('return ' + text.slice(start, index + 1))()
  console.log('languages:', Object.keys(table).join(','))
  console.log('zh entries:', Object.keys(table.zh || {}).length)
  console.log('Overview ->', JSON.stringify(table.zh?.['Overview']), '| Today ->', JSON.stringify(table.zh?.['Today']))
} catch (error) {
  console.log('eval FAIL:', error.message)
}

const noQuery = await fetch(origin + '/i18n.js', { headers: { cookie } })
const noQueryText = await noQuery.text()
console.log('no-query fetch:', noQuery.status, noQueryText.length, 'bytes', JSON.stringify(noQueryText.slice(0, 60)))