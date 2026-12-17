import { TFile, type App } from 'obsidian'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type {
    BookExportOverrides,
    BookSection,
    InlinedNoteSeparator,
    NoteReference,
    ParsedBook
} from '../domain/book-manifest.intf'
import type { PluginSettings } from '../types/plugin-settings.intf'
import { resolveTypstPaper } from './pandoc-runner'
import {
    FENCE_RE,
    convertThematicBreaksToPageBreaks,
    extractBlock,
    extractSection,
    parseEmbedTarget,
    stripFrontmatter,
    stripObsidianComments,
    stripSkippedSections
} from '../../utils/markdown'

export interface CompiledManuscript {
    /** Absolute path of the combined `.md` file. */
    manuscriptPath: string
    /** Absolute path of the image-resources folder. */
    resourcesDir: string
    /** Absolute path of the temp dir holding both. Caller can delete after use. */
    tempDir: string
    /** Pandoc YAML metadata file (absolute path). */
    metadataPath: string
    /**
     * Absolute path of the Lua filter the Typst engine runs to keep citations
     * out of Typst's native `#cite()`/`#bibliography()` machinery. Always
     * written. See {@link CITEPROC_TYPST_FILTER}.
     */
    citationFilterPath?: string
    /**
     * Absolute path of the Typst `--include-in-header` file that renders a
     * full-bleed cover as the first page, or `undefined` when the manifest
     * declares no (local) cover. See {@link buildTypstCoverHeader}.
     */
    coverHeaderTypstPath?: string
    /**
     * Absolute path of the LaTeX `--include-in-header` file that renders a
     * full-bleed cover as the first page (xelatex/tectonic), or `undefined`
     * when the manifest declares no (local) cover. See
     * {@link buildLatexCoverHeader}.
     */
    coverHeaderLatexPath?: string
    /**
     * Absolute path of the HTML `--include-before-body` fragment that renders
     * a full-bleed cover as the first page (weasyprint), or `undefined` when
     * the manifest declares no (local) cover. See {@link buildHtmlCover}.
     */
    coverBeforeBodyHtmlPath?: string
    /**
     * Absolute path of the stylesheet passed via `--css` for HTML-based
     * engines (weasyprint): page setup, front/body-matter page numbering, and
     * the cover. Always written. See {@link buildHtmlCss}.
     */
    cssPath?: string
}

/**
 * Walks a {@link ParsedBook}'s heading tree and produces a single Markdown
 * file for Pandoc. Each section's heading is emitted at its original level,
 * its referenced notes are inlined under it (frontmatter stripped, configured
 * sections skipped, headings demoted to fit), and child sections are rendered
 * recursively.
 */
export class ManuscriptCompiler {
    constructor(
        private readonly app: App,
        private readonly settings: PluginSettings
    ) {}

    async compile(book: ParsedBook, tempDir: string): Promise<CompiledManuscript> {
        const resourcesDir = path.join(tempDir, '_resources')
        await fs.mkdir(resourcesDir, { recursive: true })

        const sectionsToSkip = book.overrides.sectionsToSkip ?? this.settings.sectionsToSkip
        const transformer = new BodyTransformer(this.app, resourcesDir, {
            expandNoteEmbeds: this.settings.inlineNoteEmbeds,
            noteEmbedMaxDepth: Math.max(1, Math.floor(this.settings.noteEmbedMaxDepth)),
            sectionsToSkip
        })
        const pageBreakEnabled =
            book.overrides.pageBreakPerChapter ?? this.settings.pageBreakPerChapterDefault
        const noteSeparator =
            book.overrides.inlinedNoteSeparator ?? this.settings.inlinedNoteSeparator
        const levels = collectLevels(book.sections)
        const partLevel = levels.length > 0 ? Math.min(...levels) : Number.MAX_SAFE_INTEGER
        const chapterLevel = pickChapterLevel(levels, partLevel)
        // The manifest reserves H1 for the book title (the parser never emits a
        // level-1 section), so authored sections always start at H2. Left as-is
        // that wastes the top heading level: content renders one step too deep
        // and inlined source-note headings fall past `--toc-depth`. Outdent
        // every section by `partLevel - 1` so the shallowest section becomes H1.
        // `--toc-depth` (auto = deepest *original* level) is left unchanged, so
        // the freed level is exactly what pulls source notes into the TOC (#53).
        const levelShift = levels.length > 0 ? partLevel - 1 : 0

        const frontMatterTitles = normaliseTitles(book.overrides.frontMatterSections ?? [])
        const hasFrontMatter = frontMatterTitles.size > 0

        const parts: string[] = []
        parts.push(buildTypstPreamble(this.settings, book.overrides))
        parts.push('')
        if (hasFrontMatter) parts.push(FRONT_MATTER_OPEN)
        // Metadata already drives a proper title page; this body H1 is the
        // in-text title. `.unlisted` keeps it out of the TOC (the title page
        // covers it) and `.unnumbered` stops `--number-sections` treating it
        // as the first chapter. Both attributes are required for `.unlisted`
        // to take effect in pandoc. See issue #53.
        parts.push(`# ${book.metadata.title} {.unnumbered .unlisted}`)
        parts.push('')

        let isFirstAtPartLevel = true
        let bodyMatterStarted = !hasFrontMatter
        for (const section of book.sections) {
            const isFront =
                hasFrontMatter && frontMatterTitles.has(section.title.trim().toLowerCase())
            let breakKind: PageBreak = 'none'
            if (pageBreakEnabled && !isFirstAtPartLevel) {
                breakKind = partLevel === chapterLevel ? 'chapter' : 'part'
            }
            isFirstAtPartLevel = false

            // Insert the body-matter transition right before the first
            // non-front-matter section. The transition includes its own
            // page break, so we suppress the chapter/part break that
            // would otherwise duplicate it.
            if (!isFront && !bodyMatterStarted) {
                parts.push(BODY_MATTER_OPEN)
                bodyMatterStarted = true
                breakKind = 'none'
            }

            const rendered = await this.renderSection(
                section,
                transformer,
                sectionsToSkip,
                breakKind,
                pageBreakEnabled,
                partLevel,
                chapterLevel,
                levelShift,
                noteSeparator
            )
            parts.push(rendered)
        }

        // Close the HTML body-matter wrapper opened at the front→body
        // transition (HTML engine only; ignored by Typst/LaTeX).
        if (hasFrontMatter && bodyMatterStarted) parts.push(BODY_MATTER_CLOSE)

        const manuscriptPath = path.join(tempDir, 'manuscript.md')
        await fs.writeFile(manuscriptPath, parts.join('\n').trim() + '\n', 'utf8')

        const citationPaths = await copyCitationAssets(book, tempDir)
        const metadataPath = path.join(tempDir, 'metadata.yaml')
        await fs.writeFile(metadataPath, buildMetadataYaml(book, citationPaths), 'utf8')

        // Always written: the Typst engine runs this filter even without a
        // bibliography, to neutralise stray `@token` citations that Pandoc
        // would otherwise emit as native `#cite()` (which hard-errors with no
        // `#bibliography()`). See issue #2.
        const citationFilterPath = path.join(tempDir, 'citeproc-typst.lua')
        await fs.writeFile(citationFilterPath, CITEPROC_TYPST_FILTER, 'utf8')

        let coverHeaderTypstPath: string | undefined
        let coverHeaderLatexPath: string | undefined
        let coverBeforeBodyHtmlPath: string | undefined
        const coverRel = await copyCoverAsset(book.metadata.coverPath, tempDir)
        if (coverRel !== undefined) {
            coverHeaderTypstPath = path.join(tempDir, 'cover-header.typ')
            await fs.writeFile(
                coverHeaderTypstPath,
                buildTypstCoverHeader(coverRel, resolveTypstPaper(book, this.settings)),
                'utf8'
            )
            coverHeaderLatexPath = path.join(tempDir, 'cover-header.tex')
            await fs.writeFile(coverHeaderLatexPath, buildLatexCoverHeader(coverRel), 'utf8')
            coverBeforeBodyHtmlPath = path.join(tempDir, 'cover-before-body.html')
            await fs.writeFile(coverBeforeBodyHtmlPath, buildHtmlCover(coverRel), 'utf8')
        }

        // Stylesheet for HTML-based engines (weasyprint). Carries page setup,
        // the roman-front-matter / arabic-body-reset numbering, and the
        // full-bleed cover. Always written; the runner only passes it via
        // `--css` for the HTML engine. See issue #36.
        const cssPath = path.join(tempDir, 'book.css')
        await fs.writeFile(
            cssPath,
            buildHtmlCss(book, this.settings, {
                hasFrontMatter,
                hasCover: coverRel !== undefined
            }),
            'utf8'
        )

        return {
            manuscriptPath,
            resourcesDir,
            tempDir,
            metadataPath,
            citationFilterPath,
            coverHeaderTypstPath,
            coverHeaderLatexPath,
            coverBeforeBodyHtmlPath,
            cssPath
        }
    }

