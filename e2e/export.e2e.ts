/**
 * End-to-end smoke test: exports `example-vault/` to EPUB and PDF with the
 * real `pandoc` and `typst` binaries, through the same services the plugin
 * uses (BookParser → BookValidator → BookExporter).
 *
 * Not part of `bun test`: the file name matches none of Bun's test patterns.
 * Run it with `bun run test:e2e`.
 *
 * - pandoc or typst missing: the suite is skipped with a message, unless
 *   `BOOK_EXPORTER_E2E=1` is set (CI), where a missing tool fails the run.
 * - `BOOK_EXPORTER_E2E_OUT=<dir>` writes the outputs there and keeps them, to
 *   open the PDF and EPUB by hand. Otherwise they go to a temp dir that is
 *   removed after the run.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { BookParser } from '../src/app/services/book-parser'
import { BookExporter } from '../src/app/services/exporter'
import { BookValidator } from '../src/app/services/validator'
import type { ParsedBook } from '../src/app/domain/book-manifest.intf'
import type { ExportOutcome } from '../src/app/domain/export-options.intf'
import { createDefaultSettings, type PluginSettings } from '../src/app/types/plugin-settings.intf'
import { createFakeVaultApp } from './fake-vault-app'

const EXAMPLE_DIR = path.resolve(import.meta.dir, '..', 'example-vault')
const MANIFEST = 'A Tiny Book.md'
const REQUIRED = process.env['BOOK_EXPORTER_E2E'] === '1'
const KEEP_DIR = process.env['BOOK_EXPORTER_E2E_OUT'] ?? ''
// Typst and pandoc on a cold runner can take several seconds per format.
const EXPORT_TIMEOUT_MS = 120_000

function toolVersion(command: string): string | null {
    const result = spawnSync(command, ['--version'], { encoding: 'utf8' })
    if (result.error !== undefined || result.status !== 0) return null
    return result.stdout.split(/\r?\n/)[0]?.trim() ?? command
}

const tools = { pandoc: toolVersion('pandoc'), typst: toolVersion('typst') }
const missing = Object.entries(tools)
    .filter(([, version]) => version === null)
    .map(([name]) => name)
const skip = missing.length > 0 && !REQUIRED

if (skip) {
    console.warn(
        `[e2e] Skipped: ${missing.join(' and ')} not found on PATH. Install them, or set BOOK_EXPORTER_E2E=1 to make a missing tool fail the run.`
    )
} else if (missing.length === 0) {
    console.warn(`[e2e] Using ${String(tools.pandoc)} and ${String(tools.typst)}`)
}

function makeSettings(outputDir: string): PluginSettings {
    const settings = createDefaultSettings()
    settings.defaultOutputDir = outputDir
    // Fonts that typst embeds, so the result does not depend on the fonts
    // installed on the machine.
    settings.defaultMainFont = 'Libertinus Serif'
    settings.defaultMonoFont = 'DejaVu Sans Mono'
    settings.openAfterExport = false
    return settings
}

describe.skipIf(skip)('end-to-end export of example-vault (real pandoc + typst)', () => {
    let outputDir = ''
    let book: ParsedBook
    let settings: PluginSettings
    const { app, files } = createFakeVaultApp(EXAMPLE_DIR)

    beforeAll(async () => {
        if (KEEP_DIR.length > 0) {
            outputDir = path.resolve(KEEP_DIR)
            await fs.mkdir(outputDir, { recursive: true })
        } else {
            outputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'book-exporter-e2e-'))
        }
        settings = makeSettings(outputDir)
    })

    afterAll(async () => {
        if (KEEP_DIR.length === 0 && outputDir.length > 0) {
            await fs.rm(outputDir, { recursive: true, force: true })
        }
    })

    test('pandoc and typst are on PATH', () => {
        expect(missing).toEqual([])
    })

    test('parses the example manifest with its cover and bibliography', async () => {
        const manifest = files.get(MANIFEST)
        expect(manifest).toBeDefined()
        book = await new BookParser(app, settings).parse(manifest!)

        expect(book.metadata.title).toBe('A Tiny Book')
        expect(book.metadata.authors).toEqual(['Jane Example'])
        expect(book.metadata.coverPath).toBe(path.join(EXAMPLE_DIR, 'attachments', 'cover.png'))
        expect(book.metadata.bibliographyPath).toBe(path.join(EXAMPLE_DIR, 'references.bib'))
        expect(book.overrides.formats).toEqual(['epub', 'pdf'])
        expect(book.overrides.pdfEngine).toBe('typst')
        expect(book.overrides.frontMatterSections).toEqual(['Preface'])
        expect(book.sections.map((s) => s.title)).toEqual([
            'Preface',
            'Why Write a Book in Notes',
            'From Notes to a Manuscript',
            'Shipping the Book',
            'Acknowledgements',
            'Bibliography'
        ])
    })

    test('passes validation with no issue', () => {
        const report = new BookValidator(app).validate(book)
        expect(report.issues).toEqual([])
        expect(report.hasErrors).toBe(false)
    })

    test(
        'exports a non-empty EPUB and PDF',
        async () => {
            const outcomes = await new BookExporter(app, settings).export(book, ['epub', 'pdf'])
            const failures = outcomes.filter(
                (o): o is Extract<ExportOutcome, { ok: false }> => !o.ok
            )
            expect(failures).toEqual([])
            expect(outcomes.map((o) => o.format)).toEqual(['epub', 'pdf'])
            // Typst only warns on a missing font and falls back (issue #34).
            const pdfOutcome = outcomes.find((o) => o.format === 'pdf')
            expect(pdfOutcome?.ok === true ? (pdfOutcome.stderr ?? '') : '').not.toContain(
                'unknown font family'
            )

            const epub = await readOutput(outcomes, 'epub')
            // An EPUB is a zip archive.
            expect(epub.subarray(0, 2).toString('latin1')).toBe('PK')
            const pdf = await readOutput(outcomes, 'pdf')
            expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-')
        },
        EXPORT_TIMEOUT_MS
    )

    test(
        'renders the citation, the reference list, the cover and the image in the EPUB',
        async () => {
            const epubPath = (await fs.readdir(outputDir)).find((f) => f.endsWith('.epub'))
            expect(epubPath).toBeDefined()
            const epub = path.join(outputDir, epubPath!)

            // Pandoc writes a cover page plus one media file per image (the
            // cover and the diagram).
            const entries = zipEntryNames(await fs.readFile(epub))
            expect(entries).toContain('EPUB/text/cover.xhtml')
            expect(entries.filter((e) => /^EPUB\/media\/.+\.png$/.test(e))).toHaveLength(2)

            const text = spawnSync('pandoc', [epub, '-t', 'plain', '--wrap=none'], {
                encoding: 'utf8'
            })
            expect(text.status).toBe(0)
            expect(text.stdout).toContain('(Knuth 1984)')
            expect(text.stdout).toContain('Literate Programming')
            expect(text.stdout).toContain('How to Take Smart Notes')
            expect(text.stdout).not.toContain('@knuth1984')
            // Skipped sections and author comments never reach the book.
            expect(text.stdout).not.toContain('Title Options')
            expect(text.stdout).not.toContain('for the author only')
        },
        EXPORT_TIMEOUT_MS
    )
})

async function readOutput(outcomes: ExportOutcome[], format: 'epub' | 'pdf'): Promise<Buffer> {
    const outcome = outcomes.find((o) => o.format === format)
    if (outcome === undefined || !outcome.ok) throw new Error(`No ${format} output`)
    const data = await fs.readFile(outcome.outputPath)
    expect(data.byteLength).toBeGreaterThan(0)
    return data
}

/**
 * Lists the entry names of a zip archive, read from its central directory
 * (located through the end-of-central-directory record).
 */
function zipEntryNames(zip: Buffer): string[] {
    const end = zip.lastIndexOf('PK\u0005\u0006', undefined, 'latin1')
    if (end < 0) throw new Error('Not a zip archive: no end-of-central-directory record')
    const count = zip.readUInt16LE(end + 10)
    let offset = zip.readUInt32LE(end + 16)
    const names: string[] = []
    for (let i = 0; i < count; i++) {
        if (zip.readUInt32LE(offset) !== 0x02014b50)
            throw new Error('Corrupt zip central directory')
        const nameLength = zip.readUInt16LE(offset + 28)
        const extraLength = zip.readUInt16LE(offset + 30)
        const commentLength = zip.readUInt16LE(offset + 32)
        names.push(zip.toString('utf8', offset + 46, offset + 46 + nameLength))
        offset += 46 + nameLength + extraLength + commentLength
    }
    return names
}
