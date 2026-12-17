'use strict';
/**
 * luau-strictpath — type-coverage and --!strict migration analysis for Luau.
 * Heuristic static analysis (not a type checker): comments and string
 * literals are blanked out before scanning so annotations mentioned in
 * prose never inflate coverage.
 */

const MODES = ['strict', 'nonstrict', 'nocheck'];

/** Detect the `--!strict|nonstrict|nocheck` directive (must lead the file). */
function detectMode(source, defaultMode = 'nonstrict') {
  const lines = String(source).split(/\r?\n/);
  for (let i = 0; i < Math.min(lines.length, 5); i++) {
    const m = lines[i].match(/^\s*--!(strict|nonstrict|nocheck)\b/);
    if (m) return { mode: m[1], explicit: true, line: i + 1 };
    if (lines[i].trim() !== '' && !lines[i].trim().startsWith('--')) break;
  }
  return { mode: MODES.includes(defaultMode) ? defaultMode : 'nonstrict', explicit: false, line: null };
}

/** Blank comments and strings, preserving length and newlines. */
function stripCommentsAndStrings(source) {
  const s = String(source);
  const out = s.split('');
  const blank = (a, b) => { for (let i = a; i < b; i++) if (out[i] !== '\n') out[i] = ' '; };
  let i = 0;
  while (i < s.length) {
    // Long comment / long string: --[[ ]] , --[==[ ]==], [[ ]], [==[ ]==]
    const long = s.slice(i).match(/^(--)?\[(=*)\[/);
    if (long && (long[1] || true)) {
      // A bare `[[` is a long string; `--[[` a long comment. But `a[[1]]`
      // indexing also contains `[[` — only treat as long bracket when the
      // previous non-space char cannot end an expression.
      const prev = s.slice(0, i).replace(/\s+$/, '').slice(-1);
      const isComment = !!long[1];
      if (isComment || !/[\w)\]}"']/.test(prev)) {
        const close = ']' + long[2] + ']';
        const end = s.indexOf(close, i + long[0].length);
        const stop = end === -1 ? s.length : end + close.length;
        blank(i, stop); i = stop; continue;
      }
    }
    if (s.startsWith('--', i)) { // line comment
      let end = s.indexOf('\n', i); if (end === -1) end = s.length;
      blank(i, end); i = end; continue;
    }
    const q = s[i];
    if (q === '"' || q === "'" || q === '`') { // quoted / interpolated string
      let j = i + 1;
      while (j < s.length) {
        if (s[j] === '\\') { j += 2; continue; }
        if (q === '`' && s[j] === '{') { // interpolation: keep code, blank text parts roughly
          // Blank from opening backtick to `{`, then resume normal scanning
          // inside the braces; the closing backtick is handled as a new string.
          blank(i, j + 1); i = j + 1; break;
        }
        if (s[j] === q || s[j] === '\n') { blank(i, Math.min(j + 1, s.length)); i = j + 1; break; }
        j++;
      }
      if (j >= s.length) { blank(i, s.length); i = s.length; }
      continue;
    }
    i++;
  }
  return out.join('');
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index; i++) if (text[i] === '\n') line++;
  return line;
}

/** Split on commas that are not nested in (), {}, [], <>. */
function splitTopLevel(text) {
  const parts = []; let depth = 0; let cur = '';
  for (const ch of text) {
    if ('({[<'.includes(ch)) depth++;
    else if (')}]>' .includes(ch)) depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; }
    else cur += ch;
  }
  if (cur.trim() !== '') parts.push(cur);
  return parts.map(p => p.trim()).filter(Boolean);
}

/** Index of a top-level single `:` (annotation), ignoring `::` casts. */
function annotationColon(text) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if ('({[<'.includes(ch)) depth++;
    else if (')}]>' .includes(ch)) depth = Math.max(0, depth - 1);
    else if (ch === ':' && depth === 0) {
      if (text[i + 1] === ':' || text[i - 1] === ':') continue;
      return i;
    }
  }
  return -1;
}

function parseParams(paramText) {
  if (!paramText.trim()) return [];
  return splitTopLevel(paramText).map(raw => {
    const colon = annotationColon(raw);
    const name = (colon === -1 ? raw : raw.slice(0, colon)).trim();
    const type = colon === -1 ? null : raw.slice(colon + 1).trim();
    return { name, type, annotated: colon !== -1, variadic: name === '...' };
  });
}

