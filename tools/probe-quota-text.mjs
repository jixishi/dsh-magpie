/**
 * The console composes a window's text itself (quotaText); copy its phrasing instead of
 * printing the endpoint's English `display` verbatim.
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

for (const pattern of ['function quotaText', 'const quotaText', 'function quotaRemaining', 'remaining']) {
  const at = app.indexOf(pattern)
  console.log('=== ' + pattern + ' @' + at + ' ===')
  if (at > 0) console.log(app.slice(at, at + 1400).replace(/\s+/g, ' '))
  console.log('')
}
