local function has_class(el, class_name)
  if not el or not el.attr or not el.attr.classes then
    return false
  end

  for _, cls in ipairs(el.attr.classes) do
    if cls == class_name then
      return true
    end
  end
  return false
end

local function has_any_class(el, class_names)
  for _, class_name in ipairs(class_names) do
    if has_class(el, class_name) then
      return true
    end
  end
  return false
end

local function paragraph_text(block)
  if not block then
    return ""
  end
  return pandoc.utils.stringify(block):gsub("%s+", " "):gsub("^%s+", ""):gsub("%s+$", "")
end

local function is_scene_break_marker(block)
  if not block then
    return false
  end
  -- FB2 shows a horizontal rule as an empty line, so a rule becomes a visible scene break there.
  if block.t == "HorizontalRule" and FORMAT:match("fb2") then
    return true
  end
  if block.t ~= "Para" and block.t ~= "Plain" then
    return false
  end
  local compact = pandoc.utils.stringify(block):gsub("%s+", "")
  return compact == "***"
end

local function is_header_level_one(block)
  return block and block.t == "Header" and block.level == 1
end

local function is_story_title_header(block)
  return is_header_level_one(block) and has_class(block, "story-title")
end

local function is_interlude_title_header(block)
  return is_header_level_one(block) and has_class(block, "interlude-title")
end

local function is_semantic_title_header(block)
  return is_header_level_one(block)
    and has_any_class(block, { "story-title", "interlude-title" })
end

local function is_book_page_div(block)
  return block and block.t == "Div" and has_class(block, "book-page")
end

local function is_docx_page_break_block(block)
  if not block or block.t ~= "RawBlock" then
    return false
  end
  if block.format ~= "openxml" then
    return false
  end
  if not block.text then
    return false
  end
  return block.text:find('w:type="page"', 1, true) ~= nil
    or block.text:find("<w:pageBreakBefore", 1, true) ~= nil
end

local function make_docx_page_break_block()
  return pandoc.RawBlock(
    "openxml",
    '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'
  )
end

local function typst(text)
  return pandoc.RawBlock("typst", text)
end

local function is_styled_title(block)
  return block and block.t == "Header"
    and has_any_class(block, { "story-title", "interlude-title", "book-page-title" })
end

-- PDF: a title with a semantic class goes into rebook-title from pdf.typ, which centers it.
local function insert_typst_title(out, header)
  table.insert(out, typst(("#rebook-title(level: %d, interlude: %s)["):format(
    header.level, tostring(has_class(header, "interlude-title")))))
  table.insert(out, header)
  table.insert(out, typst("]"))
end

-- A flashback block (::: {.story}). A quote inside it is only markup for EPUB and HTML, so DOCX
-- and PDF get its paragraphs without the quote.
local function style_story_div(div)
  local content = {}
  for _, block in ipairs(div.content) do
    if block.t == "BlockQuote" then
      for _, child in ipairs(block.content) do
        table.insert(content, child)
      end
    else
      table.insert(content, block)
    end
  end
  if #content == 0 then
    return nil
  end

  if FORMAT:match("typst") then
    local out = { typst("#rebook-story[") }
    for _, block in ipairs(content) do
      table.insert(out, block)
    end
    table.insert(out, typst("]"))
    return out
  end

  local out = {}
  for index, block in ipairs(content) do
    if block.t == "Para" or block.t == "Plain" then
      local style = "Flashback Middle"
      if #content == 1 then
        style = "Flashback Single"
      elseif index == 1 then
        style = "Flashback First"
      elseif index == #content then
        style = "Flashback Last"
      end
      table.insert(out, pandoc.Div({ pandoc.Para(block.content) }, pandoc.Attr("", {}, { ["custom-style"] = style })))
    else
      table.insert(out, block)
    end
  end
  return out
end

local function make_scene_break()
  local content = {
    pandoc.Str("*"),
    pandoc.Space(),
    pandoc.Str("*"),
    pandoc.Space(),
    pandoc.Str("*"),
  }

  local div_attr = pandoc.Attr("", { "scene-break" })
  if FORMAT:match("docx") then
    div_attr.attributes["custom-style"] = "Scene Break"
  end

  return pandoc.Div({ pandoc.Para(content) }, div_attr)
end

local function make_first_paragraph(block)
  if not block or (block.t ~= "Para" and block.t ~= "Plain") then
    return block
  end

  local inlines = block.c
  local para = pandoc.Para(inlines, pandoc.Attr("", { "first-after-scene-break", "first-after-title" }))
  if FORMAT:match("docx") then
    return pandoc.Div(
      { para },
      pandoc.Attr("", { "first-after-scene-break" }, { ["custom-style"] = "First Paragraph" })
    )
  end

  return para
end

