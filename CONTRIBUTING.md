# Contributing

Thanks for your interest in G-Code Companion! This document covers the two
most common contributions: **dictionary/profile data** and **code changes**.

## Dictionary & profile contributions

Most community contributions are new G/M/T code definitions or machine
profiles — no TypeScript required.

- **Format reference**: [docs/dictionary-format.md](docs/dictionary-format.md)
- **Profile guide**: [docs/profiles.md](docs/profiles.md)
- **Bundled dictionaries**: `dictionaries/general/`,
  `dictionaries/manufacturers/<id>/`, `dictionaries/machines/<id>/`

Quick rules of thumb:

- General codes go in `dictionaries/general/g-codes.json` / `m-codes.json`;
  keep them control-agnostic and note dialect differences in the description.
- Manufacturer/machine specifics go in the matching profile folder — never
  overwrite general entries, profiles layer on top automatically.
- Use the provided PR templates ("Add machine profile", "Fix code
  definitions") — they walk through the required files.

### Automated verification

Profile PRs can be checked automatically: comment `/verify` on a pull
request that adds or changes files under `dictionaries/manufacturers/` or
`dictionaries/machines/`. A Devin session verifies the code definitions
against the documentation sources declared in the PR and posts a review
comment with a verdict. Comment `/verify` again after new commits or
feedback to re-run it.

## Code changes

1. Fork the repository and create a branch.
2. `npm ci && npm run compile` to build; `npm test` for unit tests.
   Dictionary changes can be checked locally with
   `node scripts/validate-dictionaries.mjs`.
3. Follow the existing TypeScript style (tabs, compact code).
4. Open a PR describing the change and why.

### Project layout

| Path                 | Purpose                                          |
| -------------------- | ------------------------------------------------ |
| `src/`               | Extension TypeScript sources                     |
| `assets/`            | TextMate grammar, theme, language configuration  |
| `dictionaries/`      | Bundled code/profile data                        |
| `docs/`              | User documentation (rendered on GitHub)          |
| `.github/workflows/` | CI: tests, marketplace publishes, VSIX packaging |

### Releasing

Releases are cut by maintainers: bump `package.json`, tag `vX.Y.Z`, push,
then publish a GitHub release — CI handles tests and both marketplaces.
