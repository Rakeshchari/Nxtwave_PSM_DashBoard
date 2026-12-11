/**
 * Typed entry point to the core engine (pure logic, no I/O). The implementation is the tested Apps Script
 * engine, ported verbatim into engine.generated.js. Rows use the engine's field names (Application_ID, …);
 * src/server/mappers.ts converts between those and database columns.
 */
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain JS module
import * as E from './engine.generated.js';

export type Row = Record<string, any>;
export type Cell = string | number | boolean | null | undefined;
export type Values = Cell[][];

export interface Owner { status: 'MAPPED' | 'UNMAPPED' | 'CONFLICT' | 'NO_PSM'; candidateId: string; name: string; psm: string; psmEmail: string; reason: string }
export interface StudentIndex { byMobile: Record<string, any>; issues: { row: number; type: string; message: string }[] }
export interface Mapping { headerRow: number; mode: 'MULTI' | 'OVERALL' | 'STAGE_STATUS'; stages: { index: number; header: string; stage: string }[]; warnings: string[]; [k: string]: any }
export interface CompanyResult {
  mapping: Mapping; recordsRead: number; recordsIgnored: number; warnings: string[];
  events: Row[]; notifications: Row[]; snapshot: Row[]; unmapped: Row[];
}
export interface Caller { email: string; name: string; role: 'ADMIN' | 'PSM' }

const core = E as any;

export const CONFIG: any = core.CONFIG;
export const clock: { now: () => Date } = core.clock;

export const normalizeMobile: (v: unknown) => { value: string; raw: string; status: '' | 'multiple' | 'missing' | 'invalid' } = core.normalizeMobile;
export const normalizeHeader: (v: unknown) => string = core.normalizeHeader;
export const cellText: (v: unknown) => string = core.cellText;
export const formatTimestamp: (d?: Date) => string = core.formatTimestamp;
export const timestampText: (v: unknown) => string = core.timestampText;
export const toBool: (v: unknown) => boolean = core.toBool;
export const formatId: (prefix: string, n: number) => string = core.formatId;
export const parseIdNumber: (id: unknown, prefix: string) => number = core.parseIdNumber;
export const parseSheetLink: (link: unknown) => { id: string; gid: string } = core.parseSheetLink;
export const stableHash: (s: string) => string = core.stableHash;

export const buildStudentIndex: (rows: Row[]) => StudentIndex = core.buildStudentIndex;
export const resolveOwner: (idx: StudentIndex, mobile: string) => Owner = core.resolveOwner;
export const planAssignmentImport: (values: Values, existing: Row[], users: Row[], now: string, onlyMentor?: string) => any = core.planAssignmentImport;
export const noMobileKey: (identity: string) => string = core.noMobileKey;
export const isNoMobile: (v: unknown) => boolean = core.isNoMobile;
export const planMainSheetImport: (values: Values, linkAt: (r: number, c: number) => string, existing: Row[], nextNum: number, now: string) => any = core.planMainSheetImport;

export const buildAliasIndex: (rows: Row[]) => any = core.buildAliasIndex;
export const resolveMapping: (values: Values, cfg: Row, aliasIdx: any) => Mapping = core.resolveMapping;
export const normalizeRecords: (values: Values, mapping: Mapping) => { records: Row[]; warnings: string[] } = core.normalizeRecords;
export const detectCompanyFormat: (values: Values, cfg: Row, aliasIdx: any) => { sourceType: string; mapping: Mapping } = core.detectCompanyFormat;
export const companyConfigHash: (cfg: Row) => string = core.companyConfigHash;
export const poolHash: (idx: StudentIndex) => string = core.poolHash;

export const processCompany: (input: {
  company: Row; values: Values; snapshotRows: Row[]; studentIndex: StudentIndex; aliasIndex: any; now: string;
  emailEnabled?: boolean; trackOnlyPool?: boolean;
}) => CompanyResult = core.processCompany;

export const buildRuleSet: (rows: Row[]) => any = core.buildRuleSet;
export const classifyApplication: (rs: any, stage: string, status: string) => any = core.classifyApplication;
export const buildDashboardData: (t: Row, caller: Caller, opts?: { viewAs?: string | null }) => any = core.buildDashboardData;
export const buildCandidateHistory: (t: Row, caller: Caller, mobile: string) => any = core.buildCandidateHistory;
export const dashboardScope: (caller: Caller, viewAs?: string | null) => string | null = core.dashboardScope_;
