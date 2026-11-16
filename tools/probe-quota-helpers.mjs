/**
 * The small helpers quotaText leans on, so the text can be composed the same way instead of
 * printing the endpoint's English `display`.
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

for (const name of ['quotaNoShare', 'quotaCount', 'to100', 'countFormat', 'quotaLeft']) {
  for (const form of ['function ' + name, 'const ' + name + ' =', 'let ' + name + ' =']) {
    const at = app.indexOf(form)
    if (at < 0) continue
    // a declaration, not a use: require a following ( or =
    const after = app.slice(at + form.length, at + form.length + 3)
    if (!/^\s*[(=]/.test(after)) continue
    console.log('=== ' + name + ' @' + at + ' ===')
    console.log(app.slice(at, at + 420).replace(/\s+/g, ' '))
    console.log('')
    break
  }
}
