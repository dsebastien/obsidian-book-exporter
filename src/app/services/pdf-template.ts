import * as path from 'node:path'
import { existsSync } from 'node:fs'
import type { ParsedBook, PdfEngine } from '../domain/book-manifest.intf'
import type { ValidationIssue } from '../domain/export-options.intf'
import type { PluginSettings } from '../types/plugin-settings.intf'
import { expandHome } from '../../utils/expand-home'
import { definesArg } from './pandoc-args'

/**
 * Pandoc template families. Each PDF engine reads one pandoc writer's
 * template: Typst → the typst writer, xelatex/tectonic → the LaTeX writer,
 * weasyprint → the HTML writer.
 */
export type TemplateFamily = 'typst' | 'latex' | 'html'

export const TEMPLATE_EXTENSIONS: Record<TemplateFamily, readonly string[]> = {
    typst: ['.typ'],
    latex: ['.tex', '.latex'],
    html: ['.html', '.htm']
}

const FAMILY_LABEL: Record<TemplateFamily, string> = {
    typst: 'Typst',
    latex: 'LaTeX',
    html: 'HTML'
}

/** The global setting that holds each family's template, and its settings label. */
export const TEMPLATE_SETTING: Record<
    TemplateFamily,
    { key: 'typstTemplatePath' | 'latexTemplatePath' | 'htmlTemplatePath'; label: string }
> = {
    typst: { key: 'typstTemplatePath', label: 'Typst template' },
    latex: { key: 'latexTemplatePath', label: 'LaTeX template' },
    html: { key: 'htmlTemplatePath', label: 'HTML template' }
}

export function templateFamilyForEngine(engine: PdfEngine): TemplateFamily {
    switch (engine) {
        case 'typst':
            return 'typst'
        case 'xelatex':
        case 'tectonic':
            return 'latex'
        case 'weasyprint':
            return 'html'
    }
}

/** The family of a template file, from its extension (case-insensitive); `null` when unknown. */
export function templateFamilyOfFile(file: string): TemplateFamily | null {
    const ext = path.extname(file).toLowerCase()
    for (const family of Object.keys(TEMPLATE_EXTENSIONS) as TemplateFamily[]) {
        if (TEMPLATE_EXTENSIONS[family].includes(ext)) return family
    }
    return null
}

export interface TemplateResolution {
    /** Absolute path forwarded as `--template=<path>`, or `null` for pandoc's default. */
    path: string | null
    /** Where the template came from. `extra-args`: the user pinned `--template` themselves. */
    source: 'book' | 'settings' | 'extra-args' | 'none'
    /** Warnings for templates that were configured but ignored. */
    issues: ValidationIssue[]
}

/**
 * Picks the pandoc template for a PDF export (issue #39). Precedence:
 *
 * 1. `--template` pinned in `book_export.pandoc_extra_args` → nothing is
 *    emitted (the user's argument wins and no check is made).
 * 2. Per-book `book_export.template`, when its extension matches the family
 *    of the engine used and the file exists.
 * 3. The global template setting of that family (absolute path, `~`
 *    expanded), when the file exists.
 * 4. Otherwise pandoc's default template.
 *
 * A configured template that is skipped (wrong extension, not found, not an
 * absolute path) yields a warning in `issues` and the next level applies.
 * The runner and the validator share this function, so the warning always
 * describes what the export does. `settings` must be the effective settings
 * of this system (business rule 13).
 */
export function resolvePdfTemplate(
    book: ParsedBook,
    settings: PluginSettings,
    fileExists: (p: string) => boolean = existsSync
): TemplateResolution {
    if (definesArg(book.overrides.pandocExtraArgs ?? [], 'template')) {
        return { path: null, source: 'extra-args', issues: [] }
    }

    const engine: PdfEngine = book.overrides.pdfEngine ?? settings.defaultPdfEngine
    const family = templateFamilyForEngine(engine)
    const expects = `${FAMILY_LABEL[family]} (${TEMPLATE_EXTENSIONS[family].join(', ')})`
    const issues: ValidationIssue[] = []

    const bookSource = book.overrides.templateSource
    if (bookSource !== undefined) {
        const bookPath = book.overrides.templatePath
        const bookFamily = templateFamilyOfFile(bookPath ?? bookSource)
        if (bookFamily !== family) {
            issues.push({
                level: 'warning',
                message: `PDF template "${bookSource}" is ignored: the PDF engine is ${engine}, which needs a ${expects} template.`,
                location: bookPath ?? bookSource
            })
        } else if (bookPath === undefined || !fileExists(bookPath)) {
            issues.push({
                level: 'warning',
                message: `PDF template file not found — it is ignored: ${bookSource}`,
                location: bookPath ?? bookSource
            })
        } else {
            return { path: bookPath, source: 'book', issues }
        }
    }

    const setting = TEMPLATE_SETTING[family]
    const raw = settings[setting.key].trim()
    if (raw.length > 0) {
        const absolute = expandHome(raw)
        if (!path.isAbsolute(absolute)) {
            issues.push({
                level: 'warning',
                message: `Settings → ${setting.label} must be an absolute path or start with "~" — it is ignored: ${raw}`
            })
        } else if (templateFamilyOfFile(absolute) !== family) {
            issues.push({
                level: 'warning',
                message: `Settings → ${setting.label} is ignored: it needs a ${expects} file.`,
                location: absolute
            })
        } else if (!fileExists(absolute)) {
            issues.push({
                level: 'warning',
                message: `Settings → ${setting.label}: file not found — it is ignored: ${absolute}`,
                location: absolute
            })
        } else {
            return { path: absolute, source: 'settings', issues }
        }
    }

    return { path: null, source: 'none', issues }
}
