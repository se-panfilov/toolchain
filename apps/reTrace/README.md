# reTrace

reTrace makes individual copies of a Markdown manuscript for different recipients.
The author marks some fragments of the text and writes approved alternative texts for them.
Each copy gets a different combination of these texts. This combination is the fingerprint of the copy.
A local registry keeps the fingerprint of each copy.
When a copy is found in an unauthorized place, reTrace compares its text with the registry and shows the copy that the text agrees with.

reTrace is not DRM. It does not limit reading, copying, editing, or conversion of a copy.
It does not write or change literary text. It uses only the texts that the author gives.
It works locally and does not use the network. The user interface uses Russian.

Use [SECURITY.md](SECURITY.md) for security controls and limits.

## Terms

| Term                 | Meaning                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------ |
| Manuscript           | The source Markdown file of the work.                                                      |
| Control point (КТ)   | A fragment of the manuscript between two reTrace markers.                                  |
| Variation            | One permitted text of a control point: the original text or an alternative text.           |
| Fingerprint          | The texts of all control points in one copy.                                               |
| Copy                 | An individual Markdown file for one recipient.                                             |
| Recipient            | The person that gets a copy: a name, an email address, an alias, or another one-line text. |
| Registry             | The local JSON file with a record for each copy of one work.                               |
| Reserved combination | The combination with the original text at each control point. No recipient gets it.        |

## Requirements

- Node.js 24.12 or later.
- An ANSI terminal for the interactive mode.

macOS is the main platform. Linux also works.

## Start

Run the published package:

```sh
npx tx-retrace
npx tx-retrace generate manuscript.md --recipient "reader-17"
npx tx-retrace identify suspicious.md
```

Run the local build from the Toolchain root:

```sh
npm ci --ignore-scripts
npm run start --workspace tx-retrace -- --help
npm run start --workspace tx-retrace -- status /path/to/manuscript.md --config /path/to/retrace.yml
```

## Markup

Put a control point between a start marker and an end marker with the same identifier:

```markdown
He stopped at the door.

<!-- retrace:ct:1:start -->She looked at him gloomily.<!-- retrace:ct:1:end -->
```