    private async renderSection(
        section: BookSection,
        transformer: BodyTransformer,
        sectionsToSkip: string[],
        prependPageBreak: PageBreak,
        pageBreakEnabled: boolean,
        partLevel: number,
        chapterLevel: number,
        levelShift: number,
        noteSeparator: InlinedNoteSeparator
    ): Promise<string> {
        const out: string[] = []
        // The emitted heading level is outdented by `levelShift` so the
        // shallowest manifest section renders at H1 (see the note in
        // `compile`). Page-break decisions below keep comparing the *original*
        // `section.level`, which is why partLevel/chapterLevel are unshifted.
        const emittedLevel = Math.max(1, section.level - levelShift)
        if (prependPageBreak === 'part') out.push(PAGE_BREAK_PART)
        else if (prependPageBreak === 'chapter') out.push(PAGE_BREAK_CHAPTER)
        out.push(`${'#'.repeat(emittedLevel)} ${section.title}`)
        out.push('')

        if (section.prose.length > 0) {
            out.push(convertThematicBreaksToPageBreaks(section.prose, PAGE_BREAK_CHAPTER))
            out.push('')
        }

        let isFirstNote = true
        const subheadingLevel = Math.min(6, emittedLevel + 1)
        for (const ref of section.notes) {
            const inlined = await this.inlineNote(ref, emittedLevel, transformer, sectionsToSkip)
            if (inlined.trim().length === 0) continue
            if (!isFirstNote) {
                const sep = renderNoteSeparator(noteSeparator)
                if (sep !== null) {
                    out.push(sep)
                    out.push('')
                }
            }
            if (noteSeparator === 'subheading') {
                out.push(`${'#'.repeat(subheadingLevel)} ${ref.displayTitle}`)
                out.push('')
            }
            out.push(inlined.trim())
            out.push('')
            isFirstNote = false
        }

        // Each child gets a chapter break unless it is the first chapter under
        // a part (the part break already started a fresh page) or this section
        // is not at the part level.
        let isFirstChapterChild = true
        for (const child of section.children) {
            let childBreak: PageBreak = 'none'
            if (
                pageBreakEnabled &&
                child.level === chapterLevel &&
                section.level === partLevel &&
                partLevel !== chapterLevel
            ) {
                childBreak = isFirstChapterChild ? 'none' : 'chapter'
                isFirstChapterChild = false
            }
            const rendered = await this.renderSection(
                child,
                transformer,
                sectionsToSkip,
                childBreak,
                pageBreakEnabled,
                partLevel,
                chapterLevel,
                levelShift,
                noteSeparator
            )
            out.push(rendered)
        }

        return out.join('\n')
    }