local function style_book_page_div(div)
  local styled_blocks = {}

  for _, block in ipairs(div.content) do
    if block.t == "Header" then
      local classes = {}
      for _, cls in ipairs(block.attr.classes) do
        table.insert(classes, cls)
      end
      table.insert(classes, "book-page-title")
      local attrs = {}
      for k, v in pairs(block.attr.attributes) do
        attrs[k] = v
      end

      if FORMAT:match("docx") then
        local style_name = block.level == 1 and "Book Page Title" or "Book Page Subheading"
        table.insert(
          styled_blocks,
          pandoc.Div(
            { pandoc.Para(block.content) },
            pandoc.Attr(block.attr.identifier, classes, { ["custom-style"] = style_name })
          )
        )
      else
        table.insert(styled_blocks, pandoc.Header(block.level, block.content, pandoc.Attr(block.attr.identifier, classes, attrs)))
      end
    elseif block.t == "Para" or block.t == "Plain" then
      local para = pandoc.Para(block.c, pandoc.Attr("", { "book-page-text" }))
      if FORMAT:match("docx") then
        -- A paragraph that opens the page gets the style of the page, a later paragraph gets Book Page Text.
        local style_name = #styled_blocks == 0 and "Book Page" or "Book Page Text"
        para = pandoc.Div({ para }, pandoc.Attr("", {}, { ["custom-style"] = style_name }))
      end
      table.insert(styled_blocks, para)
    else
      table.insert(styled_blocks, block)
    end
  end

  local classes = {}
  for _, cls in ipairs(div.attr.classes) do
    table.insert(classes, cls)
  end
  local attrs = {}
  for k, v in pairs(div.attr.attributes) do
    attrs[k] = v
  end

  if FORMAT:match("docx") then
    attrs["custom-style"] = "Book Page"
  end

  if FORMAT:match("typst") then
    local titled = {}
    for _, block in ipairs(styled_blocks) do
      if is_styled_title(block) then
        insert_typst_title(titled, block)
      else
        table.insert(titled, block)
      end
    end
    styled_blocks = titled
  end

  return pandoc.Div(styled_blocks, pandoc.Attr(div.attr.identifier, classes, attrs))
end

-- The hidden navigation label follows the book language. Russian books get a Russian label.
local function interlude_label(meta)
  local lang = ""
  if meta and meta.lang then
    lang = pandoc.utils.stringify(meta.lang):lower()
  end
  if lang:match("^ru") then
    return "Интерлюдия"
  end
  return "Interlude"
end

local function style_semantic_title_header(header, interlude_counter, label)
  if FORMAT:match("docx") then
    local style_name = "Story Title"
    if is_story_title_header(header) then
      style_name = "Story Title"
    elseif is_interlude_title_header(header) then
      style_name = "Interlude Title"
    end
    return pandoc.Div(
      { pandoc.Para(header.content) },
      pandoc.Attr(header.attr.identifier, header.attr.classes, { ["custom-style"] = style_name })
    )
  end

  if FORMAT:match("epub") and is_interlude_title_header(header) then
    local nav_hint = pandoc.Span(
      { pandoc.Space(), pandoc.Str(label), pandoc.Space(), pandoc.Str(tostring(interlude_counter)) },
      pandoc.Attr("", { "interlude-nav-label" })
    )
    table.insert(header.content, nav_hint)
  end

  return header
end

-- EPUB reads authors from creator entries. The FB2 and Typst writers read only author, so
-- creator entries with the author role (or no role) become author when author is not set.
local function authors_from_creators(meta)
  if meta.author ~= nil or meta.creator == nil then
    return meta
  end
  if not (FORMAT:match("fb2") or FORMAT:match("typst")) then
    return meta
  end
  local creators = meta.creator
  if pandoc.utils.type(creators) ~= "List" then
    creators = { creators }
  end
  local authors = {}
  for _, creator in ipairs(creators) do
    local is_entry = pandoc.utils.type(creator) == "table"
    local role = is_entry and creator.role and pandoc.utils.stringify(creator.role) or "author"
    local name = is_entry and creator.text or (not is_entry and creator or nil)
    if name ~= nil and (role == "author" or role == "aut") then
      table.insert(authors, name)
    end
  end
  if #authors > 0 then
    meta.author = authors
  end
  return meta
end

-- Raw Typst code from the manuscript or the metadata never reaches typst. Such code could import
-- typst packages, which typst downloads from the network and reads outside the PDF directory.
local function drop_raw_typst(el)
  if el.format:lower() == "typst" then
    return {}
  end
  return nil
end

-- PDF page layout. The functions come from pdf.typ. A page break goes before the text after the title
-- page, before a story or interlude title of level 1, and around a book page. A weak break never adds
-- an empty page. The beta notice stays on the title page.
local function typst_layout(blocks)
  local out = { typst("#show: rebook-body") }
  local first = true
  for _, block in ipairs(blocks) do
    local beta_notice = block.t == "Div" and has_class(block, "beta-notice")
    local book_page = is_book_page_div(block) and #block.content > 0
    if not beta_notice and (first or book_page or is_semantic_title_header(block)) then
      table.insert(out, typst("#pagebreak(weak: true)"))
      first = false
    end
    if book_page then
      table.insert(out, typst("#rebook-book-page["))
      table.insert(out, block)
      table.insert(out, typst("]"))
      table.insert(out, typst("#pagebreak(weak: true)"))
    elseif is_styled_title(block) then
      insert_typst_title(out, block)
    else
      table.insert(out, block)
    end
  end
  return out
