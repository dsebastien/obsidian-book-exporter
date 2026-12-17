import { describe, expect, it } from 'bun:test'
import {
    buildMissingFontMessage,
    findMissingFonts,
    parseTypstFonts,
    decideFontWarning
} from './typst-fonts'

describe('parseTypstFonts (issue #34)', () => {
    it('reads one family per line, lowercased', () => {
        const families = parseTypstFonts(
            'DejaVu Sans Mono\nLibertinus Serif\nNew Computer Modern\n'
        )
        expect([...families]).toEqual([
            'dejavu sans mono',
            'libertinus serif',
            'new computer modern'
        ])
    })

    it('skips the indented variants of `typst fonts --variants` and CRLF endings', () => {
        const families = parseTypstFonts(
            'Noto Serif\r\n- Style: Normal, Weight: 400, Stretch: 100%\r\n  - Style: Italic\r\nLiberation Mono\r\n'
        )
        expect(families.has('noto serif')).toBe(true)
        expect(families.has('liberation mono')).toBe(true)
        expect([...families].some((f) => f.includes('style'))).toBe(false)
    })

    it('returns an empty set for empty output', () => {
        expect(parseTypstFonts('').size).toBe(0)
    })
})

describe('findMissingFonts (issue #34)', () => {
    const available = parseTypstFonts('Liberation Serif\nDejaVu Sans Mono\n')

    it('matches families case-insensitively', () => {
        expect(
            findMissingFonts(available, [
                { setting: 'PDF main font', family: 'liberation SERIF' },
                { setting: 'PDF mono font', family: 'DejaVu Sans Mono' }
            ])
        ).toEqual([])
    })

    it('reports the configured families Typst does not list', () => {
        expect(
            findMissingFonts(available, [
                { setting: 'PDF main font', family: 'Liberation Serif' },
                { setting: 'PDF mono font', family: 'Liberation Mono' }
            ])
        ).toEqual([{ setting: 'PDF mono font', family: 'Liberation Mono' }])
    })

    it('skips empty families', () => {
        expect(findMissingFonts(available, [{ setting: 'PDF mono font', family: '  ' }])).toEqual(
            []
        )
    })

    it('reports nothing when the list could not be read', () => {
        expect(
            findMissingFonts(new Set(), [{ setting: 'PDF main font', family: 'Anything' }])
        ).toEqual([])
    })
})

describe('buildMissingFontMessage', () => {
    it('names each font and the setting to change', () => {
        const message = buildMissingFontMessage([
            { setting: 'PDF main font', family: 'Liberation Serif' },
            { setting: 'PDF mono font', family: 'Liberation Mono' }
        ])
        expect(message).toContain('"Liberation Serif" (PDF main font)')
        expect(message).toContain('"Liberation Mono" (PDF mono font)')
        expect(message).toContain('PDF main font / PDF mono font')
        expect(message).toContain('typst fonts')
        // `log` adds the plugin name; the message must not repeat it.
        expect(message.startsWith('Typst cannot find')).toBe(true)
    })
})

describe('decideFontWarning', () => {
    it('shows the Notice the first time a font pair is missing', () => {
        expect(decideFontWarning(true, 'A|B', '')).toEqual({ showNotice: true, shownFor: 'A|B' })
    })

    it('does not show it again at the next start for the same pair', () => {
        expect(decideFontWarning(true, 'A|B', 'A|B')).toEqual({
            showNotice: false,
            shownFor: 'A|B'
        })
    })

    it('shows it again when the font pair changes', () => {
        expect(decideFontWarning(true, 'A|C', 'A|B').showNotice).toBe(true)
    })

    it('clears the stored pair when no font is missing', () => {
        expect(decideFontWarning(false, 'A|B', 'A|B')).toEqual({ showNotice: false, shownFor: '' })
    })
})
