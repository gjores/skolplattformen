import { parseStudyPlanReadReply, parseStudyPlanReadRequest, type StudyPlanImpactReply } from './study-plan-contract.ts';
import { parseStudyGroupCommand, type StudyGroupCommand, type StudyGroupRead } from './study-group-contract.ts';
import { api } from './server-client.ts';

export type ReviewedChange = Extract<StudyPlanImpactReply, { status: 'compared' }>;
export type ContinueClassChange = (review: ReviewedChange, onReturn: (saved: boolean) => void) => void;

// Jämförelsen är ett läsunderlag. Ordinarie klass- och gruppkommandon prövar
// skrivbehörighet, perioder och konflikter på nytt när användaren bekräftar.
export async function reviewStillCurrent(review: ReviewedChange) {
  const { contractVersion, unitId, pupilId, placementId, on, target } = review;
  const request = parseStudyPlanReadRequest({ contractVersion, unitId, pupilId, placementId, view: 'impact', on, target });
  const reply = parseStudyPlanReadReply(await api.post<unknown>('/api/studieplaner/lasa', request), request);
  return reply.view === 'impact' && reply.status === 'compared' && JSON.stringify(reply.impact) === JSON.stringify(review.impact);
}

export function groupYear(on: string) {
  return Number(on.slice(0, 4)) - Number(on.slice(5, 7) < '07');
}

export function reviewedGroupChange(review: ReviewedChange, data: StudyGroupRead, commandId: string): StudyGroupCommand | null {
  const { target, impact, unitId, pupilId } = review;
  const on = impact.comparedOn;
  const schoolYear = groupYear(review.on);
  const base = { contractVersion: 'study_group_v1', commandId, unitId, schoolYear };
  if (target.kind === 'class_move' || data.unitId !== unitId || data.schoolYear !== schoolYear || !data.pupils.some(p => p.id === pupilId)
    || impact.issues.some(issue => ['group_membership_overlap', 'group_date_outside_period', 'group_overlap', 'group_period_outside',
      'different_parallel_set', 'separate_parallel_set'].includes(issue.code))) return null;
  const group = (id: string) => data.groups.find(g => g.id === id && g.active && g.startsOn <= on && g.endsOn >= on
    && impact.sources.groups.some(source => source.groupId === id && source.revision === g.revision));
  if (target.kind === 'group_add') {
    const destination = group(target.groupId);
    if (!destination || target.startsOn !== on || target.endsOn > destination.endsOn) return null;
    return parseStudyGroupCommand({ ...base, action: 'add_members', payload: { groupId: destination.id,
      members: [{ pupilId, startsOn: on, endsOn: target.endsOn, source: 'manual', sourceRef: null }] } });
  }
  const source = impact.sources.groups.find(item => item.membershipId === target.membershipId);
  const origin = source && group(source.groupId);
  const member = source && data.memberships.find(m => m.id === target.membershipId && m.groupId === source.groupId
    && m.pupilId === pupilId && source.startsOn === m.startsOn && source.endsOn === m.endsOn && m.startsOn <= on && on <= m.endsOn);
  if (!member || !origin) return null;
  if (target.kind === 'group_end') {
    if (member.endsOn === on) return null;
    return parseStudyGroupCommand({ ...base, action: 'end_member', payload: { membershipId: member.id, endsOn: on } });
  }
  const destination = group(target.toGroupId);
  if (!destination || destination.id === origin.id || destination.parallelSetId !== origin.parallelSetId || impact.sourceRemainder === undefined) return null;
  return parseStudyGroupCommand({ ...base, action: 'move_member', payload: { membershipId: member.id, toGroupId: destination.id, on } });
}
