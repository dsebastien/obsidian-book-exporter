import { afterAll, describe, expect, it } from 'bun:test'
import * as os from 'node:os'
import * as path from 'node:path'
import { promises as fs } from 'node:fs'
import type { BookExportOverrides, BookMetadata, ParsedBook } from '../domain/book-manifest.intf'
import { TFile, type App } from 'obsidian'
import {
    buildMetadataYaml,
    copyCitationAssets,
    CITEPROC_TYPST_FILTER,
    buildTypstCoverHeader,
    buildLatexCoverHeader,
    buildTypstPreamble,
    buildHtmlCover,
    buildHtmlCss,
    copyCoverAsset,
    ManuscriptCompiler
} from './manuscript-compiler'
import type { BookSection } from '../domain/book-manifest.intf'
import { DEFAULT_SETTINGS } from '../types/plugin-settings.intf'

function makeBook(metadata: Partial<BookMetadata> = {}): ParsedBook {
    return {
        bookNotePath: 'Book.md',
        metadata: { title: 'Book', authors: ['Ada'], language: 'en', ...metadata },
        overrides: {},
        sections: [],
        maxHeadingLevel: 0
    }
}

const tempDirs: string[] = []
async function makeTempDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'book-exporter-spec-'))
    tempDirs.push(dir)
    return dir
}

afterAll(async () => {
    await Promise.all(tempDirs.map((d) => fs.rm(d, { recursive: true, force: true })))
})

describe('copyCitationAssets', () => {
    it('copies the bibliography into the temp dir and returns a relative path', async () => {
        const src = await makeTempDir()
        const tempDir = await makeTempDir()
        const bib = path.join(src, 'references.bib')
        await fs.writeFile(bib, '@book{a, title={A}}', 'utf8')

        const result = await copyCitationAssets(makeBook({ bibliographyPath: bib }), tempDir)

        // The returned path must be relative so Typst (project-root sandbox)
        // and citeproc (cwd == tempDir) both resolve it — see issue #2.
        expect(result.bibliography).toBe('references.bib')
        expect(path.isAbsolute(result.bibliography!)).toBe(false)
        expect(await fs.readFile(path.join(tempDir, 'references.bib'), 'utf8')).toContain('@book')
    })

    it('copies the CSL stylesheet alongside the bibliography', async () => {
        const src = await makeTempDir()
        const tempDir = await makeTempDir()
        const bib = path.join(src, 'refs.bib')
        const csl = path.join(src, 'apa.csl')
        await fs.writeFile(bib, '@book{a}', 'utf8')
        await fs.writeFile(csl, '<style/>', 'utf8')

        const result = await copyCitationAssets(
            makeBook({ bibliographyPath: bib, cslPath: csl }),
            tempDir
        )

        expect(result.bibliography).toBe('refs.bib')
        expect(result.csl).toBe('apa.csl')
        expect(await fs.readFile(path.join(tempDir, 'apa.csl'), 'utf8')).toBe('<style/>')
    })

    it('returns nothing when the manifest declares no bibliography', async () => {
        const tempDir = await makeTempDir()
        const result = await copyCitationAssets(makeBook(), tempDir)
        expect(result.bibliography).toBeUndefined()
        expect(result.csl).toBeUndefined()
    })

    it('falls back to the absolute path when the source file is missing', async () => {
        const tempDir = await makeTempDir()
        const missing = path.join(tempDir, 'does-not-exist.bib')
        const result = await copyCitationAssets(makeBook({ bibliographyPath: missing }), tempDir)
        expect(result.bibliography).toBe(missing)
    })
})

describe('buildTypstPreamble line spacing (issue #40)', () => {
    it('emits #set par(leading) as a multiple of the 0.65em default', () => {
        const preamble = buildTypstPreamble({ ...DEFAULT_SETTINGS, lineSpacing: '1.5' }, {})
        expect(preamble).toContain('#set par(leading: 1.5 * 0.65em)')
    })

    it('lets a per-book override beat the plugin setting', () => {
        const preamble = buildTypstPreamble(
            { ...DEFAULT_SETTINGS, lineSpacing: '1.5' },
            { lineSpacing: '2' }
        )
        expect(preamble).toContain('#set par(leading: 2 * 0.65em)')
        expect(preamble).not.toContain('1.5')
    })

    it('omits the leading rule when line spacing is unset or non-numeric', () => {
        expect(buildTypstPreamble(DEFAULT_SETTINGS, {})).not.toContain('leading')
        expect(buildTypstPreamble({ ...DEFAULT_SETTINGS, lineSpacing: 'wide' }, {})).not.toContain(
            'leading'
        )
    })
})

