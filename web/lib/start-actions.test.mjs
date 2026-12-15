import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allocationTasks, calendarTasks, choiceTasks, intakeTasks } from './start-actions.ts';

test('uppgifter för en kull räknas en gång, saknad timplan visas för rätt klass', () => {
  const summary = { on: '2026-12-14', cohorts: [{ id: 'a', name: 'Kull', unplaced: 2, possible: 2,
    classes: [{ id: '1', name: 'A', count: 0, timetable: true }, { id: '2', name: 'B', count: 0, timetable: false }] }] };
  const [roster, timetable] = intakeTasks(summary);
  assert.equal(roster.target.classId, '1');
  assert.equal(roster.target.unplaced, true);
  assert.equal(timetable.target.classId, '2');
  assert.equal(timetable.target.unplaced, false);
  assert.match(timetable.title, /B saknar timplan/);
  const c = summary.cohorts[0];
  c.classes[0].next = '2027-01-11';
  c.unplaced = c.possible = 0;
  assert.equal(intakeTasks(summary).length, 1);
  c.classes[1].timetable = true;
  c.classes[1].count = 2;
  assert.deepEqual(intakeTasks(summary), []);
});
test('huvudmannens ram, väntan på annan roll och eget utkast skiljs åt', () => {
  const read = { target: { kind: 'school' }, mode: 'ram', calendar: null, frame: null, capabilities: { canCreate: [] } };
  assert.equal(calendarTasks(read)[0].waiting, true);
  assert.equal(calendarTasks({ ...read, calendar: {} }).length, 0);
  assert.equal(calendarTasks({ ...read, target: { kind: 'frame' }, capabilities: { canCreate: ['proposal'] } })[0].waiting, false);
  assert.equal(calendarTasks({ ...read, mode: 'eget' }).length, 0);
});
test('publiceringshinder kräver ändringsrätt och utkast, beslut påverkas inte', () => {
  const read = { capabilities: { canEdit: true }, version: { status: 'draft', versionNo: 2 }, blockers: [{ code: 'a', message: 'A' }, { code: 'a', message: 'A' }] };
  assert.equal(allocationTasks(read).length, 1);
  assert.equal(allocationTasks({ ...read, capabilities: { canEdit: false } }).length, 0);
  assert.equal(allocationTasks({ ...read, version: { status: 'published' } }).length, 0);
});
test('saknad tid prioriteras före följdfel för samma valbara block', () => {
  const valplan = { id: 'block', name: 'Språk', kind: 'modernLanguage', rows: [], courses: [{ id: 'fr', name: 'Franska', points: 100, classIds: null, minutesHt: 0, minutesVt: 0 }] };
  const tasks = choiceTasks({ valplans: [{ valplan }], rows: [], classCourses: [] });
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].issue.courseId, 'fr');
  assert.match(tasks[0].button, /Franska/);
});