    /**
     * Reads the linked note, strips its frontmatter, drops its leading H1,
     * removes any heading whose name is in `sectionsToSkip` (with its body,
     * up to the next same-or-higher heading), demotes remaining headings so
     * they fit beneath the manifest section, and runs the body transformer.
     */
    private async inlineNote(
        ref: NoteReference,
        parentLevel: number,
        transformer: BodyTransformer,
        sectionsToSkip: string[]
    ): Promise<string> {
        const file = this.app.vault.getAbstractFileByPath(ref.filePath)
        if (!(file instanceof TFile)) {
            return `*[Missing note: ${ref.filePath}]*`
        }
        const raw = await this.app.vault.cachedRead(file)
        const body = stripFrontmatter(raw)
        const withoutSkipped = stripSkippedSections(body, sectionsToSkip)
        const headerless = dropFirstH1(withoutSkipped)
        const demoted = demoteHeadings(headerless, parentLevel)
        const pageBroken = convertThematicBreaksToPageBreaks(demoted, PAGE_BREAK_CHAPTER)
        return transformer.transform(pageBroken, file)
    }
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

type PageBreak = 'none' | 'chapter' | 'part'

function normaliseTitles(titles: string[]): Set<string> {
    return new Set(titles.map((t) => t.trim().toLowerCase()).filter((t) => t.length > 0))
}

/**
 * Raw blocks emitted at the very top of the manuscript when at least one
 * top-level section is flagged as front matter. Switches the page numbering
 * to lowercase roman for Typst, and uses pandoc's LaTeX `book` class
 * `\frontmatter` directive (active when `--top-level-division=chapter`,
 * which the runner always passes). HTML/EPUB ignore both.
 */
const FRONT_MATTER_OPEN = [
    '',
    '```{=typst}',
    '#set page(numbering: "i")',
    '```',
    '',
    '```{=latex}',
    '\\frontmatter',
    '```',
    ''
].join('\n')

/**
 * Raw blocks emitted right before the first body-matter section. Resets the
 * Typst page counter to 1 and switches numbering back to arabic; for LaTeX,
 * `\mainmatter` performs the same reset. The `{=html}` block opens the
 * `.body-matter` wrapper that the HTML/CSS path (weasyprint) uses to switch to
 * a named `body` page and restart numbering — `page` is per-box and does not
 * propagate to siblings, so the body content must be wrapped (closed by
 * {@link BODY_MATTER_CLOSE}). Includes its own page break — the caller
 * suppresses the surrounding chapter/part break to avoid duplicates.
 */
const BODY_MATTER_OPEN = [
    '',
    '```{=typst}',
    '#pagebreak(to: "odd")',
    '#counter(page).update(1)',
    '#set page(numbering: "1")',
    '```',
    '',
    '```{=latex}',
    '\\mainmatter',
    '```',
    '',
    '```{=html}',
    '<div class="body-matter">',
    '```',
    ''
].join('\n')

/**
 * Closes the `.body-matter` wrapper opened by {@link BODY_MATTER_OPEN}. Pushed
 * at the very end of the manuscript (HTML-only; ignored by Typst/LaTeX).
 */
const BODY_MATTER_CLOSE = ['', '```{=html}', '</div>', '```', ''].join('\n')

/**
 * Returns the string emitted between two successive inlined notes inside the
 * same manifest section, based on the configured separator. `null` means
 * "do not emit a separator line at all" (the next note simply follows after
 * the standard blank line between blocks). `subheading` is handled by the
 * caller — this helper only covers the body separator; the heading is
 * emitted separately so the note's display title can drive the level.
 */
function renderNoteSeparator(kind: InlinedNoteSeparator): string | null {
    switch (kind) {
        case 'none':
        case 'subheading':
            return null
        case 'rule':
            // `* * *` is Pandoc's portable thematic-break glyph. Avoids the
            // `---` syntax which the compiler reserves for manual page
            // breaks (see `convertThematicBreaksToPageBreaks`).
            return '* * *'
        case 'blank':
            // An extra blank line on top of the one each block already gets.
            return ''
    }
}

/**
 * Typst-only styling injected at the top of the manuscript so blockquotes
 * read like book pull-quotes instead of stock indented paragraphs, and so
 * images fit the configured page width:
 * - left rule, slight grey on quotes
 * - extra inset, italic body
 * - `#set image(width: <typstImageWidth>)` when the setting is non-empty
 *
 * Pandoc emits the raw block only when the typst writer is selected; LaTeX
 * and HTML/EPUB ignore it. EPUB blockquote styling is handled by the
 * reader's CSS (out of scope for this plugin).
 */
export function buildTypstPreamble(
    settings: PluginSettings,
    overrides: BookExportOverrides
): string {
    const lines: string[] = ['```{=typst}']
    const width = settings.typstImageWidth.trim()
    if (width.length > 0) {
        lines.push(`#set image(width: ${width})`)
    }
    // Line spacing: Typst has no Pandoc-template variable for paragraph
    // leading (unlike LaTeX's `linestretch`/setspace), so we emit it here as
    // a multiple of Typst's default 0.65em leading. Page size, margins and
    // base font size are handled via pandoc args (see `pushPageSetupArgs`).
    const lineSpacing = (overrides.lineSpacing ?? settings.lineSpacing).trim()
    if (lineSpacing.length > 0 && /^[0-9]+(\.[0-9]+)?$/.test(lineSpacing)) {
        lines.push(`#set par(leading: ${lineSpacing} * 0.65em)`)
    }
    lines.push('#show quote.where(block: true): set block(spacing: 1.4em)')
    lines.push('#show quote.where(block: true): it => block(')
    lines.push('  inset: (left: 1.2em, right: 0.2em, top: 0.4em, bottom: 0.4em),')
    lines.push('  stroke: (left: 2pt + luma(70%)),')
    lines.push('  emph(it.body),')
    lines.push(')')
    lines.push('```')
    return lines.join('\n')
}

/**
 * Hard page break before a chapter. Format-conditional raw blocks because
 * Pandoc's typst writer does NOT translate raw LaTeX `\newpage`; it has to
 * see a `{=typst}` block to emit a page break in the PDF.
 */
const PAGE_BREAK_CHAPTER = [
    '',
    '```{=typst}',
    '#pagebreak()',
    '```',
    '',
    '```{=latex}',
    '\\newpage',
    '```',
    '',
    '```{=html}',
    '<div style="page-break-before: always"></div>',
    '```',
    ''
].join('\n')

/**
 * Page break + blank-page-on-recto before a part. Format-conditional raw
 * blocks: typst gets `pagebreak(to: "odd")`, LaTeX gets `\cleardoublepage`,
 * HTML gets a `page-break-before: always` div. Pandoc emits only the block
 * matching the active output format.
 */
const PAGE_BREAK_PART = [
    '',
    '```{=typst}',
    '#pagebreak(to: "odd")',
    '```',
    '',
    '```{=latex}',
    '\\cleardoublepage',
    '```',
    '',
    '```{=html}',
    '<div style="page-break-before: always"></div>',
    '```',
    ''
].join('\n')

function collectLevels(sections: BookSection[]): number[] {
    const levels = new Set<number>()
    const walk = (list: BookSection[]): void => {
        for (const s of list) {
            levels.add(s.level)
            walk(s.children)
        }
    }
    walk(sections)
    return [...levels]
}

/**
 * Picks the level treated as a "chapter" for page-break purposes. If the
 * manifest uses a single heading level, parts and chapters collapse onto
 * the same level (flat book). Otherwise the chapter level is the next
 * heading depth after parts.
 */
function pickChapterLevel(levels: number[], partLevel: number): number {
    const deeper = levels.filter((l) => l > partLevel)
    if (deeper.length === 0) return partLevel
    return Math.min(...deeper)
}

function dropFirstH1(content: string): string {
    const lines = content.split(/\r?\n/)
    let inFence = false
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!
        if (FENCE_RE.test(line)) {
            inFence = !inFence
            continue
        }
        if (inFence) continue
        if (/^#\s+/.test(line)) {
            lines.splice(i, 1)
            return lines.join('\n')
        }
        if (line.trim().length > 0) break
    }
    return content
}