describe('buildMetadataYaml', () => {
    it('prefers the relative citation paths over the absolute metadata paths', () => {
        const book = makeBook({
            bibliographyPath: '/abs/vault/references.bib',
            cslPath: '/abs/vault/apa.csl'
        })
        const yaml = buildMetadataYaml(book, { bibliography: 'references.bib', csl: 'apa.csl' })
        expect(yaml).toContain('bibliography: references.bib')
        expect(yaml).toContain('csl: apa.csl')
        expect(yaml).not.toContain('/abs/vault/')
    })

    it('falls back to the absolute metadata paths when no overrides are given', () => {
        const book = makeBook({ bibliographyPath: '/abs/vault/references.bib' })
        const yaml = buildMetadataYaml(book)
        expect(yaml).toContain('bibliography: /abs/vault/references.bib')
    })

    it('omits citation fields when the manifest has none', () => {
        const yaml = buildMetadataYaml(makeBook())
        expect(yaml).not.toContain('bibliography:')
        expect(yaml).not.toContain('csl:')
    })
})

describe('CITEPROC_TYPST_FILTER', () => {
    // Guards the load-bearing behaviour for issue #2: under the Typst PDF
    // engine, citeproc must be the only thing that renders citations, so the
    // writer never emits a native #bibliography() that fails on non-.bib files.
    it('unwraps Cite elements to their citeproc-rendered inlines', () => {
        expect(CITEPROC_TYPST_FILTER).toContain('function Cite(el)')
        expect(CITEPROC_TYPST_FILTER).toContain('return el.content')
    })

    it('strips the bibliography and csl metadata so no native directive is emitted', () => {
        expect(CITEPROC_TYPST_FILTER).toContain('function Meta(meta)')
        expect(CITEPROC_TYPST_FILTER).toContain('meta.bibliography = nil')
        expect(CITEPROC_TYPST_FILTER).toContain('meta.csl = nil')
    })
})

describe('buildTypstCoverHeader (issues #29, #65)', () => {
    it('emits a zero-margin cover page on the book paper, showing the whole image', () => {
        const out = buildTypstCoverHeader('cover.png', 'a5')
        // Without an explicit paper the cover page gets Typst's default A4
        // while the body is on the book paper (issue #65).
        expect(out).toContain('#page(paper: "a5", margin: 0pt)[')
        // `contain` never crops a cover whose ratio differs from the page.
        expect(out).toContain(
            '#align(center + horizon, image("cover.png", width: 100%, height: 100%, fit: "contain"))'
        )
        expect(out).not.toContain('fit: "cover"')
    })

    it('escapes quotes and backslashes in the path', () => {
        const out = buildTypstCoverHeader('a"b\\c.png', 'a4')
        expect(out).toContain('image("a\\"b\\\\c.png"')
    })
})

describe('buildLatexCoverHeader (issues #29, #65)', () => {
    it('emits an AtBeginDocument eso-pic cover, centred, ratio kept', () => {
        const out = buildLatexCoverHeader('cover.png')
        expect(out).toContain('\\usepackage{eso-pic}')
        expect(out).toContain('\\AtBeginDocument{')
        expect(out).toContain('\\AtPageCenter{')
        expect(out).toContain(
            '\\includegraphics[width=\\paperwidth,height=\\paperheight,keepaspectratio]{cover.png}'
        )
        expect(out).toContain('\\clearpage')
    })
})