function findFunctions(code) {
  const fns = [];
  const re = /\bfunction\s*([A-Za-z_][\w.:]*)?\s*\(/g;
  let m;
  while ((m = re.exec(code)) !== null) {
    const open = re.lastIndex - 1;
    let depth = 0; let close = -1;
    for (let i = open; i < code.length; i++) {
      if (code[i] === '(') depth++;
      else if (code[i] === ')') { depth--; if (depth === 0) { close = i; break; } }
    }
    if (close === -1) continue;
    const params = parseParams(code.slice(open + 1, close));
    // Return annotation: optional `: Type` (or `: (A, B)`) right after `)`.
    const after = code.slice(close + 1, close + 120);
    const ret = after.match(/^\s*:\s*(\([^\n)]*\)|[^\n]+?)(?=\n|\s*$)/);
    let name = m[1] || null;
    if (!name) { // `local x = function(` / `x.y = function(`
      const before = code.slice(Math.max(0, m.index - 80), m.index);
      const assign = before.match(/([A-Za-z_][\w.:]*)\s*=\s*$/);
      if (assign) name = assign[1];
    }
    fns.push({
      name: name || '(anonymous)',
      line: lineOf(code, m.index),
      method: !!name && name.includes(':'),
      params,
      annotatedParams: params.filter(p => p.annotated).length,
      hasReturnType: !!ret,
      returnType: ret ? ret[1].trim() : null,
    });
    re.lastIndex = close + 1;
  }
  return fns;
}

function findLocals(code) {
  let total = 0; let annotated = 0; let inferred = 0; const names = [];
  const re = /(^|\n)\s*local\s+(?!function\b|type\b)([^\n]+)/g;
  let m;
  while ((m = re.exec(code)) !== null) {
    // Split `a: T, b = expr` at the top-level assignment `=` (not `==`).
    const rest = m[2];
    let depth = 0; let eq = -1;
    for (let i = 0; i < rest.length; i++) {
      if ('({[<'.includes(rest[i])) depth++;
      else if (')}]>' .includes(rest[i])) depth = Math.max(0, depth - 1);
      else if (rest[i] === '=' && depth === 0 && rest[i + 1] !== '=' && rest[i - 1] !== '=') { eq = i; break; }
    }
    const hasInit = eq !== -1 && rest.slice(eq + 1).trim() !== '';
    const decl = eq === -1 ? rest : rest.slice(0, eq);
    for (const part of splitTopLevel(decl)) {
      const colon = annotationColon(part);
      const name = (colon === -1 ? part : part.slice(0, colon)).trim();
      if (!/^[A-Za-z_]\w*$/.test(name)) continue;
      total++;
      // In --!strict, `local M = {}` is inferred; only a bare `local x`
      // (nil, widening to any) is a genuine coverage hole.
      if (colon !== -1) annotated++; else if (hasInit) inferred++;
      names.push({ name, annotated: colon !== -1, inferred: colon === -1 && hasInit, line: lineOf(code, m.index) });
    }
  }
  return { total, annotated, inferred, names };
}

function extractRequires(source) {
  const reqs = [];
  const code = stripCommentsAndStrings(source);
  // String requires are blanked in `code`, so scan the original for those,
  // and the stripped code for DataModel-style requires.
  for (const m of String(source).matchAll(/\brequire\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g)) reqs.push(m[1]);
  for (const m of code.matchAll(/\brequire\s*\(\s*([A-Za-z_][\w.]*)\s*\)/g)) reqs.push(m[1]);
  return [...new Set(reqs)];
}

const DEPRECATED = ['wait', 'spawn', 'delay'];