/**
 * Demotes every ATX heading by `parentLevel` so that the linked note's
 * headings sit beneath a manifest heading at level `parentLevel`. Caps at H6.
 */
function demoteHeadings(content: string, parentLevel: number): string {
    const lines = content.split(/\r?\n/)
    let inFence = false
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!
        if (FENCE_RE.test(line)) {
            inFence = !inFence
            continue
        }
        if (inFence) continue
        const m = /^(#{1,6})(\s+.*)$/.exec(line)
        if (!m) continue
        const newLevel = Math.min(6, m[1]!.length + parentLevel - 1)
        lines[i] = '#'.repeat(newLevel) + m[2]!
    }
    return lines.join('\n')
}

/* ------------------------------------------------------------------ */
/* body transformer                                                    */
/* ------------------------------------------------------------------ */

interface BodyTransformerOptions {
    /** Whether to recursively inline `![[Note]]` embeds. */
    expandNoteEmbeds: boolean
    /** Maximum recursion depth for note-embed expansion. */
    noteEmbedMaxDepth: number
    /** Heading names skipped inside expanded embeds (same as the manifest's). */
    sectionsToSkip: string[]
}

export class BodyTransformer {
    /** Resolved `file.path` → emitted `_resources/<name>` relative path. */
    private readonly copiedByPath = new Map<string, string>()
    /** Output names already used in `_resources/`, for collision avoidance. */
    private readonly usedNames = new Set<string>()

    constructor(
        private readonly app: App,
        private readonly resourcesDir: string,
        private readonly opts: BodyTransformerOptions
    ) {}

    async transform(
        content: string,
        source: TFile,
        depth = 0,
        visited?: Set<string>
    ): Promise<string> {
        // Strip %% comments up front (fence-aware, handles multi-line) so the
        // rest of the pass never sees comment text — see issue #11.
        const lines = stripObsidianComments(content).split(/\r?\n/)
        const out: string[] = []
        let inFence = false
        let pendingCallout: { kind: string; title: string } | null = null

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i]!
            if (FENCE_RE.test(line)) {
                if (pendingCallout !== null) {
                    out.push(':::')
                    pendingCallout = null
                }
                inFence = !inFence
                out.push(line)
                continue
            }
            if (inFence) {
                out.push(line)
                continue
            }

            const callout = matchCalloutOpen(line)
            if (callout !== null) {
                if (pendingCallout !== null) out.push(':::')
                out.push(`::: {.callout .callout-${callout.kind.toLowerCase()}}`)
                if (callout.title.length > 0) out.push(`**${callout.title}**`)
                if (callout.body.length > 0) out.push(callout.body)
                pendingCallout = { kind: callout.kind, title: callout.title }
                continue
            }
            if (pendingCallout !== null) {
                const blockBody = matchCalloutBody(line)
                if (blockBody !== null) {
                    if (blockBody.length > 0) out.push(blockBody)
                    continue
                }
                out.push(':::')
                pendingCallout = null
            }

