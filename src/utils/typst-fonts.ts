import { runCapture } from './binary-probe'
import type { SpawnEnv } from './spawn-env'

/** A font family the user configured, with the name of the setting that holds it. */
export interface ConfiguredFont {
    /** Settings label, e.g. `PDF main font`. */
    setting: string
    family: string
}

/**
 * Parses the output of `typst fonts` (one family per line; with `--variants`
 * each family is followed by `- Style: …` lines) into the set of family names,
 * lowercased. Typst matches families case-insensitively, so the check does too.
 */
export function parseTypstFonts(stdout: string): Set<string> {
    const families = new Set<string>()
    for (const line of stdout.split(/\r?\n/)) {
        if (line.length === 0 || /^(\s|-\s)/.test(line)) continue
        const family = line.trim().toLowerCase()
        if (family.length > 0) families.add(family)
    }
    return families
}

/**
 * The configured fonts that `typst fonts` does not list. Empty families are
 * skipped (pandoc gets no `-V` for them). An empty `available` set means the
 * output could not be read: nothing is reported rather than every font.
 */
export function findMissingFonts(
    available: Set<string>,
    fonts: ConfiguredFont[]
): ConfiguredFont[] {
    if (available.size === 0) return []
    return fonts.filter((f) => {
        const family = f.family.trim().toLowerCase()
        return family.length > 0 && !available.has(family)
    })
}

/**
 * The load-time message for fonts Typst cannot find, without the plugin name:
 * `log` adds its own prefix, and the caller adds the name to the Notice.
 */
export function buildMissingFontMessage(missing: ConfiguredFont[]): string {
    const list = missing.map((f) => `"${f.family}" (${f.setting})`).join(', ')
    const settings = [...new Set(missing.map((f) => f.setting))].join(' / ')
    return `Typst cannot find ${list}. PDF exports will use a fallback font. Set Settings → Book Exporter → ${settings} to a font listed by \`typst fonts\`.`
}

/**
 * Runs `<typst> fonts` once and returns the family names it lists, lowercased.
 * `null` when the command fails or times out; callers then skip the check.
 */
export async function listTypstFonts(
    typstBin: string,
    env: SpawnEnv,
    timeoutMs = 5000
): Promise<Set<string> | null> {
    const result = await runCapture(typstBin, ['fonts'], { env, timeoutMs })
    if (!result.ok) return null
    return parseTypstFonts(result.stdout)
}

/**
 * Whether the load-time font check shows its Notice, and the font pair to
 * store as warned. A Notice at every start would nag users who never export a
 * PDF, so it shows once per `main|mono` pair. When nothing is missing the
 * stored pair is cleared, so a font that goes missing again warns again.
 */
export function decideFontWarning(
    hasMissing: boolean,
    pair: string,
    shownFor: string
): { showNotice: boolean; shownFor: string } {
    if (!hasMissing) return { showNotice: false, shownFor: '' }
    return { showNotice: shownFor !== pair, shownFor: pair }
}
