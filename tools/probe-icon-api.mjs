/**
 * The binary advertises GET /api/icons/{name}; find out what it answers with.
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

for (const path of ['/assets/icons/dsh.svg', '/assets/icons/codex.svg', '/assets/icons/icon-512.png', '/assets/icons/generic.svg', '/icons/icon-512.png', '/api/icons?name=dsh']) {
  try {
    const response = await fetch(origin + path, { headers: { cookie } })
    const buffer = Buffer.from(await response.arrayBuffer())
    const head = buffer.subarray(0, 90).toString('utf8').replace(/[^\x20-\x7e]/g, '.')
    console.log(String(response.status).padEnd(4), path.padEnd(24), (response.headers.get('content-type') || '-').padEnd(28), buffer.length + ' B', '|', head)
  } catch (error) {
    console.log('FAIL', path, error.message)
  }
}