            const withImages = await this.rewriteImages(line, source, depth, visited)
            const withWikilinks = this.rewriteWikilinks(withImages, source)
            out.push(withWikilinks)
        }

        if (pendingCallout !== null) out.push(':::')
        return out.join('\n')
    }

    private async rewriteImages(
        line: string,
        source: TFile,
        depth: number,
        visited: Set<string> | undefined
    ): Promise<string> {
        let result = line
        const wikiImg = /!\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g
        result = await replaceAsync(
            result,
            wikiImg,
            async (_match, target: string, alias?: string) => {
                const trimmed = target.trim()
                if (isUrl(trimmed)) {
                    return formatExternalEmbed(trimmed, alias?.trim())
                }
                const copied = await this.copyAsset(trimmed, source)
                if (copied !== null) {
                    const altText = alias?.trim() ?? path.basename(target)
                    return `![${altText}](${copied})`
                }
                // Not an image — try note-embed expansion when enabled.
                const expanded = await this.expandNoteEmbed(
                    trimmed,
                    alias?.trim(),
                    source,
                    depth,
                    visited
                )
                return expanded ?? ''
            }
        )

        const mdImg = /!\[([^\]]*)\]\(([^)\s]+)\)/g
        result = await replaceAsync(result, mdImg, async (_match, alt: string, target: string) => {
            if (isUrl(target)) {
                return formatExternalEmbed(target, alt)
            }
            const copied = await this.copyAsset(decodeURI(target), source)
            if (copied === null) return `![${alt}](${target})`
            return `![${alt}](${copied})`
        })

        return result
    }

    private rewriteWikilinks(line: string, source: TFile): string {
        return line.replace(
            /\[\[([^\]|#^]+)(?:#([^\]|]+))?(?:\^[^\]|]+)?(?:\|([^\]]+))?\]\]/g,
            (_match, linkpath: string, _heading: string | undefined, alias: string | undefined) => {
                const trimmed = linkpath.trim()
                const target = this.app.metadataCache.getFirstLinkpathDest(trimmed, source.path)
                const display =
                    alias?.trim() ||
                    (target instanceof TFile
                        ? target.basename
                        : trimmed.split('/').pop() || trimmed)
                return display
            }
        )
    }

    /**
     * Expands `![[Note]]` (or `![[Note#section]]`, `![[Note#^block]]`,
     * `![[Note|alias]]`) by inlining the target note's body. Honors the
     * plugin's `inlineNoteEmbeds` toggle, applies the configured
     * `noteEmbedMaxDepth`, and tracks `visited` paths to break cycles.
     *
     * A `#heading` anchor inlines only that heading's section and a `^block`
     * anchor inlines only that block — rather than the whole note (issue #50).
     * When the anchor can't be resolved, the reference text is shown instead of
     * dumping the entire note.
     *
     * Returns `null` when the embed should not be expanded (feature off,
     * target not a note, anchor only, etc.) so the caller falls back to
     * the legacy "drop the embed" behaviour. Returns a fallback display
     * string (`alias` or basename) when the depth limit is reached, a cycle
     * is detected, or an anchor doesn't resolve — the reader still sees a
     * reference, just not the full body.
     */
    private async expandNoteEmbed(
        target: string,
        alias: string | undefined,
        source: TFile,
        depth: number,
        visited: Set<string> | undefined
    ): Promise<string | null> {
        if (!this.opts.expandNoteEmbeds) return null

        const { linkpath, anchor } = parseEmbedTarget(target)
        if (linkpath.length === 0) return null

        const file = this.app.metadataCache.getFirstLinkpathDest(linkpath, source.path)
        if (!(file instanceof TFile)) return null
        if (file.extension.toLowerCase() !== 'md') return null

        const fallbackDisplay = alias ?? file.basename

        if (depth + 1 >= this.opts.noteEmbedMaxDepth) {
            // Bottomed out — render as plain text rather than recursing further.
            return fallbackDisplay
        }
        const seen = visited ?? new Set<string>()
        if (seen.has(file.path)) return fallbackDisplay

        const raw = await this.app.vault.cachedRead(file)
        const body = stripFrontmatter(raw)

        // Resolve the anchor to the exact block / section the user referenced
        // (issue #50). Without an anchor we inline the whole note as before.
        let content: string | null
        if (anchor === null) {
            content = dropFirstH1(stripSkippedSections(body, this.opts.sectionsToSkip))
        } else if (anchor.type === 'block') {
            content = extractBlock(body, anchor.blockId)
        } else {
            content = extractSection(body, anchor.headingPath)
        }
        // An anchor that points nowhere shouldn't dump the whole note — show
        // the reference text instead.
        if (content === null) return fallbackDisplay

        const nextVisited = new Set(seen)
        nextVisited.add(file.path)
        return this.transform(content, file, depth + 1, nextVisited)
    }

    private async copyAsset(target: string, source: TFile): Promise<string | null> {
        const file = this.app.metadataCache.getFirstLinkpathDest(target, source.path)
        if (file instanceof TFile) {
            return this.copyVaultAsset(file)
        }
        // Not resolvable as a vault-relative link. If it's an absolute
        // filesystem path (e.g. left behind by another tool, or a note
        // authored outside Obsidian), emitting it unchanged would leave an
        // OS-absolute path in the generated Typst source. Typst treats a
        // leading `/` as *root-relative to its own sandbox*, not as an OS
        // absolute path, so the path gets silently prefixed with the temp
        // dir instead of failing cleanly (issue #51). Copy it into
        // `_resources/` like any other asset instead.
        if (path.isAbsolute(target)) {
            return this.copyFilesystemAsset(target)
        }
        return null
    }

    private async copyVaultAsset(file: TFile): Promise<string | null> {
        const ext = file.extension.toLowerCase()
        if (!IMAGE_EXTENSIONS.has(ext)) return null

        // Dedupe by resolved path so the same image embedded via different
        // links (or twice) is copied once.
        const cached = this.copiedByPath.get(file.path)
        if (cached !== undefined) return cached

        const data = await this.app.vault.readBinary(file)
        // Two images with the same basename in different folders (e.g. each
        // note's own `Pasted image.png`) would otherwise overwrite each other
        // in the flat `_resources/` dir and both render the wrong image
        // (issue #5). Give every distinct source a unique output name.
        const safeName = this.uniqueAssetName(sanitizeAssetName(file.name))
        const dest = path.join(this.resourcesDir, safeName)
        await fs.writeFile(dest, new Uint8Array(data))

        const rel = `_resources/${safeName}`
        this.copiedByPath.set(file.path, rel)
        return rel
    }

    private async copyFilesystemAsset(absPath: string): Promise<string | null> {
        const ext = path.extname(absPath).slice(1).toLowerCase()
        if (!IMAGE_EXTENSIONS.has(ext)) return null

        const cached = this.copiedByPath.get(absPath)
        if (cached !== undefined) return cached

        let data: Buffer
        try {
            data = await fs.readFile(absPath)
        } catch {
            // Doesn't exist (or isn't readable) at that absolute path —
            // fall back to the caller's existing behaviour.
            return null
        }

        const safeName = this.uniqueAssetName(sanitizeAssetName(path.basename(absPath)))
        const dest = path.join(this.resourcesDir, safeName)
        await fs.writeFile(dest, new Uint8Array(data))

        const rel = `_resources/${safeName}`
        this.copiedByPath.set(absPath, rel)
        return rel
    }

    /**
     * Returns `name` if unused, otherwise the first free `base-N.ext` variant.
     * Assignments are recorded so distinct sources never collide.
     */
    private uniqueAssetName(name: string): string {
        if (!this.usedNames.has(name)) {
            this.usedNames.add(name)
            return name
        }
        const ext = path.extname(name)
        const base = name.slice(0, name.length - ext.length)
        let i = 2
        let candidate = `${base}-${String(i)}${ext}`
        while (this.usedNames.has(candidate)) {
            i++
            candidate = `${base}-${String(i)}${ext}`
        }
        this.usedNames.add(candidate)
        return candidate
    }
}

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'tif', 'tiff'])

