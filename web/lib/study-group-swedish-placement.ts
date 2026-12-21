import { ProgramplanContractError } from './programplan-catalog.ts';
import { studyPlanDate, studyPlanEnum, studyPlanFields, studyPlanInt, studyPlanList, studyPlanNullable, studyPlanUnique, studyPlanUuid } from './study-plan-model.ts';

export type SwedishPlacementScope = { unitId: string; schoolYear: number; level: 1 | 2 | 3; classIds: string[]; on: string };
export type SwedishPlacementRequest = SwedishPlacementScope & (
  | { action: 'preview' }
  | { action: 'save'; commandId: string; previewToken: string; pupilIds: string[] }
);
const statuses = ['suggested', 'placed', 'choice_missing', 'assessment_pending', 'plan_unclear', 'group_missing', 'group_ambiguous', 'conflict'] as const;
export type SwedishPlacementRow = {
  pupilId: string; classId: string; subject: 'SVEN' | 'SVEA' | null; source: 'plan' | 'choice' | null;
  groupId: string | null; startsOn: string; endsOn: string; status: typeof statuses[number];
};
export type SwedishPlacementPreview = { previewToken: string; rows: SwedishPlacementRow[] };
export type SwedishPlacementReceipt = { commandId: string; pupilIds: string[]; replayed: boolean };

function invalid(): never { throw new ProgramplanContractError('invalid_study_group'); }
function ids(value: unknown): string[] {
  const values = studyPlanUnique(studyPlanList(value, studyPlanUuid, 500), id => id);
  if (!values.length) invalid();
  return values;
}
function token(value: unknown): string {
  if (typeof value !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(value)) invalid();
  return value;
}

// Only the selection travels back. The server resolves the subject, dates and target group again.
export function parseSwedishPlacementRequest(value: unknown): SwedishPlacementRequest {
  try {
    const required = ['action', 'unitId', 'schoolYear', 'level', 'classIds', 'on'];
    const extra = ['commandId', 'previewToken', 'pupilIds'];
    const r = studyPlanFields(value, required, extra);
    const action = studyPlanEnum(r.action, ['preview', 'save']);
    const schoolYear = studyPlanInt(r.schoolYear, 2000, 2100);
    const on = studyPlanDate(r.on);
    if (on < schoolYear + '-07-01' || on > (schoolYear + 1) + '-06-30') invalid();
    const scope = { unitId: studyPlanUuid(r.unitId), schoolYear, level: studyPlanInt(r.level, 1, 3) as 1 | 2 | 3, classIds: ids(r.classIds), on };
    if (action === 'preview') {
      if (extra.some(key => Object.hasOwn(r, key))) invalid();
      return { ...scope, action };
    }
    return { ...scope, action, commandId: studyPlanUuid(r.commandId), previewToken: token(r.previewToken), pupilIds: ids(r.pupilIds) };
  } catch { return invalid(); }
}

function row(value: unknown): SwedishPlacementRow {
  const r = studyPlanFields(value, ['pupilId', 'classId', 'subject', 'source', 'groupId', 'startsOn', 'endsOn', 'status']);
  const status = studyPlanEnum(r.status, statuses);
  const subject = studyPlanNullable(r.subject, s => studyPlanEnum(s, ['SVEN', 'SVEA']));
  const source = studyPlanNullable(r.source, s => studyPlanEnum(s, ['plan', 'choice']));
  const groupId = studyPlanNullable(r.groupId, studyPlanUuid);
  const startsOn = studyPlanDate(r.startsOn), endsOn = studyPlanDate(r.endsOn);
  if (startsOn > endsOn || (status === 'suggested' || status === 'placed') !== Boolean(groupId)
    || groupId && (!subject || !source) || status === 'assessment_pending' && subject !== 'SVEA') invalid();
  return { pupilId: studyPlanUuid(r.pupilId), classId: studyPlanUuid(r.classId), subject, source, groupId, startsOn, endsOn, status };
}
export function parseSwedishPlacementPreview(value: unknown): SwedishPlacementPreview {
  const r = studyPlanFields(value, ['previewToken', 'rows']);
  return { previewToken: token(r.previewToken), rows: studyPlanUnique(studyPlanList(r.rows, row, 100000), item => item.pupilId) };
}
export function parseSwedishPlacementReceipt(value: unknown): SwedishPlacementReceipt {
  const r = studyPlanFields(value, ['commandId', 'pupilIds', 'replayed']);
  if (typeof r.replayed !== 'boolean') invalid();
  return { commandId: studyPlanUuid(r.commandId), pupilIds: ids(r.pupilIds), replayed: r.replayed };
}
