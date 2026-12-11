# G-Code Companion

Language support for G-code (CNC milling, turning and 3D printing): theme-independent syntax
highlighting, autocomplete, hover documentation and a machine-aware code dictionary.

## Features

- **Syntax highlighting** for `.nc`, `.gcode`, `.tap`, `.ngc` and many other extensions.
  Uses standard TextMate scopes (`keyword`, `variable.parameter`, `constant.numeric`,
  `comment`, `string`), so it looks correct in _every_ VS Code theme — no theme
  adaptation step required. A bundled **G-Code Companion** color theme
  (`Preferences: Color Theme`) additionally colors axis parameters by convention:
  **X/I red, Y/J green, Z/K blue**, rotary axes **A magenta, B yellow, C cyan**,
  with G-codes and M-codes in distinct colors and `<TITLE>`-style tags highlighted.
- **Autocomplete** for G/M/T codes with the code's description and its source.
  After a code that documents its parameters (e.g. `G68.2 `), parameter letters
  are completed individually, and documented usage variants are offered as
  snippets.
- **Hover documentation** — hover any `G0`–`G999` / `M0`–`M999` code to see what it does,
  including per-parameter documentation and usage variants.
- **Hierarchical dictionary** — codes are resolved in this order (later wins):
    1. `dictionaries/general/` — bundled, works everywhere
    2. `dictionaries/manufacturers/<id>/` — e.g. Fanuc, Marlin
    3. `dictionaries/machines/<id>/` — machine-specific; inherits its manufacturer
    4. Your global dictionary file
    5. Your workspace dictionary file
    6. Inline comments in the file, e.g. `(G1: linear move)`
- **Machine profile picker** in the status bar (bottom-left). Choose _General codes only_,
  a manufacturer/family, or a specific machine — per workspace, with a global default.
- **Dictionary browser** — `G-Code Companion: Show Dictionary` opens a webview listing every
  available code, grouped by source.
- **Variable diagnostics** — `#`-variables used before they are assigned in the same
  file get a warning squiggle (comments and strings are ignored). Toggle with
  `gcode.warnUndeclaredVariables`.
- **Variable hover docs** — hover a `#`-variable to see its assignment and a
  description taken from a `;`/`()` comment on the assignment line or the line above.
- **Formatter** — `G-Code Companion: Format Document` (or `editor.action.formatDocument`,
  which also enables *Format on Save*). Normalizes parameter spacing, uppercases codes,
  trims trailing whitespace and aligns trailing `;` comments into a column per block.
  Configure via `gcode.format.*` settings — override them per workspace in
  `.vscode/settings.json` like any other VS Code setting.

## Choosing a machine profile

Click the `Companion: ...` item in the status bar, or run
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
	"G68.2": {
		"description": "Coordinate system rotation",
		"parameters": {
			"X": "X coordinate of the rotation center",
			"I": "Rotation angle about the X axis (deg)",
			"J": "Rotation angle about the Y axis (deg)",
			"K": "Rotation angle about the Z axis (deg)"
		},
		"variants": [
			{
				"label": "Rotate about Z axis",
				"parameters": "XYZIJK",
				"snippet": "X${1:0} Y${2:0} Z${3:0} I${4:0} J${5:0} K${6:90}"
			}
		]
	}
}
```

- `parameters`: map of parameter letter → documentation, shown on hover and used
  for parameter completions after the code.
- `variants`: alternative ways to use the code. `parameters` lists the accepted
  letters; `snippet` is a VS Code snippet (`${1:default}` = tab stop) inserted
  after the code word — omit it to get a generated `X0 Y0 …` skeleton.
  Variants can also be plain strings (label only). See the bundled
  `dictionaries/manufacturers/fanuc/codes.json` for a full example.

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

Like the original scottmwyant/vscode-gcode extension, you can document codes inline:

```gcode
( G1 = linear interpolation at feed rate )
G1 X10 Y20 F500
```

Inline definitions apply to the current file and override everything else.

## Settings

| Setting                         | Default                                     | Description                                                   |
| ------------------------------- | ------------------------------------------- | ------------------------------------------------------------- |
| `gcode.machineProfile`          | `"none"`                                    | Global default: `none`, `manufacturer:<id>` or `machine:<id>` |
| `gcode.userDictionaryPath`      | `~/.gcode/dictionary.json`                  | Personal dictionary file                                      |
| `gcode.workspaceDictionaryPath` | `<workspace>/.vscode/gcode-dictionary.json` | Per-project dictionary file                                   |

