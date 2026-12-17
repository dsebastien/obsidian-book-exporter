import type { ExportFormat, InlinedNoteSeparator, PdfEngine } from '../domain/book-manifest.intf'
import { createEmptyPlatformPaths, type PlatformPaths } from '../domain/platform-paths'

export interface PluginSettings {
    /** Path or PATH name of the pandoc binary. */
    pandocPath: string
    /**
     * Full path to the PDF engine binary (typst / xelatex / ...). When set,
     * it is forwarded to pandoc as `--pdf-engine=<value>`, bypassing PATH
     * lookup. Necessary on macOS, where Obsidian (an Electron GUI app)
     * launches with a stripped PATH that does not include Homebrew
     * (`/opt/homebrew/bin`) or MacTeX (`/Library/TeX/texbin`). Empty means
     * "use the engine name and let pandoc resolve it via PATH".
     */
    pdfEnginePath: string
    /**
     * Directories prepended to `PATH` for spawned `pandoc` / probe
     * processes. Accepts the OS path separator (`:` on macOS/Linux, `;` on
     * Windows). Lets users surface Homebrew, MacTeX, etc. to pandoc so it
     * can resolve PDF engines and helper tools without specifying absolute
     * paths for each. Empty means "use the inherited PATH unchanged".
     */
    extraPath: string
    /**
     * Absolute filesystem path where exported books are written. Supports
     * `~` expansion (e.g. `~/Downloads`). Empty string means "not yet
     * configured" — the plugin refuses to export until the user sets it.
     */
    defaultOutputDir: string
    /**
     * Custom pandoc templates for PDF exports, one per engine family:
     * Typst (`.typ`), LaTeX for xelatex/tectonic (`.tex`/`.latex`), HTML for
     * weasyprint (`.html`/`.htm`). Absolute filesystem paths; `~` is expanded.
     * Forwarded as `--template=<path>` when the active engine matches, unless
     * the book sets its own `book_export.template` of the same family or pins
     * `--template` in `pandoc_extra_args`. Empty ⇒ pandoc's default template.
     * See `resolvePdfTemplate`.
     */
    typstTemplatePath: string
    latexTemplatePath: string
    htmlTemplatePath: string
    /**
     * Per-system values for the path settings above (`pandocPath`,
     * `pdfEnginePath`, `extraPath`, `defaultOutputDir` and the three template
     * paths). A non-empty value wins over the shared field above
     * on that system (see `resolvePlatformSettings`). Lets one synced vault
     * export on Windows, Linux and macOS without editing settings.
     */
    platformPaths: PlatformPaths
    defaultPdfEngine: PdfEngine
    defaultLanguage: string
    /**
     * Author names used when the manifest doesn't define `authors` in its
     * frontmatter. Empty list ⇒ falls back to "Anonymous" (warning, not
     * error).
     */
    defaultAuthors: string[]

    /**
     * Frontmatter property name read for the cover image. The value can be
     * a vault-relative path, an absolute filesystem path, an Obsidian
     * `[[wikilink]]`, or an `http(s)` URL (downloaded to the temp dir
     * before pandoc runs). Configurable so manifests can use whatever name
     * fits the user's frontmatter conventions (e.g. `cover`, `cover_image`,
     * `cover_url`).
     */
    coverProperty: string

    /**
     * Typst PDF engine requires a `mainfont` and `monofont` to render —
     * without them Pandoc 3.6+ produces a template whose `conf()` fails
     * with "font fallback list must not be empty". These defaults are
     * forwarded to pandoc as `-V mainfont=...` / `-V monofont=...` for PDF
     * exports that don't already define them via `pandoc_extra_args`.
     * Use a font that ships with `typst fonts` on the host (e.g.
     * `Liberation Serif`, `New Computer Modern`, `Noto Serif`).
     */
    defaultMainFont: string
    defaultMonoFont: string

    /**
     * Typst image-width directive. Forwarded as `#set image(width: <value>)`
     * inside the Typst preamble injected at the top of the manuscript.
     * Common values: `100%` (fit text width — default), `80%`, `15cm`. Empty
     * disables the directive entirely (Typst's native auto-sizing applies).
     * Only affects PDFs rendered through the Typst engine.
     */
    typstImageWidth: string

    /**
     * Heading names (case-insensitive) to skip — applied both to the manifest
     * body before parsing (so authoring scaffolding like "Title Options" or
     * "Target Audience" never reaches the export) and to each linked note
     * when it is inlined (so housekeeping sections like "Related" or
     * "References" stay out of the book). Per-book `sections_to_skip`
     * overrides this value.
     */
    sectionsToSkip: string[]

    /**
     * Visual separator emitted between successive inlined notes inside the
     * same manifest section. `none` keeps the legacy run-on behaviour;
     * `rule` adds a centred glyph rule; `blank` adds extra spacing;
     * `subheading` emits the note's display title as a sub-heading. Per-book
     * `book_export.inlined_note_separator` overrides this.
     */
    inlinedNoteSeparator: InlinedNoteSeparator

