/**
 * The icon names the page actually asks for come from the API, not from guesses.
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

const usage = await (await fetch(origin + '/api/usage?period=7d&tz=Asia%2FHong_Kong', { headers: { cookie } })).json()
const collect = (list, key) => [...new Set((list || []).map(item => item[key]).filter(Boolean))]
console.log('agents[0]:', JSON.stringify((usage.agents||[])[0]||{}).slice(0,220)); console.log('models[0]:', JSON.stringify((usage.models||[])[0]||{}).slice(0,180)); console.log('providerKeys[0]:', JSON.stringify((usage.providerKeys||[])[0]||{}).slice(0,180))
console.log('top keys:', Object.keys(usage).join(',')); console.log('by keys:', Object.keys(usage.by||{}).join(',')); console.log('agent entry keys:', Object.keys(((usage.by||{}).agent||[])[0]||{}).join(',')); console.log('agents:', JSON.stringify(collect(usage.agents, 'icon')))
console.log('providers:', JSON.stringify(collect(usage.providerKeys, 'icon')))
console.log('sample agent:', JSON.stringify((usage.by?.agent || [])[0] || {}).slice(0, 160))

// and what does the icon route answer for those names?
const names = [...collect(usage.agents, 'icon'), ...collect(usage.providerKeys, 'icon')].slice(0, 6)
for (const name of names) {
  const response = await fetch(`${origin}/icons/${encodeURIComponent(name)}.svg`, { headers: { cookie } })
  console.log(String(response.status).padEnd(4), '/icons/' + name + '.svg', (await response.arrayBuffer()).byteLength + ' B')
}
