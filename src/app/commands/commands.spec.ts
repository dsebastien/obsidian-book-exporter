import { describe, expect, it } from 'bun:test'
import { buildUnknownFontNotice, resolveOpenTarget, summarizeOutcomes } from './commands'
import type { ExportOutcome } from '../domain/export-options.intf'

const ok = (format: 'epub' | 'pdf', durationMs: number): ExportOutcome => ({
    format,
    ok: true,
    outputPath: `/out/book.${format}`,
    durationMs
})
const fail = (format: 'epub' | 'pdf', error: string): ExportOutcome => ({
    format,
    ok: false,
    error
})

describe('summarizeOutcomes', () => {
    it('reports all successes with durations', () => {
        const { message, hadFailure } = summarizeOutcomes([ok('epub', 1200), ok('pdf', 3400)])
        expect(hadFailure).toBe(false)
        expect(message).toBe('Book exported: EPUB (1.2s), PDF (3.4s)')
    })

    it('surfaces a partial success — the succeeded format is not hidden by the failure', () => {
        const { message, hadFailure } = summarizeOutcomes([
            ok('epub', 1200),
            fail('pdf', 'pandoc exited with code 43')
        ])
        expect(hadFailure).toBe(true)
        expect(message).toContain('Exported: EPUB (1.2s).')
        expect(message).toContain('Failed: PDF — pandoc exited with code 43')
    })

    it('reports a sole failure clearly', () => {
        const { message, hadFailure } = summarizeOutcomes([fail('pdf', 'typst not found')])
        expect(hadFailure).toBe(true)
        expect(message).not.toContain('Exported:')
        expect(message).toBe('Failed: PDF — typst not found')
    })

    it('truncates very long error messages', () => {
        const long = 'x'.repeat(500)
        const { message } = summarizeOutcomes([fail('pdf', long)])
        expect(message.length).toBeLessThan(220)
        expect(message).toContain('…')
    })
})

describe('resolveOpenTarget', () => {
    it('returns the file itself when a single format succeeds', () => {
        expect(resolveOpenTarget([ok('epub', 1200)])).toBe('/out/book.epub')
    })

    it('returns the shared output folder when several formats succeed', () => {
        expect(resolveOpenTarget([ok('epub', 1200), ok('pdf', 3400)])).toBe('/out')
    })

    it('returns null when nothing succeeded — failed formats are never opened', () => {
        expect(resolveOpenTarget([fail('pdf', 'typst not found')])).toBeNull()
    })

    it('ignores failed formats and opens the sole successful file', () => {
        expect(resolveOpenTarget([ok('epub', 1200), fail('pdf', 'boom')])).toBe('/out/book.epub')
    })
})

describe('buildUnknownFontNotice (issue #34)', () => {
    const fonts = { defaultMainFont: 'Liberation Serif', defaultMonoFont: 'Liberation Mono' }
    const okWith = (stderr: string): ExportOutcome => ({
        format: 'pdf',
        ok: true,
        outputPath: '/out/book.pdf',
        durationMs: 1000,
        stderr
    })

    it('returns null when no successful export warned about a font', () => {
        expect(buildUnknownFontNotice([ok('pdf', 1000)], fonts)).toBeNull()
        expect(buildUnknownFontNotice([okWith('warning: other')], fonts)).toBeNull()
    })

    it('ignores failed exports (their error already carries the hint)', () => {
        expect(
            buildUnknownFontNotice(
                [fail('pdf', 'warning: unknown font family: liberation serif')],
                fonts
            )
        ).toBeNull()
    })

    it('names the font and the main-font setting, case-insensitively', () => {
        const message = buildUnknownFontNotice(
            [okWith('warning: unknown font family: liberation serif')],
            fonts
        )
        expect(message).toContain('"liberation serif"')
        expect(message).toContain('PDF main font')
        expect(message).toContain('typst fonts')
    })

    it('points to the mono-font setting for the mono font', () => {
        const message = buildUnknownFontNotice(
            [okWith('warning: unknown font family: liberation mono')],
            fonts
        )
        expect(message).toContain('PDF mono font')
    })

    it('points to pandoc_extra_args for a font that is not in the settings', () => {
        const message = buildUnknownFontNotice(
            [okWith('warning: unknown font family: fancy font')],
            fonts
        )
        expect(message).toContain('pandoc_extra_args')
    })
})
