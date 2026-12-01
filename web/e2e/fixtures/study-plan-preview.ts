// Stateful preview responses live in the Playwright process and survive a browser reload.
import { expect, type Page } from '@playwright/test';
import {
  parseStudyPlanCommand, parseStudyPlanReadReply, parseStudyPlanReadRequest, parseStudyPlanStatusRequest,
  STUDY_PLAN_CONTRACT_VERSION, type StudyPlanCommand, type StudyPlanCurrentReply, type StudyPlanImpact,
  type StudyPlanDateEdit, type StudyPlanImpactOption, type StudyPlanReadRequest, type StudyPlanReceipt, type StudyPlanScope,
} from '../../lib/study-plan-contract.ts';
import { studyPlanAt, studyPlanContentIssues, type StudyPlanContent, type StudyPlanSnapshot } from '../../lib/study-plan-model.ts';
import type { PupilCard, PupilListItem } from '../../lib/pupil-register-model.ts';

const id = (n: number) => `77101200-0000-4000-8000-${String(n).padStart(12, '0')}`;
const token = `sha256:${'f'.repeat(64)}`;
const on = '2026-10-12';
type Role = 'administrator' | 'rektor';
type FixturePupil = PupilListItem & { placementId: string; programCode: string; orientationCode: string };
const capabilities = { canEdit: false, canExport: false, canRevealPersonalNumber: false, canReadHistory: false };
export const studyPreviewPupils: Record<'sa' | 'bf', FixturePupil> = {
  sa: { id: id(50), displayName: 'Exempelelev Alfa', unitId: id(2), unitName: 'Exempelskolan Nord', classId: id(60), className: 'SA26',
    educationId: id(10), educationName: 'Samhällsvetenskap', grade: 1, status: 'aktuell', capabilities,
    placementId: id(450), programCode: 'SA25', orientationCode: 'SABEP' },
  bf: { id: id(51), displayName: 'Exempelelev Beta', unitId: id(3), unitName: 'Exempelskolan Syd', classId: id(61), className: 'BF26',
    educationId: id(11), educationName: 'Barn och fritid', grade: 1, status: 'aktuell', capabilities,
    placementId: id(451), programCode: 'BF25', orientationCode: 'BFPES' },
};

export function studyPreviewListPupils(): PupilListItem[] {
  return Object.values(studyPreviewPupils).map(({ placementId: _placement, programCode: _program, orientationCode: _orientation, ...pupil }) => pupil);
}

function scopeOf(pupil: FixturePupil): StudyPlanScope {
  return { contractVersion: STUDY_PLAN_CONTRACT_VERSION, pupilId: pupil.id, unitId: pupil.unitId, placementId: pupil.placementId };
}

const levelName = 'Engelska · Nivå 1';
const diplomaWorkName = 'Gymnasiearbete';
const course = { subjectCode: 'ENGE', subjectVersion: 1, itemCode: 'ENGE1000X', languageCode: null };
const groupPeriod = { startsOn: '2026-08-17', endsOn: '2026-12-18' };
const currentGroup = { groupId: id(490), name: 'Engelska grupp A', revision: 2, parallelSetId: id(494), course, ...groupPeriod };
const parallelGroup = { ...currentGroup, groupId: id(491), name: 'Engelska grupp B', revision: 3 };
const differentGroup = { ...currentGroup, groupId: id(492), name: 'Spanska grupp C', revision: 1, parallelSetId: id(495),
  course: { subjectCode: 'MODY', subjectVersion: 1, itemCode: 'MODY1000X', languageCode: 'es' } };
const currentMembership = { ...currentGroup, membershipId: id(493), groupStartsOn: groupPeriod.startsOn, groupEndsOn: groupPeriod.endsOn };
const otherEducationClass = { classId: id(496), name: 'BF26N', offeringId: id(497) };
export const studyImpactPreview = { currentMembership, parallelGroup, differentGroup, otherEducationClass };

