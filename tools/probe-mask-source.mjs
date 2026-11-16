/**
 * Read the official masking, then implement only what the panel needs:
 *  - the switch that wires #usageMask / #rtMask / #pvMask (app.js @1314278);
 *  - the pass that actually rewrites text (search for the pii/mask walkers).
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

const at = app.indexOf('"#usageMask"')
console.log('=== the switch, 2.6 KB before and 3.4 KB after @' + at + ' ===')
console.log(app.slice(Math.max(0, at - 2600), at + 3400))

for (const needle of ['data-pii-title', 'piiTitle', 'maskPii', 'maskAccount', 'function redact', 'applyMask']) {
  const index = app.indexOf(needle)
  console.log('\n######## ' + needle + ' @' + index + ' ########')
  if (index > 0) console.log(app.slice(Math.max(0, index - 400), index + 700).replace(/\s+/g, ' '))
}
