import { studyPlanClassLabel, studyPlanClassToken, STUDY_PLAN_CLASS_LIMIT } from './study-plan-class-contract.ts';
import { invalidStudyPlan, parseStudyPlanSwedish, studyPlanDate, studyPlanEnum, studyPlanFields, studyPlanInt,
  studyPlanList, studyPlanNullable, studyPlanUnique, studyPlanUuid, type StudyPlanSwedish } from './study-plan-model.ts';

type Target = { unitId: string };
export type StudyPlanIntakePupil = { pupilId: string; placementId: string };
export type StudyPlanIntakeGroupMembership = {
  groupId: string;
  groupName: string;
  membershipId: string;
  subject: 'SVEN' | 'SVEA';
  schoolYear: number;
  startsOn: string;
  endsOn: string;
};
export type StudyPlanIntakeRow = StudyPlanIntakePupil & {
  swedish: StudyPlanSwedish;
  groupSubjects: ('SVEN' | 'SVEA')[];
  groupMemberships?: StudyPlanIntakeGroupMembership[];
  canSaveSwedish?: boolean;
  currentPlanSubject?: 'SVEN' | 'SVEA' | null;
  plan: { planId: string | null; revision: number; status: 'none' | 'needs_completion' | 'ready' | 'current' };
};
export type StudyPlanIntakePreviewRow = StudyPlanIntakeRow & {
  displayName: string;
  educationName: string;
  draftStatus: 'ready' | 'needs_completion' | 'existing' | 'blocked';
};
export type StudyPlanIntakeDraftReceipt = { commandId: string; rows: (StudyPlanIntakePupil & {
  outcome: 'saved' | 'existing' | 'changed' | 'blocked'; planId: string | null; revision: number;
})[] };
export type StudyPlanIntakeSwedishReceipt = StudyPlanIntakePupil & { commandId: string; swedish: StudyPlanSwedish };
export type StudyPlanIntakeRequest = Target & (
  | { action: 'read'; on: string; pupils: StudyPlanIntakePupil[]; includeGroupMemberships?: boolean }
  | { action: 'preview_drafts'; on: string; pupils: StudyPlanIntakePupil[] }
  | ({ action: 'save_swedish'; commandId: string; expectedRevision: number; subject: StudyPlanSwedish['subject'];
      assessment: StudyPlanSwedish['assessment']; effectiveOn: string } & StudyPlanIntakePupil)
  | ({ action: 'swedish_status'; commandId: string } & StudyPlanIntakePupil)
  | { action: 'save_drafts'; on: string; pupils: StudyPlanIntakePupil[]; previewToken: string; commandId: string }
  | { action: 'drafts_status'; commandId: string }
);

export function studyPlanIntakePupil(row: Record<string, unknown>): StudyPlanIntakePupil {
  return { pupilId: studyPlanUuid(row.pupilId), placementId: studyPlanUuid(row.placementId) };
}

function pupils<T extends StudyPlanIntakePupil>(value: unknown, parse: (item: unknown) => T): T[] {
  return studyPlanUnique(studyPlanList(value, parse, STUDY_PLAN_CLASS_LIMIT), row => row.placementId);
}

function selection(row: Record<string, unknown>, allowEmpty: boolean): StudyPlanIntakePupil[] {
  const rows = pupils(row.pupils, item => studyPlanIntakePupil(studyPlanFields(item, ['pupilId', 'placementId'])));
  if (!allowEmpty && rows.length === 0) invalidStudyPlan();
  return rows.sort((left, right) => left.placementId.localeCompare(right.placementId));
}

