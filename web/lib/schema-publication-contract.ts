import { SCHEMA_DRAFT_VERSION, parseSchemaDraftScope, SchemaDraftError } from './schema-draft-contract.ts';
import type { SchemaPeriod } from './schema-contract.ts';
import { schemaDatumDate } from './schema-datum.ts';

export type SchemaPublicationScope = { unitId: string; schoolYear: number; period: SchemaPeriod };
export type SchemaPublication = SchemaPublicationScope & {
  id: string;
  draftId: string;
  revision: number;
  contentHash: string;
  publishedAt: string;
};
type SavedPublicationDraft = { draftId: string; revision: number; contentHash: string; commandId: string };
export type SchemaPublicationRequest =
  | (SchemaPublicationScope & { action: 'status' })
  | (SchemaPublicationScope & SavedPublicationDraft & { action: 'preview' })
  | (SchemaPublicationScope & SavedPublicationDraft & { action: 'publish'; coverageDigest: string });
export type SchemaPublicationGap = { levelId: string; attemptId: string; label: string;
  reason: 'no_published_lesson' | 'ambiguous_attempt' | 'unsupported_level' };
export type SchemaPublicationBaseline = { term: 'ht' | 'vt'; period: SchemaPeriod; revision: number; publicationId: string };
export type SchemaPupilDay = { label: string; proposed: boolean; startMin: number; lessonId: string; originalOn: string; room: string | null }[];
export type SchemaPublicationLoss = {
  pupilId: string; placementId: string; name: string; classLabel: string | null;
  groupId: string | null; groupLabel: string | null;
  levelId: string; attemptId: string; label: string; term: 'ht' | 'vt';
  before: SchemaPublicationPass[]; after: SchemaPublicationPass[];
  reason: 'lost' | 'partial' | 'review'; firstOn: string;
  day: SchemaPupilDay;
};
export type SchemaPublicationContinuity = { asOf: string; compared: SchemaPublicationBaseline[]; losses: SchemaPublicationLoss[];
  example: { name: string; on: string; day: SchemaPupilDay } | null };
export type SchemaPublicationCoverage = {
  digest: string;
  continuity?: SchemaPublicationContinuity;
  pupilsChecked: number;
  pupilsWithoutPublishedLessons: number;
  pupilsWithoutStudyPlan: number;
  levelsWithoutPublishedLesson: number;
  unresolvedLevels: number;
  pupils: { pupilId: string; placementId: string; name: string; classLabel: string | null; noLessons: boolean;
    planStatus: 'missing' | 'draft' | 'current'; levels: SchemaPublicationGap[] }[];
};
export type SchemaPublicationReply = { publication: SchemaPublication | null; coverage?: SchemaPublicationCoverage };
export type SchemaPublicationPass = { lessonId: string; originalOn: string; on: string; startMin: number };
export type SchemaPublicationTrack = {
  kind: 'class' | 'group';
  targetId: string;
  subjectCode: string;
  subjectVersion: number;
  itemCode: string;
  languageCode: string | null;
  term: 'ht' | 'vt';
  days: string[];
  passes?: SchemaPublicationPass[];
};

function invalid(): never { throw new SchemaDraftError(); }
function shape(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== fields.length || !fields.every(field => Object.hasOwn(row, field))) invalid();
  return row;
}
function uuid(value: unknown): string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value) ? value : invalid();
}
function revision(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value < 2147483647 ? value : invalid();
}
function hash(value: unknown): string {
  return typeof value === 'string' && /^sha256:[0-9a-f]{64}$/u.test(value) ? value : invalid();
}
function scope(row: Record<string, unknown>): SchemaPublicationScope {
  const { unitId, schoolYear, period } = parseSchemaDraftScope({
    contractVersion: SCHEMA_DRAFT_VERSION, unitId: row.unitId, schoolYear: row.schoolYear, period: row.period,
  });
  return { unitId, schoolYear, period };
}
const scopeFields = ['unitId', 'schoolYear', 'period'] as const;

export function parseSchemaPublicationRequest(value: unknown): SchemaPublicationRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const action = (value as Record<string, unknown>).action;
  if (action === 'status') return { action, ...scope(shape(value, ['action', ...scopeFields])) };
  if (action !== 'preview' && action !== 'publish') invalid();
  const row = shape(value, ['action', ...scopeFields, 'draftId', 'revision', 'contentHash', 'commandId', ...(action === 'publish' ? ['coverageDigest'] : [])]);
  const draft = { ...scope(row), draftId: uuid(row.draftId), revision: revision(row.revision), contentHash: hash(row.contentHash), commandId: uuid(row.commandId) };
  return action === 'preview' ? { action, ...draft } : { action, ...draft, coverageDigest: hash(row.coverageDigest) };
}

