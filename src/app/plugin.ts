import { Notice, Platform, Plugin } from 'obsidian'
import { promises as fs } from 'node:fs'
import { produce, type Draft } from 'immer'
import {
    DEFAULT_SETTINGS,
    createDefaultSettings,
    type PluginSettings
} from './types/plugin-settings.intf'
import {
    detectHostPlatform,
    normalizePlatformPaths,
    resolvePlatformSettings,
    type HostPlatform
} from './domain/platform-paths'
import { BookExporterSettingTab } from './settings/settings-tab'
import { registerCommands } from './commands/commands'
import { log, setDebugLogging } from '../utils/log'
import { probeBinary, resolveEngineBinary, ENGINE_INSTALL_HINT } from '../utils/binary-probe'
import { buildSpawnEnv, type SpawnEnv } from '../utils/spawn-env'
import {
    buildMissingFontMessage,
    decideFontWarning,
    findMissingFonts,
    listTypstFonts
} from '../utils/typst-fonts'
import { PreviewTempDirs } from '../utils/temp-dirs'
import { registerWhatsNewView } from './whats-new'

export class BookExporterPlugin extends Plugin {
    override settings: PluginSettings = produce(createDefaultSettings(), () => {})

    /**
     * Temp dirs produced by the preview command, cleaned on unload and before
     * each new preview so they don't accumulate for the session (issue #6).
     */
    readonly previewTempDirs = new PreviewTempDirs((dir) =>
        fs.rm(dir, { recursive: true, force: true })
    )

    /** The system this device runs, or `null` when it is none of the three. */
    readonly hostPlatform: HostPlatform | null = detectHostPlatform(Platform)

    /**
     * The settings as this system sees them: each path setting takes this
     * system's own value when it is set, else the shared value. Read paths
     * through this, never through `settings` directly.
     */
    effectiveSettings(): PluginSettings {
        return resolvePlatformSettings(this.settings, this.hostPlatform)
    }

    override async onload(): Promise<void> {
        // Must run before anything can call saveData (fresh-install detection)
        registerWhatsNewView(this)
        log('Loading Book Exporter', 'debug')
        await this.loadSettings()
        this.addSettingTab(new BookExporterSettingTab(this.app, this))
        registerCommands(this)
        // Pre-flight binary check — surface missing dependencies early so
        // the user fixes them before hitting "Export" and getting a cryptic
        // pandoc / typst error. Fire-and-forget so plugin load is not
        // blocked by the spawn round-trip.
        void this.runPreflightCheck()
    }

    /**
     * Verifies that pandoc and the configured default PDF engine are reachable
     * on `$PATH` (or at the pinned path), so a missing dependency surfaces as a
     * clear Notice on load instead of a cryptic error mid-export. Every engine
     * is probed — typst, weasyprint, xelatex, tectonic — via `<bin> --version`,
     * using the same augmented `$PATH` the export will use. When the engine is
     * Typst, the configured fonts are checked too. Never throws — the
     * export commands still fail loudly if a binary disappears later.
     */
    private async runPreflightCheck(): Promise<void> {
        const settings = this.effectiveSettings()
        const env = buildSpawnEnv(settings.extraPath)
        const pandoc = await probeBinary(settings.pandocPath, { env })
        if (!pandoc.ok) {
            const where =
                settings.pandocPath === 'pandoc' ? 'on $PATH' : `at ${settings.pandocPath}`
            new Notice(
                `Book Exporter: pandoc not reachable ${where}. Set Settings → Book Exporter → Pandoc path. (${pandoc.error ?? 'not found'})`,
                10000
            )
            log(`Pandoc probe failed: ${pandoc.error ?? 'unknown'}`, 'warn')
        } else {
            log(`Pandoc OK: ${pandoc.versionLine ?? 'reachable'}`, 'debug')
        }

        const engine = settings.defaultPdfEngine
        const engineBin = resolveEngineBinary(engine, settings.pdfEnginePath)
        const probe = await probeBinary(engineBin, { env })
        if (!probe.ok) {
            const where = engineBin === engine ? 'on $PATH' : `at ${engineBin}`
            const hint = ENGINE_INSTALL_HINT[engine]
            new Notice(
                `Book Exporter: PDF engine "${engine}" not reachable ${where}. PDF export will fail until you ${hint ?? 'install it'}, set Settings → Book Exporter → PDF engine path, or pick a different engine. (${probe.error ?? 'not found'})`,
                10000
            )
            log(`PDF engine probe failed (${engine}): ${probe.error ?? 'unknown'}`, 'warn')
        } else {
            log(`PDF engine OK (${engine}): ${probe.versionLine ?? 'reachable'}`, 'debug')
            if (engine === 'typst') await this.checkTypstFonts(engineBin, env, settings)
        }
    }