function isUrl(value: string): boolean {
    return /^https?:\/\//i.test(value)
}

/**
 * Markdown-image syntax with an `http(s)` URL is broken in print exports —
 * Typst can't fetch remote images and the export errors out. Replace these
 * embeds with a plain Markdown link pointing at the URL. YouTube /
 * Vimeo / video URLs get a friendlier label so the printed link is
 * meaningful.
 */
function formatExternalEmbed(url: string, label: string | undefined): string {
    const trimmedLabel = label?.trim() ?? ''
    const platform = videoPlatformFromUrl(url)
    if (platform !== null) {
        const text = trimmedLabel.length > 0 ? trimmedLabel : `Watch on ${platform}`
        return `[${text}](${url})`
    }
    const text = trimmedLabel.length > 0 ? trimmedLabel : url
    return `[${text}](${url})`
}

/**
 * Maps a video URL to a friendly platform label, or `null` for non-video
 * URLs. Matches on the parsed hostname (so the scheme prefix `https://` does
 * not defeat the match — see issue #23) and accepts any subdomain
 * (`www.`, `m.`, …).
 */
function videoPlatformFromUrl(url: string): string | null {
    let host: string
    try {
        host = new URL(url).hostname.toLowerCase()
    } catch {
        return null
    }
    const isHost = (domain: string): boolean => host === domain || host.endsWith(`.${domain}`)
    if (isHost('youtube.com') || isHost('youtu.be')) return 'YouTube'
    if (isHost('vimeo.com')) return 'Vimeo'
    if (isHost('loom.com')) return 'Loom'
    return null
}

function sanitizeAssetName(name: string): string {
    return name.replace(/[^A-Za-z0-9._-]/g, '_')
}

function matchCalloutOpen(line: string): { kind: string; title: string; body: string } | null {
    const m = /^>\s*\[!([A-Za-z]+)\][+-]?\s*(.*)$/.exec(line)
    if (!m) return null
    const kind = m[1]!
    const rest = m[2] ?? ''
    return { kind, title: rest.trim(), body: '' }
}

function matchCalloutBody(line: string): string | null {
    if (line.length === 0) return ''
    if (!line.startsWith('>')) return null
    return line.replace(/^>\s?/, '')
}

async function replaceAsync(
    str: string,
    regex: RegExp,
    replacer: (...args: string[]) => Promise<string>
): Promise<string> {
    const tasks: Promise<string>[] = []
    str.replace(regex, (...args: unknown[]) => {
        const stringArgs: string[] = args
            .filter((a): a is string => typeof a === 'string')
            .slice(0, -1)
        tasks.push(replacer(...stringArgs))
        return ''
    })
    const replacements = await Promise.all(tasks)
    let i = 0
    return str.replace(regex, () => replacements[i++] ?? '')
}

/* ------------------------------------------------------------------ */
/* metadata YAML                                                       */
/* ------------------------------------------------------------------ */

/**
 * Temp-dir-relative paths of the citation resources, produced by
 * {@link copyCitationAssets}. Empty when the manifest declares no
 * bibliography.
 */
export interface CitationPaths {
    /** Relative path of the bibliography copy, e.g. `references.bib`. */
    bibliography?: string
    /** Relative path of the CSL stylesheet copy, e.g. `apa.csl`. */
    csl?: string
}

/**
 * Pandoc Lua filter that keeps citations out of Typst's native citation
 * machinery. Pandoc's Typst writer renders every citation as a native `@key` /
 * `#cite(...)` reference and emits a native `#bibliography("<path>")` directive.
 * Two things break under Typst because of this (both surface as Pandoc's
 * generic "Error 43"):
 *
 *  1. **No bibliography → hard failure.** Any `@token` in the manuscript that
 *     Pandoc reads as a citation (intentional or a stray handle/word) becomes a
 *     native `#cite()`, and Typst aborts with "the document does not contain a
 *     bibliography" when no `#bibliography()` is present. EPUB tolerates the
 *     same input, which is why "EPUB works, PDF fails". This is the actual
 *     issue #2.
 *  2. **With a bibliography → format/duplication.** Typst's built-in reader
 *     only accepts BibLaTeX (`.bib`) / Hayagriva (`.yml`), so a CSL-JSON/YAML
 *     bibliography (which citeproc reads happily) makes the native directive
 *     abort with "unknown bibliography format"; and even for a `.bib` the
 *     reference list renders twice.
 *
 * The filter unwraps every `Cite` element to its inline content — after
 * citeproc (when a bibliography is present) that is the rendered citation text;
 * with no citeproc it is the literal `@key` text — so the writer never emits a
 * native cite. It also drops the `bibliography`/`csl` metadata so no native
 * `#bibliography()` is emitted. The runner runs it for every Typst export
 * (after `--citeproc` when citeproc is active), so Typst never touches the
 * bibliography file and citations match the EPUB output. See issue #2.
 */
