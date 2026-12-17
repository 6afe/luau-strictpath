export type LuauMode = 'strict' | 'nonstrict' | 'nocheck';
export interface Issue { code: string; severity: 'error' | 'warning' | 'info'; message: string; line: number | null }
export interface ParamInfo { name: string; type: string | null; annotated: boolean; variadic: boolean }
export interface FunctionInfo { name: string; line: number; method: boolean; params: ParamInfo[]; annotatedParams: number; hasReturnType: boolean; returnType: string | null }
export interface FileReport {
  path: string; mode: LuauMode; explicitMode: boolean; lines: number;
  functions: FunctionInfo[]; locals: { total: number; annotated: number; inferred: number };
  typeAliases: { name: string; exported: boolean; line: number }[]; exportedTypes: number;
  anyCount: number; castCount: number; castToAny: number;
  deprecated: { name: string; line: number }[]; requires: string[];
  slots: number; annotatedSlots: number; coverage: number;
  paramCoverage: number; returnCoverage: number; localCoverage: number;
  unannotatedSlots: number; score: number; issues: Issue[];
}
export interface PlanStep { path: string; mode: LuauMode; coverage: number; score: number; effort: number; unannotatedSlots: number; anyCount: number; dependents: number; cycle: boolean; reasons: string[] }
export interface ProjectReport {
  files: FileReport[];
  totals: { files: number; byMode: Record<LuauMode, number>; strictRatio: number; slots: number; annotatedSlots: number; coverage: number; anyCount: number; castToAny: number; exportedTypes: number; score: number };
  plan: PlanStep[];
}
export interface AnalyzeOptions { path?: string; defaultMode?: LuauMode }
export function detectMode(source: string, defaultMode?: LuauMode): { mode: LuauMode; explicit: boolean; line: number | null };
export function stripCommentsAndStrings(source: string): string;
export function analyzeSource(source: string, options?: AnalyzeOptions): FileReport;
export function analyzeProject(files: { path: string; source: string }[] | Record<string, string>, options?: AnalyzeOptions): ProjectReport;
export function compareBaseline(report: ProjectReport, baseline: ProjectReport | ProjectReport['totals'] | { totals: ProjectReport['totals'] }): { regressions: { metric: string; baseline: unknown; current: unknown; message: string }[]; pass: boolean };
export function gate(report: ProjectReport, thresholds?: { minCoverage?: number; minStrictRatio?: number; maxAny?: number; failOnNocheck?: boolean; minScore?: number }): { pass: boolean; failures: string[] };
export function formatReport(report: ProjectReport, options?: { format?: 'text' | 'json'; plan?: boolean; limit?: number }): string;
export function formatMarkdown(report: ProjectReport): string;
