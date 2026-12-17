import { afterAll, describe, expect, it } from 'bun:test'
import * as os from 'node:os'
import * as path from 'node:path'
import { promises as fs } from 'node:fs'
import type { App } from 'obsidian'
import type { ExportFormat, ParsedBook } from '../domain/book-manifest.intf'
import { DEFAULT_SETTINGS, type PluginSettings } from '../types/plugin-settings.intf'
import { BookExporter, expandHome, type FormatRunner } from './exporter'
import type { PandocResult } from './pandoc-runner'

const outputDirs: string[] = []

afterAll(async () => {
    await Promise.all(outputDirs.map((d) => fs.rm(d, { recursive: true, force: true })))
})

/** A unique slug per test, so each test finds only its own temp directories. */
function makeBook(slug: string): ParsedBook {
    return {
        bookNotePath: `${slug}.md`,
        metadata: { title: 'Book', authors: ['Ada'], language: 'en' },
        overrides: {},
        sections: [],
        maxHeadingLevel: 0
    }
}

async function makeSettings(patch: Partial<PluginSettings> = {}): Promise<PluginSettings> {
    const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'book-exporter-out-'))
    outputDirs.push(outputDir)
    return { ...DEFAULT_SETTINGS, defaultOutputDir: outputDir, ...patch }
}

/** The compiler only touches the vault for notes; a book without sections needs none. */
const app = {} as App

/** A runner that succeeds or throws per format and records the temp dir it saw. */
function fakeRunner(failing: ExportFormat[] = []): FormatRunner & { tempDirs: string[] } {
    const tempDirs: string[] = []
    return {
        tempDirs,
        run: (format, _book, compiled, outputPath): Promise<PandocResult> => {
            tempDirs.push(compiled.tempDir)
            if (failing.includes(format)) {
                return Promise.reject(new Error(`${format} engine missing`))
            }
            return Promise.resolve({ outputPath, durationMs: 1, stderr: '' })
        }
    }
}

async function exists(p: string): Promise<boolean> {
    return fs.access(p).then(
        () => true,
        () => false
    )
}

async function tempDirsFor(slug: string): Promise<string[]> {
    const entries = await fs.readdir(os.tmpdir())
    return entries
        .filter((e) => e.startsWith(`book-exporter-${slug}-`))
        .map((e) => path.join(os.tmpdir(), e))
}

describe('BookExporter.export (issue #41)', () => {
    it('returns an ok outcome per format when every format succeeds', async () => {
        const settings = await makeSettings()
        const runner = fakeRunner()
        const outcomes = await new BookExporter(app, settings, runner).export(makeBook('all-ok'), [
            'epub',
            'pdf'
        ])

        expect(outcomes.map((o) => [o.format, o.ok])).toEqual([
            ['epub', true],
            ['pdf', true]
        ])
        for (const o of outcomes) {
            const outputPath = o.ok ? o.outputPath : ''
            expect(outputPath.startsWith(settings.defaultOutputDir)).toBe(true)
            expect(outputPath.endsWith(`.${o.format}`)).toBe(true)
        }
    })

    it('records the failure and keeps going with the next format, without throwing', async () => {
        const runner = fakeRunner(['pdf'])
        const outcomes = await new BookExporter(app, await makeSettings(), runner).export(
            makeBook('mixed'),
            ['pdf', 'epub']
        )

        expect(outcomes.map((o) => [o.format, o.ok])).toEqual([
            ['pdf', false],
            ['epub', true]
        ])
        const failed = outcomes[0]!
        expect(failed.ok ? undefined : failed.error).toBe('pdf engine missing')
        expect(runner.tempDirs).toHaveLength(2)
    })

    it('removes the temp dir after the export, also after a failure', async () => {
        const runner = fakeRunner(['pdf'])
        await new BookExporter(app, await makeSettings(), runner).export(makeBook('cleanup'), [
            'epub',
            'pdf'
        ])

        expect(runner.tempDirs[0]).toBeDefined()
        expect(await exists(runner.tempDirs[0]!)).toBe(false)
    })

    it('keeps the temp dir when keepTempFiles is set', async () => {
        const runner = fakeRunner()
        await new BookExporter(app, await makeSettings({ keepTempFiles: true }), runner).export(
            makeBook('keep'),
            ['epub']
        )

        const kept = runner.tempDirs[0]!
        expect(await exists(path.join(kept, 'manuscript.md'))).toBe(true)
        await fs.rm(kept, { recursive: true, force: true })
    })

    it('removes the temp dir when the compilation throws', async () => {
        const book = makeBook('compile-fails')
        // A section with a note makes the compiler call the vault, which this
        // app does not have: the compilation throws.
        book.sections = [
            {
                level: 2,
                title: 'C',
                prose: '',
                notes: [{ filePath: 'n.md', displayTitle: 'N' }],
                children: []
            }
        ]
        const runner = fakeRunner()

        let thrown: unknown
        try {
            await new BookExporter(app, await makeSettings(), runner).export(book, ['epub'])
        } catch (err) {
            thrown = err
        }

        expect(thrown).toBeInstanceOf(Error)
        expect(runner.tempDirs).toHaveLength(0)
        expect(await tempDirsFor('compile-fails')).toEqual([])
    })

    it('runs nothing and creates no temp dir for an empty format list', async () => {
        const runner = fakeRunner()
        const outcomes = await new BookExporter(app, await makeSettings(), runner).export(
            makeBook('empty'),
            []
        )
        expect(outcomes).toEqual([])
        expect(await tempDirsFor('empty')).toEqual([])
    })
})

describe('expandHome', () => {
    it('expands a bare ~ to the home directory', () => {
        expect(expandHome('~')).toBe(os.homedir())
    })

    it('expands a leading ~/ to a path under the home directory', () => {
        expect(expandHome('~/Books')).toBe(path.join(os.homedir(), 'Books'))
    })

    it('returns an absolute path unchanged', () => {
        expect(expandHome('/srv/exports')).toBe('/srv/exports')
    })

    it('does not resolve another user — ~otheruser is left verbatim', () => {
        // Documented behaviour: only the current user's home is expanded;
        // resolveOutputDir rejects the (still non-absolute) result clearly.
        expect(expandHome('~someoneelse/Books')).toBe('~someoneelse/Books')
    })

    it('leaves a tilde in the middle of a path untouched', () => {
        expect(expandHome('/tmp/a~b')).toBe('/tmp/a~b')
    })
})
