/** Sparade interna schemautkast. Inga elevlistor, sessioner eller körningstillstånd i lagringskontraktet. */
import { SCHEMA_LIMITS, SchemaContractError, parseSchemaForslag, parseSchemaKontroll, parseSchemaVillkor, type SchemaForslag,
  type SchemaKontroll, type SchemaPeriod, type SchemaPlacement, type SchemaVillkor } from './schema-contract.ts';
import type { SchemaMedveten } from './schema-utkast.ts';
import type { SchemaAktivitetsTyp } from './schema-aktiviteter.ts';
import { parseSchemaDatumAndringar, type SchemaDatumAndring } from './schema-datum.ts';
import { parseSchemaDateradAktivitetInput, parseSchemaDateradeAktiviteter, type SchemaDateradAktivitet, type SchemaDateradAktivitetInput } from './schema-daterad-aktivitet.ts';

export const SCHEMA_DRAFT_VERSION = 1 as const;
export const SCHEMA_DRAFT_BYTES = 8 * 1024 * 1024;
export const SCHEMA_DRAFT_REASONS = ['schema_draft_invalid', 'schema_draft_too_large', 'schema_draft_version', 'schema_draft_conflict',
  'schema_draft_command_conflict', 'schema_draft_source_changed', 'schema_preview_outdated', 'schema_draft_not_found'] as const;
export type SchemaDraftReason = typeof SCHEMA_DRAFT_REASONS[number];
export class SchemaDraftError extends TypeError {
  public reason: SchemaDraftReason;
  constructor(reason: SchemaDraftReason = 'schema_draft_invalid') { super(reason); this.name = 'SchemaDraftError'; this.reason = reason; }
}
export type SchemaDraftScope = { contractVersion: typeof SCHEMA_DRAFT_VERSION; unitId: string; schoolYear: number; period: SchemaPeriod };
/** Datumdelen sparas som explicit undantag; en läsare måste dessutom använda datummodellens kontroll. */
export type SchemaDraftDatedOverride = SchemaDatumAndring;
export type SchemaDraftSave = SchemaDraftScope & { commandId: string; draftId: string | null; expectedRevision: number; name: string;
  basisVillkor: SchemaVillkor | null; workingVillkor: SchemaVillkor; grundFingerprint: string | null; placements: SchemaPlacement[]; locks: SchemaPlacement[];
  /** Förslagets fulla underlagsfingeravtryck vid ett uttryckligt val av ett beräknat schema. */
  forslagFingerprint?: string;
  /** Kalenderprojektionen som visades tillsammans med förslaget. */
  forslagKalenderHash?: string;
  datedActivities?: SchemaDateradAktivitet[];
  datedActivityDefinitions?: SchemaDateradAktivitetInput[];
  intentional: SchemaMedveten[]; datedOverrides: SchemaDraftDatedOverride[]; activityTypes: SchemaAktivitetsTyp[] };
export type SchemaDraftStatusRequest = SchemaDraftScope & { commandId: string; draftId: string | null };
export type SchemaDraftResetRequest = SchemaDraftScope & { commandId: string; draftId: string; expectedRevision: number; action: 'clear' | 'undo' };
export type SchemaDraftRefreshRequest = SchemaDraftScope & { commandId: string; draftId: string; expectedRevision: number; contentHash: string;
  action: 'preview' | 'apply'; repair?: true; reviewHash?: string };
export type SchemaRepairReview = {
  unchanged: number; moves: number; locks: number; exams: number;
  changes: { lesson: string; title: string; before: string; after: string; reason: string }[];
  blockers: { date: string | null; title: string; reason: string; action: string; lessonIds: string[] }[];
  reviewHash: string | null; current?: true;
};
export type SchemaDraftRefreshPreviewReply = SchemaDraftScope & { ready: true; draftId: string; revision: number; contentHash: string; repair?: SchemaRepairReview };
export type SchemaDraftRefreshConflict = { date: string; lessonIds: string[] };
export const SCHEMA_DRAFT_REFRESH_CONFLICT_LIMIT = 20;
export type SchemaDraftLessonSource = { lesson: string; ref: string; term: 'ht' | 'vt' | null; ordinal: number };
export type SchemaDraftSource = { planId: string | null; planRevision: number; calendarVersionId: string | null; calendarVersion: number | null;
  lessonSources: SchemaDraftLessonSource[]; digest: string };
