'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const path = require('node:path');
const cli = path.join(__dirname, '..', 'bin', 'cli.cjs');
const examples = path.join(__dirname, '..', 'examples', 'src');
test('CLI reports on example project', () => {
  const out = execFileSync(process.execPath, [cli, examples, '--plan'], { encoding: 'utf8' });
  assert.match(out, /Luau strict-path report/);
  assert.match(out, /Migration plan/);
});
test('CLI gate failure exits 1', () => {
  const r = spawnSync(process.execPath, [cli, examples, '--min-strict', '1'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Gate failed/);
});
test('CLI JSON output parses', () => {
  const out = execFileSync(process.execPath, [cli, examples, '--json'], { encoding: 'utf8' });
  assert.equal(JSON.parse(out).totals.files, 2);
});
test('ESM entry exposes named exports', async () => {
  const m = await import('../src/index.mjs');
  assert.equal(typeof m.analyzeProject, 'function');
  assert.equal(typeof m.default.gate, 'function');
});
