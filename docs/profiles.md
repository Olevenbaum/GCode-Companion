# Machine profiles

G-Code Companion's dictionary is hierarchical: **general** codes apply
everywhere, **manufacturer** profiles add family-specific codes (Fanuc, Marlin,
Klipper, Bambu Lab, GRBL, LinuxCNC, RepRapFirmware), and **machine** profiles add
machine-specific codes on top of their manufacturer.

## Choosing a profile

Click the `Profile: …` item in the status bar (only shown while a G-code
file is active), or run `G-Code Companion: Select Machine Profile…` — it
first asks for the **scope**, then for the profile:

- **This file only** — per-file override, stored in
  `<workspace>/.vscode/gcode.json` (only offered when a G-code file inside
  a workspace is active; same as `G-Code Companion: Select File Profile`)
- **This workspace** — remembered per project in `.vscode/gcode.json`'s
  `workspace` key; overrides the global default
- **Global default** — stored in the `gcode.machineProfile` setting
  (same as `G-Code Companion: Select Default Machine Profile (Global)`)

Precedence: file > workspace > global. Pick _Use global default_ /
workspace default options to clear an override. The status bar shows
`(this file)` or `(this workspace)` when an override is active.

## Your own machine profiles

You can also create **profiles** — they appear in the status-bar picker just like
the bundled ones, marked as _custom_. Two roots are scanned:

| Root                         | Scope                                         |
| ---------------------------- | --------------------------------------------- |
| `~/.gcode/`                  | all your projects (next to `dictionary.json`) |
| `<workspace>/.vscode/gcode/` | one project                                   |

Each root supports the same structure as the bundled dictionaries:

```
~/.gcode/
  dictionary.json                  # flat file: always loaded
  general/*.json                   # extra general codes (optional)
  manufacturers/<id>/
    manufacturer.json              # { "id": "...", "label": "..." }
    g-codes.json / m-codes.json    # split by letter, like general/*.json
  machines/<id>/
    machine.json                   # { "id": "...", "label": "...", "manufacturer": "<id>" }
    g-codes.json / m-codes.json
```

- A user profile with the same `id` as a bundled one **merges** — your codes override.
- A user machine can inherit a bundled or user manufacturer via `"manufacturer"`.
- User profiles follow the same precedence: general → manufacturer → machine →
  flat dictionary files → inline comments.
- Commands `G-Code Companion: Open User Profiles Folder` / `Open Workspace Profiles Folder`
  reveal these directories in your file manager.
- `G-Code Companion: Export Profile…` copies a custom profile folder
  anywhere (share or back it up); `G-Code Companion: Import Profile…`
  installs a profile folder into the global or workspace root.
- Or let the extension scaffold them: `G-Code Companion: New Manufacturer Profile` /
  `New Machine Profile` ask for a name (and manufacturer for machines) and create
  the folder with `manufacturer.json`/`machine.json` + `g-codes.json`/`m-codes.json` templates.
  The id is derived from the name (lowercased, dashes).
- **Share a profile upstream**: `G-Code Companion: Submit Custom Profile as Pull
Request` lets you pick one of your custom profiles, optionally rename it to
  an official display name, confirm, and opens a pull request on GitHub — the
  extension forks the repository (if needed), pushes the profile folder to a
  new branch and opens the PR for you. Requires signing in to VS Code
  with your GitHub account when prompted.
- **Browse a profile's codes**: `G-Code Companion: Show Profile Codes` opens a
  webview with only the codes defined by that profile — no general codes and
  no inherited manufacturer layer — plus links to the profile's declared
  documentation sources and a toolbar with profile actions (submit as PR,
  edit files, export, open folder, reload, validate).

## Documentation sources