const impactOptions: StudyPlanImpactOption[] = [
  { kind: 'class', classId: otherEducationClass.classId, name: otherEducationClass.name },
  { kind: 'group', ...parallelGroup }, { kind: 'group', ...differentGroup },
  { kind: 'membership', ...currentMembership },
];

function previewImpact(pupil: FixturePupil, plan: StudyPlanSnapshot, { on, target }: Extract<StudyPlanReadRequest, { view: 'impact' }>): StudyPlanImpact {
  const { groupId, name, startsOn, endsOn } = currentMembership;
  const before = { groupId, name, startsOn, endsOn };
  const base: Omit<StudyPlanImpact, 'result'> = {
    comparedOn: on, plan: { planId: plan.planId, revision: plan.revision }, issues: [], levels: [],
    sources: { classId: pupil.classId, classMembershipId: id(405), className: pupil.className,
      offeringId: pupil.educationId, targetOfferingId: null,
      groups: [{ groupId, revision: currentMembership.revision, startsOn, endsOn, membershipId: currentMembership.membershipId }] },
  };
  if (target.kind === 'class_move') {
    expect(target.classId).toBe(otherEducationClass.classId);
    return { ...base, result: 'review_education', issues: [{ code: 'target_offering_changed', field: 'path' }],
      sources: { ...base.sources, targetOfferingId: otherEducationClass.offeringId, targetClassName: otherEducationClass.name } };
  }
  if (target.kind !== 'group_move') throw new Error('Unexpected comparison target in the study plan fixture');
  expect(target.membershipId).toBe(currentMembership.membershipId);
  const proposed = [parallelGroup, differentGroup].find(group => group.groupId === target.toGroupId);
  if (!proposed) throw new Error('Unexpected comparison group in the study plan fixture');
  base.sources.groups.push({ groupId: proposed.groupId, revision: proposed.revision, startsOn: proposed.startsOn,
    endsOn: proposed.endsOn, membershipId: null });
  const levelId = plan.content.levels[0].id;
  if (proposed.parallelSetId !== currentMembership.parallelSetId) {
    return { ...base, result: 'follow_up', issues: [{ code: 'different_parallel_set', field: 'group' }],
      levels: [{ levelId, ref: course, label: levelName, change: 'needs_review', before, after: null },
      { levelId: null, ref: proposed.course, label: 'Moderna språk · Spanska', change: 'new_level', before: null,
        after: { groupId: proposed.groupId, name: proposed.name, startsOn: on, endsOn: proposed.endsOn } }] };
  }
  const previousDay = new Date(Date.parse(on) - 86_400_000).toISOString().slice(0, 10);
  return { ...base, result: 'same_level', sourceRemainder: { ...before, endsOn: previousDay },
    levels: [{ levelId, ref: course, label: levelName, change: 'same_level', before,
    after: { groupId: proposed.groupId, name: proposed.name, startsOn: on, endsOn: proposed.endsOn } }] };
}

function contentFor(pupil: FixturePupil): StudyPlanContent {
  return {
    path: { regime: 'national_gy25', programCode: pupil.programCode, orientationCode: pupil.orientationCode,
      apprenticeship: false, specialVariantCode: null },
    source: { offeringId: pupil.educationId, placementStartsOn: '2026-08-17', placementEndsOn: null,
      catalogId: token, programVersion: 1, choices: [] },
    levels: [
      { id: id(401), kind: 'gy25_level', subjectCode: 'ENGE', subjectVersion: 1, itemCode: 'ENGE1000X', points: 100, label: levelName,
        languageCode: null, attempts: [{ id: id(402), plannedStart: null, plannedEnd: null, actual: { certainty: 'recorded', start: null, end: null } }] },
      { id: id(403), kind: 'diploma_work', subjectCode: null, subjectVersion: null, itemCode: `GYAR${pupil.programCode}`, points: 100,
        label: diplomaWorkName, languageCode: null,
        attempts: [{ id: id(404), plannedStart: null, plannedEnd: null, actual: { certainty: 'recorded', start: null, end: null } }] },
    ],
    choices: [], decisions: [], dialogue: null, compulsorySchoolSubjects: [],
    distanceTeaching: { kind: 'none', minutes: null }, sourceIssues: [],
  };
}