    /**
     * When `true`, the compiler expands Obsidian note embeds (`![[Note]]`)
     * inside inlined notes by inlining the target note's body recursively.
     * Default `false` keeps the historical behaviour where note embeds are
     * dropped (only image embeds are kept). Cycle detection and a depth
     * limit (`noteEmbedMaxDepth`) keep recursion safe.
     */
    inlineNoteEmbeds: boolean
    /**
     * Maximum recursion depth for note-embed expansion. `1` only follows
     * direct embeds; `2` follows their embeds too; etc. Embeds at the
     * depth limit are replaced with a `[[Note]]`-style display fallback so
     * the reader still sees a reference.
     */
    noteEmbedMaxDepth: number

    /**
     * Adds `--number-sections` to the pandoc invocation when `true`. Pandoc
     * then numbers headings from H1 down (1, 1.1, 1.1.1, ...) in the
     * output. Per-book `book_export.number_sections` overrides this.
     */
    numberSections: boolean

    /**
     * Page setup applied to PDF exports. All four are empty ⇒ "leave the
     * engine default". They are translated per engine in
     * {@link pushPageSetupArgs} (Typst `-V`/`-M`, LaTeX `geometry`+`setspace`)
     * and, for Typst line spacing, in the Typst preamble. A per-book
     * `book_export` key overrides each, and explicit `pandoc_extra_args`
     * always win over both.
     */
    /** Paper size, e.g. `a4`, `us-letter`, `a5`. Empty ⇒ engine default. */
    pageSize: string
    /** Uniform page margin with unit, e.g. `2cm`, `1in`. Empty ⇒ engine default. */
    pageMargin: string
    /** Line spacing as a unitless multiple, e.g. `1.5`. Empty ⇒ engine default. */
    lineSpacing: string
    /** Base font size with unit, e.g. `11pt`. A bare number gets `pt` appended. Empty ⇒ engine default. */
    baseFontSize: string

    includeTocByDefault: boolean
    /**
     * When `tocDepthAuto` is `true` the compiler computes the TOC depth from
     * the deepest heading level actually used in the manifest (e.g. parts +
     * chapters → depth 3). `tocDepthDefault` is then only used as a fallback
     * when the manifest has no parseable headings. When `tocDepthAuto` is
     * `false`, `tocDepthDefault` wins. A per-book `book_export.toc_depth`
     * override beats both.
     */
    tocDepthAuto: boolean
    tocDepthDefault: number
    pageBreakPerChapterDefault: boolean

    /** Formats triggered by the "export all" command when the manifest doesn't override them. */
    defaultFormats: ExportFormat[]

    /**
     * Open the produced output with the OS default handler after a successful
     * export. A single produced file is opened directly; when several formats
     * succeed, their shared output folder is opened instead so we don't launch
     * a separate handler per format. Failed formats are never opened.
     */
    openAfterExport: boolean

    /** Keep the temp manuscript and resources after a successful export (debug). */
    keepTempFiles: boolean
    /** Verbose console logging. */
    debug: boolean
    /**
     * The `main|mono` font pair the load-time Typst font check last warned
     * about. It warns again only when the pair changes, not at each start.
     * Internal; not shown in the settings tab.
     */
    fontWarningShownFor: string
}

/**
 * A fresh default settings object, safe to hand to Immer.
 *
 * `produce` deep-freezes what it returns, including any subtree it shares
 * with its base. Producing from the shared DEFAULT_SETTINGS froze that
 * constant (nested values too) for the rest of the process, so any later code
 * or test touching it failed with "Attempted to assign to readonly
 * property". Produce from this instead, and keep it deep-fresh: build
 * nested arrays and objects as new values, never by spreading DEFAULT_SETTINGS.
 */
export function createDefaultSettings(): PluginSettings {
    return {
        pandocPath: 'pandoc',
        pdfEnginePath: '',
        extraPath: '',
        defaultOutputDir: '',
        typstTemplatePath: '',
        latexTemplatePath: '',
        htmlTemplatePath: '',
        platformPaths: createEmptyPlatformPaths(),
        defaultPdfEngine: 'typst',
        defaultLanguage: 'en',
        defaultAuthors: [],
        coverProperty: 'cover',
        defaultMainFont: 'Liberation Serif',
        defaultMonoFont: 'Liberation Mono',
        typstImageWidth: '100%',
        sectionsToSkip: ['Related', 'References', 'Title Options', 'Target Audience'],
        inlinedNoteSeparator: 'none',
        inlineNoteEmbeds: false,
        noteEmbedMaxDepth: 3,
        numberSections: false,
        pageSize: '',
        pageMargin: '',
        lineSpacing: '',
        baseFontSize: '',
        includeTocByDefault: true,
        tocDepthAuto: true,
        tocDepthDefault: 2,
        pageBreakPerChapterDefault: true,
        defaultFormats: ['epub', 'pdf'],
        openAfterExport: true,
        keepTempFiles: false,
        debug: false,
        fontWarningShownFor: ''
    }
}

/** The defaults, for reading and comparing. Never produce from it. */
export const DEFAULT_SETTINGS: PluginSettings = createDefaultSettings()
