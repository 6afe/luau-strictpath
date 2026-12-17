# luau-strictpath

Type-coverage and `--!strict` migration analysis for Luau / Roblox codebases.
Zero dependencies, ESM + CJS, CLI for CI.

`luau-lsp analyze` tells you where your types are *wrong*. It does not tell
you how much of a legacy codebase is typed at all, which module to convert
first, or whether coverage regressed in a pull request. That is the gap
this fills: measure annotation coverage, score strict-readiness, and get a
dependency-first migration plan you can ratchet in CI.

## Why this exists (gap evidence, checked 2026-12-17)

- npm search for Luau tooling surfaces bindings/AST packages
  (`luau-web`, `@roblox-ts/luau-ast`, `tree-sitter-luau`) — no type-coverage
  or strict-migration analyzer.
- GitHub repository search: "luau type coverage" → 1 unrelated result;
  "luau strict migration" → 1 unrelated result.
- The established tool, [luau-lsp](https://github.com/JohnnyMorganz/luau-lsp),
  is a language server / type checker: diagnostics, not coverage metrics,
  migration ordering, or baseline ratchets. Use both — this complements it.

## Install

```sh
npm install --save-dev luau-strictpath
```

## CLI

```sh
npx luau-strictpath src --plan
npx luau-strictpath src --min-coverage 0.6 --min-strict 0.4 --fail-on-nocheck
npx luau-strictpath src --write-baseline strictpath-baseline.json   # once
npx luau-strictpath src --baseline strictpath-baseline.json        # in CI: fail on regressions
npx luau-strictpath src --md >> "$GITHUB_STEP_SUMMARY"
```

Exit codes: `0` pass, `1` gate/baseline failure, `2` usage/IO error.

Example output:

```
Luau strict-path report — 2 file(s), score 64/100
Modes: strict 1, nonstrict 1, nocheck 0 (strict 50.0%)
Annotation coverage: 57.1% (4/7 slots), any: 0, exported types: 1

Migration plan (dependencies first, cheapest first):
  1. examples/src/Shop.luau — effort ~3: flip to --!strict (currently nonstrict); annotate 3 slot(s)
```

## What it measures

Per file (comments and string literals are blanked first, so annotations
mentioned in prose never count):

- Mode: `--!strict` / `--!nonstrict` / `--!nocheck`, explicit or implicit
  (project default via `--default-mode`, e.g. from your `.luaurc`).
- Annotation coverage over parameter, return-type, and local slots.
  Locals with initializers count as *inferred* (strict mode infers them);
  only bare `local x` is a coverage hole.
- `any` uses, `:: any` casts, exported `type` aliases, deprecated
  `wait`/`spawn`/`delay` globals (not `task.wait`).
- A 0–100 strict-readiness score and coded issues
  (`NOCHECK`, `UNANNOTATED_PARAM`, `ANY_TYPE`, …).

Per project:

- Totals, strict ratio, weighted coverage.
- **Migration plan**: modules ordered dependencies-first (types ripple from
  a module to its callers), cheapest first within each layer, with effort
  estimates and dependent counts. Require cycles are detected, not hung on.
- **Baseline ratchet**: save totals once, fail CI only when coverage /
  strict ratio drops or `any` / `--!nocheck` counts rise. Adopt strict
  gradually without a flag day.

## API

```js
import { analyzeProject, gate, compareBaseline } from 'luau-strictpath';
// or: const { analyzeProject } = require('luau-strictpath');

const report = analyzeProject([
  { path: 'src/Inventory.luau', source },
  { path: 'src/Shop.luau', source: shopSource },
]);
console.log(report.totals.coverage, report.plan);
const { pass, failures } = gate(report, { minCoverage: 0.6, failOnNocheck: true });
```

Also: `analyzeSource`, `detectMode`, `stripCommentsAndStrings`,
`formatReport`, `formatMarkdown`. TypeScript declarations included.

## Honest scope

- This is heuristic static analysis, **not a type checker**. It never claims
  your types are correct — run `luau-lsp analyze` / `luau-analyze` for that.
- Require-graph resolution matches modules by basename, because Rojo /
  DataModel requires (`script.Parent.Inventory`) rarely carry file paths.
  Same-named modules in different folders can confuse the plan order
  (scores and coverage are unaffected).
- Coverage counts annotation *slots*, not type quality: `x: any` is
  annotated but penalized separately via the `any` count.
- Interpolated strings and long brackets are handled; exotic syntax may
  still fool the scanner. Issues are advisory except the gates you set.

## License

MIT © Mohammed Alshehri
