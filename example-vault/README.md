# Example vault: A Tiny Book

A small book you can export right away. It shows each part of a Book Exporter manifest, and it is the fixture of the end-to-end test, so it is known to export to EPUB and PDF.

## What is inside

| File                                               | Shows                                                                                                                       |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `A Tiny Book.md`                                   | The manifest: frontmatter (authors, `cover`, `bibliography`, a `book_export` block), `# H1` title, `##` sections with links |
| `Preface.md`                                       | A front matter section (`front_matter_sections`): roman page numbers in the PDF                                             |
| `Why Write a Book in Notes.md`                     | Citations (`[@knuth1984]`), a callout, a `%% comment %%`, a note with its own frontmatter and subheading                    |
| `From Notes to a Manuscript.md`                    | An embedded image (`![[diagram.png\|caption]]`) and a link that becomes plain text                                          |
| `Shipping the Book.md`                             | A `---` page break and a skipped `## Related` section                                                                       |
| `references.bib`                                   | The bibliography used by the citations                                                                                      |
| `attachments/cover.png`, `attachments/diagram.png` | The cover and the image                                                                                                     |

The manifest also has a prose-only section (`## Acknowledgements`), a `## Bibliography` section where the reference list goes (`::: {#refs}`), and a `## Title Options` section that the default "sections to skip" setting keeps out of the book.

## Export it

1. Install [Pandoc](https://pandoc.org/installing.html) and [Typst](https://github.com/typst/typst#installation). See [External tools](../README.md#external-tools).
2. Open this folder as a vault (Obsidian → **Open folder as vault**), or copy its files into your vault. Links resolve by note name, so any folder works.
3. Install and enable **Book Exporter** in that vault.
4. Settings → Book Exporter → **Default output folder**: set an absolute path, for example `~/Downloads`.
5. Open `A Tiny Book`, then run **Book Exporter: Export current book to all formats** from the command palette.

You get `a-tiny-book_<date>.epub` and `a-tiny-book_<date>.pdf` in the output folder. The PDF is A5: a full-page cover, a title page with the table of contents, the Preface with roman page numbers, then the chapters from page 1.

If Typst warns about an unknown font, set Settings → Book Exporter → **PDF main font** to `Libertinus Serif` and **PDF mono font** to `DejaVu Sans Mono`. Typst ships with both.

The cover and the diagram are generated shapes; the text is in the public domain. Reuse anything here as the start of your own book.