describe('copyCoverAsset (issue #29)', () => {
    it('copies a local cover into the temp dir and returns its relative name', async () => {
        const src = await makeTempDir()
        const tempDir = await makeTempDir()
        const cover = path.join(src, 'mybook cover.png')
        await fs.writeFile(cover, 'PNGDATA', 'utf8')

        const rel = await copyCoverAsset(cover, tempDir)

        expect(rel).toBe('mybook_cover.png') // sanitized
        expect(await fs.readFile(path.join(tempDir, 'mybook_cover.png'), 'utf8')).toBe('PNGDATA')
    })

    it('reuses a cover already inside the temp dir without copying onto itself', async () => {
        const tempDir = await makeTempDir()
        const cover = path.join(tempDir, 'cover.png')
        await fs.writeFile(cover, 'PNGDATA', 'utf8')

        const rel = await copyCoverAsset(cover, tempDir)

        expect(rel).toBe('cover.png')
        expect(await fs.readFile(path.join(tempDir, 'cover.png'), 'utf8')).toBe('PNGDATA')
    })

    it('returns undefined for a remote (http) cover', async () => {
        const tempDir = await makeTempDir()
        expect(await copyCoverAsset('https://example.com/c.png', tempDir)).toBeUndefined()
    })

    it('returns undefined when there is no cover', async () => {
        const tempDir = await makeTempDir()
        expect(await copyCoverAsset(undefined, tempDir)).toBeUndefined()
    })

    it('returns undefined when the source file is missing', async () => {
        const tempDir = await makeTempDir()
        const missing = path.join(tempDir, 'nope', 'cover.png')
        expect(await copyCoverAsset(missing, tempDir)).toBeUndefined()
    })
})

describe('buildHtmlCover (issue #36)', () => {
    it('emits a .book-cover div referencing the relative image path', () => {
        expect(buildHtmlCover('mybook_cover.png')).toBe(
            '<div class="book-cover"><img src="mybook_cover.png" alt="" /></div>\n'
        )
    })

    it('escapes HTML-significant characters in the path', () => {
        expect(buildHtmlCover('a & "b".png')).toContain('src="a &amp; &quot;b&quot;.png"')
    })
})

describe('buildHtmlCss (issue #36)', () => {
    function css(
        overrides: BookExportOverrides,
        opts: { hasFrontMatter: boolean; hasCover: boolean }
    ) {
        const book: ParsedBook = {
            bookNotePath: 'B.md',
            metadata: { title: 'T', authors: [], language: 'en' },
            overrides,
            sections: [],
            maxHeadingLevel: 0
        }
        return buildHtmlCss(book, DEFAULT_SETTINGS, opts)
    }

    it('numbers front matter in lower-roman and restarts body in decimal at 1', () => {
        const out = css({}, { hasFrontMatter: true, hasCover: false })
        expect(out).toContain('content: counter(page, lower-roman)')
        expect(out).toContain('@page body { @bottom-center { content: counter(page, decimal); } }')
        expect(out).toContain('@page :nth(1 of body) { counter-reset: page 1; }')
        expect(out).toContain('.body-matter { page: body; break-before: page; }')
    })

    it('uses decimal numbering and no body rules when there is no front matter', () => {
        const out = css({}, { hasFrontMatter: false, hasCover: false })
        expect(out).toContain('content: counter(page, decimal)')
        expect(out).not.toContain('lower-roman')
        expect(out).not.toContain('.body-matter')
    })

    it('adds a zero-margin cover page that stays out of the numbering', () => {
        const out = css({}, { hasFrontMatter: true, hasCover: true })
        expect(out).toContain('@page cover { margin: 0; counter-reset: page 0;')
        expect(out).toContain('.book-cover { page: cover; break-after: page; }')
        // The whole cover shows; a ratio mismatch is never cropped (issue #65).
        expect(out).toContain('object-fit: contain')
    })

    it('translates page setup: size, margin, font size (pt-normalised), line spacing', () => {
        const out = css(
            { pageSize: 'us-letter', pageMargin: '1in', baseFontSize: '12', lineSpacing: '1.5' },
            { hasFrontMatter: false, hasCover: false }
        )
        expect(out).toContain('size: letter;')
        expect(out).toContain('margin: 1in;')
        expect(out).toContain('font-size: 12pt;')
        expect(out).toContain('line-height: 1.5;')
    })

    it('lets per-book overrides win and omits unset page setup', () => {
        const out = css({ pageSize: 'a5' }, { hasFrontMatter: false, hasCover: false })
        expect(out).toContain('size: a5;')
        expect(out).not.toContain('margin:')
        expect(out).not.toContain('font-size:')
        expect(out).not.toContain('line-height:')
    })
})

