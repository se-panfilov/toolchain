// Built-in PDF styles of tx-rebook. Pandoc adds this file before the document body.
// The Lua filter calls these functions from the Typst markup of the book.

// Block layout: paragraphs without a first-line indent and with a gap between them.
// The gap follows the line spacing that the Pandoc template sets from linestretch.
#let rebook-body(body) = context {
  set par(first-line-indent: 0pt, spacing: par.leading + 0.35em)
  body
}

// A flashback block (::: {.story}): a line on the left and an indent.
#let rebook-story(body) = context {
  block(
    width: 100%,
    breakable: true,
    stroke: (left: 0.12em + black),
    inset: (left: 1em),
    above: 1.2em,
    below: 1.2em,
  )[
    #set par(first-line-indent: 0pt, spacing: par.leading + 0.4em)
    #body
  ]
}

// Titles with the story-title, interlude-title, and book-page-title classes: centered, semibold.
#let rebook-title(body, level: 1, interlude: false) = context {
  let (size, above, below) = if level == 1 {
    (if interlude { 2.2 } else { 1.8 }, 2.4em, 1.2em)
  } else if level == 2 {
    (1.45, 2em, 1em)
  } else {
    (1.2, 1.8em, 0.9em)
  }
  let fontsize = text.size * size
  show heading: it => {
    let number = if it.numbering != none { counter(heading).display(it.numbering) + h(0.3em) }
    block(width: 100%, above: above, below: below, sticky: true, align(center, text(size: fontsize, weight: "semibold", number + it.body)))
  }
  body
}

// A separate book page (::: {.book-page}): centered text without a first-line indent.
#let rebook-book-page(body) = context {
  set align(center)
  set par(first-line-indent: 0pt, spacing: par.leading + 0.4em)
  body
}
