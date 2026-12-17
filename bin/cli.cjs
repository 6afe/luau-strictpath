#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { analyzeProject, compareBaseline, gate, formatReport, formatMarkdown } = require('../src/core.cjs');

const HELP = `luau-strictpath — Luau type-coverage & --!strict migration analyzer

Usage: luau-strictpath [paths...] [options]
  Paths are .luau/.lua files or directories (default: current directory).

Options:
  --json                  Machine-readable report
  --md                    Markdown report (for PR comments)
  --plan                  Include the dependency-first migration plan
  --min-coverage <0-1>    Fail if annotation coverage is below this
  --min-strict <0-1>      Fail if the --!strict file ratio is below this
  --max-any <n>           Fail if \`any\` uses exceed n
  --min-score <0-100>     Fail if the project score is below this
  --fail-on-nocheck       Fail if any file uses --!nocheck
  --default-mode <mode>   Mode for files without a directive (strict|nonstrict|nocheck)
  --baseline <file>       Fail on regressions vs a saved baseline JSON
  --write-baseline <file> Save current totals as a baseline JSON
  -h, --help              This help

Exit codes: 0 pass, 1 gate/baseline failure, 2 usage or IO error.
Note: this measures coverage and migration readiness; run luau-lsp analyze
for actual type errors.`;

function parseArgs(argv) {
  const opts = { paths: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i]; };
    switch (a) {
      case '-h': case '--help': opts.help = true; break;
      case '--json': opts.json = true; break;
      case '--md': opts.md = true; break;
      case '--plan': opts.plan = true; break;
      case '--fail-on-nocheck': opts.failOnNocheck = true; break;
      case '--min-coverage': opts.minCoverage = Number(next()); break;
      case '--min-strict': opts.minStrictRatio = Number(next()); break;
      case '--max-any': opts.maxAny = Number(next()); break;
      case '--min-score': opts.minScore = Number(next()); break;
      case '--default-mode': opts.defaultMode = next(); break;
      case '--baseline': opts.baseline = next(); break;
      case '--write-baseline': opts.writeBaseline = next(); break;
      default:
        if (a.startsWith('-')) throw new Error(`unknown option: ${a}`);
        opts.paths.push(a);
    }
  }
  return opts;
}

function collect(target, out) {
  const stat = fs.statSync(target);
  if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
      if (['node_modules', '.git'].includes(entry.name)) continue;
      collect(path.join(target, entry.name), out);
    }
  } else if (/\.(luau|lua)$/i.test(target)) out.push(target);
}

function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); }
  catch (e) { console.error(e.message + '\n\n' + HELP); process.exit(2); }
  if (opts.help) { console.log(HELP); return; }
  const targets = opts.paths.length ? opts.paths : ['.'];
  const files = [];
  try {
    for (const t of targets) collect(t, files);
  } catch (e) { console.error(`error: ${e.message}`); process.exit(2); }
  if (!files.length) { console.error('error: no .luau/.lua files found'); process.exit(2); }
  const report = analyzeProject(
    files.map(f => ({ path: f, source: fs.readFileSync(f, 'utf8') })),
    { defaultMode: opts.defaultMode });

  if (opts.writeBaseline) {
    fs.writeFileSync(opts.writeBaseline, JSON.stringify({ totals: report.totals }, null, 2) + '\n');
    console.error(`baseline written to ${opts.writeBaseline}`);
  }
  console.log(opts.json ? formatReport(report, { format: 'json' })
    : opts.md ? formatMarkdown(report)
    : formatReport(report, { plan: opts.plan }));

  const failures = [...gate(report, opts).failures];
  if (opts.baseline) {
    let baseline;
    try { baseline = JSON.parse(fs.readFileSync(opts.baseline, 'utf8')); }
    catch (e) { console.error(`error: cannot read baseline: ${e.message}`); process.exit(2); }
    failures.push(...compareBaseline(report, baseline).regressions.map(r => `regression: ${r.message}`));
  }
  if (failures.length) {
    console.error('\nGate failed:\n' + failures.map(f => `  - ${f}`).join('\n'));
    process.exit(1);
  }
}
main();