export const CITEPROC_TYPST_FILTER = `-- Generated by obsidian-book-exporter. See issue #2.
-- Runs after --citeproc so citeproc has already rendered citation text and
-- the reference list. Unwrap Cite elements to plain inlines and drop the
-- bibliography/csl metadata so Pandoc's Typst writer emits neither a native
-- @key citation nor a native #bibliography() directive (which only supports
-- .bib/.yml and would otherwise fail or duplicate the reference list).
function Cite(el)
  return el.content
end

function Meta(meta)
  meta.bibliography = nil
  meta.csl = nil
  return meta
end
`

/**
 * Copies the bibliography and CSL files (resolved to absolute filesystem
 * paths by the parser) into `tempDir` and returns their temp-dir-relative
 * paths.
 *
 * Why copy instead of writing the absolute path: citeproc resolves a relative
 * `bibliography:` against Pandoc's working directory, which the runner sets to
 * `tempDir`, so a temp-dir-relative path resolves cleanly regardless of where
 * the vault lives or how the path was spelled. (The Typst native
 * `#bibliography()` directive — historically the source of issue #2 — no
 * longer reads this file at all under the PDF engine; see
 * {@link CITEPROC_TYPST_FILTER}. EPUB and every other format consume the
 * bibliography solely through citeproc.)
 *
 * Falls back to the original absolute path when the copy fails (e.g. the
 * file no longer exists) so the downstream pandoc error stays meaningful.
 */
export async function copyCitationAssets(
    book: ParsedBook,
    tempDir: string
): Promise<CitationPaths> {
    const result: CitationPaths = {}
    const { bibliographyPath, cslPath } = book.metadata
    if (bibliographyPath !== undefined) {
        result.bibliography = await copyCitationAsset(bibliographyPath, tempDir)
    }
    if (cslPath !== undefined) {
        result.csl = await copyCitationAsset(cslPath, tempDir)
    }
    return result
}

/**
 * Builds the Typst `--include-in-header` snippet that renders a full-bleed
 * cover as the very first page. Pandoc's Typst template wraps the body in
 * `#show: doc => conf(...)`, so anything emitted *before* that show rule (which
 * is exactly where `--include-in-header` lands) renders ahead of the generated
 * title page. The template sets the paper size inside `conf`, so this page
 * would otherwise get Typst's default A4 size: it takes the book's `paper`
 * explicitly. The page gets zero margin and the whole image is shown
 * (`fit: "contain"`, centred), so a cover whose ratio differs from the page
 * is never cropped. The scoped `#page(...)` does not affect later pages. See
 * issues #29 and #65.
 */
export function buildTypstCoverHeader(relativeImagePath: string, paper: string): string {
    return [
        `#page(paper: ${typstStringLiteral(paper)}, margin: 0pt)[`,
        `  #align(center + horizon, image(${typstStringLiteral(relativeImagePath)}, width: 100%, height: 100%, fit: "contain"))`,
        ']',
        ''
    ].join('\n')
}