const coverageCounts = ['pupilsChecked', 'pupilsWithoutPublishedLessons', 'pupilsWithoutStudyPlan', 'levelsWithoutPublishedLesson', 'unresolvedLevels'] as const;
function count(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : invalid();
}
function label(value: unknown): string {
  return typeof value === 'string' && value.trim() && value.length <= 512 && !/\p{Cc}/u.test(value) ? value : invalid();
}

function startMinute(value: unknown): number {
  return count(value) < 1440 ? Number(value) : invalid();
}

function continuityReport(value: unknown): SchemaPublicationContinuity {
  const report = shape(value, ['asOf', 'compared', 'losses', 'example']);
  const asOf = schemaDatumDate(report.asOf);
  if (!Array.isArray(report.compared) || !Array.isArray(report.losses)) invalid();
  const compared = report.compared.map((value): SchemaPublicationBaseline => {
    const row = shape(value, ['term', 'period', 'revision', 'publicationId']);
    const { term, period } = row;
    if ((term !== 'ht' && term !== 'vt') || (period !== 'lasar' && period !== 'ht' && period !== 'vt')
      || (period !== 'lasar' && period !== term)) invalid();
    return { term, period, revision: revision(row.revision), publicationId: uuid(row.publicationId) };
  });
  if (new Set(compared.map(c => c.term)).size !== compared.length) invalid();
  function pupilDay(raw: unknown): SchemaPupilDay {
    if (!Array.isArray(raw)) invalid();
    return raw.map(value => {
      const pass = shape(value, ['label', 'proposed', 'startMin', 'lessonId', 'originalOn', 'room']);
      if (typeof pass.proposed !== 'boolean') invalid();
      return { label: label(pass.label), proposed: pass.proposed, startMin: startMinute(pass.startMin),
        lessonId: label(pass.lessonId), originalOn: schemaDatumDate(pass.originalOn), room: pass.room === null ? null : label(pass.room) };
    });
  }
  const sample = report.example === null ? null : shape(report.example, ['name', 'on', 'day']);
  const example = sample && { name: label(sample.name), on: schemaDatumDate(sample.on), day: pupilDay(sample.day) };
  if (example && (!compared.length || !example.day.length || example.on < asOf)) invalid();
  function passes(raw: unknown) {
    if (!Array.isArray(raw)) invalid();
    const seen = new Set<string>();
    return raw.map((item): SchemaPublicationPass => {
      const row = shape(item, ['lessonId', 'originalOn', 'on', 'startMin']);
      const lessonId = label(row.lessonId), originalOn = schemaDatumDate(row.originalOn), on = schemaDatumDate(row.on);
      const key = lessonId + '/' + originalOn;
      if (seen.has(key) || on < asOf) invalid();
      seen.add(key);
      return { lessonId, originalOn, on, startMin: startMinute(row.startMin) };
    });
  }
  const losses = report.losses.map((value): SchemaPublicationLoss => {
    const row = shape(value, ['pupilId', 'placementId', 'name', 'classLabel', 'groupId', 'groupLabel',
      'levelId', 'attemptId', 'label', 'term', 'before', 'after', 'reason', 'firstOn', 'day']);
    const { term, reason } = row;
    const before = passes(row.before), after = passes(row.after), firstOn = schemaDatumDate(row.firstOn);
    if ((term !== 'ht' && term !== 'vt') || !compared.some(c => c.term === term)
      || (reason !== 'review' && reason !== 'partial' && reason !== 'lost')
      || (reason !== 'review' && reason !== (after.length ? 'partial' : 'lost'))
      || before.length <= after.length || !before.some(p => p.on === firstOn)
      || (row.groupId === null) !== (row.groupLabel === null) || !Array.isArray(row.day)) invalid();
    const day = pupilDay(row.day);
    return { pupilId: uuid(row.pupilId), placementId: uuid(row.placementId), name: label(row.name),
      classLabel: row.classLabel === null ? null : label(row.classLabel), groupId: row.groupId === null ? null : uuid(row.groupId),
      groupLabel: row.groupLabel === null ? null : label(row.groupLabel), levelId: uuid(row.levelId), attemptId: uuid(row.attemptId),
      label: label(row.label), term, before, after, firstOn, reason, day };
  });
  return { asOf, compared, losses, example };
}

