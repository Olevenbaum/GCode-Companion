# Dictionary format

G-Code Companion resolves codes through a layered dictionary. Later layers win
over earlier ones:

1. `dictionaries/general/` — bundled, works everywhere
2. `dictionaries/manufacturers/<id>/` — e.g. Fanuc, Marlin, Klipper, Bambu Lab, GRBL, LinuxCNC, RepRapFirmware
3. `dictionaries/machines/<id>/` — machine-specific; inherits its manufacturer
4. Your global dictionary file (`~/.gcode/dictionary.json`)
5. Your workspace dictionary file (`<workspace>/.vscode/gcode-dictionary.json`)
6. Inline comments in the file, e.g. `(G1: linear move)`

See [Machine profiles](profiles.md) for how layers 2–3 are selected.

## Flat dictionary files

Two JSON files are loaded automatically (created on demand by the
`Open User Dictionary File` / `Open Workspace Dictionary File` commands):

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

Files are watched — edits apply immediately (or run
`G-Code Companion: Reload Dictionaries`).

### Editing without JSON

`G-Code Companion: Edit Dictionaries…` opens a form-based editor for these
files and for code files inside your custom profiles: pick a target, browse
entries, and edit description, modal group, parameters and variants. Saves are
validated against the same schema used in CI. The editor also offers per-file
import/export (merge or replace) and the `Export Profile…` / `Import Profile…`
commands transfer whole profile folders. `G-Code Companion: Validate
Dictionaries` reports schema problems across all bundled and user files.

To carry your personal dictionaries and profiles across devices, enable
`gcode.syncUserData` — the user dictionary root is mirrored through VS Code
Settings Sync (requires Settings Sync to be enabled; workspace files are not
included). Alternatively point `gcode.userDictionaryPath` at a folder your
cloud drive already syncs.

## Parameters and variants

Entries can document their **parameters** and **usage variants** — this powers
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

### Variants selected by a parameter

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

Selector values are validated by diagnostics: decimals, leading zeros and
negatives produce an error (`gcode.warnSyntaxErrors`), and a value matching no
variant produces `P… does not select a documented variant` under
`gcode.warnUnknownParameters`.

## Modal groups

G-codes can declare their **modal group** — the group of settings the code
belongs to (motion, plane selection, units, canned cycles, ...). It is shown on
hover and powers the dictionary view's `"group"` sort
(`gcode.dictionaryView.sort`):

```json
"G1": {
	"description": "Linear interpolation (cutting move at feed rate)",
	"group": 1,
	"parameters": { "X": "Target X position", "F": "Feed rate" }
}
```

`group` is the modal group number (see `src/dictionary/modalGroups.ts` for the
canonical list): `0` = non-modal, `1` = motion, `2` = plane selection,
`3` = distance mode, `4` = cutter compensation, `5` = feed rate mode,
`6` = units, `7` = lathe diameter/radius, `8` = tool length offset,
`9` = canned cycle return, `10` = canned cycle, `11` = scaling,
`12` = coordinate system, `13` = path control, `14` = spindle speed mode,
`15` = polar coordinates, `16` = coordinate rotation, `22` = mirror image.
M-code entries may declare `group` too, but the bundled data relies on
`counters` instead (e.g. M3/M4/M5 share no group).

## Counter codes

Entries can also declare **`counters`** — a list of code words that cancel this
code's modal effect:

```json
"M3": {
	"description": "Spindle start, clockwise",
	"counters": ["M4", "M5", "M2", "M30"]
}
```

The program-state tracker (`ModalTracker`, feeding the status bar item, the
Program State sidebar view and the *Show Program State at Cursor* output)
uses `group` and `counters` together to compute the
set of modal codes that are still active at the cursor: a same-group code
replaces the previous one, and executing a code listed in another code's
`counters` removes it. This matters most for codes *without* a shared modal
group — spindle (M3/M4/M5), coolant (M7/M8/M9) and program end (M2/M30) — where
`group` alone cannot express the cancellation. `counters` declared in any
dictionary layer are unioned, so a user override that omits them does not drop
the bundled ones.

## Inline definitions

You can document codes inline — they apply to the current file and override
everything else:

```gcode
( G1 = linear interpolation at feed rate )
G1 X10 Y20 F500
```