export type SchemaDraftDocument = { documentVersion: 1; base: SchemaForslag | null; basisVillkor: SchemaVillkor | null; workingVillkor: SchemaVillkor;
  placements: SchemaPlacement[]; locks: SchemaPlacement[]; intentional: SchemaMedveten[]; datedOverrides: SchemaDraftDatedOverride[];
  datedActivities?: SchemaDateradAktivitet[];
  datedActivityDefinitions?: SchemaDateradAktivitetInput[];
  activityTypes: SchemaAktivitetsTyp[]; control: SchemaKontroll | null; requiresRecalculation: boolean; source: SchemaDraftSource };
export type SchemaDraft = SchemaDraftDocument & { id: string; name: string; revision: number; savedAt: string; contentHash: string; sourceHash: string; stale: boolean; resetUndoRevision?: number; refreshEligible?: boolean };
export type SchemaDraftReceipt = { commandId: string; draftId: string; revision: number; requestHash: string; contentHash: string; savedAt: string; replayed: boolean };
export type SchemaDraftReadReply = SchemaDraftScope & { draft: SchemaDraft | null };
export type SchemaDraftSaveReply = SchemaDraftScope & { draft: SchemaDraft; receipt: SchemaDraftReceipt };
export type SchemaDraftStatusReply = SchemaDraftScope & { state: 'not_found' | 'completed'; found: boolean; receipt: SchemaDraftReceipt | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const HASH = /^sha256:[0-9a-f]{64}$/u, FP = /^[0-9a-f]{28}$/u;
const DOCUMENT_KEYS = ['documentVersion', 'base', 'basisVillkor', 'workingVillkor', 'placements', 'locks', 'intentional', 'datedOverrides',
  'activityTypes', 'control', 'requiresRecalculation', 'source'];
const invalid = (): never => { throw new SchemaDraftError(); };
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid();
const keys = (r: Record<string, unknown>, allowed: string[], required = allowed): void => {
  if (Object.keys(r).some(k => !allowed.includes(k)) || required.some(k => !Object.hasOwn(r, k))) invalid();
};
const uuid = (value: unknown): string => typeof value === 'string' && UUID.test(value) ? value : invalid();
const hash = (value: unknown): string => typeof value === 'string' && HASH.test(value) ? value : invalid();
const fingerprint = (value: unknown): string => typeof value === 'string' && FP.test(value) ? value : invalid();
const integer = (value: unknown, min: number, max: number): number => typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : invalid();
const text = (value: unknown, max: number): string => typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value ? value : invalid();
const array = (value: unknown, max: number): unknown[] => Array.isArray(value) && value.length <= max ? value : invalid();
const bool = (value: unknown): boolean => typeof value === 'boolean' ? value : invalid();
const instant = (value: unknown): string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value ? value : invalid();
const villkor = (value: unknown): SchemaVillkor => { try { return parseSchemaVillkor(value); } catch { return invalid(); } };

export function parseSchemaDraftScope(value: unknown, extra: string[] = []): SchemaDraftScope {
  const r = record(value); keys(r, ['contractVersion', 'unitId', 'schoolYear', 'period', ...extra]);
  if (r.contractVersion !== SCHEMA_DRAFT_VERSION) throw new SchemaDraftError('schema_draft_version');
  if (!['lasar', 'ht', 'vt'].includes(r.period as string)) invalid();
  return { contractVersion: SCHEMA_DRAFT_VERSION, unitId: uuid(r.unitId), schoolYear: integer(r.schoolYear, 1900, 2200), period: r.period as SchemaPeriod };
}
function placements(value: unknown): SchemaPlacement[] {
  const found = new Set<string>();
  return array(value, SCHEMA_LIMITS.lessons).map(raw => {
    const p = record(raw), required = ['lesson', 'day', 'startMin', 'room'];
    keys(p, [...required, 'ansvarig'], required);
    const lesson = text(p.lesson, 100); if (!/^pass-\d{1,8}$/u.test(lesson) || found.has(lesson)) invalid(); found.add(lesson);
    if (p.room !== null && (typeof p.room !== 'string' || !/^sal-\d{1,3}$/u.test(p.room))) invalid();
    return { lesson, day: integer(p.day, 0, 6), startMin: integer(p.startMin, 0, 1439), room: p.room as string | null,
      ...(Object.hasOwn(p, 'ansvarig') && { ansvarig: uuid(p.ansvarig) }) };
  });
}
function intentional(value: unknown): SchemaMedveten[] {
  return array(value, SCHEMA_LIMITS.shownViolations).map(raw => {
    const r = record(raw); keys(r, ['key', 'villkor', 'grundFingerprint', 'placements']);
    if (typeof r.grundFingerprint !== 'string' || !FP.test(r.grundFingerprint)) invalid();
    const at = record(r.placements), clean: SchemaMedveten['placements'] = {};
    if (Object.keys(at).length > SCHEMA_LIMITS.lessons) invalid();
    for (const [id, rawAt] of Object.entries(at)) {
      if (!/^pass-\d{1,8}$/u.test(id)) invalid();
      const p = record(rawAt); keys(p, ['day', 'startMin', 'room']);
      if ((p.day === null) !== (p.startMin === null) || p.room !== null && (typeof p.room !== 'string' || !/^sal-\d{1,3}$/u.test(p.room))) invalid();
      clean[id] = { day: p.day === null ? null : integer(p.day, 0, 6), startMin: p.startMin === null ? null : integer(p.startMin, 0, 1439), room: p.room as string | null };
    }
    return { key: text(r.key, 10000), villkor: text(r.villkor, SCHEMA_DRAFT_BYTES), grundFingerprint: r.grundFingerprint as string, placements: clean };
  });
}
function dated(value: unknown): SchemaDraftDatedOverride[] {
  try { return parseSchemaDatumAndringar(value); } catch { return invalid(); }
}
function dateradeAktiviteter(r: Record<string, unknown>): SchemaDateradAktivitet[] | undefined {
  if (!Object.hasOwn(r, 'datedActivities')) return;
  try { return parseSchemaDateradeAktiviteter(r.datedActivities); } catch { return invalid(); }
}
function datedActivityDefinitionsFrom(r: Record<string, unknown>, schoolYear: number): SchemaDateradAktivitetInput[] | undefined {
  if (!Object.hasOwn(r, 'datedActivityDefinitions')) return;
  try {
    const definitions = array(r.datedActivityDefinitions, 1).map(parseSchemaDateradAktivitetInput);
    if (definitions.some(a => a.date < `${schoolYear}-07-01` || a.date > `${schoolYear + 1}-06-30`)) return invalid();
    return definitions;
  } catch { return invalid(); }
}
function lessonSources(value: unknown): SchemaDraftLessonSource[] {
  const found = new Set<string>(), sources = new Set<string>();
  return array(value, SCHEMA_LIMITS.lessons).map(raw => {
    const r = record(raw); keys(r, ['lesson', 'ref', 'term', 'ordinal']);
    const lesson = text(r.lesson, 100), ref = text(r.ref, 2000), ordinal = integer(r.ordinal, 1, SCHEMA_LIMITS.lessons);
    if (!/^pass-\d{1,8}$/u.test(lesson) || !/^(?:undervisning|samlasning|valbart-block|aktivitet):[^\p{Cc}]+$/u.test(ref)
      || r.term !== null && r.term !== 'ht' && r.term !== 'vt' || found.has(lesson)) invalid();
    const source = JSON.stringify([ref, r.term, ordinal]); if (sources.has(source)) invalid();
    found.add(lesson); sources.add(source);
    return { lesson, ref, term: r.term as SchemaDraftLessonSource['term'], ordinal };
  });
}
function activityTypes(value: unknown): SchemaAktivitetsTyp[] {
  const found = new Set<string>();
  return array(value, 100).map(raw => {
    const r = record(raw); keys(r, ['id', 'name', 'group', 'participants', 'visibleFor', 'margin']);
    const id = text(r.id, 64); if (found.has(id)) invalid(); found.add(id);
    if (!['personal', 'elever', 'sal'].includes(r.participants as string) || !['personal', 'alla'].includes(r.visibleFor as string)) invalid();
    let margin: SchemaAktivitetsTyp['margin'] = null;
    if (r.margin !== null) {
      const m = record(r.margin); keys(m, ['typ', 'beforeMin', 'afterMin', 'occupies', 'label', 'visibleFor', 'when']);
      if (m.typ !== 'marginal' || m.when !== 'alltid') invalid();
      const occupies = array(m.occupies, 3), visible = array(m.visibleFor, 2);
      if (occupies.some(x => !['elever', 'larare', 'sal'].includes(x as string)) || visible.some(x => !['elever', 'larare'].includes(x as string))) invalid();
      margin = { typ: 'marginal', beforeMin: integer(m.beforeMin, 0, 60), afterMin: integer(m.afterMin, 0, 60), occupies: occupies as NonNullable<typeof margin>['occupies'],
        label: text(m.label, 40), visibleFor: visible as NonNullable<typeof margin>['visibleFor'], when: 'alltid' };
    }
    return { id, name: text(r.name, 80), group: text(r.group, 60), participants: r.participants as SchemaAktivitetsTyp['participants'], visibleFor: r.visibleFor as SchemaAktivitetsTyp['visibleFor'], margin };
  });
}
export function parseSchemaDraftSave(value: unknown): SchemaDraftSave {
  const r = record(value), required = ['commandId', 'draftId', 'expectedRevision', 'name', 'basisVillkor', 'workingVillkor', 'grundFingerprint', 'placements', 'locks'];
  const optional = ['intentional', 'datedOverrides', 'datedActivities', 'datedActivityDefinitions', 'activityTypes', 'forslagFingerprint', 'forslagKalenderHash'];
  keys(r, ['contractVersion', 'unitId', 'schoolYear', 'period', ...required, ...optional], ['contractVersion', 'unitId', 'schoolYear', 'period', ...required]);
  const scope = parseSchemaDraftScope(Object.fromEntries(['contractVersion', 'unitId', 'schoolYear', 'period'].map(k => [k, r[k]])));
  const basisVillkor = r.basisVillkor === null ? null : villkor(r.basisVillkor), at = placements(r.placements), locks = placements(r.locks);
  const grundFingerprint = r.grundFingerprint === null ? null : fingerprint(r.grundFingerprint);
  if ((grundFingerprint === null) !== (basisVillkor === null)) invalid();
  const forslagFingerprint = Object.hasOwn(r, 'forslagFingerprint') ? fingerprint(r.forslagFingerprint) : undefined;
  const forslagKalenderHash = Object.hasOwn(r, 'forslagKalenderHash') ? hash(r.forslagKalenderHash) : undefined;
  const datedActivities = dateradeAktiviteter(r);
  const datedActivityDefinitions = datedActivityDefinitionsFrom(r, scope.schoolYear);
  if (datedActivities?.length && datedActivityDefinitions?.length) invalid();
  if (forslagKalenderHash !== undefined && forslagFingerprint === undefined) invalid();
  if (!basisVillkor && (forslagFingerprint !== undefined || at.length || locks.length || datedActivities?.length
    || array(r.datedOverrides ?? [], SCHEMA_LIMITS.lessons).length || array(r.intentional ?? [], SCHEMA_LIMITS.shownViolations).length)) invalid();
  const draftId = r.draftId === null ? null : uuid(r.draftId), expectedRevision = integer(r.expectedRevision, 0, 2147483646);
  if ((draftId === null) !== (expectedRevision === 0)) invalid();
  return { ...scope, commandId: uuid(r.commandId), draftId, expectedRevision, name: text(r.name, 120), basisVillkor, workingVillkor: villkor(r.workingVillkor), grundFingerprint,
    ...(forslagFingerprint !== undefined && { forslagFingerprint }),
    ...(forslagKalenderHash !== undefined && { forslagKalenderHash }),
    ...(datedActivities !== undefined && { datedActivities }),
    ...(datedActivityDefinitions !== undefined && { datedActivityDefinitions }),
    placements: at, locks, intentional: intentional(r.intentional ?? []), datedOverrides: dated(r.datedOverrides ?? []), activityTypes: activityTypes(r.activityTypes ?? []) };
}
export function parseSchemaDraftStatusRequest(value: unknown): SchemaDraftStatusRequest {
  const r = record(value), scope = parseSchemaDraftScope(value, ['commandId', 'draftId']);
  return { ...scope, commandId: uuid(r.commandId), draftId: r.draftId === null ? null : uuid(r.draftId) };
}
export function parseSchemaHistoryRequest(value: unknown) {
  const r = record(value), scope = parseSchemaDraftScope(value, ['draftId', 'expectedRevision', 'compareRevision']);
  const expectedRevision = integer(r.expectedRevision, 1, 2147483647);
  return { ...scope, expectedRevision, draftId: uuid(r.draftId), compareRevision: integer(r.compareRevision, 0, expectedRevision - 1) };
}
export function parseSchemaDraftResetRequest(value: unknown): SchemaDraftResetRequest {
  const r = record(value), scope = parseSchemaDraftScope(value, ['commandId', 'draftId', 'expectedRevision', 'action']);
  const action = r.action;
  if (action !== 'clear' && action !== 'undo') return invalid();
  return { ...scope, commandId: uuid(r.commandId), draftId: uuid(r.draftId), expectedRevision: integer(r.expectedRevision, 1, 2147483646), action };
}
export function parseSchemaDraftRefreshRequest(value: unknown): SchemaDraftRefreshRequest {
  const r = record(value), extra = r.repair === true ? ['repair', ...(r.action === 'apply' ? ['reviewHash'] : [])] : [];
  const scope = parseSchemaDraftScope(value, ['commandId', 'draftId', 'expectedRevision', 'contentHash', 'action', ...extra]);
  const action = r.action;
  if (action !== 'preview' && action !== 'apply') return invalid();
  return { ...scope, commandId: uuid(r.commandId), draftId: uuid(r.draftId), expectedRevision: integer(r.expectedRevision, 1, 2147483646),
    contentHash: hash(r.contentHash), action, ...(r.repair === true && { repair: true, ...(action === 'apply' && { reviewHash: hash(r.reviewHash) }) }) };
}
function parseRepairReview(value: unknown): SchemaRepairReview {
  const r = record(value);
  keys(r, ['unchanged', 'moves', 'locks', 'exams', 'changes', 'blockers', 'reviewHash', ...(r.current === true ? ['current'] : [])]);
  const changes = array(r.changes, SCHEMA_LIMITS.lessons).map(item => {
    const change = record(item);
    keys(change, ['lesson', 'title', 'before', 'after', 'reason']);
    return { lesson: text(change.lesson, 140), title: text(change.title, 1000), before: text(change.before, 1000),
      after: text(change.after, 1000), reason: text(change.reason, 2000) };
  });
  const blockers = array(r.blockers, SCHEMA_LIMITS.shownViolations).map(item => {
    const issue = record(item);
    keys(issue, ['date', 'title', 'reason', 'action', 'lessonIds']);
    const date = issue.date === null ? null : text(issue.date, 10);
    if (date && !/^\d{4}-\d{2}-\d{2}$/u.test(date)) return invalid();
    return { date, title: text(issue.title, 1000), reason: text(issue.reason, 2000), action: text(issue.action, 1000),
      lessonIds: array(issue.lessonIds, SCHEMA_LIMITS.shownViolations).map(id => text(id, 140)) };
  });
  if (r.current === true ? r.reviewHash !== null || blockers.length || changes.length
    : (r.reviewHash === null) !== (blockers.length > 0)) return invalid();
  return { unchanged: integer(r.unchanged, 0, SCHEMA_LIMITS.lessons), moves: integer(r.moves, 0, 40000),
    locks: integer(r.locks, 0, SCHEMA_LIMITS.lessons), exams: integer(r.exams, 0, 20000),
    changes, blockers, ...(r.current === true && { current: true }), reviewHash: r.reviewHash === null ? null : hash(r.reviewHash) };
}
export function parseSchemaDraftRefreshPreviewReply(value: unknown, expected: SchemaDraftRefreshRequest): SchemaDraftRefreshPreviewReply {
  const r = record(value), scope = parseSchemaDraftScope(value, ['ready', 'draftId', 'revision', 'contentHash', ...(expected.repair ? ['repair'] : [])]);
  if (scope.unitId !== expected.unitId || scope.schoolYear !== expected.schoolYear || scope.period !== expected.period || r.ready !== true
    || r.draftId !== expected.draftId || r.revision !== expected.expectedRevision || r.contentHash !== expected.contentHash) return invalid();
  return { ...scope, ready: true, draftId: expected.draftId, revision: expected.expectedRevision, contentHash: expected.contentHash,
    ...(expected.repair && { repair: parseRepairReview(r.repair) }) };
}
export function parseSchemaDraftRefreshConflicts(value: unknown): SchemaDraftRefreshConflict[] {
  return array(value, SCHEMA_DRAFT_REFRESH_CONFLICT_LIMIT).map(item => {
    const r = record(item);
    keys(r, ['date', 'lessonIds']);
    const date = text(r.date, 10), instant = new Date(`${date}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(date) || !Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 10) !== date) return invalid();
    return { date, lessonIds: array(r.lessonIds, SCHEMA_DRAFT_REFRESH_CONFLICT_LIMIT).map(id => text(id, 140)) };
  });
}
const encoder = new TextEncoder();
const compareUtf8 = (a: string, b: string): number => {
  const left = encoder.encode(a), right = encoder.encode(b);
  for (let i = 0; i < Math.min(left.length, right.length); i++) if (left[i] !== right[i]) return left[i] - right[i];
  return left.length - right.length;
};
function decimal(value: number): string {
  const raw = String(Math.abs(value)), [digits, power] = raw.split('e');
  if (power === undefined) return String(value);
  const dot = digits.indexOf('.'), numbers = digits.replace('.', ''), at = (dot < 0 ? digits.length : dot) + Number(power);
  const result = at <= 0 ? `0.${'0'.repeat(-at)}${numbers}` : at >= numbers.length ? numbers + '0'.repeat(at - numbers.length) : `${numbers.slice(0, at)}.${numbers.slice(at)}`;
  return value < 0 ? `-${result}` : result;
}
/** Delar tjanst-formens grundtyper, men d<decimal>; bevarar schemats bråkveckor och beräknade veckominuter. */
export function schemaDraftCanonicalSerialize(value: unknown, depth = 0): string {
  if (depth > 32) invalid();
  if (value === null) return 'n';
  if (typeof value === 'boolean') return value ? 't' : 'f';
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) invalid();
    return Number.isSafeInteger(value) ? `i${value};` : `d${decimal(value)};`;
  }
  if (typeof value === 'string') {
    if (/[\p{Cs}]/u.test(value)) invalid();
    return `s${encoder.encode(value).length}:${value}`;
  }
  if (Array.isArray(value)) return `a${value.length}:${array(value, 200000).map(v => schemaDraftCanonicalSerialize(v, depth + 1)).join('')}`;
  const object = record(value);
  if (Object.getPrototypeOf(object) !== Object.prototype && Object.getPrototypeOf(object) !== null) invalid();
  const names = Object.keys(object).sort(compareUtf8);
  return `o${names.length}:${names.map(key => schemaDraftCanonicalSerialize(key, depth + 1) + schemaDraftCanonicalSerialize(object[key], depth + 1)).join('')}`;
}
export async function schemaDraftHash(value: unknown): Promise<string> {
  const bytes = encoder.encode(schemaDraftCanonicalSerialize(['schema_draft_v1', value])), digest = await crypto.subtle.digest('SHA-256', bytes);
  return `sha256:${Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('')}`;
}
export const schemaDraftResetHash = (input: SchemaDraftResetRequest): Promise<string> => schemaDraftHash({ operation: 'schema_draft_reset_v1', ...input });

export function parseSchemaDraftDocument(value: unknown, scope: Pick<SchemaDraftScope, 'unitId' | 'schoolYear' | 'period'>): SchemaDraftDocument {
  try {
    const r = record(value); keys(r, [...DOCUMENT_KEYS, 'datedActivities', 'datedActivityDefinitions'], DOCUMENT_KEYS);
    if (r.documentVersion !== 1) throw new SchemaDraftError('schema_draft_version');
    const basisVillkor = r.basisVillkor === null ? null : villkor(r.basisVillkor), workingVillkor = villkor(r.workingVillkor), source = record(r.source);
    keys(source, ['planId', 'planRevision', 'calendarVersionId', 'calendarVersion', 'lessonSources', 'digest']);
    const parsedSource: SchemaDraftSource = { planId: source.planId === null ? null : uuid(source.planId), planRevision: integer(source.planRevision, 0, 2147483647),
      calendarVersionId: source.calendarVersionId === null ? null : uuid(source.calendarVersionId), calendarVersion: source.calendarVersion === null ? null : integer(source.calendarVersion, 1, 10000),
      lessonSources: lessonSources(source.lessonSources), digest: hash(source.digest) };
    const at = placements(r.placements), locks = placements(r.locks), dates = dated(r.datedOverrides), accepted = intentional(r.intentional);
    const datedActivities = dateradeAktiviteter(r);
    const datedActivityDefinitions = datedActivityDefinitionsFrom(r, scope.schoolYear);
    if (datedActivities && !datedActivities.length) invalid();
    if (datedActivityDefinitions && (!datedActivityDefinitions.length || datedActivities)) invalid();
    let base: SchemaForslag | null = null;
    if (r.base !== null) {
      if (!basisVillkor) invalid();
      const fp = record(r.base).grundFingerprint; if (typeof fp !== 'string' || !FP.test(fp)) invalid();
      base = parseSchemaForslag(r.base, { unitId: scope.unitId, schoolYear: scope.schoolYear, period: scope.period, villkor: basisVillkor!,
        ...(locks.length ? { locks: { grundFingerprint: fp as string, placements: locks } } : {}) });
    }
    if ((base === null) !== (basisVillkor === null) || (base === null) !== (r.control === null)) invalid();
    if (!base && (at.length || locks.length || dates.length || datedActivities?.length || accepted.length || parsedSource.lessonSources.length || r.requiresRecalculation !== true)) invalid();
    if (base) {
      const byId = new Map(at.map(p => [p.lesson, p])), linked = new Set(parsedSource.lessonSources.map(p => p.lesson));
      if (base.lessons.filter(l => l.day !== null).length !== at.length || base.lessons.length !== linked.size
        || base.lessons.some(l => { const p = byId.get(l.id); return !linked.has(l.id) || l.day !== null &&
          (p?.day !== l.day || p?.startMin !== l.startMin || p?.room !== l.roomId || p?.ansvarig !== l.ansvarig); })
        || locks.some(p => { const value = byId.get(p.lesson); return !value || value.day !== p.day || value.startMin !== p.startMin
          || value.room !== p.room || p.ansvarig !== undefined && value.ansvarig !== p.ansvarig; })
        || datedActivities?.some(a => [...a.cancelled, ...a.moves].some(key => !byId.has(key.lesson)))) invalid();
    }
    return { documentVersion: 1, base, basisVillkor, workingVillkor, placements: at, locks, intentional: accepted,
      ...(datedActivities && { datedActivities }),
      ...(datedActivityDefinitions && { datedActivityDefinitions }),
      datedOverrides: dates, activityTypes: activityTypes(r.activityTypes), control: r.control === null ? null : parseSchemaKontroll(r.control, base!.grundFingerprint),
      requiresRecalculation: bool(r.requiresRecalculation), source: parsedSource };
  } catch (error) {
    if (error instanceof SchemaDraftError) throw error;
    if (error instanceof SchemaContractError) throw new SchemaDraftError('schema_draft_version');
    const wrapped = new SchemaDraftError(); wrapped.cause = error; throw wrapped;
  }
}
export function parseSchemaDraft(value: unknown, scope: SchemaDraftScope): SchemaDraft {
  const r = record(value);
  const required = ['id', 'name', 'revision', 'savedAt', 'contentHash', 'sourceHash', 'stale', ...DOCUMENT_KEYS];
  keys(r, [...required, 'resetUndoRevision', 'datedActivities', 'datedActivityDefinitions', 'refreshEligible'], required);
  const document = parseSchemaDraftDocument({
    ...Object.fromEntries(DOCUMENT_KEYS.map(k => [k, r[k]])),
    ...(Object.hasOwn(r, 'datedActivities') && { datedActivities: r.datedActivities }),
    ...(Object.hasOwn(r, 'datedActivityDefinitions') && { datedActivityDefinitions: r.datedActivityDefinitions }),
  }, scope);
  const revision = integer(r.revision, 1, 2147483647), stale = bool(r.stale);
  const resetUndoRevision = Object.hasOwn(r, 'resetUndoRevision') ? integer(r.resetUndoRevision, 1, revision - 1) : undefined;
  const refreshEligible = Object.hasOwn(r, 'refreshEligible') ? bool(r.refreshEligible) : undefined;
  if (resetUndoRevision !== undefined && (stale || document.base !== null || resetUndoRevision !== revision - 1)) invalid();
  if (refreshEligible && (!stale || !document.base || document.requiresRecalculation)) invalid();
  return { ...document, id: uuid(r.id), name: text(r.name, 120), revision,
    savedAt: instant(r.savedAt), contentHash: hash(r.contentHash), sourceHash: hash(r.sourceHash), stale, ...(resetUndoRevision !== undefined && { resetUndoRevision }),
    ...(refreshEligible !== undefined && { refreshEligible }) };
}
export function parseSchemaDraftReceipt(value: unknown): SchemaDraftReceipt {
  const r = record(value); keys(r, ['commandId', 'draftId', 'revision', 'requestHash', 'contentHash', 'savedAt', 'replayed']);
  return { commandId: uuid(r.commandId), draftId: uuid(r.draftId), revision: integer(r.revision, 1, 2147483647), requestHash: hash(r.requestHash), contentHash: hash(r.contentHash), savedAt: instant(r.savedAt), replayed: bool(r.replayed) };
}
/** Klientens svar är platt; SQL-kuvertets aktör prövas separat av serveradaptern. */
export function parseSchemaDraftReadReply(value: unknown, expected: SchemaDraftScope): SchemaDraftReadReply {
  const r = record(value), scope = parseSchemaDraftScope(value, ['draft']);
  if (scope.unitId !== expected.unitId || scope.schoolYear !== expected.schoolYear || scope.period !== expected.period) invalid();
  return { ...scope, draft: r.draft === null ? null : parseSchemaDraft(r.draft, scope) };
}
export function parseSchemaDraftSaveReply(value: unknown, expected: Pick<SchemaDraftSave, keyof SchemaDraftScope | 'commandId' | 'draftId' | 'expectedRevision'>): SchemaDraftSaveReply {
  const r = record(value), scope = parseSchemaDraftScope(value, ['draft', 'receipt']);
  if (scope.unitId !== expected.unitId || scope.schoolYear !== expected.schoolYear || scope.period !== expected.period) invalid();
  const draft = parseSchemaDraft(r.draft, scope), receipt = parseSchemaDraftReceipt(r.receipt);
  if (receipt.commandId !== expected.commandId || receipt.draftId !== draft.id || expected.draftId !== null && expected.draftId !== draft.id
    || draft.revision !== receipt.revision || receipt.revision !== expected.expectedRevision + 1 || draft.contentHash !== receipt.contentHash || draft.savedAt !== receipt.savedAt) invalid();
  return { ...scope, draft, receipt };
}
export function parseSchemaDraftStatusReply(value: unknown, expected: SchemaDraftStatusRequest): SchemaDraftStatusReply {
  const r = record(value), scope = parseSchemaDraftScope(value, ['state', 'found', 'receipt']);
  if (scope.unitId !== expected.unitId || scope.schoolYear !== expected.schoolYear || scope.period !== expected.period || !['not_found', 'completed'].includes(r.state as string)) invalid();
  const receipt = r.receipt === null ? null : parseSchemaDraftReceipt(r.receipt);
  if ((r.state === 'not_found') !== (receipt === null) || bool(r.found) !== (receipt !== null) || receipt && (receipt.commandId !== expected.commandId || expected.draftId !== null && receipt.draftId !== expected.draftId)) invalid();
  return { ...scope, state: r.state as SchemaDraftStatusReply['state'], found: r.found as boolean, receipt };
}
export function schemaDraftDocument(draft: SchemaDraftDocument): SchemaDraftDocument {
  return { documentVersion: 1, base: draft.base, basisVillkor: draft.basisVillkor, workingVillkor: draft.workingVillkor, placements: draft.placements,
    ...(draft.datedActivities?.length && { datedActivities: draft.datedActivities }),
    ...(draft.datedActivityDefinitions?.length && { datedActivityDefinitions: draft.datedActivityDefinitions }),
    locks: draft.locks, intentional: draft.intentional, datedOverrides: draft.datedOverrides, activityTypes: draft.activityTypes, control: draft.control,
    requiresRecalculation: draft.requiresRecalculation, source: draft.source };
}
export async function verifySchemaDraftReadReply(value: unknown, expected: SchemaDraftScope): Promise<SchemaDraftReadReply> {
  const reply = parseSchemaDraftReadReply(value, expected);
  if (reply.draft && (reply.draft.sourceHash !== reply.draft.source.digest || await schemaDraftHash(schemaDraftDocument(reply.draft)) !== reply.draft.contentHash)) invalid();
  return reply;
}
export async function verifySchemaDraftSaveReply(value: unknown, expected: SchemaDraftSave): Promise<SchemaDraftSaveReply> {
  const reply = parseSchemaDraftSaveReply(value, expected);
  if (reply.receipt.requestHash !== await schemaDraftHash(expected) || reply.draft.sourceHash !== reply.draft.source.digest
    || await schemaDraftHash(schemaDraftDocument(reply.draft)) !== reply.draft.contentHash) invalid();
  return reply;
}
export async function verifySchemaDraftResetReply(value: unknown, expected: SchemaDraftResetRequest): Promise<SchemaDraftSaveReply> {
  const reply = parseSchemaDraftSaveReply(value, expected);
  if (reply.receipt.requestHash !== await schemaDraftResetHash(expected) || reply.draft.sourceHash !== reply.draft.source.digest
    || await schemaDraftHash(schemaDraftDocument(reply.draft)) !== reply.draft.contentHash
    || (expected.action === 'clear' ? reply.draft.base !== null : !reply.draft.placements.length)) invalid();
  return reply;
}
export const schemaDraftRefreshHash = (input: SchemaDraftRefreshRequest) => schemaDraftHash(['schema_draft_refresh', input]);
export async function verifySchemaDraftRefreshReply(value: unknown, expected: SchemaDraftRefreshRequest): Promise<SchemaDraftSaveReply> {
  const reply = parseSchemaDraftSaveReply(value, expected);
  if (expected.action !== 'apply' || reply.receipt.requestHash !== await schemaDraftRefreshHash(expected) || reply.draft.sourceHash !== reply.draft.source.digest
    || await schemaDraftHash(schemaDraftDocument(reply.draft)) !== reply.draft.contentHash) invalid();
  return reply;
}
