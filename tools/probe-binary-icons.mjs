/**
 * The console's icons are embedded in the magpie binary. Search its strings for the route
 * that serves them, instead of guessing paths.
 */
import { readFileSync } from 'node:fs'

const buffer = readFileSync('W:/magpie/magpie.exe')
const text = buffer.toString('latin1')

const patterns = ['icons/', 'icon/', '.svg', 'mask-shelf', 'data-icon', 'generic.svg']
for (const pattern of patterns) {
  const found = []
  let at = text.indexOf(pattern)
  while (at !== -1 && found.length < 4) {
    const around = text.slice(Math.max(0, at - 90), at + 90).replace(/[^\x20-\x7e]/g, '.')
    found.push(around)
    at = text.indexOf(pattern, at + 1)
  }
  console.log('=== ' + pattern + ' (' + found.length + ' shown) ===')
  for (const line of found) console.log('  ' + line)
}
