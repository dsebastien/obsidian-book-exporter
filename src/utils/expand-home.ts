import * as os from 'node:os'
import * as path from 'node:path'

/**
 * Expands a leading `~` (alone), `~/` or `~\` to the current user's home directory.
 * Other forms — including `~otheruser/…` — are returned unchanged; the plugin
 * does not resolve another user's home (`resolveOutputDir` then rejects them
 * as non-absolute, with a clear message). Any path without a leading tilde is
 * returned verbatim.
 */
export function expandHome(p: string): string {
    if (p === '~') return os.homedir()
    // `~\` is the Windows form of `~/`.
    if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2))
    return p
}
