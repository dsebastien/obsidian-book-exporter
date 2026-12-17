import { type App, requestUrl } from 'obsidian'
import * as path from 'node:path'
import * as os from 'node:os'
import { promises as fs } from 'node:fs'
import type { ExportFormat, ParsedBook } from '../domain/book-manifest.intf'
import type { ExportOutcome } from '../domain/export-options.intf'
import type { PluginSettings } from '../types/plugin-settings.intf'
import { ManuscriptCompiler, type CompiledManuscript } from './manuscript-compiler'
import { PandocRunner, buildOutputFilename } from './pandoc-runner'
import { expandHome } from '../../utils/expand-home'
import { log } from '../../utils/log'

export { expandHome }

/**
 * Orchestrates the full export pipeline: compile manuscript → run pandoc per
 * format → clean up the temp directory.
 *
 * Temp files live in the OS temp folder (`os.tmpdir()`), never inside the
 * vault. The output folder is configured by the user as an absolute
 * filesystem path (with optional `~` expansion); the plugin refuses to
 * export when it is not set.
 */
/** The part of {@link PandocRunner} the exporter calls. Tests inject a fake. */
export type FormatRunner = Pick<PandocRunner, 'run'>

export class BookExporter {
    private readonly compiler: ManuscriptCompiler
    private readonly pandoc: FormatRunner

    constructor(
        app: App,
        private readonly settings: PluginSettings,
        runner?: FormatRunner
    ) {
        this.compiler = new ManuscriptCompiler(app, settings)
        this.pandoc = runner ?? new PandocRunner(settings)
    }

    /**
     * Compiles the manuscript only. The caller is responsible for cleaning
     * up the temp directory.
     */
    async compileOnly(book: ParsedBook): Promise<CompiledManuscript> {
        const tempDir = await this.makeTempDir(book)
        return this.compiler.compile(book, tempDir)
    }

    /**
     * Exports the book to each requested format. A failure in one format
     * (e.g. a missing PDF engine) does not abort the others — every format
     * returns its own {@link ExportOutcome}, so the caller can surface a
     * partial success. Failures that prevent *any* export (output dir not
     * configured, cover download, manuscript compilation) still throw. The
     * temp directory is removed in every case unless `keepTempFiles` is set.
     */
    async export(book: ParsedBook, formats: ExportFormat[]): Promise<ExportOutcome[]> {
        if (formats.length === 0) return []

        const outputDir = await this.resolveOutputDir(book)
        const tempDir = await this.makeTempDir(book)
        const outcomes: ExportOutcome[] = []

        // The cover download and the compilation run inside the `try`, so a
        // failure there still removes the temp directory.
        try {
            await materializeRemoteCover(book, tempDir)
            const compiled = await this.compiler.compile(book, tempDir)
            for (const format of formats) {
                const outputPath = path.join(outputDir, buildOutputFilename(book, format))
                try {
                    const r = await this.pandoc.run(format, book, compiled, outputPath)
                    outcomes.push({
                        format,
                        ok: true,
                        outputPath: r.outputPath,
                        durationMs: r.durationMs,
                        stderr: r.stderr
                    })
                } catch (err) {
                    outcomes.push({
                        format,
                        ok: false,
                        error: err instanceof Error ? err.message : String(err)
                    })
                }
            }
        } finally {
            if (!this.settings.keepTempFiles) {
                // On Windows an antivirus can hold a file for a moment
                // (EBUSY/EPERM). A failed cleanup must not replace the
                // outcomes of a finished export with an error.
                try {
                    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 3 })
                } catch (err) {
                    log(`Could not remove the temp folder ${tempDir}`, 'warn', err)
                }
            }
        }

        return outcomes
    }

    private async makeTempDir(book: ParsedBook): Promise<string> {
        const slug = path.basename(book.bookNotePath, '.md').replace(/[^A-Za-z0-9._-]/g, '_')
        const prefix = path.join(os.tmpdir(), `book-exporter-${slug}-`)
        return fs.mkdtemp(prefix)
    }

    /**
     * Resolves the output directory. Per-book override beats settings default.
     * The value must resolve to an absolute filesystem path; a leading `~` or
     * `~/` is expanded to the user's home directory (see {@link expandHome}).
     * Throws when neither is set so the user gets a clear, actionable error
     * instead of a Pandoc failure.
     */
    private async resolveOutputDir(book: ParsedBook): Promise<string> {
        const raw =
            book.overrides.outputDir !== undefined
                ? book.overrides.outputDir
                : this.settings.defaultOutputDir
        const trimmed = raw.trim()
        if (trimmed.length === 0) {
            throw new Error(
                'Output folder is not configured. Set "Default output folder" in Settings → Book Exporter (e.g. ~/Downloads).'
            )
        }
        const absolute = expandHome(trimmed)
        if (!path.isAbsolute(absolute)) {
            throw new Error(`Output folder must be an absolute path or start with "~". Got: ${raw}`)
        }
        await fs.mkdir(absolute, { recursive: true })
        return absolute
    }
}

/**
 * If the cover is an `http(s)` URL, downloads it into the temp dir and
 * rewrites `book.metadata.coverPath` in place to the local path so the
 * rest of the pipeline (pandoc, etc.) can treat covers uniformly. The
 * extension is taken from the URL path; falls back to `.img` so pandoc
 * can still load the bytes.
 */
async function materializeRemoteCover(book: ParsedBook, tempDir: string): Promise<void> {
    const cover = book.metadata.coverPath
    if (cover === undefined || !/^https?:\/\//i.test(cover)) return

    let extension = '.img'
    try {
        const urlPath = new URL(cover).pathname
        const ext = path.extname(urlPath)
        if (ext.length > 0 && ext.length <= 6) extension = ext
    } catch {
        // ignore — keep the .img fallback
    }

    const response = await requestUrl({ url: cover, method: 'GET', throw: false })
    if (response.status < 200 || response.status >= 300) {
        throw new Error(`Failed to download cover from ${cover}: ${String(response.status)}`)
    }
    const buffer = new Uint8Array(response.arrayBuffer)
    const dest = path.join(tempDir, `cover${extension}`)
    await fs.writeFile(dest, buffer)
    book.metadata.coverPath = dest
}
