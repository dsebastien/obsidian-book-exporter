import { Notice, TFile, type App } from 'obsidian'
import * as path from 'node:path'
import type BookExporterPlugin from '../../main'
import type { ExportFormat, ParsedBook } from '../domain/book-manifest.intf'
import type { ExportOutcome } from '../domain/export-options.intf'
import { BookParser } from '../services/book-parser'
import { BookExporter, expandHome } from '../services/exporter'
import { BookValidator, formatReport, formatWarnings } from '../services/validator'
import { findUnknownFonts } from '../services/pandoc-runner'
import type { PluginSettings } from '../types/plugin-settings.intf'
import { log } from '../../utils/log'
import { openExternal } from '../../utils/open-path'

interface CommandContext {
    app: App
    plugin: BookExporterPlugin
}

export function registerCommands(plugin: BookExporterPlugin): void {
    const ctx: CommandContext = { app: plugin.app, plugin }

    plugin.addCommand({
        id: 'export-epub',
        name: 'Export current book to EPUB',
        callback: () => void runExport(ctx, ['epub'])
    })
    plugin.addCommand({
        id: 'export-pdf',
        name: 'Export current book to PDF',
        callback: () => void runExport(ctx, ['pdf'])
    })
    plugin.addCommand({
        id: 'export-all',
        name: 'Export current book to all formats',
        callback: () => void runExport(ctx, null)
    })
    plugin.addCommand({
        id: 'preview-manuscript',
        name: 'Preview compiled manuscript (.md)',
        callback: () => void runPreview(ctx)
    })
    plugin.addCommand({
        id: 'validate-book',
        name: 'Validate current book',
        callback: () => void runValidate(ctx)
    })
    plugin.addCommand({
        id: 'open-output-folder',
        name: 'Open exports folder',
        callback: () => void openOutputFolder(ctx)
    })

    registerExportEntrypoints(ctx)
}

/**
 * Non-palette ways to trigger an export (issue #38): a ribbon icon and a
 * context-menu item on Markdown notes. Both reuse {@link runExport} with the
 * book's default formats, so a note that isn't a valid manifest is a no-op
 * with a clear Notice rather than a silent failure.
 */
function registerExportEntrypoints(ctx: CommandContext): void {
    const { plugin } = ctx

    plugin.addRibbonIcon('book', 'Export current book', () => void runExport(ctx, null))

    // The menu builders run synchronously, so we can't parse + validate the
    // note here to decide whether to show the item. We offer it on any
    // Markdown file; the export itself reports if the note isn't a book.
    plugin.registerEvent(
        plugin.app.workspace.on('file-menu', (menu, file) => {
            if (!(file instanceof TFile) || file.extension !== 'md') return
            menu.addItem((item) =>
                item
                    .setTitle('Export book (EPUB / PDF)')
                    .setIcon('book')
                    .onClick(() => void runExport(ctx, null, file))
            )
        })
    )
    plugin.registerEvent(
        plugin.app.workspace.on('editor-menu', (menu, _editor, info) => {
            const file = info.file
            if (!(file instanceof TFile) || file.extension !== 'md') return
            menu.addItem((item) =>
                item
                    .setTitle('Export book (EPUB / PDF)')
                    .setIcon('book')
                    .onClick(() => void runExport(ctx, null, file))
            )
        })
    )
}

/* ------------------------------------------------------------------ */
/* command bodies                                                      */
/* ------------------------------------------------------------------ */

