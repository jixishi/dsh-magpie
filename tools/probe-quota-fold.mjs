/**
 * Two facts before touching the code:
 *  - what the quotas endpoint answers for GitHub Copilot (name/display/text/user), which
 *    decides the translation and masking questions;
 *  - how the console itself folds accounts (app.js), so our cards use the same semantics.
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

const quotas = await (await fetch(`${origin}/api/usage/quotas?asked=1&all=1`, { headers: { cookie } })).json()
const rows = Array.isArray(quotas) ? quotas : (quotas.quota || quotas.rows || [])
console.log('rows:', rows.length, '| providers:', [...new Set(rows.map(r => r.provider))].join(','))

for (const row of rows.filter(r => /copilot/i.test(String(r.provider || r.key || r.name)))) {
  console.log('\n== copilot row ==')
  console.log('provider/key/name:', row.provider, '/', row.key, '/', row.name)
  console.log('user:', JSON.stringify(row.user), '| balance:', JSON.stringify(row.balance))
  for (const w of row.windows || []) {
    console.log('  window:', JSON.stringify({ name: w.name, display: w.display, text: w.text, used: w.used, limit: w.limit, unit: w.unit }))
  }
}

// every window name we see, to check what needs translating
const names = new Set()
for (const row of rows) for (const w of row.windows || []) names.add(String(w.name || ''))
console.log('\ndistinct window names:', [...names].join(' | '))

// how the console folds
const app = await (await fetch(`${origin}/app.js`, { headers: { cookie } })).text()
for (const pattern of ['quota-more', 'data-fold', 'acct-eye', 'subscription-account']) {
  const at = app.indexOf(pattern)
  console.log('\n=== ' + pattern + ' @' + at + ' ===')
  if (at > 0) console.log(app.slice(Math.max(0, at - 500), at + 500).replace(/\s+/g, ' '))
}
