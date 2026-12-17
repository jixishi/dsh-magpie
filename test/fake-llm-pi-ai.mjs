/**
 * In-memory stand-ins for the two host seams the plugin writes through:
 * the settings documents (`llm-pi-ai`, `web`) and the credentials store.
 *
 * They are deliberately small and faithful to the semantics that matter:
 *
 *   * `settings.replace` resets the live fields and then writes, so omitting a
 *     route deletes it; `settings.update` merges objects, so it cannot delete.
 *     A test that swapped one for the other would pass while the real plugin
 *     leaked stale routes.
 *   * The `web` section carries inherited defaults (`fetchProvider: 'http'`)
 *     and the user's explicit override in `user`, like the real settings form.
 *   * `credentials.resolve` reads what `set` wrote, and nothing else.
 *
 * Nothing here reaches into plugin internals: the values asserted are what a
 * reader of the settings document — the real Models page — would see.
 */

/** The live field the generic provider's section owns. */
function liveFields(section) {
  return section && typeof section === 'object' && !Array.isArray(section)
    ? { providers: section.providers ?? {} }
    : { providers: {} }
}

const WEB_DEFAULTS = { fetchProvider: 'http' }

function cleanWebUser(section) {
  const out = {}
  if (section && typeof section === 'object' && !Array.isArray(section)) {
    for (const [key, value] of Object.entries(section)) {
      if (value !== undefined) out[key] = structuredClone(value)
    }
  }
  return out
}

/**
 * A settings service holding one `llm-pi-ai` section and one `web` section.
 * @param {object} seed initial `llm-pi-ai` section value ({ providers: {...} })
 * @param {object} webSeed initial explicit `web` user overrides
 */
export function createPiAiSettings(seed = { providers: {} }, webSeed = {}) {
  let value = structuredClone(seed)
  let revision = 0
  let webUser = cleanWebUser(webSeed)
  let webRevision = 0
  const listeners = new Set()
  const presentations = []

  const webValue = () => ({ ...WEB_DEFAULTS, ...structuredClone(webUser) })

  const describe = () => [
    {
      ns: 'llm-pi-ai',
      autoGenerate: false,
      schema: {},
      value: structuredClone(value),
      revision,
      applies: 'live',
    },
    {
      ns: 'web',
      autoGenerate: false,
      schema: {},
      value: webValue(),
      base: structuredClone(WEB_DEFAULTS),
      user: structuredClone(webUser),
      revision: webRevision,
      applies: 'live',
    },
  ]

  const commit = next => {
    value = next
    revision += 1
    for (const listener of [...listeners]) {
      try { listener(next) } catch { /* contained, like the real seam */ }
    }
  }

  const commitWeb = next => {
    webUser = cleanWebUser(next)
    webRevision += 1
  }

  return {
    describe,
    /** Record the calling plugin's page policy (`configure({ auto: false }, fiber)`). */
    configure(presentation, owner) {
      presentations.push({ presentation: { ...presentation }, owner })
      return () => {
        const index = presentations.findIndex(entry => entry.owner === owner)
        if (index >= 0) presentations.splice(index, 1)
      }
    },
    /** Test-only: the policies registered so far. */
    get presentations() { return presentations.slice() },
    /** Reset live fields, then write the given ones — omission deletes. */
    async replace(ns, section, expected) {
      if (ns === 'web') {
        if (expected !== undefined && expected !== webRevision) {
          const error = new Error('settings conflict')
          error.code = 'SETTINGS_CONFLICT'
          throw error
        }
        commitWeb(section)
        return
      }
      if (ns !== 'llm-pi-ai') throw new Error('unknown settings ns ' + ns)
      if (expected !== undefined && expected !== revision) {
        const error = new Error('settings conflict')
        error.code = 'SETTINGS_CONFLICT'
        throw error
      }
      commit({ providers: structuredClone(section?.providers ?? {}) })
    },
    /** Merge objects — cannot remove a key. Present so a misuse is visible. */
    async update(ns, patch) {
      if (ns === 'web') {
        const base = cleanWebUser(webUser)
        commitWeb({ ...base, ...cleanWebUser(patch) })
        return
      }
      if (ns !== 'llm-pi-ai') throw new Error('unknown settings ns ' + ns)
      const base = liveFields(value)
      const merged = { ...base, ...structuredClone(patch) }
      merged.providers = { ...base.providers, ...(patch.providers ?? {}) }
      commit(merged)
    },
    /** The current `llm-pi-ai` document — what the Models page reads. */
    get value() { return structuredClone(value) },
    get revision() { return revision },
    /** The current `web` document — what the native web seam reads. */
    get web() { return webValue() },
    get webRevision() { return webRevision },
    onDidChange(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
}

/** A credentials store: set/resolve/unset over one Map. */
export function createCredentialStore() {
  const store = new Map()
  return {
    async set(ref, value) {
      if (typeof value !== 'string' || value.length === 0) throw new Error('empty credential')
      store.set(ref, value)
    },
    async unset(ref) { store.delete(ref) },
    async resolve(ref) {
      return store.has(ref) ? { value: store.get(ref), source: 'store' } : undefined
    },
    async describe(ref) {
      return { configured: store.has(ref), writable: true }
    },
    /** Test-only: the raw stored value, to prove the key really landed. */
    peek(ref) { return store.get(ref) },
  }
}
