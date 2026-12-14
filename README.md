# ⛭ G-Code Companion

[![Version](https://img.shields.io/github/v/release/Olevenbaum/GCode-Companion?label=Version)](https://marketplace.visualstudio.com/items?itemName=Olevenbaum.gcode-companion)
[![License](https://img.shields.io/badge/License-BSD--3--Clause-blue)](LICENSE)
[![Last update](https://img.shields.io/github/release-date/Olevenbaum/GCode-Companion?label=Updated)](https://github.com/Olevenbaum/GCode-Companion/releases)
[![Issues](https://img.shields.io/github/issues/Olevenbaum/GCode-Companion?label=Issues)](https://github.com/Olevenbaum/GCode-Companion/issues)
[![Open VSX](https://img.shields.io/open-vsx/v/Olevenbaum/gcode-companion?label=Open%20VSX)](https://open-vsx.org/extension/Olevenbaum/gcode-companion)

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
- 🖱️ **Machine profile picker** in the status bar (`Companion: …`). General codes only,
  a manufacturer/family, or a specific machine — per workspace, per file, or globally.
- 🗂️ **Dictionary browser** — `G-Code Companion: Show Dictionary` lists every code,
  grouped by source _and_ split into collapsible G/M/T sections. `gcode.dictionaryView.scope`
  switches between all layers and the "effective" view (each code once, resolved
  like hover/lookup does); `gcode.dictionaryView.sort` orders codes alphabetically
  or by modal group.
- ⚠️ **Diagnostics** — warning squiggles for `#`-variables used before assignment,
  malformed syntax (bad `N` sequence numbers, `G`/`M`/`T` codes missing their
  number, stray `#`, non-integer variant-selector values like `P02`,
  `GOTO` without a sequence number or targeting an undefined `N` line),
  undocumented parameter letters and selector values matching no variant
  (`gcode.warnUnknownParameters`), and per-line `*nn` checksum mismatches.
- 🔢 **Line numbering** — `G-Code Companion: Add Line Numbers` inserts `N` sequence
  numbers (every line or tool-changes only, custom start/increment);
  `Remove Line Numbers` strips them again.
- 🔍 **Variable hover docs** — hover a `#`-variable to see its assignment and the
  description from a comment on or above the initialization line.
- 🔣 **Variable autocomplete** — typing `#` (or `#5` to narrow it down) suggests all
  variables assigned earlier in the file, including inside parameter lists like `X#`.
- 🧹 **Formatter** — `G-Code Companion: Format Document` (or _Format on Save_):
  normalizes spacing in both directions (fused `X10Y20` ↔ spaced `X10 Y20`),
  uppercases codes, trims trailing whitespace, hugs `;` to the last parameter
  and aligns the comment text into a column.
- 🤫 **Quiet-editor command** — one click disables VS Code's color picker and
  word-based suggestions for G-code files (see below).

## 🤫 Taming VS Code's built-in features

Two VS Code features get in the way of G-code editing:

| Nuisance | Why it happens | Fix |
|---|---|---|
| 🎨 Color picker on `#500` | VS Code's color detector reads `#500` as a 3-digit hex color | `G-Code Companion: Disable Color Picker & Word Suggestions (G-code)` — or set `"[gcode]": { "editor.colorDecorators": false }` |
| 🔤 `X100`, `X185`… suggested everywhere | VS Code's word-based suggestions echo words already in the file | same command — or `"editor.suggest.showWords": false` under `"[gcode]"` |

The command writes both settings into your `settings.json` under the `"[gcode]"`
language block (comments and formatting preserved) and offers a window reload.
To revert, delete the two keys or set them back to `true`.

## Choosing a machine profile

Click the `Companion: …` item in the status bar, or run
`G-Code Companion: Select Machine Profile` (workspace) / `G-Code Companion: Select Default Machine Profile (Global)`.

- The **workspace** choice is remembered per project and overrides the global default.
- The **global default** is stored in the `gcode.machineProfile` setting.
- Pick _Use global default_ in the workspace picker to clear the override.

### Per-file profiles

For files that need a different machine than the rest of the workspace, run
`G-Code Companion: Select File Profile` with the file open. The choice is stored
in `<workspace>/.vscode/gcode.json` keyed by the file's path — it follows the file
when you rename or move it, and is removed if the file is deleted. The status bar
shows `(this file)` when a file override is active.

## Your own dictionary files

You never have to touch `settings.json` for definitions. Two JSON files are loaded
automatically (they are created on demand):

| File                                        | Scope                                                        |
| ------------------------------------------- | ------------------------------------------------------------ |
| `~/.gcode/dictionary.json`                  | all your projects (override with `gcode.userDictionaryPath`) |
| `<workspace>/.vscode/gcode-dictionary.json` | one project (override with `gcode.workspaceDictionaryPath`)  |

Format — a flat JSON object, values may be strings or objects:

```json
{
	"G0": "My machine's rapid move",
	"M118": { "description": "Bluetooth serial output" }
}
```

Entries can also document their **parameters** and **usage variants** — this powers
parameter autocomplete, hover docs and snippet completions:

```json
{
	"G81": {
		"description": "Canned cycle: simple drilling",
		"parameters": {
			"X": "Hole X position",
			"Y": "Hole Y position",
			"Z": "Hole bottom Z position",
			"R": "Retract plane Z",
			"F": "Feed rate"
		},
		"variants": [
			{
				"label": "Single hole",
				"parameters": "XYZRF",
				"snippet": "X${1:0} Y${2:0} Z${3:-5} R${4:2} F${5:100}"
			},
			{
				"label": "Hole with dwell",
				"parameters": "XYZRPF",
				"snippet": "X${1:0} Y${2:0} Z${3:-5} R${4:2} P${5:0.5} F${6:100}"
			}
		]
	}
}
```

- `parameters`: map of parameter letter → documentation, shown on hover and used
  for parameter completions after the code. **Markdown is supported.**
- `variants`: alternative ways to use the code. `parameters` lists the accepted
  letters; `snippet` is a VS Code snippet (`${1:default}` = tab stop) inserted
  after the code word — omit it to get a generated `X0 Y0 …` skeleton.
  Variants can also be plain strings (label only). See the bundled
  `dictionaries/general/g-codes.json` for full examples.

#### Variants selected by a parameter

When a parameter value chooses between usages (e.g. `P2` selects mode 2), give the
variant a `selector` — hover then shows only that variant's parameters, and
parameter completions narrow to its letters. Without a matching selector value,
the first variant is shown:

```json
"G17": {
	"description": "Plane selection",
	"parameters": {
		"P": "Mode selector",
		"X": "X position"
	},
	"variants": [
		{
			"label": "Mode 1",
			"selector": { "param": "P", "value": 1 },
			"parameters": "PX"
		},
		{
			"label": "Mode 2",
			"selector": { "param": "P", "value": 2 },
			"parameters": "PY",
			"parameterDocs": { "Y": "Y position (mode 2 only)" }
		}
	]
}
```

- `selector`: `{ "param": "P", "value": 2 }` — the variant applies while `P`
  carries that value on the line (`P2`, `P2.0` and `P02` all match `2`).
- `parameterDocs`: optional per-variant parameter documentation, merged over the
  entry's `parameters` for that variant only.

#### Modal groups

G-codes can declare their **modal group** — the group of settings the code
belongs to (motion, plane selection, units, canned cycles, ...). It is shown on
hover and powers the dictionary view's `"group"` sort:

```json
"G1": {
	"description": "Linear interpolation (cutting move at feed rate)",
	"group": 1,
	"parameters": { "X": "Target X position", "F": "Feed rate" }
}
```

`group` is the modal group number: `0` = non-modal, `1` = motion, `2` = plane
selection, `3` = distance mode, `4` = cutter compensation, `5` = feed rate mode,
`6` = units, `8` = tool length offset, `9` = canned cycle return, `10` = canned
cycle, `12` = coordinate system, `13` = path control, `14` = spindle speed,
`16` = coordinate rotation. M-codes have no modal groups.

Commands `G-Code Companion: Open User Dictionary File` and `G-Code Companion: Open Workspace Dictionary File`
create and open these files for you. Files are watched — edits apply immediately
(or run `G-Code Companion: Reload Dictionaries`).

### Your own machine profiles

You can also create **profiles** — they appear in the status-bar picker just like
the bundled ones, marked as *custom*. Two roots are scanned:

| Root | Scope |
|---|---|
| `~/.gcode/` | all your projects (next to `dictionary.json`) |
| `<workspace>/.vscode/gcode/` | one project |

Each root supports the same structure as the bundled dictionaries:

```
~/.gcode/
  dictionary.json                  # flat file: always loaded
  general/*.json                   # extra general codes (optional)
  manufacturers/<id>/
    manufacturer.json              # { "id": "...", "label": "..." }
    codes.json                     # any *.json except the meta file
  machines/<id>/
    machine.json                   # { "id": "...", "label": "...", "manufacturer": "<id>" }
    codes.json
```

- A user profile with the same `id` as a bundled one **merges** — your codes override.
- A user machine can inherit a bundled or user manufacturer via `"manufacturer"`.
- User profiles follow the same precedence: general → manufacturer → machine →
  flat dictionary files → inline comments.
- Commands `G-Code Companion: Open User Profiles Folder` / `Open Workspace Profiles Folder`
  reveal these directories in your file manager.
- Or let the extension scaffold them: `G-Code Companion: New Manufacturer Profile` /
  `New Machine Profile` ask for a name (and manufacturer for machines) and create
  the folder with `manufacturer.json`/`machine.json` + `codes.json` templates.
  The id is derived from the name (lowercased, dashes).
- **Share a profile upstream**: `G-Code Companion: Submit Custom Profile as Pull
  Request` lets you pick one of your custom profiles and opens a pull request on
  GitHub — the extension forks the repository (if needed), pushes the profile
  folder to a new branch and opens the PR for you. Requires signing in to VS Code
  with your GitHub account when prompted.

### Profile format settings

`manufacturer.json` / `machine.json` accept an optional `"format"` block for
control-specific file conventions. Machine profiles layer their `format` over
their manufacturer's — the machine wins on conflicts, and user profiles merge
over bundled ones like codes do.

```json
{
    "id": "fanuc",
    "label": "Fanuc control",
    "format": {
        "programStart": "%",
        "programEnd": "%"
    }
}
```

`G-Code Companion: Apply Program Markers` uses these values to wrap the file in
the configured start/end lines (idempotent — existing markers aren't duplicated).

## Adding bundled profiles (for extension developers)

```
dictionaries/
  general/*.json                  # always loaded
  manufacturers/<id>/
    manufacturer.json             # { "id": "...", "label": "..." }
    codes.json                    # any *.json except the meta file
  machines/<id>/
    machine.json                  # { "id": "...", "label": "...", "manufacturer": "<id>" }
    codes.json
```

## Inline definitions

You can document codes inline — they apply to the current file and override
everything else:

```gcode
( G1 = linear interpolation at feed rate )
G1 X10 Y20 F500
```

## ⚙️ Settings

| Setting                              | Default                                     | Description                                                   |
| ------------------------------------ | ------------------------------------------- | ------------------------------------------------------------- |
| `gcode.machineProfile`               | `"none"`                                    | Global default: `none`, `manufacturer:<id>` or `machine:<id>` |
| `gcode.userDictionaryPath`           | `~/.gcode/dictionary.json`                  | Personal dictionary file                                      |
| `gcode.workspaceDictionaryPath`      | `<workspace>/.vscode/gcode-dictionary.json` | Per-project dictionary file                                   |
| `gcode.warnUndeclaredVariables`      | `true`                                      | Warn on `#`-variables used before assignment                  |
| `gcode.warnSyntaxErrors`             | `true`                                      | Warn on bad `N` numbers, missing code numbers, stray `#`, bad selector values |
| `gcode.warnUnknownParameters`        | `true`                                      | Warn on undocumented parameter letters / unmatched selector values |
| `gcode.validateChecksums`            | `true`                                      | Validate per-line `*nn` XOR checksums                          |
| `gcode.dictionaryView.scope`         | `"all"`                                      | Dictionary view: all layers or effective codes only            |
| `gcode.dictionaryView.sort`          | `"alpha"`                                    | Dictionary view ordering: alphabetical or by modal group        |
| `gcode.lineNumbering.start`          | `10`                                        | Default first `N` number for Add Line Numbers                 |
| `gcode.lineNumbering.increment`      | `10`                                        | Default `N` increment for Add Line Numbers                    |
| `gcode.format.parameterSpacing`      | `"spaced"`                                  | `"spaced"` → `X10 Y20`, `"compact"` → `X10Y20`               |
| `gcode.format.spaceAfterCode`        | `true`                                      | Space between code word and first parameter                   |
| `gcode.format.uppercase`             | `true`                                      | Uppercase codes and parameter letters                         |
| `gcode.format.alignComments`         | `true`                                      | Align comment text into a column (`;` hugs the code)          |
| `gcode.format.commentColumn`         | `0`                                         | Fixed comment-text column (`0` = auto)                        |
| `gcode.format.trimTrailingWhitespace`| `true`                                      | Remove trailing whitespace                                    |

All `gcode.*` settings can be overridden per workspace in `.vscode/settings.json`.