export function parseSchemaPublicationCoverage(value: unknown): SchemaPublicationCoverage {
  const hasContinuity = !!value && typeof value === 'object' && Object.hasOwn(value, 'continuity');
  const report = shape(value, ['digest', ...coverageCounts, 'pupils', ...(hasContinuity ? ['continuity'] : [])]);
  if (!Array.isArray(report.pupils)) invalid();
  const pupils = report.pupils.map((value): SchemaPublicationCoverage['pupils'][number] => {
    const row = shape(value, ['pupilId', 'placementId', 'name', 'classLabel', 'noLessons', 'planStatus', 'levels']);
    const { planStatus, noLessons } = row;
    if (typeof noLessons !== 'boolean' || planStatus !== 'missing' && planStatus !== 'draft' && planStatus !== 'current' || !Array.isArray(row.levels)) invalid();
    const levels = row.levels.map((value): SchemaPublicationGap => {
      const gap = shape(value, ['levelId', 'attemptId', 'label', 'reason']);
      const { reason } = gap;
      if (reason !== 'no_published_lesson' && reason !== 'ambiguous_attempt' && reason !== 'unsupported_level') invalid();
      return { levelId: uuid(gap.levelId), attemptId: uuid(gap.attemptId), label: label(gap.label), reason };
    });
    return { pupilId: uuid(row.pupilId), placementId: uuid(row.placementId), name: label(row.name),
      classLabel: row.classLabel === null ? null : label(row.classLabel), noLessons, planStatus, levels };
  });
  const counts = Object.fromEntries(coverageCounts.map(key => [key, count(report[key])])) as Pick<SchemaPublicationCoverage, typeof coverageCounts[number]>;
  if (pupils.length > counts.pupilsChecked || new Set(pupils.map(row => row.placementId)).size !== pupils.length
    || counts.pupilsWithoutPublishedLessons !== pupils.filter(row => row.noLessons).length
    || counts.pupilsWithoutStudyPlan !== pupils.filter(row => row.planStatus === 'missing').length
    || counts.levelsWithoutPublishedLesson !== pupils.reduce((sum, row) => sum + row.levels.filter(gap => gap.reason === 'no_published_lesson').length, 0)
    || counts.unresolvedLevels !== pupils.reduce((sum, row) => sum + row.levels.filter(gap => gap.reason !== 'no_published_lesson').length, 0)) invalid();
  const continuity = hasContinuity ? continuityReport(report.continuity) : undefined;
  if (continuity && new Set(continuity.losses.map(l => l.placementId)).size > counts.pupilsChecked) invalid();
  return { digest: hash(report.digest), ...counts, pupils, ...(continuity ? { continuity } : {}) };
}

export function parseSchemaPublicationReply(value: unknown, expected: SchemaPublicationScope | SchemaPublicationRequest): SchemaPublicationReply {
  const hasCoverage = !!value && typeof value === 'object' && Object.hasOwn(value, 'coverage');
  const { publication } = shape(value, hasCoverage ? ['publication', 'coverage'] : ['publication']);
  const coverage = hasCoverage ? parseSchemaPublicationCoverage((value as Record<string, unknown>).coverage) : undefined;
  if (publication === null) return coverage ? { publication, coverage } : { publication };
  if ('action' in expected && expected.action === 'preview') invalid();
  const row = shape(publication, [...scopeFields, 'id', 'draftId', 'revision', 'contentHash', 'publishedAt']);
  const publishedAt = row.publishedAt;
  if (typeof publishedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(publishedAt)
    || !Number.isFinite(Date.parse(publishedAt)) || new Date(publishedAt).toISOString() !== publishedAt) invalid();
  const result = { ...scope(row), id: uuid(row.id), draftId: uuid(row.draftId), revision: revision(row.revision), contentHash: hash(row.contentHash), publishedAt };
  if (result.unitId !== expected.unitId || result.schoolYear !== expected.schoolYear || result.period !== expected.period) invalid();
  if ('action' in expected && expected.action === 'publish'
    && (result.draftId !== expected.draftId || result.revision !== expected.revision || result.contentHash !== expected.contentHash)) invalid();
  return coverage ? { publication: result, coverage } : { publication: result };
}