describe('ManuscriptCompiler heading levels (issue #53)', () => {
    function makeFile(p: string): TFile {
        const name = p.split('/').pop() ?? p
        const dot = name.lastIndexOf('.')
        return Object.assign(new TFile(), {
            path: p,
            name,
            extension: dot >= 0 ? name.slice(dot + 1) : '',
            basename: dot >= 0 ? name.slice(0, dot) : name
        })
    }

    function appWith(contents: Record<string, string>): App {
        const byKey = new Map<string, TFile>()
        for (const p of Object.keys(contents)) byKey.set(p, makeFile(p))
        return {
            metadataCache: {
                getFirstLinkpathDest: (p: string): TFile | null => byKey.get(p) ?? null
            },
            vault: {
                getAbstractFileByPath: (p: string): TFile | null => byKey.get(p) ?? null,
                readBinary: (f: TFile): Promise<ArrayBuffer> =>
                    Promise.resolve(new TextEncoder().encode(f.path).buffer),
                cachedRead: (f: TFile): Promise<string> => Promise.resolve(contents[f.path] ?? '')
            }
        } as unknown as App
    }

    function section(level: number, title: string, extra: Partial<BookSection> = {}): BookSection {
        return { level, title, prose: '', notes: [], children: [], ...extra }
    }

    // parts (H2) → chapters (H3), a source note bulleted under a chapter.
    const book: ParsedBook = {
        bookNotePath: 'B.md',
        metadata: { title: 'My Book', authors: ['Ada'], language: 'en' },
        overrides: {},
        maxHeadingLevel: 3,
        sections: [
            section(2, 'Part I', {
                children: [
                    section(3, 'Chapter 1', {
                        notes: [{ filePath: 'note.md', displayTitle: 'A Source Note' }]
                    })
                ]
            })
        ]
    }

    async function compileToText(b: ParsedBook, contents: Record<string, string>): Promise<string> {
        const tempDir = await makeTempDir()
        const compiler = new ManuscriptCompiler(appWith(contents), DEFAULT_SETTINGS)
        const result = await compiler.compile(b, tempDir)
        return fs.readFile(result.manuscriptPath, 'utf8')
    }

    it('marks the book-title H1 unlisted+unnumbered so it stays out of the TOC', async () => {
        const md = await compileToText(book, { 'note.md': '# Source\n\nsome prose' })
        expect(md).toContain('# My Book {.unnumbered .unlisted}')
    })

    it('outdents sections so the shallowest becomes H1 and source notes fit the TOC depth', async () => {
        const md = await compileToText(book, {
            'note.md': '# Dropped\n\n## Inside heading\n\nprose'
        })
        // Part I (orig H2) → H1, Chapter 1 (orig H3) → H2.
        expect(md).toMatch(/^# Part I$/m)
        expect(md).toMatch(/^## Chapter 1$/m)
        // The note's own H2 sits one level below its H2 chapter → H3, which the
        // auto TOC depth (deepest original level = 3) now reaches.
        expect(md).toMatch(/^### Inside heading$/m)
    })
    it('emits the part page break as Typst code, not text (issue #65)', async () => {
        const twoParts: ParsedBook = {
            ...book,
            overrides: { pageBreakPerChapter: true },
            sections: [...book.sections, section(2, 'Part II', { children: [section(3, 'C2')] })]
        }
        const md = await compileToText(twoParts, { 'note.md': 'prose' })
        expect(md).toContain('```{=typst}\n#pagebreak(to: "odd")\n```')
        expect(md).not.toMatch(/^pagebreak\(/m)
    })

    it('puts the Typst cover page on the book paper size (issue #65)', async () => {
        const tempDir = await makeTempDir()
        const cover = path.join(await makeTempDir(), 'cover.png')
        await fs.writeFile(cover, 'png', 'utf8')
        const compiler = new ManuscriptCompiler(appWith({}), DEFAULT_SETTINGS)
        const result = await compiler.compile(
            {
                ...book,
                overrides: { pageSize: 'A5' },
                metadata: { ...book.metadata, coverPath: cover }
            },
            tempDir
        )
        const header = await fs.readFile(result.coverHeaderTypstPath!, 'utf8')
        expect(header).toContain('#page(paper: "a5", margin: 0pt)[')
    })
})
