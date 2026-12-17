# Configuration

Reference of every plugin setting and per-book frontmatter override. See `documentation/plans/01-mvp.md` for descriptions; the `Settings` tab in Obsidian is the source of truth at runtime.

## Plugin settings

| Setting                      | Type    | Default                                                 | Notes                                                                                                                                                                                                                                                                         |
| ---------------------------- | ------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pandocPath`                 | string  | `pandoc`                                                | Required. Full path or PATH name.                                                                                                                                                                                                                                             |
| `pdfEnginePath`              | string  | (empty)                                                 | Optional full path to the PDF engine binary. Forwarded as `--pdf-engine=<path>`, bypassing PATH lookup. Used only when its basename matches `defaultPdfEngine`. Needed on macOS where Obsidian (Electron) starts with a stripped PATH that excludes Homebrew / MacTeX.        |
| `extraPath`                  | string  | (empty)                                                 | Optional directories prepended to `PATH` for spawned pandoc / probe processes. OS path separator (`:` on macOS/Linux, `;` on Windows). Lets pandoc resolve PDF engines without specifying full paths for each.                                                                |
| `defaultOutputDir`           | string  | (empty — required)                                      | Absolute filesystem path. `~` is expanded. Plugin refuses to export until set.                                                                                                                                                                                                |
| `typstTemplatePath`          | string  | (empty)                                                 | Optional absolute path (`~` expanded) to a pandoc Typst template (`.typ`). Forwarded as `--template=<path>` for typst PDF exports. Per-system value.                                                                                                                          |
| `latexTemplatePath`          | string  | (empty)                                                 | Same for xelatex / tectonic (`.tex`, `.latex`).                                                                                                                                                                                                                               |
| `htmlTemplatePath`           | string  | (empty)                                                 | Same for weasyprint (`.html`, `.htm`).                                                                                                                                                                                                                                        |
| `platformPaths`              | object  | all empty                                               | `{windows, linux, macos}`, each with `pandocPath`, `pdfEnginePath`, `extraPath`, `defaultOutputDir` and the three template paths. Non-empty value wins over the shared field on that system; empty = shared. Normalized on load (`normalizePlatformPaths`). Business rule 13. |
| `defaultPdfEngine`           | enum    | `typst`                                                 | `typst` (recommended) / `xelatex` / `tectonic` / `weasyprint`                                                                                                                                                                                                                 |
| `defaultLanguage`            | string  | `en`                                                    | BCP-47                                                                                                                                                                                                                                                                        |
| `defaultAuthors`             | list    | `[]`                                                    | Used when the manifest doesn't define `authors:`. Empty falls back to `Anonymous`.                                                                                                                                                                                            |
| `sectionsToSkip`             | list    | `[Related, References, Title Options, Target Audience]` | Heading names (case-insensitive). Applied to the manifest body before parsing AND to each linked note when inlining. Replaces — does not extend — when overridden per book.                                                                                                   |
| `includeTocByDefault`        | boolean | true                                                    |                                                                                                                                                                                                                                                                               |
| `tocDepthDefault`            | integer | 2                                                       |                                                                                                                                                                                                                                                                               |
| `pageBreakPerChapterDefault` | boolean | true                                                    | Inserts a page break before each top-level section (the lowest-numbered heading level used in the manifest).                                                                                                                                                                  |
| `defaultFormats`             | list    | `[epub, pdf]`                                           | Used by the "all formats" command.                                                                                                                                                                                                                                            |
| `keepTempFiles`              | boolean | false                                                   | Debug.                                                                                                                                                                                                                                                                        |
| `debug`                      | boolean | false                                                   | Verbose console logging.                                                                                                                                                                                                                                                      |

## Per-book frontmatter (`book_export`)

```yaml
book_export:
    output_dir: '~/Books/The Context Layer'
    pdf_engine: typst
    toc_depth: 2
    include_toc: true
    page_break_per_chapter: true
    formats: [epub, pdf]
    sections_to_skip: [Related, References, Notes]
    template: 'Templates/book.typ'
    pandoc_extra_args: ['--top-level-division=chapter']
```

All fields are optional. Anything missing falls back to the corresponding plugin setting.

## PDF templates (`resolvePdfTemplate`, `src/app/services/pdf-template.ts`)

Engine family: typst → Typst (`.typ`); xelatex/tectonic → LaTeX (`.tex`, `.latex`); weasyprint → HTML (`.html`, `.htm`). Family read from the file extension.

Precedence for a PDF export (EPUB never gets a template):

1. `--template` in `pandoc_extra_args` → plugin emits nothing, no checks.
2. `book_export.template` (resolved like `bibliography:` in the parser: vault-relative, wikilink, absolute; stored as `templateSource` + `templatePath`) when its family matches the engine and the file exists.
3. The global `<family>TemplatePath` (effective settings, `~` expanded, must be absolute) when its extension matches and the file exists.
4. Pandoc's default template.

A configured template that is skipped yields a validator warning and the next level applies. Runner and validator call the same function.

Interaction with injected blocks: the cover goes through `--include-in-header` (Typst/LaTeX) or `--include-before-body` (HTML), so a custom template must keep `$header-includes$` / `$include-before$`. Raw `{=typst}`/`{=latex}`/`{=html}` blocks (preamble, front-matter numbering, page breaks) and citeproc output live in `$body$`. The citation Lua filter edits the AST and metadata only. Page-setup variables (`papersize`, `margin`, `fontsize`, `mainfont`, `monofont`, LaTeX `geometry`/`linestretch`) work only if the template reads them; weasyprint's `--css` needs the `$for(css)$` link. Start from `pandoc -D typst` (or `-D latex`, `-D html`).
