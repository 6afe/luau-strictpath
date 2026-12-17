'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../src/index.cjs');

test('detectMode reads strict/nonstrict/nocheck directives', () => {
  assert.equal(lib.detectMode('--!strict\nlocal x = 1').mode, 'strict');
  assert.equal(lib.detectMode('--!nocheck\nlocal x = 1').mode, 'nocheck');
  assert.equal(lib.detectMode('\n-- comment\n--!nonstrict\n').mode, 'nonstrict');
});
test('detectMode falls back to default and marks implicit', () => {
  const r = lib.detectMode('local x = 1');
  assert.equal(r.mode, 'nonstrict'); assert.equal(r.explicit, false);
  assert.equal(lib.detectMode('local x = 1', 'strict').mode, 'strict');
});
test('directive after code is not honored', () => {
  assert.equal(lib.detectMode('local x = 1\n--!strict').explicit, false);
});
test('comments and strings do not inflate coverage or any-count', () => {
  const src = `--!strict
-- function fake(a: number): string any
local s: string = "function nope(x: any): any"
local t = [[ any function alsoFake(y: number) ]]`;
  const r = lib.analyzeSource(src);
  assert.equal(r.functions.length, 0);
  assert.equal(r.anyCount, 0);
});
test('fully annotated strict module scores high, coverage 1', () => {
  const src = `--!strict
export type Item = { id: string }
local M = {}
function M.get(id: string): Item?
	return nil
end
return M`;
  const r = lib.analyzeSource(src);
  assert.equal(r.coverage, 1);
  assert.equal(r.exportedTypes, 1);
  assert.ok(r.score >= 95, `score ${r.score}`);
});
test('unannotated params and missing return are reported per function', () => {
  const r = lib.analyzeSource('function buy(player, itemId)\n return 1\nend');
  assert.equal(r.paramCoverage, 0);
  assert.equal(r.returnCoverage, 0);
  assert.ok(r.issues.some(i => i.code === 'UNANNOTATED_PARAM' && /player/.test(i.message)));
  assert.ok(r.issues.some(i => i.code === 'MISSING_RETURN_TYPE'));
});
test('method, local function and assigned function forms parse', () => {
  const src = `--!strict
local function helper(a: number): number return a end
local M = {}
function M:method(x: string): boolean return true end
M.other = function(y) return y end`;
  const r = lib.analyzeSource(src);
  assert.equal(r.functions.length, 3);
  assert.equal(r.functions.find(f => f.name === 'M:method').method, true);
  assert.equal(r.functions.find(f => f.name === 'M.other').params[0].annotated, false);
});
test('nested table/function types in params split correctly', () => {
  const r = lib.analyzeSource('--!strict\nfunction f(cb: (number, string) -> boolean, opts: { a: number, b: string }): void end');
  assert.equal(r.functions[0].params.length, 2);
  assert.equal(r.functions[0].annotatedParams, 2);
  assert.equal(r.functions[0].hasReturnType, true);
});
test('variadic annotation counts', () => {
  const r = lib.analyzeSource('--!strict\nfunction f(...: number): number return 1 end');
  assert.equal(r.functions[0].params[0].variadic, true);
  assert.equal(r.functions[0].params[0].annotated, true);
});
test('any and :: any casts are counted and penalized', () => {
  const r = lib.analyzeSource('--!strict\nlocal x: any = (y :: any)\nlocal z = w :: number');
  assert.equal(r.anyCount, 2);
  assert.equal(r.castToAny, 1);
  assert.equal(r.castCount, 2);
  assert.ok(r.issues.some(i => i.code === 'CAST_TO_ANY'));
});
test('deprecated wait/spawn/delay flagged, task.wait is not', () => {
  const r = lib.analyzeSource('wait(1)\ntask.wait(1)\nspawn(function() end)\nobj:delay(1)');
  assert.deepEqual(r.deprecated.map(d => d.name).sort(), ['spawn', 'wait']);
});
test('nocheck is an error issue and scores low', () => {
  const r = lib.analyzeSource('--!nocheck\nfunction f(a) return a end');
  assert.ok(r.issues.some(i => i.code === 'NOCHECK' && i.severity === 'error'));
  assert.ok(r.score < 30);
});
test('locals: annotated vs not, local function excluded', () => {
  const r = lib.analyzeSource('--!strict\nlocal a: number = 1\nlocal b, c: string = 2, "x"\nlocal function f() end');
  assert.equal(r.locals.total, 3);
  assert.equal(r.locals.annotated, 2);
});
test('requires extracted from string and DataModel forms', () => {
  const r = lib.analyzeSource('local A = require("./Inventory")\nlocal B = require(script.Parent.Shop)\n-- require("Fake")');
  assert.ok(r.requires.includes('./Inventory'));
  assert.ok(r.requires.some(x => x.endsWith('Shop')));
});
test('analyzeProject totals, modes and coverage', () => {
  const p = lib.analyzeProject([
    { path: 'A.luau', source: '--!strict\nfunction f(a: number): number return a end' },
    { path: 'B.luau', source: 'function g(a) return a end' },
  ]);
  assert.equal(p.totals.files, 2);
  assert.equal(p.totals.byMode.strict, 1);
  assert.equal(p.totals.strictRatio, 0.5);
  assert.ok(p.totals.coverage > 0 && p.totals.coverage < 1);
});
test('migration plan puts dependencies before dependents', () => {
  const p = lib.analyzeProject({
    'Shop.luau': 'local I = require(script.Parent.Inventory)\nfunction buy(p) return p end',
    'Inventory.luau': 'function add(a) return a end',
  });
  assert.equal(p.plan[0].path, 'Inventory.luau');
  assert.equal(p.plan[0].dependents, 1);
  assert.match(p.plan[1].reasons.join(' '), /strict/);
});
test('migration plan handles require cycles without hanging', () => {
  const p = lib.analyzeProject({
    'A.luau': 'local B = require(script.Parent.B)\nfunction f(a) return a end',
    'B.luau': 'local A = require(script.Parent.A)\nfunction g(a) return a end',
  });
  assert.equal(p.plan.length, 2);
  assert.ok(p.plan.some(s => s.cycle));
});
test('fully strict project has empty plan', () => {
  const p = lib.analyzeProject({ 'A.luau': '--!strict\nlocal x: number = 1\nfunction f(a: number): number return a end' });
  assert.equal(p.plan.length, 0);
});
test('gate thresholds', () => {
  const p = lib.analyzeProject({ 'A.luau': 'function f(a: any) return a end' });
  assert.equal(lib.gate(p, {}).pass, true);
  assert.equal(lib.gate(p, { minCoverage: 0.9 }).pass, false);
  assert.equal(lib.gate(p, { maxAny: 0 }).pass, false);
  assert.equal(lib.gate(p, { minStrictRatio: 0.5 }).pass, false);
});
test('baseline comparison catches regressions only', () => {
  const before = lib.analyzeProject({ 'A.luau': '--!strict\nfunction f(a: number): number return a end' });
  const after = lib.analyzeProject({ 'A.luau': '--!nocheck\nfunction f(a: any) return a end' });
  const cmp = lib.compareBaseline(after, { totals: before.totals });
  assert.equal(cmp.pass, false);
  assert.ok(cmp.regressions.length >= 3);
  assert.equal(lib.compareBaseline(before, { totals: before.totals }).pass, true);
});
test('formatters produce text, markdown and JSON', () => {
  const p = lib.analyzeProject({ 'A.luau': 'function f(a) return a end' });
  assert.match(lib.formatReport(p, { plan: true }), /Migration plan/);
  assert.match(lib.formatMarkdown(p), /\| File \|/);
  assert.equal(JSON.parse(lib.formatReport(p, { format: 'json' })).totals.files, 1);
});
test('empty source does not crash', () => {
  const r = lib.analyzeSource('');
  assert.equal(r.coverage, 1);
  assert.equal(r.functions.length, 0);
});

test('table return type annotation is recognized', () => {
  const r = lib.analyzeSource('--!strict\nfunction f(items: { number }): { number } return items end');
  assert.equal(r.functions[0].hasReturnType, true);
  assert.equal(r.coverage, 1);
});
