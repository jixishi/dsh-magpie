/**
 * How much of app.js would the mask switch drag in?
 *
 * Takes the masking section of app.js (from its placeholder regex to the switch that wires
 * #usageMask), collects the identifiers it uses, and subtracts everything we already provide
 * (our implementations + the generated fallbacks) and everything it defines itself. What is
 * left is the real dependency set.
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

const start = app.indexOf('const PLACEHOLDER = ')
const anchor = app.indexOf('"#usageMask"')
const end = anchor < 0 ? start + 200000 : app.indexOf('\n}', anchor) + 2
const section = app.slice(start, end)
console.log('mask section:', (end - start), 'bytes | from', start, 'to', end)

// what we already have on the page
const globals = readFileSync('tools/page-globals.js', 'utf8')
const ours = new Set()
for (const match of globals.matchAll(/defineProperty\(window,\s*'([^']+)'/g)) ours.add(match[1])
for (const match of globals.matchAll(/window\.([A-Za-z_$][\w$]*)\s*=/g)) ours.add(match[1])
for (const match of globals.matchAll(/^\s*(?:function|const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) ours.add(match[1])
console.log('names we provide:', ours.size)

// what the section defines
const defined = new Set()
for (const match of section.matchAll(/(?:^|\s)(?:function|const|let|var)\s+([A-Za-z_$][\w$]*)/g)) defined.add(match[1])
for (const match of section.matchAll(/class\s+([A-Za-z_$][\w$]*)/g)) defined.add(match[1])
console.log('names the section defines:', defined.size)

// what it uses
const used = new Set()
for (const match of section.matchAll(/([A-Za-z_$][\w$]*)\s*(?:\(|\.|,|\)|\]|\}|$)/g)) used.add(match[1])
const builtins = new Set(['if', 'for', 'while', 'return', 'function', 'const', 'let', 'var', 'new', 'typeof', 'this', 'true', 'false', 'null', 'undefined', 'in', 'of', 'else', 'try', 'catch', 'finally', 'throw', 'switch', 'case', 'break', 'continue', 'do', 'await', 'async', 'yield', 'delete', 'instanceof', 'void', 'class', 'extends', 'super', 'document', 'window', 'navigator', 'location', 'localStorage', 'console', 'Math', 'JSON', 'Object', 'Array', 'String', 'Number', 'Boolean', 'Promise', 'Map', 'Set', 'Date', 'RegExp', 'Error', 'Intl', 'requestAnimationFrame', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'fetch', 'URLSearchParams', 'URL', 'Image', 'Element', 'Node', 'HTMLElement', 'CustomEvent', 'Event', 'KeyboardEvent', 'MouseEvent', 'getComputedStyle', 'structuredClone', 'WeakMap', 'Symbol', 'Proxy', 'Reflect', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent', 'ResizeObserver', 'MutationObserver', 'IntersectionObserver', 'history', 'performance', 'Blob', 'FileReader', 'AbortController', 'TextEncoder', 'TextDecoder', 'Infinity', 'NaN'])

const missing = [...used].filter(name => !defined.has(name) && !ours.has(name) && !builtins.has(name))
console.log('\nidentifiers the section uses that we do not provide:', missing.length)
console.log(missing.slice(0, 60).join(', '))
