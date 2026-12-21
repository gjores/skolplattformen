#!/usr/bin/env node
// Endast en ny PostgreSQL-instans med migrationskedjan och syntetiska elever.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createEphemeralMigratedDb } from './ephemeral-migrated-db.mjs';
import { seedElectiveTimeFrame } from './elective-time-fixtures.mjs';
import { createTjanstFixture } from './tjanst-fixtures.mjs';
import { parseSwedishPlacementPreview, parseSwedishPlacementReceipt } from '../../web/lib/study-group-swedish-placement.ts';

const instance = await createEphemeralMigratedDb();
try {
  await instance.db.begin(async tx => {
    const f = await createTjanstFixture(tx);
    const { unitId, schoolYear, frameSourceKey } = await seedElectiveTimeFrame(tx, f);
    const classId = frameSourceKey.split(':')[1], classIds = [classId];
    const on = schoolYear + '-08-15', late = schoolYear + '-09-02', until = schoolYear + '-11-30';
    const scope = { unitId, schoolYear, classIds, level: 1, on };
    const [a, b, hidden] = [f.pupils.inGroup, f.pupils.inGroup2, f.pupils.outside];
    const call = async (input, t = tx) => (await t`select public.study_group_swedish_placement(${t.json(input)}) response`)[0].response.result;
    const preview = async () => parseSwedishPlacementPreview(await call({ ...scope, action: 'preview' }));
    const command = (review, pupilIds) => ({ ...scope, action: 'save', pupilIds, commandId: randomUUID(), previewToken: review.previewToken });
    const deny = (input, code) => assert.rejects(tx.savepoint(t => call(input, t)), { code });
    const setChoice = async (pupilId, subject, assessment, expectedRevision = 0) => {
      const [{ id: placementId }] = await tx`select id from public.pupil_placements where pupil_id=${pupilId}`;
      const input = { action: 'save_swedish', commandId: randomUUID(), unitId, pupilId, placementId, expectedRevision,
        subject, assessment, effectiveOn: on };
      await tx`select public.individual_study_plan_intake(${tx.json(input)})`;
    };

    await f.actor(tx, 'principalA');
    const [source] = await tx`select source_key from public.study_group_swedish_sources(${unitId},${schoolYear}) where class_id=${classId} and level_no=1`;
    const sv = { groupId: randomUUID(), name: 'Svenska', classIds, subjectCode: 'SVEN', expectedRevision: 0, forecast: 20 };
    const sva = { ...sv, groupId: randomUUID(), subjectCode: 'SVEA', name: 'SvA' };
    const organize = async (groups, t = tx) => {
      const input = { action: 'organize_swedish', unitId, schoolYear, commandId: randomUUID(), contractVersion: 'study_group_v1',
        payload: { sources: [{ classId, sourceKey: source.source_key }], groups } };
      return (await t`select public.study_group_command(${t.json(input)}) response`)[0].response.result.read.groups;
    };
    const groups = await organize([sv, sva]);
    assert.deepEqual((await preview()).rows, []);
    await tx`update public.pupil_placements set offering_id=(select offering_id from public.school_classes where id=${classId}),starts_on=${on}
      where unit_id=${unitId}`;
    await tx`update public.pupil_class_memberships set class_id=${classId},starts_on=${late},ends_on=${until} where unit_id=${unitId}`;
    await tx`update public.pupils set protected_identity=true where id=${hidden}`;
    await f.actor(tx, 'principalB');
    await deny({ ...scope, action: 'preview' }, '42501');
    await f.actor(tx, 'teacherGroup');
    await deny({ ...scope, action: 'preview' }, '42501');
    await f.actor(tx, 'principalA');
    const missing = await preview();
    assert.deepEqual(missing.rows.map(r => r.status), ['choice_missing', 'choice_missing']);
    await deny(command(missing, [hidden]), '42501');
    await deny(command(missing, [b]), '40001');
    console.log('PASS Tomma grupper, skolmandat, skyddad elev och öppna val.');

    await setChoice(a, 'SVEN', null);
    await setChoice(b, 'SVEA', 'pending');
    const pending = await preview();
    assert.equal(pending.rows.find(r => r.pupilId === b).status, 'assessment_pending');
    await deny(command(pending, [a, b]), '40001');
    await setChoice(b, 'SVEA', 'confirmed', 1);
    await deny(command(pending, [a]), '40001');
    await tx`update public.pupil_placements set offering_id=${f.id(40)} where pupil_id=${a}`;
    assert.equal((await preview()).rows.find(r => r.pupilId === a).status, 'conflict');
    await tx`update public.pupil_placements set offering_id=(select offering_id from public.school_classes where id=${classId})
      where pupil_id=${a}`;
    const ready = await preview();
    for (const [pupilId, groupId] of [[a, sv.groupId], [b, sva.groupId]]) {
      const row = ready.rows.find(r => r.pupilId === pupilId);
      assert.equal(row.groupId, groupId);
      assert.equal(row.status, 'suggested');
      assert.equal(row.startsOn, late);
      assert.equal(row.endsOn, until);
    }
    const save = command(ready, [a, b]);
    await f.actor(tx, 'admin');
    await deny(save, '40001');
    await f.actor(tx, 'principalA');
    await deny({ ...save, groupId: sva.groupId }, '22023');
    assert.equal(parseSwedishPlacementReceipt(await call(save)).replayed, false);
    assert.equal(parseSwedishPlacementReceipt(await call(save)).replayed, true);
    await deny({ ...save, pupilIds: [a] }, '40001');
    const placed = await preview();
    assert.deepEqual(placed.rows.map(r => r.status), ['placed', 'placed']);
    await deny(command(placed, [a]), '40001');
    assert.equal((await tx`select id from public.study_group_memberships where unit_id=${unitId}`).length, 2);
    assert.equal((await tx`select id from public.study_group_history where command_id=${save.commandId}`).length, 2);
    assert.equal((await tx`select id from public.individual_study_plans where unit_id=${unitId}`).length, 0);
    assert.ok(groups.every(g => g.revision === 1));
    assert.deepEqual((await tx`select revision from public.study_groups where unit_id=${unitId}`).map(g => g.revision), [1, 1]);
    console.log('PASS Bekräftad SvA, ändrat val, sen start, omförsök och befintliga medlemskap utan studieplan.');

    await tx`update public.pupils set protected_identity=true where id=${b}`;
    await deny(save, '42501');
    await tx`update public.pupils set protected_identity=false where id in (${b},${hidden})`;
    await setChoice(b, 'SVEN', null, 2);
    assert.equal((await preview()).rows.find(r => r.pupilId === b).status, 'conflict');

    // Syntetiskt innehåll representerar här en redan gällande plan, utan tidigare val i Elevmottagande.
    const [{ id: planId }] = await tx`
      insert into public.individual_study_plans(placement_id,customer_id,pupil_id,unit_id,offering_id)
        select id,customer_id,pupil_id,unit_id,offering_id from public.pupil_placements where pupil_id=${hidden} returning id`;
    const levelId = randomUUID();
    const course = groups.find(g => g.id === sv.groupId).course;
    const plannedStart = { kind: 'day', date: schoolYear + '-10-01' };
    const plannedEnd = { kind: 'term', schoolYear, term: 'HT' };
    const plan = async (revision, end, overrides = {}) => {
      const content = { path: { regime: 'national_gy25' }, decisions: [],
        choices: [{ id: 'svenska', state: 'confirmed', levelIds: [levelId] }],
        levels: [{ ...course, id: levelId, kind: 'gy25_level', ...overrides, attempts: [{ plannedStart, plannedEnd: end }] }] };
      await tx`insert into public.individual_study_plan_revisions(plan_id,revision,state,effective_on,source_token,
        content,actor_identity_id,assignment_id) values(${planId},${revision},'current',${on},public.tjanst_hash(${tx.json(content)}),
        ${tx.json(content)},public.current_identity_id(),${f.roles.principalA})`;
    };
    await plan(1, null);
    assert.equal((await preview()).rows.find(r => r.pupilId === hidden).status, 'plan_unclear');
    await plan(2, plannedEnd, { subjectVersion: course.subjectVersion + 1 });
    assert.equal((await preview()).rows.find(r => r.pupilId === hidden).status, 'plan_unclear');
    await plan(3, plannedEnd);
    const current = await preview();
    assert.deepEqual(current.rows.find(r => r.pupilId === hidden), { pupilId: hidden, classId, subject: 'SVEN', groupId: sv.groupId,
      source: 'plan', status: 'suggested', startsOn: plannedStart.date, endsOn: until });
    await plan(4, plannedEnd);
    await deny(command(current, [hidden]), '40001');
    const beforeGroup = await preview();
    await organize([{ ...sv, expectedRevision: 1 }, { ...sva, expectedRevision: 1 }, { ...sv, groupId: randomUUID(), name: 'Svenska 2' }]);
    await deny(command(beforeGroup, [hidden]), '40001');
    const ambiguous = await preview();
    assert.equal(ambiguous.rows.find(r => r.pupilId === a).status, 'placed');
    assert.equal(ambiguous.rows.find(r => r.pupilId === hidden).status, 'group_ambiguous');
    await deny(command(ambiguous, [hidden]), '40001');
    await plan(5, plannedEnd, groups.find(g => g.id === sva.groupId).course);
    const assessment = await preview();
    assert.equal(assessment.rows.find(r => r.pupilId === hidden).status, 'assessment_pending');
    await deny(command(assessment, [hidden]), '40001');
    await plan(6, { kind: 'day', date: plannedStart.date });
    const tooLate = parseSwedishPlacementPreview(await call({ ...scope, action: 'preview', on: schoolYear + '-10-02' }));
    assert.ok(tooLate.rows.every(r => r.startsOn >= schoolYear + '-10-02' && r.startsOn <= r.endsOn));
    assert.equal(tooLate.rows.find(r => r.pupilId === hidden).groupId, null);
    assert.equal((await tx`select id from public.study_group_memberships where unit_id=${unitId}`).length, 2);
    assert.equal((await tx`select revision from public.individual_study_plan_revisions where plan_id=${planId}`).length, 6);
    console.log('PASS Förnyad skyddskontroll, fel ämne, gällande plan, nivåversion, period, ändrad plan och flera grupper.');
  });
} finally { await instance.end(); }
