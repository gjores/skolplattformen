import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cohortText, intakeTarget, preparationTasks, schoolActionDate, summarizeIntake } from './school-actions.ts';

const row = { pupilId: 'private-id', name: 'Elevnamn', placementId: 'private-row', offeringId: 'a', classification: 'unplaced', canAllocate: true };
const basis = { unitId: 'school', schoolYear: 2026, resurser: { klass: [{ ref: '1', name: 'BF' }, { ref: '2', name: 'BF' }],
  grupp: [{ ref: 'g', name: 'SvA' }] }, participants: { emptyClasses: ['1'], emptyGroups: [], teachingRefs: [] } };
const data = { unitId: 'school', schoolYear: 2026, on: '2026-12-14', canAllocate: true, offerings: [{ id: 'a', name: 'Barn' }, { id: 'b', name: 'Fritid' }],
  classes: [{ id: '1', name: 'BF', offeringId: 'a', count: 0 }, { id: '2', name: 'BF', offeringId: 'b', count: 5 }], rows: [row, { ...row, canAllocate: false }] };

test('kull och berörd klass binds på id, aldrig namn. Inga elevuppgifter följer med', () => {
  const summary = summarizeIntake(data);
  assert.doesNotMatch(JSON.stringify(summary), /private|Elevnamn/);
  const tasks = preparationTasks(basis, summary);
  assert.equal(tasks.count, 1);
  const [{ cohort, empty }] = tasks.cohorts;
  assert.equal(empty[0].id, '1');
  assert.match(cohortText(cohort, summary.on), /2 elever.*fördela 1/);
  assert.equal(intakeTarget(cohort, summary.on, empty[0]).unplaced, true);
  assert.equal(preparationTasks(basis, { ...summary, unitId: 'other' }).cohorts.length, 0);
  assert.equal(preparationTasks(basis, { ...summary, schoolYear: 2027 }).cohorts.length, 0);
  assert.equal(preparationTasks(basis, null).missing.length, 1);
});
test('tom klass, delvis, klart och kommande bokningar är skilda lägen', () => {
  const filled = { ...basis, participants: { ...basis.participants, emptyClasses: [] } };
  const partial = summarizeIntake({ ...data, rows: [row] });
  assert.equal(preparationTasks(filled, partial).count, 1);
  const complete = summarizeIntake({ ...data, rows: [] });
  assert.equal(preparationTasks(filled, complete).count, 0);
  assert.equal(preparationTasks(basis, complete).count, 1);
  assert.equal(intakeTarget(complete.cohorts[0], data.on).unplaced, false);
  const [booked] = summarizeIntake({ ...data, rows: ['2027-01-11', '2027-01-09'].map(startsOn => ({ ...row, classification: 'booked', membership: { classId: '1', startsOn } })) }).cohorts;
  assert.equal(booked.unplaced, 0);
  assert.deepEqual(intakeTarget(booked, data.on, booked.classes[0]), { classId: '1', offeringId: 'a', on: '2027-01-09', unplaced: false });
});
test('håller sig i läsåret och väljer klassens första giltiga datum', () => {
  assert.equal(schoolActionDate(data.on, 2027), '2027-07-01');
  assert.equal(schoolActionDate(data.on, 2025), '2026-06-30');
  assert.equal(schoolActionDate(data.on, 2026), data.on);
  assert.equal(intakeTarget(summarizeIntake(data).cohorts[0], '2026-07-01', { ...data.classes[0], startsOn: '2026-08-19' }).on, '2026-08-19');
});
test('gruppväg och äldre block bevarar olika källa', () => {
  for (const blockId of [null, 'block']) {
    const { groups } = preparationTasks({ ...basis, participants: { emptyClasses: [], emptyGroups: [{ id: 'g', blockId }] } }, null);
    assert.deepEqual(groups, [{ id: 'g', name: 'SvA', blockId }]);
  }
});