    /**
     * Typst only warns on an unknown font and falls back, so a missing
     * PDF main/mono font would otherwise go unnoticed until the user looks at
     * the PDF (issue #34). One `typst fonts` spawn with a timeout; any failure
     * is logged and ignored: this check never blocks or breaks plugin load.
     */
    private async checkTypstFonts(
        typstBin: string,
        env: SpawnEnv,
        settings: PluginSettings
    ): Promise<void> {
        try {
            const available = await listTypstFonts(typstBin, env)
            if (available === null) {
                log('Typst font check skipped: `typst fonts` failed', 'debug')
                return
            }
            const missing = findMissingFonts(available, [
                { setting: 'PDF main font', family: settings.defaultMainFont },
                { setting: 'PDF mono font', family: settings.defaultMonoFont }
            ])
            const decision = decideFontWarning(
                missing.length > 0,
                `${settings.defaultMainFont}|${settings.defaultMonoFont}`,
                this.settings.fontWarningShownFor
            )
            if (missing.length > 0) {
                const message = buildMissingFontMessage(missing)
                log(message, 'warn')
                if (decision.showNotice) new Notice(`Book Exporter: ${message}`, 10000)
            }
            const shownFor = decision.shownFor
            if (this.settings.fontWarningShownFor !== shownFor) {
                await this.updateSettings((draft) => {
                    draft.fontWarningShownFor = shownFor
                })
            }
        } catch (err) {
            log('Typst font check failed', 'debug', err)
        }
    }

    override onunload(): void {
        log('Unloading Book Exporter', 'debug')
        // Remove any preview temp dirs left over this session. Fire-and-forget
        // — onunload is synchronous and best-effort cleanup must not block it.
        void this.previewTempDirs.cleanupAll()
    }

    async loadSettings(): Promise<void> {
        // loadData() resolves null when data.json is missing, but undefined
        // (or any JSON value) is possible too: anything that is not an object
        // means "nothing stored", never a crash on the first key lookup.
        const data: unknown = await this.loadData()
        const loaded =
            typeof data === 'object' && data !== null ? (data as Partial<PluginSettings>) : null
        this.settings = produce(createDefaultSettings(), (draft: Draft<PluginSettings>) => {
            if (loaded === null) return
            for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof PluginSettings)[]) {
                const value: unknown = loaded[key]
                if (value === undefined) continue
                // A hand-edited value of the wrong type (`null`, a number for
                // a path) would crash later on `.trim()`: keep the default.
                const fallback: unknown = DEFAULT_SETTINGS[key]
                if (typeof value !== typeof fallback) continue
                if (Array.isArray(value) !== Array.isArray(fallback)) continue
                if (value === null) continue
                ;(draft as Record<string, unknown>)[key] = value
            }
            // Nested: a partial or hand-edited object must not leave a system
            // or a field undefined.
            draft.platformPaths = normalizePlatformPaths(loaded.platformPaths)
        })
        setDebugLogging(this.settings.debug)
    }

    async saveSettings(): Promise<void> {
        await this.saveData(this.settings)
    }

    /**
     * Mutate settings via an Immer draft, persist, and return.
     *
     * Persist-then-commit on purpose: the in-memory swap happens only after
     * saveData() succeeds. The declarative settings tab rejects its
     * setControlValue promise when this throws, and the framework then rolls
     * the control back to getControlValue's answer — which must be the value
     * actually on disk, not an optimistic mutation that never landed.
     */
    /** Serializes settings writes; see updateSettings. */
    private settingsWriteChain: Promise<void> = Promise.resolve()

    updateSettings(mutator: (draft: Draft<PluginSettings>) => void): Promise<void> {
        // Serialized persist-then-commit: writes queue and each mutation
        // derives from the previous COMMITTED state — overlapping calls would
        // otherwise produce from the same base across the save await and
        // silently drop the earlier edit.
        const run = async (): Promise<void> => {
            const next = produce(this.settings, mutator)
            await this.saveData(next)
            this.settings = next
            setDebugLogging(this.settings.debug)
        }
        const p = this.settingsWriteChain.then(run, run)
        this.settingsWriteChain = p.catch(() => {})
        return p
    }
}
