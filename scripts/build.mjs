/** Copies src/ to lib/: both halves are plain modules, and the vendored console assets ride along. */
import { copyFileSync, cpSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
mkdirSync(join(root, 'lib'), { recursive: true })
copyFileSync(join(root, 'src', 'client.js'), join(root, 'lib', 'client.js'))
copyFileSync(join(root, 'src', 'index.js'), join(root, 'lib', 'index.js'))
// The page's globals are generated from the live console by tools/build-globals4.mjs
// (it needs a gateway, so it is not part of this offline build). The generated file
// is a source artifact; copy it so lib/ can never drift from what was generated.
copyFileSync(join(root, 'tools', 'page-globals.js'), join(root, 'lib', 'usage-globals.js'))
cpSync(join(root, 'src', 'vendor'), join(root, 'lib', 'vendor'), { recursive: true })
console.log('built lib/client.js, lib/index.js and lib/vendor')