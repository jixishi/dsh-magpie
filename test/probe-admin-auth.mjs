/**
 * Find how the console's API accepts an admin credential.
 *
 * The page refuses a bare `?k=` with "sent no sign-in cookie", so something must
 * hand out that cookie first. This tries the plausible carriers — the two keys
 * we hold, in the plausible places — and prints the status, any Set-Cookie, and
 * the first bytes, so the working one is a measurement rather than a guess.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'

const HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const settings = JSON.parse(await readFile(join(HOME, 'storages', 'magpie', 'settings.json'), 'utf8'))
const gateway = (settings.gateways || []).find(row => String(row.apiKey || '') !== '')
const adminUrl = String(gateway?.adminUrl || '')
const linkToken = /[?&]k=([^&]+)/.exec(adminUrl)?.[1] || ''
const gatewayKey = String(gateway?.apiKey || '')
const origin = adminUrl ? new URL(adminUrl).origin : ''

console.log('origin:', origin)
console.log('link token len:', linkToken.length, '| gateway key len:', gatewayKey.length)

const paths = ['/api/usage/overview', '/api/usage/summary', '/api/usage/requests', '/api/status', '/api/gateway']

/** Each carrier as (label, build(headers/url) => fetch args). */
const carriers = [
  ['bearer gatewayKey', () => ({ headers: { authorization: `Bearer ${gatewayKey}`, accept: 'application/json' } })],
  ['bearer linkToken', () => ({ headers: { authorization: `Bearer ${linkToken}`, accept: 'application/json' } })],
  ['x-magpie-key gatewayKey', () => ({ headers: { 'x-magpie-key': gatewayKey, accept: 'application/json' } })],
  ['x-magpie-key linkToken', () => ({ headers: { 'x-magpie-key': linkToken, accept: 'application/json' } })],
  ['cookie k=linkToken', () => ({ headers: { cookie: `k=${linkToken}`, accept: 'application/json' } })],
  ['cookie magpie_key=gatewayKey', () => ({ headers: { cookie: `magpie_key=${gatewayKey}`, accept: 'application/json' } })],
]

for (const path of paths) {
  console.log(`\n=== ${path} ===`)
  for (const [label, build] of carriers) {
    try {
      const response = await fetch(`${origin}${path}?k=${linkToken}`, build())
      const text = await response.text()
      const cookie = response.headers.get('set-cookie')
      console.log(
        `${label.padEnd(26)} ${response.status}` +
        (cookie ? '  set-cookie=' + cookie.split(';')[0] : '') +
        '  ' + text.slice(0, 90).replace(/\s+/g, ' '),
      )
    } catch (error) {
      console.log(`${label.padEnd(26)} ERR ${error.message.slice(0, 50)}`)
    }
  }
}

// The page itself: does ?k= ever answer with a cookie on any other form?
console.log('\n=== 页面/登录入口是否发 cookie ===')
for (const path of ['/', '/login', '/api/session', '/api/signin', '/api/auth', '/api/keys']) {
  for (const method of ['GET', 'POST']) {
    try {
      const response = await fetch(`${origin}${path}?k=${linkToken}`, {
        method,
        headers: { accept: 'application/json, text/html', 'content-type': 'application/json' },
        ...(method === 'POST' ? { body: JSON.stringify({ k: linkToken, key: gatewayKey }) } : {}),
      })
      const text = await response.text()
      const cookie = response.headers.get('set-cookie')
      if (response.status !== 404) {
        console.log(`${method.padEnd(4)} ${path.padEnd(14)} ${response.status}` + (cookie ? '  set-cookie=' + cookie.split(';')[0] : '') + '  ' + text.slice(0, 70).replace(/\s+/g, ' '))
      }
    } catch (error) {
      console.log(`${method.padEnd(4)} ${path.padEnd(14)} ERR ${error.message.slice(0, 40)}`)
    }
  }
}