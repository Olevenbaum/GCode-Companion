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

- Commit and push **user-facing changes automatically**: anything that
  changes behavior for the user or fixes a bug — including documentation
  users can access (README, CONTRIBUTING, issue/PR templates, in-app docs).
- **Internal changes may wait**: project structure, code documentation
  (JSDoc), restructuring and cleanup can be bundled into the next commit
  or held for a dedicated commit. Exception: huge changes (e.g. the big
  helper-extraction refactor) may be committed directly.
- **Visual changes need user sign-off**: the user tests them and gives a
  thumbs up before committing — they often bundle up several tweaks.
- Never commit without `npm run compile` + `npm test` green.

## Conventions

- TypeScript, tabs for indentation in `src/`, 4 spaces inside dictionary
  JSON files.
- **Documentation (JSDoc only):** every type, interface, class, function,
  and module-level variable/constant gets a `/** */` doc block — including
  private helpers. Use `@param`/`@returns` tags and cross-reference
  related symbols with `{@linkcode}` — for types/interfaces/classes,
  enums, functions, methods AND constant/literal values. Reserve
  `{@link}` exclusively for external links (websites, URLs). Use blank
  comment lines to separate paragraphs.
  No `//` line comments in `src/` production code (tests excepted); the only
  `//` allowed is inside string/regex literals (e.g. webview HTML, URL
  patterns). When adding or changing code, document the new/changed symbols
  in the same commit — do not leave undocumented exports or revert existing
  doc blocks.
- Dictionary entries: `code → string | {description, group, parameters,
variants, counters}`; profile code files are named `<letter>-codes.json`.
- `npm run package` writes VSIX builds to `release-assets/` (gitignored);
  don't commit them.
- Dictionary schema check: `node scripts/validate-dictionaries.mts`
  (also runs in CI on dictionary changes).
- Verify with `npm run compile` and `npm test` before committing.