- An identifier has Latin letters, digits, `.`, `_`, or `-`. It starts with a letter or a digit. The order of identifiers is free.
- Each identifier occurs one time in the manuscript.
- A control point can contain one sentence, many sentences, or many paragraphs. It must contain text.
- Nested and overlapping control points are errors.
- An identifier is the permanent name of one meaningful fragment. It does not depend on a number, a version, or a position in the text. Keep it when you edit the fragment or move it. Do not use it again for a different fragment, and do not rename it: the registry keeps the old texts with their identifiers, and only equal identifiers let old fingerprints block new combinations.
- When a non-empty registry has no identifier of the manuscript, `generate` stops, also with `--dry-run`. Only for a new set of control points on purpose, add `--allow-disjoint-control-points`. See [New set of control points](#new-set-of-control-points). When the original text under an old identifier has few words in common with the registered original, `generate` and `status` show a warning. An ordinary edit of the wording gives no warning.

Put the optional notice marker where the notice must be:

```markdown
<!-- retrace:notice -->
```

Each HTML comment that starts with `retrace` is reTrace markup. An unknown or unclosed reTrace comment is an error, so that markup does not go into a copy by mistake.
The copy has no reTrace markup. A final check stops the generation when markup remains.

## Configuration

The default configuration file is `retrace.yml` in the current directory. Use `--config` for another path.

```yaml
schemaVersion: 1

notice: >
  Данная копия создана эксклюзивно для {{recipient}}
  и запрещена к распространению.

controlPoints:
  1:
    - original: true
    - text: 'Она вздохнула, глядя в окно.'
    - text: 'Она скрестила руки на груди.'
    - text: 'Она покачала головой.'
  2:
    - original: true
    - text: 'На стене висела старая оленья голова.'
    - text: 'Стену украшала пара ржавых подков.'
```

| Field              | Rule                                                                                               |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| `schemaVersion`    | Must be `1`.                                                                                       |
| `notice`           | Optional. `{{recipient}}` gets the recipient. Without `notice`, the notice marker is removed.      |
| `controlPoints`    | A map from each control point identifier to its list of variations. It must agree with the markup. |
| `- original: true` | The original text of the control point is a variation. It is optional.                             |
| `- text: "..."`    | An alternative text. Use a YAML block scalar (`\|`) for many paragraphs.                           |

The check is strict:

- Unknown fields, YAML aliases, YAML tags, and repeated keys are errors.
- The original text is not a variation unless the list has `original: true`.
- Two texts of one control point must be different after [normalization](#normalization).
- An alternative text must not be equal to the original text. Use `original: true` for it.
- Texts must not contain reTrace markup, control characters, or invisible format characters.

The recipient in the notice gets backslash escapes for `\`, `` ` ``, `*`, `_`, `{`, `}`, `[`, `]`, `<`, `>`, `#`, `!`, `|`, `~`, `^`, `$`, and `&`.
Thus a recipient cannot add HTML, links, or reTrace markup to the copy. Markdown converters show the characters without the backslashes.

## Commands

| Command    | Result                                                                                                      |
| ---------- | ----------------------------------------------------------------------------------------------------------- |
| `generate` | Makes one copy for one recipient and adds its record to the registry.                                       |
| `identify` | Compares a suspect file with the registry and shows the result.                                             |
| `clean`    | Removes the markup and keeps the original texts. It does not use or change the registry.                    |
| `status`   | Checks the manuscript, the configuration, and the registry. It shows the capacity. It does not write files. |

Without a command in a terminal, `tx-retrace` shows a menu.
`--help` shows all parameters. `--version` shows the program version.

### generate

```sh
npx tx-retrace generate manuscript.md \
  --config retrace.yml \
  --registry retrace-registry.json \
  --recipient "reader-17" \
  --book-version 1.2.0 \
  --output manuscript-reader-17.md
```

- In a terminal, reTrace asks for the values that the parameters do not give: the manuscript, the recipient, the book version, and the output file. Then it asks for a confirmation.
- With `--yes`, reTrace asks no questions. The manuscript and `--recipient` are then necessary. stdout gets only the path of the copy. Messages go to stderr.
- Without a terminal, `generate` needs `--yes`.
- The default output file is `<manuscript>-<recipient>-<copy id>.md` next to the manuscript.
- reTrace never replaces an existing file. The output must not be the manuscript, the configuration, or the registry.
- A missing registry is an error, because a wrong path can start a new history and give used fingerprints again. Add `--create-registry` for the first copy. In a terminal, reTrace asks instead.
- `--no-notice` removes the notice marker and adds no notice.
- `--dry-run` shows the selected combination and the output path. It writes no file, does not change the registry, and reserves no combination.
- `--allow-disjoint-control-points` permits a manuscript whose control point identifiers are not in any record of a non-empty registry. Use it one time, for the first copy of a new set. See [New set of control points](#new-set-of-control-points).

A second run for the same recipient makes a new copy with a new fingerprint.

After the copy and its `issued` record are written, `generate` shows three lines for a letter to the recipient:

```text
Copy ID: 8fa73d21
Registry entry SHA-256: <64 lowercase hexadecimal digits>
Markdown SHA-256: <64 lowercase hexadecimal digits>
```

- `Registry entry SHA-256` is the `recordHash` of the record. See [Record hash](#record-hash).
- `Markdown SHA-256` is the `outputHash`: SHA-256 of the bytes of the Markdown copy. It is not the hash of EPUB, PDF, or DOCX files that a later step makes from the copy.
- The lines go with the other messages: to the terminal, or to stderr with `--yes`. stdout of `--yes` keeps only the path. The lines have no colors.
- An error, a cancellation, `--dry-run`, or a record that stays `pending` shows no lines.

### identify

```sh
npx tx-retrace identify suspicious.md --registry retrace-registry.json
```

The suspect file can be Markdown or plain text, for example text extracted from EPUB, FB2, HTML, DOCX, or PDF.
See [Identification](#identification).

### clean

```sh
npx tx-retrace clean manuscript.md --output manuscript-clean.md
```

The default output is `<manuscript>-clean.md`. Use it to prepare the original edition for publication.
`--dry-run` checks the markup and writes no file.

### status

```sh
npx tx-retrace status manuscript.md --config retrace.yml --registry retrace-registry.json
```

`status` shows these values:

| Value                               | Meaning                                                                                  |
| ----------------------------------- | ---------------------------------------------------------------------------------------- |
| Контрольных точек, вариаций         | The control points of the manuscript and the variation count of each one.                |
| Сочетаний всего                     | `N = v1 × v2 × … × vn`, where `vi` is the variation count of control point `i`.          |
| Зарезервировано (исходный текст)    | 1 when each control point has `original: true`, otherwise 0.                             |
| Использовано в текущей конфигурации | Registered fingerprints that are complete combinations of the current configuration.     |
| Недоступно из-за реестра            | Combinations that conflict with a registered fingerprint. See [Uniqueness](#uniqueness). |
| Осталось                            | Combinations that are available for new copies.                                          |

It also shows errors and warnings:

- pending records;
- a registry that has no control point identifier of this manuscript. The records stay used, but they do not decrease the capacity of this set;
- a control point whose original text has few words in common with the original text in the registry under the same identifier;
- registered copies that the current original text cannot be told apart from (for example, the new version uses an earlier variation as its original text). The warning names the copy and its book version.

The exit code is 1 when an error occurs.

## Capacity

| Control points | Variations of each | Combinations | Personal copies |
| -------------: | -----------------: | -----------: | --------------: |
|              4 |                  2 |           16 |              15 |
|              4 |                  4 |          256 |             255 |
|              4 |                  6 |        1 296 |           1 295 |
|              5 |                  4 |        1 024 |           1 023 |

The personal copy count is one less than the combination count when each control point has `original: true`.
reTrace has no limit on the number of control points and variations. It uses big integers for the counts.

When the combinations are used up, add new variations to the existing control points first. A registered fingerprint blocks each combination with the same texts at the common control points. Thus a new control point adds few combinations. Example: 255 copies with four control points, four variations each (original included):

| Change                                     | Combinations | Available |
| ------------------------------------------ | -----------: | --------: |
| None                                       |          256 |         0 |
| A fifth control point with four variations |        1 024 |         3 |
| A fifth variation at one control point     |          320 |        64 |

reTrace does not make the check of registered fingerprints weaker to get more combinations.

## Uniqueness

The texts of the variations define a fingerprint, not their positions in the YAML file.
Two fingerprints conflict when they have at least one common control point and the same [normalized](#normalization) text at each common control point.
A new fingerprint must not conflict with any registered fingerprint or with the reserved combination.

This rule has these results:

- A new order of variations in YAML does not make them new.
- A new book version does not free the used fingerprints. The registry is for one work and all its versions.
- New variations increase the capacity.
- After you add a control point, each old copy blocks all combinations that agree with it at the old control points. A new copy differs from each old copy at a control point that both copies have.
- After you remove a control point, the old copies are compared at the remaining control points.
- A fingerprint with a text that the configuration no longer has blocks no current combination.

reTrace does not make or keep the list of all combinations. It counts the blocked combinations as a union of partial combinations.

### Selection

reTrace prefers a combination with the largest smallest number of different control points to the registered fingerprints and to the reserved combination.
For 4096 combinations or less, it examines each combination one at a time. For more, it examines 64 random free combinations.
Selection always stops: when one free combination remains, reTrace selects it. When no free combination remains, reTrace stops, writes no file, and does not change the registry. Add variations or control points to continue.

## Identification

reTrace normalizes the suspect text and each registered text before the comparison.

### Normalization

| Change                                                                    | Reason                              |
| ------------------------------------------------------------------------- | ----------------------------------- |
| Unicode NFKC. Composed and decomposed letters become equal.               | Unicode forms after conversion.     |
| No-break spaces, line breaks, and runs of whitespace become one space.    | Typography and line wrapping.       |
| All quotation marks, guillemets, and apostrophes become `"`.              | Typographic quotation marks.        |
| All hyphens and dashes, and runs of them, become `-`.                     | Typographic dashes, `--` and `---`. |
| The ellipsis becomes `...`.                                               | Typographic ellipsis.               |
| Soft hyphens, zero-width characters, and the byte order mark are removed. | Invisible characters from tools.    |
| `*`, `_`, and `\` are removed.                                            | Markdown emphasis and escapes.      |

Letters, digits, other punctuation, and letter case do not change. Thus two different wordings stay different.
For text from paged formats, reTrace also tries a second form, where a hyphen at a line end between two letters is removed.

### Exact file

First, reTrace compares the SHA-256 of the file bytes with the `outputHash` of each record, also of records without a record hash. When one record has the same hash, reTrace reports that the file is byte for byte equal to that copy and shows its status. When more records have it, reTrace shows all of them and does not select one. Without an equal hash, reTrace analyzes the text.

### Context

The registry keeps up to 120 characters of the copy before and after each variation.
A variation is a match only when most of its six nearest context words on each side occur near it.
Thus an accidental occurrence of the same phrase in another place is not a match. A page number or a running head between the context and the variation is permitted.

### Occurrences

- A phrase that starts or ends with a letter or a digit must start or end at a word boundary. "кот" in "котёнок" is not a match.
- Each control point of a record needs its own occurrence. The occurrences must be in the order of the control points in the record and must not overlap. Thus one occurrence of "Она улыбнулась." cannot confirm four control points with that text.
- A record is compared with one form of the text: the plain form or the form without line-end hyphens, whichever gives more matches. The forms are not mixed, so one occurrence cannot count twice.
- The known texts of a control point are all its variations and original texts in the registry, from all versions. The identifier is the key: after an edit of the original text under the same identifier, the variations of the earlier versions stay known texts of the point. The context of each text is still checked.
- When a variation is a part of a longer known text of the same control point, an occurrence inside the longer text counts for the longer text.
- When the variation of a matched point is in its context at more than one place between the matched points before and after it, the text does not show which place is the control point. The point is not counted as a match.
- Equal texts at different control points are permitted. Their order and context tell them apart.

### Results

| State of a control point                    | Meaning                                                                                                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| совпадение                                  | The variation of the copy is in its context.                                                                                                                             |
| текст найден вне своего контекста           | The variation text is in the file, but in another place. It is not counted as a match.                                                                                   |
| текст найден в нескольких подходящих местах | The variation is in its context at more than one possible place. It is not counted as a match, but it is evidence of that copy against a full candidate of another copy. |
| другой вариант                              | The original text or a variation of another copy is in the context. This is a conflict.                                                                                  |
| не найдено                                  | No known text of this control point is in its context.                                                                                                                   |

| Result                                           | Condition                                                                                                                                                                                                                  |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Найдено уникальное соответствие                  | One copy matches at all its control points with no conflict, and no other copy has a matched variation at a control point that this copy does not have.                                                                    |
| Найдено частичное соответствие одному экземпляру | One copy has the most matches and no conflict, but not all control points match.                                                                                                                                           |
| Текст соответствует нескольким экземплярам       | Two or more copies have equal evidence.                                                                                                                                                                                    |
| Найдены противоречивые совпадения                | The best copy has a conflict, or another copy has a matched or ambiguous variation at a control point that the full candidate does not have: signs of different copies or versions, or edited text. Both copies are shown. |
| Совпадений не найдено                            | No copy matches at any control point.                                                                                                                                                                                      |

Only the first result is an identification. A partial match, also with one candidate, is not a confirmed identification.
A matched variation that is equal to the original text of its control point is not evidence against a full candidate: the original text is common to many copies.
A match with a `pending` record is marked. The registration of that copy did not complete, so the record does not confirm that the copy was sent.
The result shows that a text agrees with a registered copy. It does not show who distributed the text.

## Registry

The default registry is `retrace-registry.json` in the current directory. Use `--registry` for another path.
One registry is for one work. Do not use one registry for two works.

Each record has these fields:

| Field               | Content                                                                                                        |
| ------------------- | -------------------------------------------------------------------------------------------------------------- |
| `copyId`            | 8 hexadecimal digits. Unique in the registry.                                                                  |
| `recipient`         | The recipient text.                                                                                            |
| `createdAt`         | The generation time in UTC, ISO 8601.                                                                          |
| `bookVersion`       | The `--book-version` value or `null`. reTrace never changes or increases it.                                   |
| `sourceHash`        | SHA-256 of the manuscript file.                                                                                |
| `configHash`        | SHA-256 of the configuration file.                                                                             |
| `outputHash`        | SHA-256 of the bytes of the copy file.                                                                         |
| `output`            | The file name of the copy, without the directory.                                                              |
| `status`            | `pending` while the copy file is not ready, then `issued`.                                                     |
| `fingerprint`       | For each control point: `id`, the variation `text`, the `original` text, and the `before` and `after` context. |
| `recordHashVersion` | The record hash format, `1`.                                                                                   |
| `recordHash`        | SHA-256 of the record. See [Record hash](#record-hash).                                                        |

The records keep the actual texts. Thus later changes of the configuration do not change the meaning of old records.

### Record hash

`recordHash` identifies one record. It does not depend on the other records, the JSON formatting, the key order in the file, or the place of the registry. Thus a copy of the registry in another directory or repository gives the same hash.

Format 1 (`recordHashVersion: 1`):

1. Take the record without `recordHash` and `status`. `status` changes from `pending` to `issued` after the hash is written. All other fields go into the hash, `recordHashVersion` and `outputHash` included.
2. Serialize it as canonical JSON: no whitespace between tokens, object keys sorted by UTF-16 code units, arrays in their order, strings escaped as `JSON.stringify` does. The strings are not normalized or changed. For these values, this is the JSON Canonicalization Scheme (RFC 8785).
3. Calculate SHA-256 of the UTF-8 bytes. Write it as 64 lowercase hexadecimal digits.

reTrace uses only `node:crypto`. It needs no `shasum`, `sha256sum`, `openssl`, or Git.

reTrace calculates the hash of each record with `recordHash` when it reads the registry. A different value stops each command, and reTrace does not change the registry. It never calculates the hash again for an existing record and never replaces a stored hash. Restore the registry from a backup, or compare it with the values that you sent to the recipient.

Records from reTrace 0.1.0 have no `recordHash`. reTrace reads them, keeps them as they are, and does not add a hash to them. `status` shows their count.

To check a record without reTrace, for example in Node.js:

```js
const { createHash } = require('node:crypto');
const sorted = (v) =>
  Array.isArray(v)
    ? v.map(sorted)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, sorted(v[k])])
        )
      : v;
const { recordHash, status, ...content } = record;
createHash('sha256')
  .update(JSON.stringify(sorted(content)), 'utf8')
  .digest('hex') === recordHash;
```

Rules for the registry:

- Keep the registry and make backups of it. A lost registry cannot identify copies and lets reTrace give used fingerprints again.
- Do not edit records by hand. reTrace checks the structure before each use and stops at each problem.
- Content fields (`text`, `original`, `before`, `after`) keep the manuscript text as it is, also soft hyphens and a lone CR where the 120-character context divides a CRLF. Service fields (identifiers, recipient, times, hashes, file name) have no control or invisible characters. The terminal output replaces control characters in all text.
- Do not publish the registry. It contains recipient names and the positions of the control points.
- Keep the registry out of the npm package and out of public repositories.

## Book versions

`--book-version` adds an optional version to the record, for example `1.2.0`.
It has letters, digits, `.`, `+`, `_`, and `-`, up to 64 characters.
reTrace does not read or change metadata files of the work. An external script can read the version and give it to reTrace.

## New set of control points

After a large revision of the work, the earlier fragments can be unsuitable for control points. The author can then mark new fragments with new identifiers, for example `v2-1`, `v2-2`, and `v2-3` instead of `v1-1`, `v1-2`, and `v1-3`. The prefixes are a convention of the author, not a rule of reTrace. Keep the identifier of each fragment that stays in the text. Do not make a new set only for a new version or a new order of control points.

Each edition has its own manuscript and configuration. All editions use one registry for the work:

```sh
# Edition 1.0.0. Add --create-registry to the first copy of the work.
npx tx-retrace generate manuscript-v1.md --config config/retrace-v1.yml \
  --registry retrace-registry.json --book-version 1.0.0 \
  --recipient reader-a --output personal-v1-reader-a.md --yes

# The first copy of edition 2.0.0 with new identifiers.
npx tx-retrace generate manuscript-v2.md --config config/retrace-v2.yml \
  --registry retrace-registry.json --book-version 2.0.0 \
  --recipient reader-b --output personal-v2-reader-b.md \
  --allow-disjoint-control-points --yes
```

- The option is necessary only when no record of the registry has an identifier of the manuscript. After the first copy of the new set, the next copies of that set and of the earlier editions need no option. Do not add the option to a usual build script: then a wrong registry or a mistake in the identifiers does not stop the build.
- With the option, `generate` shows a warning on stderr. The registry is read again under the lock and checked again.
- The option does not remove, change, or release records. The records of each set block the combinations of that set by their common identifiers. A new book version or another configuration path with the same identifiers does not release used combinations.
- The records of a set with other identifiers do not decrease the capacity of the new set: they have no common control point with it.
- `identify` uses all records of the registry, without a configuration, a version, or a set filter.
- Different identifiers do not make the texts of the sets different. When a text agrees with copies of two sets, `identify` reports more than one copy or a contradictory result.
- The author is responsible for the use of the registry of the same work.

## Use with reBook and other pipelines

reTrace and reBook are independent. reTrace does not start reBook, Pandoc, or Typst, and it does not read e-book formats.
A pipeline can run them one after the other:

```text
manuscript.md
  |
  v
tx-retrace generate      (copy for one recipient)
  |
  v
manuscript-personalized.md
  |
  v
tx-rebook build          (EPUB, FB2, HTML, DOCX, PDF)
```

Put the personalized file in the directory of the manuscript when the manuscript has relative image paths.
For the original edition, run `tx-retrace clean` before the build. Pandoc keeps HTML comments in HTML and EPUB, so the markers would show the control points.
[REBOOK_CHECK.md](REBOOK_CHECK.md) describes the compatibility check with reBook and its results.

## Selection of control points

- Use sentences that readers do not quote often, and that a typographic tool does not change in a significant way.
- Make the alternative texts different in words, not only in punctuation or letter case. Normalization makes punctuation differences equal.
- Do not put a control point in a heading, a table, a footnote, or a code block. Converters can move or change these parts.
- Spread the control points through the work. A leaked part of the work then contains some of them.
- More control points with fewer variations give better identification of partial text than fewer control points with many variations.
- Keep each alternative text natural. A strange text shows a reader where a control point is.

## Limits

- Readers that compare their copies can find the control points and make a mixed text. reTrace then shows contradictory matches, not a recipient.
- Edits of a control point or its context can remove the evidence. A large edit gives a partial result or no result.
- A retelling or a translation is not identifiable.
- The identification uses only the registry. A text without a registry record cannot be identified.

## Errors and recovery

Generation stops, writes no copy, and does not change the registry in these conditions:

- The manuscript is not UTF-8 text, has no control points, or has invalid markup.
- The YAML text or the configuration is not valid, or it does not agree with the markup.
- The registry is damaged, has an unknown format, or is a symbolic link.
- The registry has records, but no control point identifier of the manuscript.
- No free combination remains.
- The new registry text does not pass the check that reads the registry, or it is larger than the size limit. reTrace checks it before it writes a file.
- The output file exists, or it is the manuscript, the configuration, or the registry.

Generation is one operation with these steps:

1. reTrace takes the lock file `<registry>.lock`. Another generation waits up to 30 seconds.
2. It reads the registry and selects a free combination. It makes the registry texts with the `pending` and the `issued` record and checks them, the size limit included. When a check fails, no file is written.
3. It writes the copy into a temporary file next to the output file.
4. It writes the registry with a `pending` record. The registry is replaced atomically.
5. It gives the copy its final name. This step never replaces a file.
6. It changes the record to `issued` and removes the lock file.

When step 6 fails, the generation is not complete. The exit code is 1, stdout gets no path, and reTrace shows no SHA-256 lines. The copy file and the `pending` record stay, so the fingerprint stays used. stderr tells the path of the copy and the state of the record, when reTrace can read it again.

Recovery:

| Condition                                                 | Action                                                                                                                                                                                                                                   |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Реестр занят другой операцией"                           | Make sure that no tx-retrace process runs. Then remove `<registry>.lock` and run the command again.                                                                                                                                      |
| A `pending` record and no copy file                       | The fingerprint stays used and is never given again. Run `generate` again to make a new copy.                                                                                                                                            |
| A `pending` record and a copy file with the `outputHash`  | The copy file is complete, but its registration is not. The record stays `pending`, which is safe. Restore the registry write access, check the file with `identify` (exact SHA-256), and send the copy only when you accept this state. |
| A file `.<name>.retrace-<hex>.tmp` next to an output file | An interrupted generation left it. Make sure that no tx-retrace process runs, then remove it.                                                                                                                                            |
| "хеш записи не совпадает с её содержимым"                 | A record changed after generation. Restore the registry from a backup. Do not edit the hash.                                                                                                                                             |
| A damaged registry                                        | Restore it from a backup. Do not make a new registry for a work that already has copies.                                                                                                                                                 |

## Development

```sh
npm run build --workspace tx-retrace
npm test --workspace tx-retrace
npm run typecheck --workspace tx-retrace
```

The tests use synthetic texts in temporary directories.
