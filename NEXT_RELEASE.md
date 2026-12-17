### New

- **Your own PDF templates.** Give pandoc your own Typst, LaTeX or HTML template. Set one per book with `template:` in the `book_export` block, or one for each engine family in **Settings → PDF templates**. The guide explains what a template must keep so the cover, citations and page setup still work. ([#39](https://github.com/dsebastien/obsidian-book-exporter/issues/39))
- **Clear messages about missing fonts.** When a PDF font is not installed, Typst uses another font and says nothing visible. The plugin now tells you which font is missing and which setting to change: when Obsidian starts, after an export, and in the error hint when an export fails. ([#34](https://github.com/dsebastien/obsidian-book-exporter/issues/34))
- **An example vault.** The `example-vault` folder holds a small book (manifest, chapters, an image, a cover and a bibliography) that exports to EPUB and PDF. Open it to see a working setup. ([#48](https://github.com/dsebastien/obsidian-book-exporter/issues/48))

### Fixed

- The PDF cover is no longer cut off. The cover page now has the same page size as the rest of the book, and the whole image shows. If the image does not have the shape of the page, it is centred with blank bands. ([#65](https://github.com/dsebastien/obsidian-book-exporter/issues/65))
- `pagebreak(to: «odd»)` no longer appears as text in Typst PDFs that have parts. ([#65](https://github.com/dsebastien/obsidian-book-exporter/issues/65))
- A failed export no longer leaves temporary files behind. ([#41](https://github.com/dsebastien/obsidian-book-exporter/issues/41))
