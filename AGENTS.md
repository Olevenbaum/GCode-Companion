# Agent notes

## Release procedure

- Version is bumped in `package.json`, tagged `vX.Y.Z`, and the
  `release-vsix.yml` / marketplace workflows publish on tag push.
- The profile-dictionary file-split deprecation advances **automatically
  with the version** (see `src/dictionary/deprecation.ts`):
    - 1.7.x — legacy `codes.json`-style files warn
    - 1.8.x — they are validation errors
    - 1.9.x — the loader ignores them
      Do not hand-edit stages; bump thresholds in `deprecation.ts` if the
      schedule changes.

## Working agreement

- Commit and push **feature-sized changes automatically** (new providers,
  commands, schema changes, diagnostics rules).
- Leave **small changes and visual tweaks uncommitted** for the user to
  review first (wording, icons, spacing, tooltip/table styling).
- Never commit without `npm run compile` + `npm test` green.

## Conventions

- TypeScript, tabs for indentation in `src/`, 4 spaces inside dictionary
  JSON files.
- Dictionary entries: `code → string | {description, group, parameters,
variants, counters}`; profile code files are named `<letter>-codes.json`.
- `npm run package` writes VSIX builds to `release-assets/` (gitignored);
  don't commit them.
- Dictionary schema check: `node scripts/validate-dictionaries.mjs`
  (also runs in CI on dictionary changes).
- Verify with `npm run compile` and `npm test` before committing.