`manufacturer.json` / `machine.json` accept an optional `"source"` field —
a link, or an array of links, to the machine's or control's documentation
that the code definitions are based on. Sources accumulate across profile
layers (a machine profile inherits its manufacturer's links). They are
shown as links in the profile browser (`Show Profile Codes`), listed per
level in the main dictionary view, and included in pull requests submitted
via `Submit Custom Profile as Pull Request`, so reviewers can verify the
definitions against the real documentation.

```json
{
	"id": "haas-vf2",
	"label": "HAAS VF-2",
	"manufacturer": "haas",
	"source": [
		"https://www.haascnc.com/service/training-and-support.html",
		"https://www.haascnc.com/service/alerts.html"
	]
}
```

A plain string still works when there is only one source.

## Verified profiles

`"verified": true` in a bundled profile's meta file marks its definitions
as checked against the declared sources — the profile views show a
**✓ verified** badge and the profile picker shows a verified icon.
Only bundled profiles can carry the flag: user-defined layers cannot
self-verify, so the badge always means a maintainer checked the profile.

Code entries inside `g-codes.json`/`m-codes.json` (split by letter, like the general dictionaries) use the same format as
[dictionary files](dictionary-format.md) — plain strings or full objects with
`description`, `parameters`, `variants`, `selector`, `parameterDocs`, `group`
and `counters`.

## Profile format settings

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

`format` also accepts `"allowMultipleMCodes": true` for controls that accept
more than one M code on a single line. When unset (the default), the diagnostics
report an error on any line containing multiple M codes — most controls allow
only one. The same check reports an error when a line contains multiple G codes
from the same modal group (e.g. `G90 G91`), regardless of profile.

### `lineTerminator`

Appends text at the end of each line during formatting — e.g. `";"` for
Fanuc-style end-of-block markers. A plain string applies to code lines and acts
as the default for the other kinds; an object sets each kind separately:

```json
"format": {
    "lineTerminator": {
        "code": ";",
        "comment": "",
        "mixed": { "char": ";", "placement": "beforeComment" }
    }
}
```

- `code` — lines containing only code (also the fallback for `comment`/`mixed`)
- `comment` — lines that are entirely a comment
- `mixed` — lines with code plus a trailing comment; `char` is the terminator,
  `placement` is `"beforeComment"` (between code and comment) or `"endOfLine"`
  (appended after the comment). `mixed` may also be a plain string, equivalent
  to `{ "char": "...", "placement": "beforeComment" }`.

An existing terminator is not duplicated, `%` program markers and lines inside
`(...)` block comments are left alone, and empty strings disable that kind.

## Hiding program-state stats

`manufacturer.json` / `machine.json` accept an optional `"hiddenStats"` array
listing program-state stat ids to hide in the Program State view — useful for
machines where a stat is meaningless (e.g. no tool changer → `"tool"`). Machine
profiles union their list with their manufacturer's, and user profiles merge
over bundled ones like codes do.

```json
{
	"id": "laser-cladding",
	"label": "Laser cladding cell",
	"hiddenStats": ["tool", "cutterComp"]
}
```

Valid stat ids: `activeCodes`, `motion`, `positioning`, `units`, `plane`, `wcs`,
`feedMode`, `feedRate`, `spindle`, `spindleSpeed`, `cutterComp`,
`coordinateRotation`, `cannedCycle`, `cannedReturn`, `tool`. Two workspace settings apply on top:
`gcode.programState.showMotionCodes` (show G0–G3 in the active-codes grid,
default off) and `gcode.programState.hideUnsetStats` (hide rows showing "—",
default off).

## Bundled dictionary layout (for extension developers)

```
dictionaries/
  general/*.json                  # always loaded
  manufacturers/<id>/
    manufacturer.json             # { "id": "...", "label": "..." }
    g-codes.json / m-codes.json   # <letter>-codes.json files
  machines/<id>/
    machine.json                  # { "id": "...", "label": "...", "manufacturer": "<id>" }
    g-codes.json / m-codes.json
```

> **Deprecation notice:** profile dictionary files must be named
> `<letter>-codes.json` (`g-`, `m-` or `t-`). The old single `codes.json`
> layout produced a warning up to 1.7.x, is reported as an error since
> 1.8.0, and will be ignored entirely from 1.9.0. The progression is tied
> to the extension version and advances automatically with each release.
> Each `*-codes.json` file may only contain codes of its letter.
> The flat user dictionary files (`dictionary.json`,
> `gcode-dictionary.json`) are unaffected — they are a separate feature.
