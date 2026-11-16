/**
 * Where do the console's brand icons actually live?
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

const candidates = [
  '/icons/dsh.svg',
  '/icons/codex.svg',
  '/assets/icons/dsh.svg',
  '/plugins/usage/icons/dsh.svg',
  '/icons/dsh-color.svg',
  '/icons/generic.svg',
]
for (const path of candidates) {
  try {
    const response = await fetch(origin + path, { headers: { cookie } })
    console.log(String(response.status).padEnd(4), path, (await response.text()).length + ' bytes')
  } catch (error) {
    console.log('FAIL', path, error.message)
  }
}

// what the markup and the stylesheet refer to
const appCss = [...html.matchAll(/href="([^"]+\.css[^"]*)"/g)].map(match => match[1])
console.log('stylesheets:', appCss.join(', '))
for (const href of appCss.slice(0, 3)) {
  const url = href.startsWith('/') ? href : '/' + href
  const css = await (await fetch(origin + url, { headers: { cookie } })).text()
  const hits = [...css.matchAll(/url\(([^)]*icons[^)]*)\)/g)].map(match => match[1]).slice(0, 5)
  console.log('css', url, '→ icon urls:', hits.join(' | ') || '(none)')
}
