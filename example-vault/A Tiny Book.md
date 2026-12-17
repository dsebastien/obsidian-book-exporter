---
title: A Tiny Book
authors: [Jane Example]
language: en
publisher: Example Press
description: A three-chapter sample book that shows every part of a Book Exporter manifest.
rights: Public domain (CC0 1.0). Copy it, change it, ship it.
cover: '[[cover.png]]'
bibliography: '[[references.bib]]'
book_export:
    formats: [epub, pdf]
    pdf_engine: typst
    page_break_per_chapter: true
    page_size: a5
    margin: 2cm
    front_matter_sections: [Preface]
---

# A Tiny Book

This line sits above the first section, so the exporter ignores it. Use this space for notes to yourself.

## Preface

- [[Preface]]

## Why Write a Book in Notes

- [[Why Write a Book in Notes]]

## From Notes to a Manuscript

- [[From Notes to a Manuscript]]

## Shipping the Book

- [[Shipping the Book]]

## Acknowledgements

Thanks to everyone who keeps their notes in plain text. This section has no linked note: the paragraph is exported as it is.

## Bibliography

Pandoc puts the reference list of the cited works in the block below.

::: {#refs}
:::

## Title Options

This section is in the default "sections to skip" list, so it stays in the manifest and never reaches the book.

- The Small Book
- Notes to Book