function setPlannedDates(content: StudyPlanContent, dates: StudyPlanDateEdit[]) {
  for (const edit of dates) {
    const attempt = content.levels.find(level => level.id === edit.levelId)?.attempts.find(row => row.id === edit.attemptId);
    expect(attempt).toBeDefined();
    Object.assign(attempt!, { plannedStart: edit.plannedStart, plannedEnd: edit.plannedEnd });
  }
}

export async function mockStudyPlan(page: Page, options: {
  pupil: FixturePupil; readRole: () => Role; initial?: 'published' | 'published_unstarted'; impact?: boolean; dateSuggestion?: boolean; publishedSchedule?: boolean;
  scheduleCoverage?: boolean;
}) {
  const { pupil, readRole } = options;
  const scope = scopeOf(pupil), planId = id(pupil.programCode === 'SA25' ? 420 : 421);
  const headers = { 'X-Context-Epoch': '1', 'Cache-Control': 'no-store' };
  const snapshots: StudyPlanSnapshot[] = [];
  const commands: StudyPlanCommand[] = [];
  const comparisonReads: Extract<StudyPlanReadRequest, { view: 'options' | 'impact' }>[] = [];
  const receipts = new Map<string, { command: StudyPlanCommand; receipt: StudyPlanReceipt }>();
  let calendar: StudyPlanCurrentReply['calendar'] = [];
  let publishedSchedule = options.publishedSchedule === true;
  let allowed = true, forceConflict = false, holdNext: Promise<void> | null = null;
  const history = () => [...snapshots].reverse().map(({ content: _content, ...revision }) => revision);
  const save = (content: StudyPlanContent, effectiveOn: string | null = null): StudyPlanSnapshot => {
    const version: StudyPlanSnapshot = { planId, revision: snapshots.length + 1, state: effectiveOn === null ? 'draft' : 'current',
      effectiveOn, recordedAt: on + 'T10:00:00.000Z', content };
    snapshots.push(version);
    return version;
  };
  if (options.initial) {
    const content = contentFor(pupil);
    const attempt = content.levels[0].attempts[0];
    attempt.plannedStart = { kind: 'day', date: '2026-08-17' };
    attempt.plannedEnd = { kind: 'day', date: '2026-10-01' };
    if (options.initial === 'published') attempt.actual.start = { on: '2026-08-19', source: { kind: 'school_record', id: id(480) } };
    if (options.scheduleCoverage) {
      attempt.actual.start = { on: '2026-08-24', source: { kind: 'published_schedule', id: id(483) } };
      attempt.plannedEnd = { kind: 'term', schoolYear: 2026, term: 'VT' };
      content.levels[1].attempts[0].plannedStart = { kind: 'term', schoolYear: 2026, term: 'HT' };
    }
    if (options.impact) attempt.actual.end = { kind: 'completed', on: '2026-10-06', source: { kind: 'school_record', id: id(481) } };
    save(content, '2026-09-01');
  }

  await page.route('**/api/elever/elev?*', async route => {
    const request = new URL(route.request().url());
    expect(request.searchParams.get('pupilId')).toBe(pupil.id);
    const { placementId, programCode: _program, orientationCode: _orientation, ...row } = pupil;
    const card: PupilCard = { ...row, version: 1,
      placements: [{ id: placementId, unitId: pupil.unitId, educationId: pupil.educationId, startsOn: '2026-08-17', endsOn: null }],
      classes: [{ id: id(405), classId: pupil.classId!, placementId, startsOn: '2026-08-17', endsOn: null }],
    };
    await route.fulfill({ json: card, headers });
  });

  await page.route('**/api/studieplaner/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname, body = request.postDataJSON();
    expect(request.method()).toBe('POST');
    if (path === '/api/studieplaner/mottagande') {
      expect(body.action).toBe('read');
      expect(body.unitId).toBe(pupil.unitId);
      expect(body.pupils).toEqual([{ pupilId: pupil.id, placementId: pupil.placementId }]);
      if (!allowed) return route.fulfill({ status: 403, json: { code: 'forbidden', correlationId: 'synthetic-study-plan' }, headers });
      const latest = snapshots.at(-1);
      return route.fulfill({ headers, json: { canConfirmAssessment: readRole() === 'rektor', rows: [{
        pupilId: pupil.id, placementId: pupil.placementId, groupSubjects: [],
        swedish: { revision: 0, subject: null, assessment: null, effectiveOn: null },
        plan: { planId: latest?.planId ?? null, revision: latest?.revision ?? 0,
          status: latest ? latest.state === 'current' ? 'current' : 'needs_completion' : 'none' },
      }] } });
    }
    expect({ unitId: body.unitId, pupilId: body.pupilId, placementId: body.placementId }).toEqual({ unitId: pupil.unitId, pupilId: pupil.id, placementId: pupil.placementId });
    if (!allowed) return route.fulfill({ status: 403, json: { code: 'forbidden', correlationId: 'synthetic-study-plan' }, headers });

    if (path === '/api/studieplaner/lasa') {
      const read = parseStudyPlanReadRequest(body);
      const latest = snapshots.at(-1) ?? null, current = studyPlanAt(snapshots, read.on);
      if (read.view === 'history') return route.fulfill({ json: { ...scope, view: read.view, on: read.on,
        version: read.revision === undefined ? current : snapshots.find(r => r.revision === read.revision) ?? null, history: history() }, headers });
      if (read.view === 'options' || read.view === 'impact') {
        comparisonReads.push(read);
        const result = read.view === 'options'
          ? { ...read, status: options.impact ? 'available' : 'unavailable', options: options.impact ? impactOptions : [] }
          : options.impact && current
            ? { ...read, status: 'compared', impact: previewImpact(pupil, current, read) }
            : { ...read, status: 'unavailable', impact: null };
        return route.fulfill({ json: parseStudyPlanReadReply(result, read), headers });
      }
      expect(read.view).toBe('current');
      const suggestedLevel = latest?.content.levels[0];
      const suggestedAttempt = suggestedLevel?.attempts[0];
      const dateSuggestions: StudyPlanDateEdit[] = options.dateSuggestion && suggestedLevel && suggestedAttempt
        && !suggestedAttempt.plannedStart && !suggestedAttempt.plannedEnd
        ? [{ levelId: suggestedLevel.id, attemptId: suggestedAttempt.id,
          plannedStart: { kind: 'day', date: '2027-01-18' }, plannedEnd: { kind: 'day', date: '2027-06-14' } }]
        : [];
      const result: StudyPlanCurrentReply = { ...scope, on: read.on, view: 'current',
        current, draft: latest?.state === 'draft' ? latest : null, history: history(), latestRevision: latest?.revision ?? 0,
        canMakeCurrent: readRole() === 'rektor', sourceToken: token, basisStatus: 'ready', basisIssues: [], availableLevels: [], calendar, dateSuggestions,
        ...(publishedSchedule && current ? { schedule: [{ revision: current.revision, levelId: current.content.levels[0].id,
          attemptId: current.content.levels[0].attempts[0].id, firstPassOn: '2026-08-24', scheduledNow: true }] } : {}),
        ...(options.scheduleCoverage && current ? { uncoveredSchedule: [{ revision: current.revision, levelId: current.content.levels[1].id,
          attemptId: current.content.levels[1].attempts[0].id, reason: 'unsupported_level' }] } : {}),
      };
      return route.fulfill({ json: result, headers });
    }

    if (path === '/api/studieplaner/status') {
      const request = parseStudyPlanStatusRequest(body);
      return route.fulfill({ json: { ...request, receipt: receipts.get(request.commandId)?.receipt ?? null }, headers });
    }
    expect(path).toBe('/api/studieplaner/kommando');
    const command = parseStudyPlanCommand(body);
    commands.push(command);
    const reply = { ...scope, commandId: command.commandId };
    const prior = receipts.get(command.commandId);
    if (prior) {
      expect(prior.command).toEqual(command);
      return route.fulfill({ json: { ...reply, status: 'saved', receipt: prior.receipt }, headers });
    }
    if (holdNext) {
      const pending = holdNext;
      holdNext = null;
      await pending;
    }
    if (forceConflict || command.expectedRevision !== snapshots.length) {
      forceConflict = false;
      return route.fulfill({ json: { ...reply, status: 'conflict', reason: 'revision', latestRevision: snapshots.length }, headers });
    }
    expect(command.expectedSourceToken).toBe(token);
    const content = structuredClone(snapshots.at(-1)?.content ?? contentFor(pupil));
    let effectiveOn: string | null = null;
    switch (command.action) {
      case 'prepare_draft':
        if (command.payload.apprenticeship !== undefined) content.path.apprenticeship = command.payload.apprenticeship;
        if (command.payload.distanceTeaching) content.distanceTeaching = command.payload.distanceTeaching;
        if (command.payload.compulsorySchoolSubjects !== undefined) content.compulsorySchoolSubjects = command.payload.compulsorySchoolSubjects;
        setPlannedDates(content, command.payload.dates);
        content.dialogue = null;
        break;
      case 'update_planned_dates':
        expect(readRole()).toBe('rektor');
        expect(snapshots.at(-1)?.state).toBe('current');
        setPlannedDates(content, command.payload.dates);
        effectiveOn = on;
        break;
      case 'record_dialogue':
        content.dialogue = { on: command.payload.on, reviewedRevision: command.expectedRevision };
        break;
      case 'make_current': {
        expect(readRole()).toBe('rektor');
        const issues = studyPlanContentIssues(content);
        if (issues.length) return route.fulfill({ json: { ...reply, status: 'incomplete', issues }, headers });
        effectiveOn = command.payload.effectiveOn;
        break;
      }
      case 'record_actual': {
        const payload = command.payload;
        for (const edit of 'events' in payload ? payload.events : [payload]) {
          const row = content.levels.find(level => level.id === edit.levelId)?.attempts.find(attempt => attempt.id === edit.attemptId);
          expect(row).toBeDefined();
          const { kind, ...fact } = edit.event;
          if (kind === 'started') {
            row!.actual.start = fact;
            row!.actual.certainty = 'recorded';
          } else row!.actual.end = { kind, ...fact };
        }
        if (snapshots.at(-1)?.state === 'current') effectiveOn = snapshots.at(-1)!.effectiveOn;
        break;
      }
      case 'record_decision':
        expect(readRole()).toBe('rektor');
        content.decisions.push(command.payload.decision);
        content.dialogue = null;
    }
    const snapshot = save(content, effectiveOn);
    const receipt = { commandId: command.commandId, action: command.action, snapshot };
    receipts.set(command.commandId, { command, receipt });
    return route.fulfill({ json: { ...reply, status: 'saved', receipt }, headers });
  });

  return {
    planId, levelName, diplomaWorkName, snapshots, commands, comparisonReads,
    addCalendar() {
      calendar = [{ schoolYear: 2028, htStart: '2028-08-21', htEnd: '2028-12-22', vtStart: '2029-01-10', vtEnd: '2029-06-13' }];
    },
    withdrawSchedule() { publishedSchedule = false; },
    deny() { allowed = false; },
    conflict() {
      const previous = snapshots.at(-1);
      if (previous) save(structuredClone(previous.content));
      forceConflict = true;
    },
    holdCommand() {
      let release!: () => void;
      holdNext = new Promise(resolve => { release = resolve; });
      return release;
    },
  };
}
