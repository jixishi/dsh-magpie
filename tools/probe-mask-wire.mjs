/**
 * Who wires #usageMask — redact/page.js never mentions it, so it must be app.js.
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
const app = await (await fetch(`${origin}/app.js`, { headers: { cookie } })).text()

for (const needle of ['usageMask', 'rt-mask', 'maskValue', 'function maskTip', 'function maskMatches', 'maskElements', 'applyMaskTo']) {
  let at = app.indexOf(needle)
  let count = 0
  console.log('\n######## ' + needle + ' (first 2 of many) ########')
  while (at >= 0 && count < 2) {
    console.log('@' + at + ': ' + app.slice(Math.max(0, at - 200), at + 280).replace(/\s+/g, ' '))
    console.log('')
    at = app.indexOf(needle, at + 1)
    count += 1
  }
  if (count === 0) console.log('(absent)')
}
