# reTrace security notes

This document describes the inputs, the protected data, the writes, and the residual risks of reTrace.
It is not a security certificate.

## Trust assumptions

- The user runs reTrace on a local computer that the user controls.
- Other local users cannot write to the directories of the manuscript, the configuration, the registry, and the output.
- The manuscript, the configuration, the registry, and the suspect file are untrusted data. They can be damaged or made by another person.
- reTrace has no network access, starts no subprocess, and runs no code from files.

## Protected data

| Data                        | Risk                                                                      | Control                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Manuscript                  | Changes or replacement.                                                   | reTrace only reads it. An output path that names it, also through a link or a letter case form, is an error. |
| Registry                    | Loss, damage, a repeated fingerprint, recipient names in the wrong place. | Strict check before use, lock file, atomic replacement, mode 0600 for a new registry, no automatic creation. |
| Copies                      | Replacement of another file.                                              | A hard link to the final name. It fails when the name exists. No overwrite option.                           |
| Recipient text              | Markup injection into the copy.                                           | One line, no control or format characters, Markdown and HTML characters escaped in the notice.               |
| Positions of control points | Readers find the control points in the original edition.                  | `clean` removes all markup. A final check stops generation when markup remains in a copy.                    |

## Inputs

| Input                    | Checks                                                                                                                                                                                                                                                                                                                                    |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Manuscript, suspect file | Regular file (opened with `O_NONBLOCK` on macOS and Linux and checked through the descriptor, so a FIFO cannot block), up to 64 MiB, strict UTF-8. The markup parser is a linear scan. Each unknown or unclosed `retrace` comment is an error.                                                                                            |
| Configuration            | Regular file, up to 4 MiB. The `yaml` package parses it with the core schema, unique keys, and strict mode. Aliases, tags, unknown fields, and wrong types are errors.                                                                                                                                                                    |
| Registry                 | Regular file without a symbolic link, up to 256 MiB, strict UTF-8, JSON. Each field has a type and format check. Unknown fields are errors. Service fields have no control or format characters. Content fields (texts and contexts of the manuscript) need only well-formed Unicode, so each valid manuscript gives a readable registry. |
| Recipient                | Up to 256 characters, one line, no control or format characters.                                                                                                                                                                                                                                                                          |
| Book version             | `[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}`.                                                                                                                                                                                                                                                                                                       |
| Command line             | Unknown, repeated, and empty options are errors. A value that starts with `--` needs the `--name=value` form.                                                                                                                                                                                                                             |

Terminal output replaces control and format characters with `?`. Colors are added after this replacement, and only for a terminal without `NO_COLOR`.

## Writes

| Write              | Method                                                                                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Lock file          | `<registry>.lock`, exclusive creation without following a link, mode 0600. It is removed only when it still has the content of this process. |
| Temporary copy     | A random name next to the output, exclusive creation without following a link, `fsync`.                                                      |
| Registry, new      | A temporary file, then a hard link to the final name. It fails when the name exists.                                                         |
| Registry, existing | A temporary file with the same mode, a hash check of the current file, then `rename`. A file with more than one link is an error.            |
| Copy               | A hard link from the temporary file to the final name, then removal of the temporary name.                                                   |

Both future registry texts (with the `pending` and with the `issued` record) are made and checked before the temporary copy is written. A failed check leaves no file. When the first registry write fails, reTrace removes the temporary copy. After the `pending` record is written, reTrace removes no copy and no record.
| `clean` output | The same method as a copy. |

Before the first write, reTrace checks the future registry text with the same parser that reads the registry, and checks the size limit. A record that the parser would reject stops the generation before any file changes.
A failed final write (`pending` to `issued`) is an error with exit code 1. The copy and the `pending` record stay, and the fingerprint stays used.

`--dry-run` writes no file and takes no lock. `status` and `identify` write no file.

## Concurrency

Generation takes the lock before it reads the registry, and keeps it until the record is complete.
A parallel generation waits up to 30 seconds. reTrace does not remove a lock of another process, also of a stopped process.
The work under the lock is synchronous. During this work, reTrace catches SIGINT and SIGTERM, so a signal stops the process only after the record is complete and the lock is removed.
A signal of another kind, a power loss, or `kill -9` can still leave the lock, a temporary copy, or a `pending` record. README.md describes the recovery.
The atomic replacement also compares the registry hash with the hash that reTrace read. A different hash stops the operation.
This check finds a change by a program that ignores the lock. It cannot stop such a program.

## Residual risks

- The count of free combinations has a limit of 2 000 000 subproblems. A registry with very many records for different control point sets can reach it. Generation then stops with an error and changes nothing.
- A stale lock after a crash stops generation until the user removes it. This is intentional: an automatic removal can give one fingerprint two times.
- A user can delete or edit the registry. A new registry for a work with copies can give used fingerprints again. reTrace asks for `--create-registry` or a confirmation, but cannot detect the history of a deleted registry.
- JSON with repeated keys is accepted by `JSON.parse`, which keeps the last value. The later checks apply to that value.
- Identification is statistical evidence. Collusion of recipients, edits, and retellings can remove it. reTrace reports insufficient data instead of a recipient in these conditions. The rules prefer an uncertain result to a false unique one: word boundaries, one occurrence for each control point in the record order, the known texts of each identifier from all versions, points with more than one possible place, and other copies with matched variations at control points that the candidate does not have make the result partial or contradictory.
- A byte-for-byte match of a file with `outputHash` shows that the file is a registered copy. It does not show who distributed it.
- A new version that uses an earlier variation as its original text can make an unchanged copy look like the earlier copy. `status` warns about it, but reTrace does not stop the edit.
- A control point identifier names one fragment in all versions. When an old identifier is used for another fragment, the texts of both fragments are known texts of that identifier. The context check keeps them apart in most texts, but use a new identifier for a new fragment.
- `--allow-disjoint-control-points` accepts a registry with no identifier of the manuscript. With a registry of another work, or after a mistake in all identifiers, the used fingerprints do not block the new combinations. The option shows a warning, and it is necessary only for the first copy of a new set.
- A registry with changed control point identifiers does not block the old texts under the new identifiers. `generate` stops when no identifier is common. When only some identifiers changed, the old texts under the changed identifiers are not blocked.
- `recordHash` finds accidental and unauthorized changes of a record only when the stored value is compared with a value kept elsewhere, for example in the letter to the recipient. A person who can write the registry can change a record and calculate a new hash. The hash is not a signature and has no time stamp.
- `Markdown SHA-256` is the hash of the Markdown copy. Files that other tools make from it have other hashes.
- The registry contains personal data of recipients. Its protection is the responsibility of the user. reTrace sets mode 0600 only for a new registry.
- On Windows, `O_NOFOLLOW` is not available. reTrace then uses only the `lstat` check for links, which has a small time window. macOS and Linux are the tested platforms.
- On Windows, the `0600` mode has no effect. The registry, the copies, and the temporary files get the access list of their directory. Keep them in a directory that only the owner can read.
- The `yaml` package is a runtime dependency. It has no dependencies and no installation scripts. Its version is fixed in the lockfile.
