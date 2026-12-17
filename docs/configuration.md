---
title: Configuration
nav_order: 3
---

# Configuration

Two layers: **plugin settings** (apply to every book) and **per-book overrides** (defined in the manifest's frontmatter, override the matching plugin setting).

## Plugin settings

| Setting                    | Type       | Default                                               | Description                                                                                                                                                                                                                                                                                                                                           |
| -------------------------- | ---------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pandoc path                | string     | `pandoc`                                              | Required. Full path or PATH name.                                                                                                                                                                                                                                                                                                                     |
| PDF engine path            | string     | (empty)                                               | Optional full path to the PDF engine binary (`typst`, `xelatex`, `tectonic`, `weasyprint`). Forwarded as `--pdf-engine=<path>`, bypassing `$PATH`. Used only when its basename matches the selected **PDF engine** — so it works for whichever engine you pick, weasyprint included. Leave empty to rely on `$PATH`.                                  |
| Extra PATH directories     | string     | (empty)                                               | Optional directories prepended to `$PATH` for the spawned pandoc process (`:`-separated on macOS/Linux). Lets pandoc find the PDF engine and its helpers without pinning each path. Handy on macOS, where Obsidian starts with a stripped `$PATH`.                                                                                                    |
| Default output folder      | string     | (empty — required)                                    | **Absolute filesystem path** where exported books are written. `~` is expanded to your home directory. The plugin refuses to export until this is set. Examples: `~/Downloads`, `/home/me/Books`.                                                                                                                                                     |
| Default formats            | comma list | `epub,pdf`                                            | Used by **Export to all formats** when the manifest doesn't specify any.                                                                                                                                                                                                                                                                              |
| PDF engine                 | enum       | `typst`                                               | `typst` (recommended) / `xelatex` / `tectonic` / `weasyprint`.                                                                                                                                                                                                                                                                                        |
| Default language           | BCP-47     | `en`                                                  | Used when the manifest doesn't set `language`.                                                                                                                                                                                                                                                                                                        |
| Default author(s)          | comma list | (empty)                                               | Used when the manifest doesn't define `authors:` in its frontmatter. Empty falls back to `Anonymous` (with a warning).                                                                                                                                                                                                                                |
| Cover frontmatter property | string     | `cover`                                               | Frontmatter key read for the book cover image. Set this to `cover_image`, `cover_url`, or whatever name fits your frontmatter conventions. The value can be a vault-relative path, an absolute path, an `[[wikilink]]`, or an `http(s)` URL (downloaded to the temp folder before pandoc runs).                                                       |
| Sections to skip           | comma list | `Related, References, Title Options, Target Audience` | Heading names (case-insensitive). Applied to the manifest body before parsing (drops authoring scaffolding) AND to each linked note when inlining (drops housekeeping sections).                                                                                                                                                                      |
| Inlined-note separator     | enum       | `none`                                                | Visual cue between successive notes inside the same section. `none` keeps the legacy run-on layout; `rule` emits a centred `* * *` glyph rule; `blank` adds extra spacing; `subheading` renders each note's display title as a heading one level below the section heading. Per-book override: `book_export.inlined_note_separator`.                  |
| Inline note embeds         | boolean    | false                                                 | When on, `![[Note]]` embeds inside inlined notes are recursively expanded with the embedded note's body. Default off — embeds are dropped (only image embeds are kept).                                                                                                                                                                               |
| Note embed max depth       | integer    | 3                                                     | Maximum recursion depth for note-embed expansion. 1 = direct embeds only; 2 = embeds of embeds; etc. Embeds at the depth limit are replaced with their display title.                                                                                                                                                                                 |
| PDF main font              | string     | `Liberation Serif`                                    | Forwarded as `-V mainfont=…` for PDF. **Required by Typst** (Pandoc 3.6+ fails with "font fallback list must not be empty" if empty). Use a font reported by `typst fonts` (e.g. `New Computer Modern`, `Noto Serif`). Override per book via `pandoc_extra_args`. With Typst, the plugin checks this font on load and warns when Typst can't find it. |
| PDF mono font              | string     | `Liberation Mono`                                     | Forwarded as `-V monofont=…` for code blocks (e.g. `DejaVu Sans Mono`, `JetBrainsMono NF`).                                                                                                                                                                                                                                                           |
| Typst image width          | string     | `100%`                                                | Forwarded as `#set image(width: <value>)` in the Typst preamble. Caps every image when the PDF engine is Typst. Accepts any Typst length (`100%`, `80%`, `15cm`). Leave empty to disable.                                                                                                                                                             |
| Page size                  | string     | (empty)                                               | PDF paper size — `a4`, `us-letter`, `a5`, `legal`, … Translated per engine (Typst/LaTeX `papersize`, weasyprint CSS `@page size`). Empty = engine default. Per-book override: `book_export.page_size`.                                                                                                                                                |
| Page margin                | string     | (empty)                                               | Uniform page margin with a unit (`2cm`, `1in`). Typst/LaTeX `geometry`, weasyprint CSS `@page margin`. Empty = engine default. Per-book override: `book_export.margin`.                                                                                                                                                                               |
| Line spacing               | string     | (empty)                                               | Unitless multiple (`1.5`). LaTeX `setspace`, Typst `par(leading)`, weasyprint `line-height`. Empty = single. Per-book override: `book_export.line_spacing`.                                                                                                                                                                                           |
| Base font size             | string     | (empty)                                               | Body font size (`11pt`; a bare number gets `pt` appended). Forwarded as `-V fontsize=…` (Typst/LaTeX) or CSS `font-size` (weasyprint). Note: standard LaTeX classes only honour 10/11/12pt. Per-book override: `book_export.base_font_size`.                                                                                                          |
| Number sections            | boolean    | false                                                 | Forwards `--number-sections` — headings get hierarchical numbers (`1`, `1.1`, `1.1.1`, …). Per-book override: `book_export.number_sections`.                                                                                                                                                                                                          |
| Typst template             | string     | (empty)                                               | Optional absolute path (`~` expanded) to a pandoc Typst template (`.typ`). Forwarded as `--template=<path>` for PDF exports when the engine is `typst`. See [Custom PDF templates](#custom-pdf-templates).                                                                                                                                            |
| LaTeX template             | string     | (empty)                                               | Same, for `xelatex` / `tectonic` (`.tex` or `.latex`).                                                                                                                                                                                                                                                                                                |
| HTML template              | string     | (empty)                                               | Same, for `weasyprint` (`.html` or `.htm`).                                                                                                                                                                                                                                                                                                           |
| Include TOC by default     | boolean    | true                                                  | Adds `--toc` to Pandoc.                                                                                                                                                                                                                                                                                                                               |
| Auto TOC depth             | boolean    | true                                                  | When on, the TOC depth is derived from the deepest heading level actually present in the manifest (parts + chapters → 3, flat chapters → 2). Disable to use the static fallback. Per-book `book_export.toc_depth` always wins.                                                                                                                        |
| TOC depth (fallback)       | integer    | 2                                                     | `--toc-depth=N`. Used only when **Auto TOC depth** is off, or when the manifest has no parseable heading.                                                                                                                                                                                                                                             |
| Page break per chapter     | boolean    | true                                                  | Inserts a page break before each top-level section (the lowest-numbered heading level used in the manifest).                                                                                                                                                                                                                                          |
| Keep temporary files       | boolean    | false                                                 | Debug — keeps the compiled manuscript and resources after export.                                                                                                                                                                                                                                                                                     |
| Verbose console logging    | boolean    | false                                                 | Debug.                                                                                                                                                                                                                                                                                                                                                |

### Paths on Windows, Linux and macOS

Obsidian syncs plugin settings between your devices. That's a problem for paths: `C:\Program Files\Pandoc\pandoc.exe` works on Windows and fails on Linux (and the other way around). So each path setting has one value per system (Windows, Linux, macOS): **Pandoc path**, **PDF engine path**, **Extra PATH directories**, **Default output folder** and the three **PDF templates**.

- In **External tools** and **Output**, the rows for the system of this device come first, e.g. **Pandoc path on Windows (this device)**.
- **Paths on other systems** opens a page with the rows of your other systems. You can fill them in from any device.
- Settings marked **(shared)** apply on every system that has no value of its own.

Leave a value empty to use the shared one. Settings from earlier versions keep working: they become the shared values.

## Per-book overrides (`book_export`)

Add a `book_export:` block to the manifest's frontmatter. All keys are optional; missing keys fall back to the plugin setting.

```yaml
book_export:
    output_dir: '~/Books/The Context Layer'
    pdf_engine: typst
    toc_depth: 3
    include_toc: true
    page_break_per_chapter: true
    formats: [epub, pdf]
    sections_to_skip: [Related, References, Notes]
    inlined_note_separator: rule
    front_matter_sections: [Foreword, Preface]
    page_size: a4
    margin: 2cm
    line_spacing: 1.5
    base_font_size: 11pt
    template: 'Templates/book.typ'
    pandoc_extra_args:
        - --top-level-division=chapter
        - --resource-path=.
```

| Key                      | Type            | Description                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------ | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `output_dir`             | string          | Absolute filesystem path for this book's exports. Supports `~`. Overrides the global setting.                                                                                                                                                                                                                                                                                                               |
| `pdf_engine`             | enum            | Overrides the global PDF engine.                                                                                                                                                                                                                                                                                                                                                                            |
| `toc_depth`              | integer         | Overrides the global TOC depth.                                                                                                                                                                                                                                                                                                                                                                             |
| `include_toc`            | boolean         | Whether to include a TOC for this book.                                                                                                                                                                                                                                                                                                                                                                     |
| `page_break_per_chapter` | boolean         | Page-break behaviour for this book.                                                                                                                                                                                                                                                                                                                                                                         |
| `number_sections`        | boolean         | Forwards `--number-sections` to pandoc for this book.                                                                                                                                                                                                                                                                                                                                                       |
| `formats`                | list            | Formats produced by **Export to all formats**. Subset of `[epub, pdf]`.                                                                                                                                                                                                                                                                                                                                     |
| `sections_to_skip`       | list            | Heading names (case-insensitive). Applied to both the manifest body and linked notes. Replaces — does not extend — the global setting.                                                                                                                                                                                                                                                                      |
| `inlined_note_separator` | enum            | `none` / `rule` / `blank` / `subheading`. Overrides the plugin setting for this book.                                                                                                                                                                                                                                                                                                                       |
| `front_matter_sections`  | list            | Top-level section titles (case-insensitive) treated as **front matter** — pages numbered with lowercase roman numerals (`i`, `ii`, ...). The first non-matching top-level section starts body matter and resets numbering to arabic (`1`, `2`, ...). Applies to the PDF targets (Typst, LaTeX, and weasyprint); EPUB readers ignore print page numbering. Example: `[Foreword, Preface, Acknowledgements]`. |
| `page_size`              | string          | PDF paper size for this book (`a4`, `us-letter`, `a5`, …). Overrides the **Page size** setting.                                                                                                                                                                                                                                                                                                             |
| `margin`                 | string          | Uniform page margin with a unit (`2cm`, `1in`). Overrides the **Page margin** setting.                                                                                                                                                                                                                                                                                                                      |
| `line_spacing`           | string          | Unitless line-spacing multiple (`1.5`). Overrides the **Line spacing** setting.                                                                                                                                                                                                                                                                                                                             |
| `base_font_size`         | string          | Body font size (`11pt`; bare numbers get `pt`). Overrides the **Base font size** setting.                                                                                                                                                                                                                                                                                                                   |
| `template`               | string          | Pandoc template for this book's PDF: vault-relative path, `[[wikilink]]`, or absolute path (like `bibliography:`). Used only when its extension matches the PDF engine (`.typ` for typst, `.tex`/`.latex` for xelatex/tectonic, `.html`/`.htm` for weasyprint); otherwise it is ignored with a warning. Wins over the global template setting.                                                              |
| `pandoc_extra_args`      | list of strings | Extra arguments forwarded to Pandoc verbatim. **Always win** over the plugin's own page-setup / font args.                                                                                                                                                                                                                                                                                                  |

## Custom PDF templates

Pandoc renders a PDF through a template: one for Typst, one for LaTeX (xelatex, tectonic), one for HTML (weasyprint). By default the plugin uses pandoc's own. To take full control of the title page, headers, footers and page geometry, give it your own:

- **Per book:** `book_export.template` (see above).
- **For every book:** **Settings → Book Exporter → PDF templates**, one per engine family. Like the other paths, each has one value per system.

Which template is used for a PDF export:

1. If `pandoc_extra_args` has `--template`, that one. The plugin adds nothing.
2. Else the book's `template`, when its extension matches the engine and the file exists.
3. Else the template setting for the engine's family, when the file exists.
4. Else pandoc's default.

A template that is set but can't be used (file not found, wrong extension) shows a warning when you export or validate, and the next step in the list applies. EPUB exports never use these templates.

Start from pandoc's default template and change it: `pandoc -D typst > book.typ` (or `-D latex`, `-D html`). Keep these parts, or the plugin's features stop working:

- **Cover:** the plugin passes the cover with `--include-in-header` (Typst, LaTeX) or `--include-before-body` (HTML). Your template must keep `$header-includes$` (Typst, LaTeX) or `$include-before$` (HTML).
- **Body:** `$body$` carries the chapters, the citations rendered by citeproc, and the plugin's raw `{=typst}` / `{=latex}` / `{=html}` blocks (front-matter numbering, page breaks, image width, line spacing in Typst).
- **Page setup and fonts:** `papersize`, `margin`, `fontsize`, `mainfont`, `monofont` (and `geometry`, `linestretch` for LaTeX) only apply if your template reads them.
- **weasyprint:** page setup, numbering and the cover style come from the stylesheet passed with `--css`, so keep the `$for(css)$` link in the HTML template.

## Where files go

- **Exports** — written to the configured **Default output folder** (or per-book `book_export.output_dir`). Absolute filesystem paths only; `~` is expanded. The plugin refuses to export when the folder is not configured.
- **Temp files** — created inside the OS temp directory (`os.tmpdir()`, e.g. `/tmp/book-exporter-<book>-<random>/` on Linux). Never inside your vault. Cleaned up automatically after each export unless **Keep temporary files** is on.

## External tools

| Tool               | Required for       | Install                                                           |
| ------------------ | ------------------ | ----------------------------------------------------------------- |
| Pandoc ≥ 3.x       | EPUB, PDF          | <https://pandoc.org/installing.html>                              |
| Typst              | PDF (recommended)  | <https://typst.app> — single small binary, beautiful output, fast |
| xelatex / tectonic | PDF (alternatives) | only if you already have a TeX setup                              |
| weasyprint         | PDF (alternative)  | HTML/CSS engine — `pip install weasyprint`                        |

If a binary is not on `$PATH`, set its full path in **Settings → Book Exporter**.

## PDF quality notes

The default engine is **Typst** for one reason: it gives professional book typography (proper page breaks, no split images, hyphenation, widow/orphan control) without the install pain of LaTeX. xelatex / tectonic produce comparable output if you already have them. **weasyprint** is supported too (HTML/CSS rendering) — the plugin generates a stylesheet so front-matter roman numbering, the main-matter reset to page 1, the full-bleed cover, and page setup all work. (wkhtmltopdf is **not** supported: its WebKit engine can't restart page numbering, so it produced silently wrong output.)
