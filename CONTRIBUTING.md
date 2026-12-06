# Contributing to landbump

Thanks for helping. The most useful contributions, in order:

1. **A report of an upgrade that did not land.** Use the *An upgrade did not land* issue form and attach `run.json`. A failed run with its log teaches more than a feature request.
2. **A migration guide or codemod for the registry** (`registry/guides.json`). Guides are read as sources; companions are bumped with the package; codemods must be non-interactive commands you have run yourself.
3. **A benchmark case** (`bench/cases/`). A small repository that uses the old major the way real projects do, with tests that would catch a wrong migration.
4. Code.

## Working on the code

```sh
npm ci
npm run typecheck
npm test
npm run build        # dist/landbump.js is committed: the Action runs it
```

CI fails if `dist/` is not rebuilt from the commit, and runs the test guard on every pull request — including yours.

## The rules the code keeps

These are the invariants in the README. A change that weakens one needs an issue first.

- **I-1** Only `src/git/push.ts` pushes; it never pushes the default branch, never forces, and there is no merge anywhere. `test/safety.test.ts` scans the source for both.
- **I-2** The model never writes a shell command. Checks run by name; dependency changes go through validated package specs.
- **I-3** The test guard decides whether a run may be green. Make it stricter freely; loosening it needs a case where it was wrong.
- **I-4** Every model turn and check run is metered against the budget.
- **I-5** Checks get an environment built from an allowlist, so no secret reaches them.
- **I-6** A run that is not green opens a draft titled `[needs a person]`.

## Running a benchmark

```sh
export ANTHROPIC_API_KEY=...
npm run bench -- --case react-19 --runs 3
npm run bench:render    # updates bench/results/summary.json, the README table and figures
```

Each run costs real money (see `bench/results/` for what past runs cost).
