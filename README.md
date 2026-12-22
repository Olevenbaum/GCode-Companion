# ⛭ G-Code Companion

[![VS Marketplace](https://vsmarketplacebadges.dev/version/Olevenbaum.gcode-companion.svg?color=blue)](https://marketplace.visualstudio.com/items?itemName=Olevenbaum.gcode-companion)
[![Open VSX](https://img.shields.io/open-vsx/v/Olevenbaum/gcode-companion?label=Open%20VSX)](https://open-vsx.org/extension/Olevenbaum/gcode-companion)
[![License](https://img.shields.io/badge/License-BSD--3--Clause-blue)](LICENSE)
[![Issues](https://img.shields.io/github/issues/Olevenbaum/GCode-Companion?label=Issues)](https://github.com/Olevenbaum/GCode-Companion/issues)
[![Last update](https://img.shields.io/github/release-date/Olevenbaum/GCode-Companion?label=Updated)](https://github.com/Olevenbaum/GCode-Companion/releases)
[![Ask DeepWiki](https://github.com/Olevenbaum/GCode-Companion/raw/main/assets/deepwiki-badge.svg)](https://deepwiki.com/Olevenbaum/GCode-Companion)

Language support for **G-code** (CNC milling, turning and 3D printing): theme-independent
syntax highlighting, smart autocomplete with parameter snippets, hover documentation,
machine-aware dictionaries, a formatter — and diagnostics that actually understand
your `#variables`.

## ✨ Features

- 🎨 **Syntax highlighting** for `.nc`, `.gcode`, `.tap`, `.ngc` and many other
  extensions. Standard TextMate scopes mean it looks right in _every_ theme — plus a
  bundled **G-Code Companion** color theme (`Ctrl+K Ctrl+T`) that colors axis
  parameters by convention: **X/I/U red, Y/J/V green, Z/K/W blue**, rotary axes
  **A magenta, B yellow, C cyan**, distinct G- vs M-code colors, `<TITLE>` tags,
  `O` program numbers, Fanuc macro keywords (`IF/WHILE/GOTO`, `EQ/NE/LT/GT…`) and
  math functions, plus `#variables`.
- 💡 **Autocomplete** for G/M/T codes _and_ their parameters. After a documented code
  like `G81 `, parameter letters complete individually (`X`, `Y`, `Z`, `R`, `F`…) with
  docs, and usage variants insert ready-made snippets. Macro keywords complete too —
  `IF`/`WHILE` insert `[condition]` placeholders (WHILE offers a full
  `WHILE … DO … END` block) and `GOTO` pre-fills the `N` target; comparators
  (`EQ`, `NE`, `GT`, `LT`, `GE`, `LE`) and logic operators complete as well.
- 📖 **Hover documentation** — hover any code for its description, per-parameter docs
  and variants. When a parameter selects a variant (e.g. `P2`), only that variant's
  parameters are shown. Descriptions and parameter docs render **Markdown**, so you
  can use `**bold**`, `` `code` `` and lists in dictionary entries.
- 📚 **Hierarchical dictionary** — codes resolve in this order (later wins):
    1. `dictionaries/general/` — bundled, works everywhere
    2. `dictionaries/manufacturers/<id>/` — e.g. Fanuc, Marlin
    3. `dictionaries/machines/<id>/` — machine-specific; inherits its manufacturer
    4. Your global dictionary file
    5. Your workspace dictionary file
    6. Inline comments in the file, e.g. `(G1: linear move)`
- 🖱️ **Machine profile picker** in the status bar (`Profile: …`, shown only in
  G-code files). General codes only, a manufacturer/family, or a specific
  machine — per workspace, per file, or globally.
- 🗂️ **Dictionary browser** — `G-Code Companion: Show Dictionary` lists every code,
  grouped by source _and_ split into collapsible G/M/T sections, with search and
  filters for letter, source layer and modal group. `gcode.dictionaryView.scope`
  switches between all layers and the "effective" view (each code once, resolved
  like hover/lookup does); `gcode.dictionaryView.sort` orders codes alphabetically
  or by modal group.
- ✏️ **Dictionary editor** — `G-Code Companion: Edit Dictionaries…` edits your
  dictionary files and custom profile code files through a form (description,
  modal group, parameters, variants), validates before saving, and supports
  per-file import/export plus whole-profile import/export.
- ✅ **Dictionary validation** — `G-Code Companion: Validate Dictionaries` checks
  all bundled and user dictionaries and profiles against the schema (the same
  rules enforced in CI) and reports problems in the output panel.
- 🔄 **Cross-device sync** — `gcode.syncUserData` mirrors your personal
  dictionaries and profiles through VS Code Settings Sync.
- 📊 **Program state** — a status-bar item shows the best-effort modal state at
  the cursor (motion mode, units, positioning, work offset, feed rate…);
  a **Program State** webview in the Explorer sidebar shows active codes as
  clickable buttons (opening the dictionary entry) plus the remaining stats,
  and `G-Code Companion: Show Program State at Cursor` writes the full detail
  to the output panel. Profiles can hide individual stats via `hiddenStats`.
- ⚠️ **Diagnostics** — squiggles for `#`-variables used before assignment,
  malformed syntax (bad `N` sequence numbers, duplicate `N` sequence numbers,
  `G`/`M`/`T` codes missing their number, stray `#`, non-integer
  variant-selector values like `P02`, `GOTO` without a sequence number or
  targeting an undefined `N` line), undocumented parameter letters and
  selector values matching no variant (`gcode.warnUnknownParameters`), and
  per-line `*nn` checksum mismatches — these concrete problems are reported
  as **errors**. **Modal-state warnings** (`gcode.warnModalState`, best-effort):
  motion moves without a feed rate, cutting moves while the spindle is off,
  and canned cycles / cutter compensation / coordinate rotation still active
  when the program ends.
- 🗂️ **Program outline** — the Outline view, breadcrumbs and `Ctrl+Shift+O`
  list program number, `#`-variable assignments, `GOTO` branch targets, tool
  changes, subprogram/macro calls and program end markers.
- 🔧 **Recalculate checksums** — `G-Code Companion: Recalculate Checksums`
  rewrites every `*nn` checksum in the file (XOR of the line).
- 🔢 **Line numbering** — `G-Code Companion: Add Line Numbers` inserts `N` sequence
  numbers (every line or tool-changes only, custom start/increment);
  `Remove Line Numbers` strips them again.
- 🔍 **Rename (F2)** — rename a `#variable` or `N` sequence number and every
  reference updates, including `GOTO`/`GOTO N…`/`GOTO100` targets.
- 🔍 **Variable hover docs** — hover a `#`-variable to see its assignment and the
  description from a comment on or above the initialization line.
- 🔣 **Variable autocomplete** — typing `#` (or `#5` to narrow it down) suggests all
  variables assigned earlier in the file, including inside parameter lists like `X#`.
- 🧹 **Formatter** — `G-Code Companion: Format Document` (or _Format on Save_):
  normalizes spacing in both directions (fused `X10Y20` ↔ spaced `X10 Y20`),
  uppercases codes, trims trailing whitespace, hugs `;` to the last parameter
  and aligns the comment text into a column. Profiles can also declare a
  `format.lineTerminator` (e.g. Fanuc's `;` end-of-block marker, with
  separate handling for comment lines).
- 🤫 **Quiet-editor command** — one click disables VS Code's color picker and
  word-based suggestions for G-code files (see below).

## 🤫 Taming VS Code's built-in features

Two VS Code features get in the way of G-code editing:

| Nuisance                                | Why it happens                                                  | Fix                                                                                                                            |
| --------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 🎨 Color picker on `#500`               | VS Code's color detector reads `#500` as a 3-digit hex color    | `G-Code Companion: Disable Color Picker & Word Suggestions (G-code)` — or set `"[gcode]": { "editor.colorDecorators": false }` |
| 🔤 `X100`, `X185`… suggested everywhere | VS Code's word-based suggestions echo words already in the file | same command — or `"editor.suggest.showWords": false` under `"[gcode]"`                                                        |

The command writes both settings into your `settings.json` under the `"[gcode]"`
language block (comments and formatting preserved) and offers a window reload.
To revert, delete the two keys or set them back to `true`.

## Choosing a machine profile

Click the `Profile: …` item in the status bar, or run
`G-Code Companion: Select Machine Profile…` — first pick the scope
(**this file / this workspace / global default**), then the profile.
Full details: **[docs/profiles.md](https://github.com/Olevenbaum/GCode-Companion/blob/main/docs/profiles.md)**.

## Customizing the dictionary

You never have to touch `settings.json` for definitions. Two flat JSON files are
loaded automatically — `~/.gcode/dictionary.json` (global) and
`.vscode/gcode-dictionary.json` (per workspace) — plus **custom profiles** you can
scaffold with `G-Code Companion: New Machine Profile` and share upstream via a
pull request. The **Edit Dictionaries** command provides a form-based editor for
your files and profiles, and profiles can be imported/exported as folders.
Enable `gcode.syncUserData` to carry your personal dictionaries and profiles
across devices through VS Code Settings Sync.

Entries support parameter docs, usage variants, parameter-selected variants
(`P2` → mode 2) and modal groups — all documented in
**[docs/dictionary-format.md](https://github.com/Olevenbaum/GCode-Companion/blob/main/docs/dictionary-format.md)**. Codes can also be
defined inline: `( G1 = linear interpolation at feed rate )`.

## ⚙️ Settings

| Setting                               | Default                                     | Description                                                                   |
| ------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------- |
| `gcode.machineProfile`                | `"none"`                                    | Global default: `none`, `manufacturer:<id>` or `machine:<id>`                 |
| `gcode.userDictionaryPath`            | `~/.gcode/dictionary.json`                  | Personal dictionary file                                                      |
| `gcode.workspaceDictionaryPath`       | `<workspace>/.vscode/gcode-dictionary.json` | Per-project dictionary file                                                   |
| `gcode.warnUndeclaredVariables`       | `true`                                      | Warn on `#`-variables used before assignment                                  |
| `gcode.warnSyntaxErrors`              | `true`                                      | Warn on bad `N` numbers, missing code numbers, stray `#`, bad selector values |
| `gcode.warnUnknownParameters`         | `true`                                      | Warn on undocumented parameter letters / unmatched selector values            |
| `gcode.validateChecksums`             | `true`                                      | Validate per-line `*nn` XOR checksums                                         |
| `gcode.warnModalState`                | `true`                                      | Modal-state warnings (feed rate, spindle, uncancelled modals)                 |
| `gcode.programState.showMotionCodes`  | `false`                                     | Show G0–G3 in the Program State active-codes grid                             |
| `gcode.programState.hideUnsetStats`   | `false`                                     | Hide Program State rows showing "—"                                           |
| `gcode.dictionaryView.scope`          | `"all"`                                     | Dictionary view: all layers or effective codes only                           |
| `gcode.dictionaryView.sort`           | `"alpha"`                                   | Dictionary view ordering: alphabetical or by modal group                      |
| `gcode.syncUserData`                  | `false`                                     | Sync personal dictionaries/profiles via VS Code Settings Sync                 |
| `gcode.lineNumbering.start`           | `10`                                        | Default first `N` number for Add Line Numbers                                 |
| `gcode.lineNumbering.increment`       | `10`                                        | Default `N` increment for Add Line Numbers                                    |
| `gcode.format.parameterSpacing`       | `"spaced"`                                  | `"spaced"` → `X10 Y20`, `"compact"` → `X10Y20`                                |
| `gcode.format.spaceAfterCode`         | `true`                                      | Space between code word and first parameter                                   |
| `gcode.format.uppercase`              | `true`                                      | Uppercase codes and parameter letters                                         |
| `gcode.format.alignComments`          | `true`                                      | Align comment text into a column (`;` hugs the code)                          |
| `gcode.format.commentColumn`          | `0`                                         | Fixed comment-text column (`0` = auto)                                        |
| `gcode.format.commentPadding`         | `"editor"`                                  | Pad aligned comments with `spaces`, `tabs`, or follow `editor.insertSpaces`   |
| `gcode.format.trimTrailingWhitespace` | `true`                                      | Remove trailing whitespace                                                    |

All `gcode.*` settings can be overridden per workspace in `.vscode/settings.json`.

## 📚 Documentation

- **[Dictionary format](https://github.com/Olevenbaum/GCode-Companion/blob/main/docs/dictionary-format.md)** — custom dictionary files,
  parameters, variants, selectors, modal groups, inline definitions
- **[Machine profiles](https://github.com/Olevenbaum/GCode-Companion/blob/main/docs/profiles.md)** — profile picker, per-file profiles,
  custom profiles, format settings, bundled dictionary layout

Found a wrong or missing code definition? Please
[open an issue](https://github.com/Olevenbaum/GCode-Companion/issues) — corrections
and new machine profiles are very welcome.