function analyzeSource(source, options = {}) {
  const path = options.path || '(source)';
  const { mode, explicit } = detectMode(source, options.defaultMode);
  const code = stripCommentsAndStrings(source);
  const functions = findFunctions(code);
  const locals = findLocals(code);
  const typeAliases = [...code.matchAll(/\b(export\s+)?type\s+([A-Za-z_]\w*)\s*(<[^>]*>)?\s*=/g)]
    .map(m => ({ name: m[2], exported: !!m[1], line: lineOf(code, m.index) }));
  const anyCount = (code.match(/\bany\b/g) || []).length;
  const castCount = (code.match(/::/g) || []).length;
  const castToAny = (code.match(/::\s*any\b/g) || []).length;
  const deprecated = DEPRECATED.flatMap(name =>
    [...code.matchAll(new RegExp(`(?<![\\w.:])${name}\\s*\\(`, 'g'))]
      .map(m => ({ name, line: lineOf(code, m.index) })));
  const requires = extractRequires(source);

  const paramSlots = functions.reduce((n, f) => n + f.params.length, 0);
  const annotatedParams = functions.reduce((n, f) => n + f.annotatedParams, 0);
  const returnSlots = functions.length;
  const annotatedReturns = functions.filter(f => f.hasReturnType).length;
  const localSlots = locals.total - locals.inferred;
  const slots = paramSlots + returnSlots + localSlots;
  const annotatedSlots = annotatedParams + annotatedReturns + locals.annotated;
  const coverage = slots === 0 ? 1 : annotatedSlots / slots;

  const issues = [];
  const add = (codeName, severity, message, line) => issues.push({ code: codeName, severity, message, line: line ?? null });
  if (mode === 'nocheck') add('NOCHECK', 'error', 'File opts out of type checking with --!nocheck');
  if (!explicit) add('IMPLICIT_MODE', 'warning', `No mode directive; treated as --!${mode} (project default)`);
  else if (mode === 'nonstrict') add('NONSTRICT', 'warning', 'File is --!nonstrict; unannotated values fall back to any');
  for (const f of functions) {
    const missing = f.params.filter(p => !p.annotated).map(p => p.name);
    if (missing.length) add('UNANNOTATED_PARAM', mode === 'strict' ? 'warning' : 'info',
      `${f.name}(${missing.join(', ')}) missing parameter annotation(s)`, f.line);
    if (!f.hasReturnType) add('MISSING_RETURN_TYPE', 'info', `${f.name} has no return type annotation`, f.line);
  }
  if (anyCount) add('ANY_TYPE', 'warning', `${anyCount} use(s) of \`any\` erase type information`);
  if (castToAny) add('CAST_TO_ANY', 'warning', `${castToAny} cast(s) to \`any\` (:: any)`);
  for (const d of deprecated) add('DEPRECATED_GLOBAL', 'warning',
    `Deprecated global ${d.name}() — prefer task.${d.name === 'wait' ? 'wait' : d.name === 'spawn' ? 'spawn' : 'delay'}`, d.line);
  const returnsTable = /\breturn\s*\{/.test(code) || /\breturn\s+[A-Za-z_]\w*\s*$/.test(code.trim());
  if (returnsTable && functions.length > 0 && !typeAliases.some(t => t.exported))
    add('NO_EXPORTED_TYPE', 'info', 'Module returns a value but exports no type for callers');

  // Readiness: coverage dominates; mode and any-usage adjust.
  let score = coverage * 70 + (mode === 'strict' ? 30 : mode === 'nonstrict' ? 10 : 0);
  score -= Math.min(20, anyCount * 2 + castToAny * 3);
  score = Math.max(0, Math.min(100, Math.round(score)));

  return {
    path, mode, explicitMode: explicit,
    lines: String(source).split(/\r?\n/).length,
    functions, locals: { total: locals.total, annotated: locals.annotated, inferred: locals.inferred },
    typeAliases, exportedTypes: typeAliases.filter(t => t.exported).length,
    anyCount, castCount, castToAny, deprecated, requires,
    slots, annotatedSlots, coverage: round4(coverage),
    paramCoverage: paramSlots ? round4(annotatedParams / paramSlots) : 1,
    returnCoverage: returnSlots ? round4(annotatedReturns / returnSlots) : 1,
    localCoverage: locals.total ? round4((locals.annotated + locals.inferred) / locals.total) : 1,
    unannotatedSlots: slots - annotatedSlots,
    score, issues,
  };
}

function round4(n) { return Math.round(n * 10000) / 10000; }
function moduleKey(p) {
  return String(p).replace(/\\/g, '/').split('/').pop()
    .replace(/\.(luau|lua)$/i, '').replace(/\.server$|\.client$/i, '').toLowerCase();
}
function requireKey(req) {
  return String(req).replace(/\\/g, '/').split(/[/.]/).filter(Boolean).pop()?.toLowerCase() || '';
}

/**
 * Analyze a project. `files` is an array of {path, source} or a
 * {path: source} map. Returns totals plus a leaf-first migration plan:
 * modules nobody depends on (or that depend on nothing) migrate first,
 * because strict types ripple from dependencies to callers.
 */
function analyzeProject(files, options = {}) {
  const list = Array.isArray(files)
    ? files
    : Object.entries(files || {}).map(([path, source]) => ({ path, source }));
  const reports = list.map(f => analyzeSource(f.source, { ...options, path: f.path }));
  const byMode = { strict: 0, nonstrict: 0, nocheck: 0 };
  for (const r of reports) byMode[r.mode]++;
  const slots = reports.reduce((n, r) => n + r.slots, 0);
  const annotated = reports.reduce((n, r) => n + r.annotatedSlots, 0);

  // Dependency graph by module basename (Rojo/DataModel requires rarely
  // carry full paths, so basename matching is the honest heuristic).
  const byKey = new Map(reports.map(r => [moduleKey(r.path), r]));
  const deps = new Map(); const fanIn = new Map(reports.map(r => [r.path, 0]));
  for (const r of reports) {
    const resolved = [...new Set(r.requires.map(requireKey))]
      .map(k => byKey.get(k)).filter(d => d && d.path !== r.path);
    deps.set(r.path, resolved.map(d => d.path));
    for (const d of resolved) fanIn.set(d.path, fanIn.get(d.path) + 1);
  }
  // Kahn topological sort (dependencies first); cycles broken by effort.
  const remaining = new Map(reports.map(r => [r.path, r]));
  const done = new Set(); const plan = [];
  const effort = r => r.unannotatedSlots + r.anyCount * 2 + r.castToAny * 3 + (r.mode === 'nocheck' ? 10 : 0);
  while (remaining.size) {
    const ready = [...remaining.values()]
      .filter(r => deps.get(r.path).every(d => done.has(d) || !remaining.has(d)));
    const pool = (ready.length ? ready : [...remaining.values()])
      .sort((a, b) => effort(a) - effort(b) || fanIn.get(b.path) - fanIn.get(a.path));
    const next = pool[0];
    remaining.delete(next.path); done.add(next.path);
    if (next.mode !== 'strict' || next.coverage < 1 || next.anyCount > 0) {
      plan.push({
        path: next.path, mode: next.mode, coverage: next.coverage, score: next.score,
        effort: effort(next), unannotatedSlots: next.unannotatedSlots,
        anyCount: next.anyCount, dependents: fanIn.get(next.path),
        cycle: ready.length === 0,
        reasons: [
          ...(next.mode !== 'strict' ? [`flip to --!strict (currently ${next.mode})`] : []),
          ...(next.unannotatedSlots ? [`annotate ${next.unannotatedSlots} slot(s)`] : []),
          ...(next.anyCount ? [`replace ${next.anyCount} \`any\` use(s)`] : []),
          ...(fanIn.get(next.path) ? [`${fanIn.get(next.path)} dependent(s) gain types from this module`] : []),
        ],
      });
    }
  }

  return {
    files: reports,
    totals: {
      files: reports.length, byMode,
      strictRatio: reports.length ? round4(byMode.strict / reports.length) : 1,
      slots, annotatedSlots: annotated,
      coverage: slots ? round4(annotated / slots) : 1,
      anyCount: reports.reduce((n, r) => n + r.anyCount, 0),
      castToAny: reports.reduce((n, r) => n + r.castToAny, 0),
      exportedTypes: reports.reduce((n, r) => n + r.exportedTypes, 0),
      score: reports.length ? Math.round(reports.reduce((n, r) => n + r.score, 0) / reports.length) : 100,
    },
    plan,
  };
}

/** Compare a report against a saved baseline; list regressions only. */
function compareBaseline(report, baseline) {
  const cur = report.totals; const base = baseline.totals || baseline;
  const regressions = [];
  const check = (metric, worse, fmt) => { if (worse) regressions.push({ metric, baseline: base[metric], current: cur[metric], message: fmt }); };
  check('coverage', cur.coverage < (base.coverage ?? 0) - 1e-9,
    `coverage dropped ${(base.coverage * 100).toFixed(1)}% -> ${(cur.coverage * 100).toFixed(1)}%`);
  check('strictRatio', cur.strictRatio < (base.strictRatio ?? 0) - 1e-9,
    `strict ratio dropped ${(base.strictRatio * 100).toFixed(1)}% -> ${(cur.strictRatio * 100).toFixed(1)}%`);
  check('anyCount', cur.anyCount > (base.anyCount ?? 0),
    `\`any\` uses rose ${base.anyCount} -> ${cur.anyCount}`);
  const baseNocheck = base.byMode?.nocheck ?? 0;
  if (cur.byMode.nocheck > baseNocheck)
    regressions.push({ metric: 'nocheck', baseline: baseNocheck, current: cur.byMode.nocheck,
      message: `--!nocheck files rose ${baseNocheck} -> ${cur.byMode.nocheck}` });
  return { regressions, pass: regressions.length === 0 };
}

/** CI gate. Thresholds are all optional. */
function gate(report, thresholds = {}) {
  const t = report.totals; const failures = [];
  if (thresholds.minCoverage != null && t.coverage < thresholds.minCoverage)
    failures.push(`coverage ${(t.coverage * 100).toFixed(1)}% < ${(thresholds.minCoverage * 100).toFixed(1)}%`);
  if (thresholds.minStrictRatio != null && t.strictRatio < thresholds.minStrictRatio)
    failures.push(`strict ratio ${(t.strictRatio * 100).toFixed(1)}% < ${(thresholds.minStrictRatio * 100).toFixed(1)}%`);
  if (thresholds.maxAny != null && t.anyCount > thresholds.maxAny)
    failures.push(`any uses ${t.anyCount} > ${thresholds.maxAny}`);
  if (thresholds.failOnNocheck && t.byMode.nocheck > 0)
    failures.push(`${t.byMode.nocheck} file(s) use --!nocheck`);
  if (thresholds.minScore != null && t.score < thresholds.minScore)
    failures.push(`score ${t.score} < ${thresholds.minScore}`);
  return { pass: failures.length === 0, failures };
}

function pct(n) { return `${(n * 100).toFixed(1)}%`; }

function formatReport(report, options = {}) {
  if (options.format === 'json') return JSON.stringify(report, null, 2);
  const t = report.totals; const lines = [];
  lines.push(`Luau strict-path report — ${t.files} file(s), score ${t.score}/100`);
  lines.push(`Modes: strict ${t.byMode.strict}, nonstrict ${t.byMode.nonstrict}, nocheck ${t.byMode.nocheck} (strict ${pct(t.strictRatio)})`);
  lines.push(`Annotation coverage: ${pct(t.coverage)} (${t.annotatedSlots}/${t.slots} slots), any: ${t.anyCount}, exported types: ${t.exportedTypes}`);
  const worst = [...report.files].sort((a, b) => a.score - b.score).slice(0, options.limit ?? 10);
  if (worst.length) {
    lines.push('', 'Lowest-scoring files:');
    for (const f of worst) lines.push(`  ${String(f.score).padStart(3)}  ${f.path}  [${f.mode}] coverage ${pct(f.coverage)} any ${f.anyCount}`);
  }
  if (options.plan && report.plan.length) {
    lines.push('', 'Migration plan (dependencies first, cheapest first):');
    report.plan.forEach((p, i) => lines.push(`  ${i + 1}. ${p.path} — effort ~${p.effort}: ${p.reasons.join('; ')}`));
  }
  return lines.join('\n');
}

function formatMarkdown(report) {
  const t = report.totals;
  const rows = [...report.files].sort((a, b) => a.score - b.score)
    .map(f => `| ${f.path} | ${f.mode} | ${pct(f.coverage)} | ${f.anyCount} | ${f.score} |`).join('\n');
  const plan = report.plan.map((p, i) => `${i + 1}. \`${p.path}\` — effort ~${p.effort}: ${p.reasons.join('; ')}`).join('\n');
  return `## Luau strict-path report\n\nScore **${t.score}/100** · coverage **${pct(t.coverage)}** · strict **${t.byMode.strict}/${t.files}** · \`any\` **${t.anyCount}**\n\n| File | Mode | Coverage | any | Score |\n|---|---|---|---|---|\n${rows}\n\n### Migration plan\n\n${plan || 'Nothing to migrate. 🎉'}\n`;
}

module.exports = { detectMode, stripCommentsAndStrings, analyzeSource, analyzeProject, compareBaseline, gate, formatReport, formatMarkdown };
