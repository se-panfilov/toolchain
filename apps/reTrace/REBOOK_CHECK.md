# Compatibility check with reBook

This check shows that the fingerprint of a copy stays identifiable after a reBook build.
reTrace does not depend on reBook. The check uses both programs one after the other, as a user pipeline does.

## Procedure

1. Make a synthetic Russian manuscript with four control points, a notice marker, straight quotation marks, `-` dashes, and `...`.
2. Make a configuration with four variations for each control point, including the original text.
3. Make three copies with `tx-retrace generate`. One recipient text has `<`, `>`, and `@` characters.
4. Build each copy with `tx-rebook build --formats epub,docx,html,fb2,pdf`. reBook applies its Typograf rules before Pandoc. The rules file is the one of a real book project.
5. Extract plain text from each result:
   - EPUB, DOCX, HTML, FB2: `pandoc FILE -t plain`.
   - PDF: `pdftotext FILE` and `pdftotext -layout FILE`.
6. Run `tx-retrace identify` for each extracted text with the registry from step 3.

The same procedure was then done with the build script of a real book project. That project uses reBook and its own Typst layout. Three control points were added to a temporary copy of its manuscript. See the results below.

## Tools

| Tool      | Version             |
| --------- | ------------------- |
| Node.js   | 26.12.1             |
| Pandoc    | 3.8.3               |
| Typst     | 0.15.1              |
| pdftotext | Poppler 24.02.0     |
| reBook    | 2.5.0 (local build) |
| reTrace   | 0.1.0 (local build) |

The check ran on Linux. It did not run on macOS. EPUBCheck was not installed, so reBook skipped the EPUB check.

## Results

| Format | Synthetic manuscript, 3 copies | Book project, 1 copy              |
| ------ | ------------------------------ | --------------------------------- |
| EPUB   | 3 of 3 unique, correct copy    | unique, correct copy              |
| DOCX   | 3 of 3 unique, correct copy    | unique, correct copy              |
| HTML   | 3 of 3 unique, correct copy    | unique, correct copy              |
| FB2    | 3 of 3 unique, correct copy    | unique, correct copy (see note 1) |
| PDF    | 3 of 3 unique, correct copy    | unique, correct copy (see note 2) |

All selected variations were present in each format after Typograf processing.
The notice showed the recipient text without backslashes in each format.

Notes:

1. The Pandoc FB2 reader did not read all paragraphs of the book FB2 file and gave a warning for each one. Text that was extracted with an XML tag removal gave a unique match. Use a tool that reads all text of the FB2 file.
2. The first version of the context check required the context directly next to the variation. In the book PDF, a page number and a page break were between them, and the result was partial. The context check now compares the nearest context words in a small window. After this change, the result was unique. A unit test covers this condition.

## Limits of the check

- Only text extraction tools were used. Optical character recognition of printed or photographed pages was not tested.
- The check did not edit the copies after the build. The unit and E2E tests cover edited and damaged text.