export function parseStudyPlanIntakeRequest(value: unknown): StudyPlanIntakeRequest {
  const { action, unitId: rawUnitId } = studyPlanFields(value, ['action', 'unitId'],
    ['pupils', 'pupilId', 'placementId', 'commandId', 'expectedRevision', 'subject', 'assessment', 'effectiveOn', 'previewToken', 'on', 'includeGroupMemberships']);
  const unitId = studyPlanUuid(rawUnitId);
  if (action === 'read' || action === 'preview_drafts') {
    const row = studyPlanFields(value, ['action', 'unitId', 'pupils', 'on'], action === 'read' ? ['includeGroupMemberships'] : []);
    const includeGroupMemberships = row.includeGroupMemberships;
    if (Object.hasOwn(row, 'includeGroupMemberships') && typeof includeGroupMemberships !== 'boolean') invalidStudyPlan();
    const scope = { unitId, on: studyPlanDate(row.on), pupils: selection(row, action === 'read') };
    return action === 'read'
      ? { action, ...scope, ...(includeGroupMemberships === true ? { includeGroupMemberships } : {}) }
      : { action, ...scope };
  }
  if (action === 'save_swedish') {
    const row = studyPlanFields(value, ['action', 'unitId', 'pupilId', 'placementId', 'commandId', 'expectedRevision', 'subject', 'assessment', 'effectiveOn']);
    const { subject, assessment } = parseStudyPlanSwedish({ revision: 1, subject: row.subject, assessment: row.assessment, effectiveOn: row.effectiveOn });
    return { action, unitId, ...studyPlanIntakePupil(row), commandId: studyPlanUuid(row.commandId), expectedRevision: studyPlanInt(row.expectedRevision, 0),
      subject, assessment, effectiveOn: studyPlanDate(row.effectiveOn) };
  }
  if (action === 'swedish_status') {
    const row = studyPlanFields(value, ['action', 'unitId', 'pupilId', 'placementId', 'commandId']);
    return { action, unitId, ...studyPlanIntakePupil(row), commandId: studyPlanUuid(row.commandId) };
  }
  if (action === 'save_drafts') {
    const row = studyPlanFields(value, ['action', 'unitId', 'pupils', 'previewToken', 'commandId', 'on']);
    return { action, unitId, on: studyPlanDate(row.on), pupils: selection(row, false), previewToken: studyPlanClassToken(row.previewToken), commandId: studyPlanUuid(row.commandId) };
  }
  if (action === 'drafts_status') {
    const row = studyPlanFields(value, ['action', 'unitId', 'commandId']);
    return { action, unitId, commandId: studyPlanUuid(row.commandId) };
  }
  return invalidStudyPlan();
}

const rowFields = ['pupilId', 'placementId', 'swedish', 'groupSubjects', 'plan'];
const rowOptions = ['canSaveSwedish', 'currentPlanSubject', 'groupMemberships'];

function groupMembership(value: unknown): StudyPlanIntakeGroupMembership {
  const row = studyPlanFields(value, ['groupId', 'groupName', 'membershipId', 'subject', 'schoolYear', 'startsOn', 'endsOn']);
  const startsOn = studyPlanDate(row.startsOn), endsOn = studyPlanDate(row.endsOn);
  const groupName = studyPlanClassLabel(row.groupName);
  if (startsOn > endsOn || !groupName.trim() || Array.from(groupName).length > 200) invalidStudyPlan();
  return { groupId: studyPlanUuid(row.groupId), groupName,
    membershipId: studyPlanUuid(row.membershipId), subject: studyPlanEnum(row.subject, ['SVEN', 'SVEA']),
    schoolYear: studyPlanInt(row.schoolYear, 2000, 2100), startsOn, endsOn };
}
export function parseStudyPlanIntakeRow(value: unknown): StudyPlanIntakeRow {
  const row = studyPlanFields(value, rowFields, rowOptions);
  const plan = studyPlanFields(row.plan, ['planId', 'revision', 'status']);
  const status = studyPlanEnum(plan.status, ['none', 'needs_completion', 'ready', 'current']);
  const planId = studyPlanNullable(plan.planId, studyPlanUuid), revision = studyPlanInt(plan.revision, 0);
  if ((status === 'none') !== (planId === null) || (planId === null) !== (revision === 0)) invalidStudyPlan();
  const swedish = parseStudyPlanSwedish(row.swedish);
  const canSaveSwedish = row.canSaveSwedish;
  if (canSaveSwedish !== undefined && typeof canSaveSwedish !== 'boolean') invalidStudyPlan();
  const currentPlanSubject = Object.hasOwn(row, 'currentPlanSubject')
    ? studyPlanNullable(row.currentPlanSubject, item => studyPlanEnum(item, ['SVEN', 'SVEA'])) : undefined;
  if (currentPlanSubject && (swedish.revision !== 0 || canSaveSwedish !== false || planId === null)) invalidStudyPlan();
  const groupSubjects = studyPlanUnique(studyPlanList(row.groupSubjects, item => studyPlanEnum(item, ['SVEN', 'SVEA']), 2), item => item);
  const groupMemberships = Object.hasOwn(row, 'groupMemberships')
    ? studyPlanUnique(studyPlanList(row.groupMemberships, groupMembership, 100), member => member.membershipId) : undefined;
  if (groupMemberships) {
    studyPlanUnique(groupMemberships, member => member.groupId);
    const subjects = new Set(groupMemberships.map(member => member.subject));
    if (subjects.size !== groupSubjects.length || groupSubjects.some(subject => !subjects.has(subject))) invalidStudyPlan();
  }
  return { ...studyPlanIntakePupil(row), swedish, groupSubjects, plan: { planId, revision, status },
    ...(canSaveSwedish !== undefined ? { canSaveSwedish } : {}), ...(currentPlanSubject !== undefined ? { currentPlanSubject } : {}),
    ...(groupMemberships ? { groupMemberships } : {}) };
}