async function runExport(
    ctx: CommandContext,
    requested: ExportFormat[] | null,
    target?: TFile
): Promise<void> {
    if (ctx.plugin.effectiveSettings().defaultOutputDir.trim().length === 0) {
        new Notice(
            'Output folder is not configured. Set "Default output folder" in Settings → Book Exporter (e.g. ~/Downloads).',
            10000
        )
        return
    }
    const setup = await prepareBook(ctx, target)
    if (setup === null) return
    const { book, exporter } = setup

    const formats =
        requested ?? book.overrides.formats ?? ctx.plugin.effectiveSettings().defaultFormats
    if (formats.length === 0) {
        new Notice('No export formats selected.')
        return
    }

    new Notice(`Exporting "${book.metadata.title}" → ${formats.join(', ')}…`)
    try {
        const outcomes = await exporter.export(book, formats)
        const summary = summarizeOutcomes(outcomes)
        const notice = new Notice(summary.message, summary.hadFailure ? 12000 : undefined)
        const fontNotice = buildUnknownFontNotice(outcomes, ctx.plugin.effectiveSettings())
        if (fontNotice !== null) {
            new Notice(fontNotice, 15000)
            log(fontNotice, 'warn')
        }

        // Surface a one-click way to reach the just-produced artifact (issue
        // #37): the notice opens it on click, and — when enabled — it's opened
        // automatically. Only successful outputs are ever opened.
        const openTarget = resolveOpenTarget(outcomes)
        if (openTarget !== null) {
            notice.messageEl.addClass('mod-clickable')
            notice.messageEl.addEventListener('click', () => void openExternal(openTarget))
            if (ctx.plugin.effectiveSettings().openAfterExport) await openExternal(openTarget)
        }

        log(
            `Export ${summary.hadFailure ? 'finished with failures' : 'complete'} for ${book.bookNotePath}`,
            summary.hadFailure ? 'warn' : 'info',
            outcomes
        )
    } catch (err) {
        // Reaches here only for failures that prevent any export at all
        // (e.g. manuscript compilation) — per-format failures are reported
        // by summarizeOutcomes instead.
        const msg = err instanceof Error ? err.message : String(err)
        log(`Export failed for ${book.bookNotePath}: ${msg}`, 'error', err)
        new Notice(`Export failed: ${truncate(msg, 200)}`)
    }
}

/**
 * Builds the user-facing Notice for a completed export run. Reports each
 * successful format with its duration and each failed format with its error,
 * so a partial success (e.g. EPUB ok, PDF failed) is never hidden behind a
 * single "Export failed". See issue #7.
 */
export function summarizeOutcomes(outcomes: ExportOutcome[]): {
    message: string
    hadFailure: boolean
} {
    const succeeded = outcomes.filter((o): o is Extract<ExportOutcome, { ok: true }> => o.ok)
    const failed = outcomes.filter((o): o is Extract<ExportOutcome, { ok: false }> => !o.ok)
    const hadFailure = failed.length > 0

    if (!hadFailure) {
        const list = succeeded
            .map((o) => `${o.format.toUpperCase()} (${(o.durationMs / 1000).toFixed(1)}s)`)
            .join(', ')
        return { message: `Book exported: ${list}`, hadFailure: false }
    }

    const parts: string[] = []
    if (succeeded.length > 0) {
        const list = succeeded
            .map((o) => `${o.format.toUpperCase()} (${(o.durationMs / 1000).toFixed(1)}s)`)
            .join(', ')
        parts.push(`Exported: ${list}.`)
    }
    const failList = failed
        .map((o) => `${o.format.toUpperCase()} — ${truncate(o.error, 160)}`)
        .join('; ')
    parts.push(`Failed: ${failList}`)
    return { message: parts.join(' '), hadFailure: true }
}

/**
 * Typst only warns on an unknown font and falls back to another one, so the
 * export "succeeds" with the wrong font and the user never sees why. Scans the
 * stderr of each successful export for those warnings and builds a Notice
 * that names each font and the setting that holds it. Returns `null` when no
 * successful export reported an unknown font (issue #34).
 */
export function buildUnknownFontNotice(
    outcomes: ExportOutcome[],
    settings: Pick<PluginSettings, 'defaultMainFont' | 'defaultMonoFont'>
): string | null {
    const fonts: string[] = []
    const seen = new Set<string>()
    for (const o of outcomes) {
        if (!o.ok || o.stderr === undefined) continue
        for (const font of findUnknownFonts(o.stderr)) {
            const key = font.toLowerCase()
            if (seen.has(key)) continue
            seen.add(key)
            fonts.push(font)
        }
    }
    if (fonts.length === 0) return null

    const main = settings.defaultMainFont.trim().toLowerCase()
    const mono = settings.defaultMonoFont.trim().toLowerCase()
    const described = fonts.map((font) => {
        const key = font.toLowerCase()
        const where =
            key === main
                ? 'Settings → Book Exporter → PDF main font'
                : key === mono
                  ? 'Settings → Book Exporter → PDF mono font'
                  : '`pandoc_extra_args` or the PDF template'
        return `"${font}" (change it in ${where})`
    })
    return `PDF exported with a fallback font: Typst could not find ${described.join(', ')}. Pick a font listed by \`typst fonts\`.`
}

