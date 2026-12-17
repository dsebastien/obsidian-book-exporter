/**
 * A minimal Obsidian `App` that serves a folder on disk as a vault, for the
 * end-to-end export test. It covers only the calls the parser, validator,
 * compiler and body transformer make:
 *
 * - `vault.getAbstractFileByPath`, `vault.cachedRead`, `vault.readBinary`
 * - `vault.adapter.getFullPath` (vault-relative → absolute path)
 * - `metadataCache.getFileCache` (frontmatter, parsed with `Bun.YAML`)
 * - `metadataCache.getFirstLinkpathDest` (wikilink resolution)
 *
 * Files are `TFile` instances of the class mocked in `src/test-setup.ts`, so
 * the `instanceof TFile` checks in the services hold. Test code only: never
 * import this from `src/`.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { TFile, type App } from 'obsidian'

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/

export interface FakeVault {
    app: App
    /** Every file of the vault, keyed by vault-relative path (`/` separators). */
    files: Map<string, TFile>
}

export function createFakeVaultApp(root: string): FakeVault {
    const files = new Map<string, TFile>()
    for (const relative of listFiles(root, '')) {
        files.set(relative, makeTFile(relative))
    }

    const absolute = (vaultPath: string): string => path.join(root, ...vaultPath.split('/'))

    const getFirstLinkpathDest = (linkpath: string, sourcePath: string): TFile | null => {
        const target = linkpath.split('#')[0]!.trim()
        if (target.length === 0) return null
        const sourceDir = path.posix.dirname(sourcePath)
        const candidates = [target, `${target}.md`]
        if (sourceDir !== '.') {
            candidates.push(path.posix.join(sourceDir, target))
            candidates.push(path.posix.join(sourceDir, `${target}.md`))
        }
        for (const candidate of candidates) {
            const file = files.get(candidate)
            if (file !== undefined) return file
        }
        // Obsidian's shortest-path links: match on the file name anywhere.
        const name = path.posix.basename(target)
        for (const file of files.values()) {
            if (file.name === name || (file.extension === 'md' && file.basename === name)) {
                return file
            }
        }
        return null
    }

    const app = {
        vault: {
            getAbstractFileByPath: (vaultPath: string): TFile | null =>
                files.get(vaultPath) ?? null,
            cachedRead: (file: TFile): Promise<string> => fs.readFile(absolute(file.path), 'utf8'),
            readBinary: async (file: TFile): Promise<ArrayBuffer> => {
                const data = await fs.readFile(absolute(file.path))
                return new Uint8Array(data).buffer
            },
            adapter: {
                basePath: root,
                getFullPath: (vaultPath: string): string => absolute(vaultPath)
            }
        },
        metadataCache: {
            getFileCache: (file: TFile): { frontmatter?: Record<string, unknown> } | null => {
                if (!files.has(file.path)) return null
                if (file.extension !== 'md') return {}
                const match = FRONTMATTER_RE.exec(readFileSync(absolute(file.path), 'utf8'))
                if (match === null) return {}
                const parsed: unknown = Bun.YAML.parse(match[1]!)
                return isRecord(parsed) ? { frontmatter: parsed } : {}
            },
            getFirstLinkpathDest
        }
    }

    return { app: app as unknown as App, files }
}

function listFiles(root: string, prefix: string): string[] {
    const out: string[] = []
    for (const entry of readdirSync(path.join(root, prefix), { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue
        const relative = prefix.length > 0 ? `${prefix}/${entry.name}` : entry.name
        if (entry.isDirectory()) out.push(...listFiles(root, relative))
        else if (entry.isFile()) out.push(relative)
    }
    return out
}

function makeTFile(vaultPath: string): TFile {
    const file = new TFile()
    const name = path.posix.basename(vaultPath)
    const dot = name.lastIndexOf('.')
    file.path = vaultPath
    file.name = name
    file.basename = dot > 0 ? name.slice(0, dot) : name
    file.extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
    return file
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}
