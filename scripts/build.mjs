/** Copies src/ to lib/: both halves are plain modules, and the vendored console assets ride along. */
import { copyFileSync, cpSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
mkdirSync(join(root, 'lib'), { recursive: true })
copyFileSync(join(root, 'src', 'client.js'), join(root, 'lib', 'client.js'))
copyFileSync(join(root, 'src', 'index.js'), join(root, 'lib', 'index.js'))
cpSync(join(root, 'src', 'vendor'), join(root, 'lib', 'vendor'), { recursive: true })
console.log('built lib/client.js, lib/index.js and lib/vendor')