/**
 * Picks what to open after an export so the user can reach the result in one
 * step (issue #37). A single produced file is opened directly; when several
 * formats succeed, their shared output folder is opened instead of launching a
 * separate handler per file. Returns `null` when nothing succeeded, so failed
 * formats are never opened.
 */
export function resolveOpenTarget(outcomes: ExportOutcome[]): string | null {
    const succeeded = outcomes.filter((o): o is Extract<ExportOutcome, { ok: true }> => o.ok)
    const first = succeeded[0]
    if (first === undefined) return null
    return succeeded.length === 1 ? first.outputPath : path.dirname(first.outputPath)
}

async function runPreview(ctx: CommandContext): Promise<void> {
    const setup = await prepareBook(ctx)
    if (setup === null) return
    const { book, exporter } = setup
    try {
        // Discard the previous preview's temp dir before creating a new one so
        // they don't pile up for the session (issue #6). Skipped when the user
        // has opted to keep temp files for inspection.
        if (!ctx.plugin.effectiveSettings().keepTempFiles) {
            await ctx.plugin.previewTempDirs.cleanupAll()
        }
        const compiled = await exporter.compileOnly(book)
        if (!ctx.plugin.effectiveSettings().keepTempFiles) {
            ctx.plugin.previewTempDirs.register(compiled.tempDir)
        }
        new Notice(`Manuscript compiled: ${compiled.manuscriptPath}`)
        await openExternal(compiled.manuscriptPath)
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        new Notice(`Preview failed: ${truncate(msg, 200)}`)
    }
}

async function runValidate(ctx: CommandContext): Promise<void> {
    const file = activeBookFile(ctx)
    if (file === null) return
    const parser = new BookParser(ctx.app, ctx.plugin.effectiveSettings())
    const validator = new BookValidator(ctx.app, undefined, ctx.plugin.effectiveSettings())
    try {
        const book = await parser.parse(file)
        const report = validator.validate(book)
        new Notice(formatReport(report), 8000)
        log(formatReport(report), report.hasErrors ? 'warn' : 'info')
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        new Notice(`Validation failed: ${truncate(msg, 200)}`)
    }
}

async function openOutputFolder(ctx: CommandContext): Promise<void> {
    const raw = ctx.plugin.effectiveSettings().defaultOutputDir.trim()
    if (raw.length === 0) {
        new Notice('Output folder is not configured. Set it in Settings → Book Exporter.')
        return
    }
    try {
        await openExternal(expandHome(raw))
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        new Notice(`Could not open folder: ${truncate(msg, 200)}`)
    }
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

async function prepareBook(
    ctx: CommandContext,
    target?: TFile
): Promise<{ book: ParsedBook; exporter: BookExporter } | null> {
    const file = activeBookFile(ctx, target)
    if (file === null) return null

    const parser = new BookParser(ctx.app, ctx.plugin.effectiveSettings())
    const validator = new BookValidator(ctx.app, undefined, ctx.plugin.effectiveSettings())
    try {
        const book = await parser.parse(file)
        const report = validator.validate(book)
        if (report.hasErrors) {
            new Notice(`Cannot export — ${formatReport(report)}`, 8000)
            return null
        }
        // Surface non-blocking warnings (duplicate notes, missing bibliography,
        // …) at export time instead of silently dropping them — see issue #27.
        const warnings = formatWarnings(report)
        if (warnings !== null) new Notice(warnings, 8000)
        const exporter = new BookExporter(ctx.app, ctx.plugin.effectiveSettings())
        return { book, exporter }
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        new Notice(`Could not parse book: ${truncate(msg, 200)}`)
        return null
    }
}

/**
 * Resolves the note to operate on: an explicit `target` (e.g. the note a
 * context-menu item was invoked on) when provided, otherwise the active file.
 * Returns `null` with a Notice when there's no Markdown note to use.
 */
function activeBookFile(ctx: CommandContext, target?: TFile): TFile | null {
    const file = target ?? ctx.app.workspace.getActiveFile()
    if (!(file instanceof TFile) || file.extension !== 'md') {
        new Notice('Open the book manifest note before running this command.')
        return null
    }
    return file
}

function truncate(value: string, max: number): string {
    return value.length <= max ? value : `${value.slice(0, max - 1)}…`
}