/** Escapes a string for use as a Typst string literal. */
function typstStringLiteral(value: string): string {
    return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/**
 * Builds the LaTeX `--include-in-header` snippet (for the xelatex/tectonic
 * engines) that renders a full-bleed cover as the very first page. Pandoc's
 * LaTeX template runs `\maketitle` before the body and `--include-before-body`
 * lands *after* it, so the cover is injected via an `\AtBeginDocument` hook —
 * which fires before `\maketitle` — using `eso-pic` to paint the image,
 * centred and scaled to fit the sheet with its ratio kept (never stretched or
 * cropped), then `\clearpage` to the title page. See issues #29 and #65. (The book class places the title page on a recto, so a blank
 * verso may sit between the cover and the title page — conventional for print.)
 */
export function buildLatexCoverHeader(relativeImagePath: string): string {
    // The asset name is already sanitized to [A-Za-z0-9._-]; only braces/
    // backslashes would be problematic in a LaTeX argument, and those can't
    // occur. Wrap in braces to be safe.
    return [
        '\\usepackage{graphicx}',
        '\\usepackage{eso-pic}',
        '\\AtBeginDocument{%',
        '  \\thispagestyle{empty}%',
        `  \\AddToShipoutPictureBG*{\\AtPageCenter{\\makebox[0pt]{\\raisebox{-0.5\\height}{\\includegraphics[width=\\paperwidth,height=\\paperheight,keepaspectratio]{${relativeImagePath}}}}}}%`,
        '  \\mbox{}\\clearpage%',
        '}',
        ''
    ].join('\n')
}

/**
 * Builds the HTML `--include-before-body` fragment (for weasyprint) that
 * renders a full-bleed cover as the first page. The styling — a zero-margin
 * `@page cover` and an image that fills the sheet — lives in {@link buildHtmlCss}
 * under the `.book-cover` class. See issue #36.
 */
export function buildHtmlCover(relativeImagePath: string): string {
    return `<div class="book-cover"><img src="${escapeHtmlAttribute(relativeImagePath)}" alt="" /></div>\n`
}

/** Escapes a string for use inside a double-quoted HTML attribute. */
function escapeHtmlAttribute(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
}

/**
 * Builds the stylesheet passed via `--css` to HTML-based PDF engines
 * (weasyprint). It translates the same page-setup settings as the Typst/LaTeX
 * args (`pushPageSetupArgs`) into CSS Paged Media, and — crucially — makes the
 * front/body-matter numbering work for HTML engines, which the raw
 * `{=typst}`/`{=latex}` blocks could never reach (issue #36):
 *
 * - Front matter uses the default `@page` with lowercase-roman numbers; the
 *   `.body-matter` wrapper (emitted by the compiler) switches to a named
 *   `body` page with decimal numbers restarted at 1. weasyprint only honours a
 *   page-counter reset declared in an `@page` rule, so the reset is on
 *   `@page :nth(1 of body)`.
 * - A `.book-cover` first page fills the sheet (zero margin) and resets the
 *   counter to 0 so it stays out of the numbering — the first numbered page is
 *   then `i` (front matter) or `1` (no front matter).
 *
 * Page size, margin, base font size and line spacing mirror the per-engine
 * page-setup resolution (per-book override → plugin setting).
 */
export function buildHtmlCss(
    book: ParsedBook,
    settings: PluginSettings,
    options: { hasFrontMatter: boolean; hasCover: boolean }
): string {
    const o = book.overrides
    const pageSize = (o.pageSize ?? settings.pageSize).trim()
    const margin = (o.pageMargin ?? settings.pageMargin).trim()
    const lineSpacing = (o.lineSpacing ?? settings.lineSpacing).trim()
    const fontSize = (o.baseFontSize ?? settings.baseFontSize).trim()

    const lines: string[] = []

    const pageDecls: string[] = []
    if (pageSize.length > 0) pageDecls.push(`size: ${cssPaper(pageSize)};`)
    if (margin.length > 0) pageDecls.push(`margin: ${margin};`)
    const defaultNumbering = options.hasFrontMatter ? 'lower-roman' : 'decimal'
    pageDecls.push(`@bottom-center { content: counter(page, ${defaultNumbering}); }`)
    lines.push(`@page { ${pageDecls.join(' ')} }`)

    if (options.hasFrontMatter) {
        lines.push('@page body { @bottom-center { content: counter(page, decimal); } }')
        lines.push('@page :nth(1 of body) { counter-reset: page 1; }')
        lines.push('.body-matter { page: body; break-before: page; }')
    }

    if (options.hasCover) {
        lines.push(
            '@page cover { margin: 0; counter-reset: page 0; @bottom-center { content: none; } }'
        )
        lines.push('.book-cover { page: cover; break-after: page; }')
        lines.push(
            '.book-cover img { display: block; width: 100%; height: 100%; object-fit: contain; }'
        )
    }

    const bodyDecls: string[] = []
    if (fontSize.length > 0) bodyDecls.push(`font-size: ${normaliseCssFontSize(fontSize)};`)
    if (lineSpacing.length > 0 && /^[0-9]+(\.[0-9]+)?$/.test(lineSpacing)) {
        bodyDecls.push(`line-height: ${lineSpacing};`)
    }
    if (bodyDecls.length > 0) lines.push(`body { ${bodyDecls.join(' ')} }`)

    return lines.join('\n') + '\n'
}

/** Appends `pt` to a bare numeric font size; passes through values with a unit. */
function normaliseCssFontSize(value: string): string {
    return /^[0-9]+(\.[0-9]+)?$/.test(value) ? `${value}pt` : value
}

/**
 * Maps a user-facing paper-size name to a CSS `@page size` value. CSS accepts
 * `A5`/`A4`/`letter`/`legal`/… (case-insensitive) or explicit dimensions; the
 * hyphenated US names used elsewhere become their CSS keyword. Unknown values
 * (including explicit dimensions like `15cm 20cm`) pass through verbatim.
 */
function cssPaper(size: string): string {
    const s = size.trim().toLowerCase()
    if (s === 'us-letter' || s === 'letter') return 'letter'
    if (s === 'us-legal' || s === 'legal') return 'legal'
    return s
}

/**
 * Copies the cover image into `tempDir` (so Typst's sandbox can read it) and
 * returns its temp-dir-relative name. Returns `undefined` when there is no
 * cover, when it is still an `http(s)` URL (e.g. the preview command, which
 * does not download remote covers), or when the copy fails. A cover already
 * inside `tempDir` (a remote cover materialized by the exporter) is reused in
 * place.
 */
export async function copyCoverAsset(
    coverPath: string | undefined,
    tempDir: string
): Promise<string | undefined> {
    if (coverPath === undefined || /^https?:\/\//i.test(coverPath)) return undefined
    const safeName = sanitizeAssetName(path.basename(coverPath))
    if (safeName.length === 0) return undefined
    const dest = path.join(tempDir, safeName)
    try {
        if (path.resolve(coverPath) !== path.resolve(dest)) {
            await fs.copyFile(coverPath, dest)
        }
        return safeName
    } catch {
        return undefined
    }
}

async function copyCitationAsset(absPath: string, tempDir: string): Promise<string> {
    const safeName = sanitizeAssetName(path.basename(absPath))
    const dest = path.join(tempDir, safeName)
    try {
        await fs.copyFile(absPath, dest)
        return safeName
    } catch {
        return absPath
    }
}

export function buildMetadataYaml(book: ParsedBook, citations: CitationPaths = {}): string {
    const m = book.metadata
    const lines: string[] = ['---']
    lines.push(`title: ${yamlString(m.title)}`)
    if (m.authors.length === 1) {
        lines.push(`author: ${yamlString(m.authors[0]!)}`)
    } else {
        lines.push('author:')
        for (const a of m.authors) lines.push(`  - ${yamlString(a)}`)
    }
    lines.push(`lang: ${yamlString(m.language)}`)
    if (m.publisher !== undefined) lines.push(`publisher: ${yamlString(m.publisher)}`)
    if (m.datePublished !== undefined) lines.push(`date: ${yamlString(m.datePublished)}`)
    if (m.description !== undefined) lines.push(`description: ${yamlString(m.description)}`)
    if (m.rights !== undefined) lines.push(`rights: ${yamlString(m.rights)}`)
    if (m.isbn !== undefined) lines.push(`identifier: ${yamlString(m.isbn)}`)
    if (m.subject !== undefined && m.subject.length > 0) {
        lines.push('subject:')
        for (const s of m.subject) lines.push(`  - ${yamlString(s)}`)
    }
    const bibliography = citations.bibliography ?? m.bibliographyPath
    if (bibliography !== undefined) {
        lines.push(`bibliography: ${yamlString(bibliography)}`)
    }
    const csl = citations.csl ?? m.cslPath
    if (csl !== undefined) {
        lines.push(`csl: ${yamlString(csl)}`)
    }
    lines.push('---', '')
    return lines.join('\n')
}

function yamlString(value: string): string {
    if (/^[\w .,/'!?:-]+$/u.test(value) && !value.startsWith(':')) {
        return value
    }
    return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}