end

-- A Div without visible blocks, for example after a build tool removed a marker from it.
-- It does not separate a scene break from a title or a book page.
local function is_empty_div(block)
  if block.t ~= "Div" then
    return false
  end
  for _, child in ipairs(block.content) do
    if child.t ~= "RawBlock" and child.t ~= "Null" then
      return false
    end
  end
  return true
end

function Pandoc(doc)
  if FORMAT:match("typst") then
    doc = doc:walk({ RawBlock = drop_raw_typst, RawInline = drop_raw_typst })
  end
  doc.meta = authors_from_creators(doc.meta)
  local out = {}
  local first_after_scene_break_pending = false
  local first_after_title_pending = false
  local interlude_counter = 0
  local previous_significant = nil
  local blocks = doc.blocks
  local label = interlude_label(doc.meta)

  local function next_significant_block(start_index)
    for i = start_index, #blocks do
      local b = blocks[i]
      if b and b.t ~= "Null" and not is_empty_div(b) then
        return b
      end
    end
    return nil
  end

  for index, block in ipairs(blocks) do
    if is_scene_break_marker(block) then
      local next_significant = next_significant_block(index + 1)
      -- A scene break before the text of the book, or right after the beta notice, separates no scenes.
      local suppress = previous_significant == nil
        or (previous_significant.t == "Div" and has_class(previous_significant, "beta-notice"))
        or is_header_level_one(previous_significant)
        or is_book_page_div(previous_significant)
        or is_header_level_one(next_significant)
        or is_book_page_div(next_significant)
      if not suppress then
        table.insert(out, make_scene_break())
        first_after_scene_break_pending = true
        first_after_title_pending = false
        previous_significant = { t = "SceneBreak" }
      end
    else
      if is_book_page_div(block) then
        table.insert(out, style_book_page_div(block))
        if FORMAT:match("docx") then
          local next_significant = next_significant_block(index + 1)
          local should_add_break_after = next_significant ~= nil
            and not is_book_page_div(next_significant)
            and not is_semantic_title_header(next_significant)
            and not is_docx_page_break_block(next_significant)
          if should_add_break_after then
            table.insert(out, make_docx_page_break_block())
          end
        end
        first_after_scene_break_pending = false
        first_after_title_pending = false
        previous_significant = block
      elseif is_semantic_title_header(block) then
        if is_interlude_title_header(block) then
          interlude_counter = interlude_counter + 1
        end
        table.insert(out, style_semantic_title_header(block, interlude_counter, label))
        first_after_scene_break_pending = false
        first_after_title_pending = true
        previous_significant = block
      elseif is_header_level_one(block) then
        table.insert(out, block)
        first_after_scene_break_pending = false
        first_after_title_pending = false
        previous_significant = block
      elseif FORMAT:match("docx") and block.t == "Div" and has_class(block, "story") then
        -- In DOCX the paragraph after a flashback block starts without a first-line indent, as after a title.
        table.insert(out, block)
        first_after_scene_break_pending = false
        first_after_title_pending = true
        previous_significant = block
      elseif first_after_scene_break_pending then
        if block.t == "Para" or block.t == "Plain" then
          if paragraph_text(block) == "" then
            table.insert(out, block)
          else
            table.insert(out, make_first_paragraph(block))
            first_after_scene_break_pending = false
            previous_significant = block
          end
        else
          table.insert(out, block)
          if block.t ~= "Null" and not is_empty_div(block) then
            previous_significant = block
          end
        end
      elseif first_after_title_pending then
        if block.t == "Para" or block.t == "Plain" then
          if paragraph_text(block) == "" then
            table.insert(out, block)
          else
            table.insert(out, make_first_paragraph(block))
            first_after_title_pending = false
            previous_significant = block
          end
        else
          table.insert(out, block)
          if block.t ~= "Null" and not is_empty_div(block) then
            previous_significant = block
          end
        end
      else
        table.insert(out, block)
        if block.t ~= "Null" and not is_empty_div(block) then
          previous_significant = block
        end
      end
    end
  end

  local result = pandoc.Pandoc(out, doc.meta)
  if FORMAT:match("docx") or FORMAT:match("typst") then
    result = result:walk({
      Div = function(div)
        if has_class(div, "story") then
          return style_story_div(div)
        end
        return nil
      end,
    })
  end
  if FORMAT:match("typst") then
    result.blocks = typst_layout(result.blocks)
  end
  return result
end