export function parseStudyPlanIntakeRead(value: unknown) {
  const row = studyPlanFields(value, ['rows', 'canConfirmAssessment']);
  if (typeof row.canConfirmAssessment !== 'boolean') invalidStudyPlan();
  return { rows: pupils(row.rows, parseStudyPlanIntakeRow), canConfirmAssessment: row.canConfirmAssessment };
}

export function parseStudyPlanIntakePreview(value: unknown) {
  const { rows, previewToken } = studyPlanFields(value, ['rows', 'previewToken']);
  return { previewToken: studyPlanClassToken(previewToken), rows: pupils(rows, (value): StudyPlanIntakePreviewRow => {
    const { displayName, educationName, draftStatus, ...row } = studyPlanFields(value, [...rowFields, 'displayName', 'educationName', 'draftStatus'], rowOptions);
    return { ...parseStudyPlanIntakeRow(row), displayName: studyPlanClassLabel(displayName), educationName: studyPlanClassLabel(educationName),
      draftStatus: studyPlanEnum(draftStatus, ['ready', 'needs_completion', 'existing', 'blocked']) };
  }) };
}

export function parseStudyPlanIntakeDraftReceipt(value: unknown): StudyPlanIntakeDraftReceipt {
  const { rows, commandId } = studyPlanFields(value, ['commandId', 'rows']);
  return { commandId: studyPlanUuid(commandId), rows: pupils(rows, item => {
    const row = studyPlanFields(item, ['pupilId', 'placementId', 'outcome', 'planId', 'revision']);
    const outcome = studyPlanEnum(row.outcome, ['saved', 'existing', 'changed', 'blocked']);
    const planId = studyPlanNullable(row.planId, studyPlanUuid), revision = studyPlanInt(row.revision, 0);
    if ((planId === null) !== (revision === 0) || outcome === 'saved' && revision !== 1 || outcome === 'existing' && !planId) invalidStudyPlan();
    return { ...studyPlanIntakePupil(row), outcome, planId, revision };
  }) };
}

export function parseStudyPlanIntakeSwedishReceipt(value: unknown): StudyPlanIntakeSwedishReceipt {
  const row = studyPlanFields(value, ['commandId', 'pupilId', 'placementId', 'swedish']);
  const swedish = parseStudyPlanSwedish(row.swedish);
  if (!swedish.revision) invalidStudyPlan();
  return { ...studyPlanIntakePupil(row), commandId: studyPlanUuid(row.commandId), swedish };
}
