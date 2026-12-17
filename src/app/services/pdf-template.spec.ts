import { describe, expect, it } from 'bun:test'
import * as os from 'node:os'
import * as path from 'node:path'
import type { BookExportOverrides, ParsedBook } from '../domain/book-manifest.intf'
import { createDefaultSettings, type PluginSettings } from '../types/plugin-settings.intf'
import { resolvePdfTemplate, templateFamilyForEngine, templateFamilyOfFile } from './pdf-template'

function makeBook(overrides: BookExportOverrides = {}): ParsedBook {
    return {
        bookNotePath: 'Book.md',
        metadata: { title: 'Book', authors: ['Ada'], language: 'en' },
        overrides,
        sections: [],
        maxHeadingLevel: 0
    }
}

function makeSettings(patch: Partial<PluginSettings> = {}): PluginSettings {
    return { ...createDefaultSettings(), ...patch }
}

const ABS = path.resolve('/templates')
const abs = (name: string): string => path.join(ABS, name)
const all = (): boolean => true
const none = (): boolean => false

describe('template families (issue #39)', () => {
    it('maps each engine to its template family', () => {
        expect(templateFamilyForEngine('typst')).toBe('typst')
        expect(templateFamilyForEngine('xelatex')).toBe('latex')
        expect(templateFamilyForEngine('tectonic')).toBe('latex')
        expect(templateFamilyForEngine('weasyprint')).toBe('html')
    })

    it('reads the family from the extension, case-insensitively', () => {
        expect(templateFamilyOfFile('/t/book.typ')).toBe('typst')
        expect(templateFamilyOfFile('/t/book.TEX')).toBe('latex')
        expect(templateFamilyOfFile('/t/book.latex')).toBe('latex')
        expect(templateFamilyOfFile('/t/book.htm')).toBe('html')
        expect(templateFamilyOfFile('/t/book.txt')).toBeNull()
        expect(templateFamilyOfFile('/t/book')).toBeNull()
    })
})

describe('resolvePdfTemplate precedence (issue #39)', () => {
    it('uses no template when nothing is configured', () => {
        const r = resolvePdfTemplate(makeBook(), makeSettings(), all)
        expect(r).toEqual({ path: null, source: 'none', issues: [] })
    })

    it('uses the per-book template when it matches the engine', () => {
        const book = makeBook({ templateSource: 'book.typ', templatePath: abs('book.typ') })
        const settings = makeSettings({ typstTemplatePath: abs('global.typ') })
        const r = resolvePdfTemplate(book, settings, all)
        expect(r.path).toBe(abs('book.typ'))
        expect(r.source).toBe('book')
        expect(r.issues).toEqual([])
    })

    it('falls back to the global template of the engine family', () => {
        const settings = makeSettings({
            typstTemplatePath: abs('global.typ'),
            latexTemplatePath: abs('global.latex')
        })
        expect(resolvePdfTemplate(makeBook(), settings, all).path).toBe(abs('global.typ'))
        const latexBook = makeBook({ pdfEngine: 'xelatex' })
        expect(resolvePdfTemplate(latexBook, settings, all).path).toBe(abs('global.latex'))
    })

    it('picks the HTML template for weasyprint', () => {
        const settings = makeSettings({
            defaultPdfEngine: 'weasyprint',
            htmlTemplatePath: abs('book.html')
        })
        expect(resolvePdfTemplate(makeBook(), settings, all).path).toBe(abs('book.html'))
    })

    it('ignores a per-book template of another family, with a warning, and uses the global one', () => {
        const book = makeBook({ templateSource: 'book.tex', templatePath: abs('book.tex') })
        const settings = makeSettings({ typstTemplatePath: abs('global.typ') })
        const r = resolvePdfTemplate(book, settings, all)
        expect(r.path).toBe(abs('global.typ'))
        expect(r.source).toBe('settings')
        expect(r.issues).toHaveLength(1)
        expect(r.issues[0]!.level).toBe('warning')
        expect(r.issues[0]!.message).toContain('ignored')
        expect(r.issues[0]!.message).toContain('typst')
    })

    it('warns when the per-book template does not resolve or does not exist', () => {
        const unresolved = resolvePdfTemplate(
            makeBook({ templateSource: 'gone.typ' }),
            makeSettings(),
            all
        )
        expect(unresolved.path).toBeNull()
        expect(unresolved.issues[0]!.message).toContain('not found')

        const missing = resolvePdfTemplate(
            makeBook({ templateSource: 'book.typ', templatePath: abs('book.typ') }),
            makeSettings(),
            none
        )
        expect(missing.path).toBeNull()
        expect(missing.issues[0]!.message).toContain('not found')
    })

    it('warns when the global template does not exist', () => {
        const r = resolvePdfTemplate(
            makeBook(),
            makeSettings({ typstTemplatePath: abs('global.typ') }),
            none
        )
        expect(r.path).toBeNull()
        expect(r.issues).toHaveLength(1)
        expect(r.issues[0]!.message).toContain('Typst template')
        expect(r.issues[0]!.message).toContain('not found')
    })

    it('ignores a global template with the wrong extension or a relative path', () => {
        const wrong = resolvePdfTemplate(
            makeBook(),
            makeSettings({ typstTemplatePath: abs('global.tex') }),
            all
        )
        expect(wrong.path).toBeNull()
        expect(wrong.issues[0]!.message).toContain('ignored')

        const relative = resolvePdfTemplate(
            makeBook(),
            makeSettings({ typstTemplatePath: 'templates/book.typ' }),
            all
        )
        expect(relative.path).toBeNull()
        expect(relative.issues[0]!.message).toContain('absolute')
    })

    it('expands ~ in the global template', () => {
        const r = resolvePdfTemplate(
            makeBook(),
            makeSettings({ typstTemplatePath: '~/Templates/book.typ' }),
            all
        )
        expect(r.path).toBe(path.join(os.homedir(), 'Templates/book.typ'))
    })

    it('does nothing when pandoc_extra_args already pins --template', () => {
        for (const extras of [['--template=/x/mine.typ'], ['--template', '/x/mine.typ']]) {
            const book = makeBook({
                pandocExtraArgs: extras,
                templateSource: 'missing.tex'
            })
            const r = resolvePdfTemplate(
                book,
                makeSettings({ typstTemplatePath: abs('global.typ') }),
                none
            )
            expect(r).toEqual({ path: null, source: 'extra-args', issues: [] })
        }
    })
})
