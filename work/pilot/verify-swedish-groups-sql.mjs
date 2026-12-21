#!/usr/bin/env node
// Test the real commands in a new PostgreSQL instance, using only synthetic data.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createEphemeralMigratedDb } from './ephemeral-migrated-db.mjs';
import { seedElectiveTimeFrame } from './elective-time-fixtures.mjs';
import { createTjanstFixture, planRead, staffWithDuties } from './tjanst-fixtures.mjs';
import { yearManual, yearPreview, yearRowPayload, yearSend } from './tjanst-year-fixtures.mjs';
import { parseStudyGroupRead, parseStudyGroupReply } from '../../web/lib/study-group-contract.ts';
import { parseYearPlanReadReply } from '../../web/lib/tjanst-contract.ts';

const instance = await createEphemeralMigratedDb();
try {
  await instance.db.begin(async tx => {
    const fixture = await createTjanstFixture(tx);
    const first = await seedElectiveTimeFrame(tx, fixture);
    const second = await seedElectiveTimeFrame(tx, fixture);
    const { unitId, schoolYear } = first;
    const [classA, classB] = [first, second].map(s => s.frameSourceKey.split(':')[1]);
    const scope = { unitId, schoolYear };
    const teachers = [];
    for (const familyName of ['Svensklärare A', 'Svensklärare B', 'SvA-lärare']) {
      teachers.push(await staffWithDuties(tx, fixture, { familyName, startsOn: '2025-07-01',
        duties: [{ unitId, percent: 100, startsOn: `${schoolYear}-07-01` }] }));
    }
    await fixture.actor(tx, 'principalA');
    const read = async () => parseStudyGroupRead((await tx`select public.study_group_read(${tx.json(scope)}) response`)[0].response.result, scope);
    const readPlan = async () => parseYearPlanReadReply(await planRead(tx, scope), scope);
    const write = async (t, action, payload, commandId = randomUUID()) => {
      const command = { contractVersion: 'study_group_v1', commandId, ...scope, action, payload };
      const [response] = await t`select public.study_group_command(${t.json(command)}) result`;
      return parseStudyGroupReply(response.result.result, command);
    };
    const denied = (action, payload, code, hint) => assert.rejects(
      tx.savepoint(t => write(t, action, payload)), { code, hint });

    const original = await read();
    const sources = [classA, classB].map(classId => {
      const found = original.svenskaSources.find(s => s.classId === classId && s.level === 1);
      assert.ok(found, 'link an alternative row for both synthetic empty classes');
      return { classId, sourceKey: found.sourceKey };
    });
    assert.equal(original.pupils.some(p => p.classIds.some(id => id === classA || id === classB)), false);
    const simultaneousSetId = randomUUID();
    const swedishA = { groupId: randomUUID(), name: 'Svenska A', subjectCode: 'SVEN', classIds: [classA], forecast: 20, reservedSeats: 24, simultaneousSetId, expectedRevision: 0 };
    const swedishB = { ...swedishA, groupId: randomUUID(), name: 'Svenska B', classIds: [classB] };
    const sva = { ...swedishA, groupId: randomUUID(), name: 'SvA A och B', subjectCode: 'SVEA', classIds: [classA, classB], forecast: 8, reservedSeats: 12 };
    const payload = { sources, groups: [swedishA, swedishB, sva] };
    const commandId = randomUUID();
    await fixture.actor(tx, 'principalB');
    await assert.rejects(tx.savepoint(t => write(t, 'organize_swedish', payload)), { code: '42501' });
    await fixture.actor(tx, 'principalA');
    for (const reservedSeats of [0, 1000, null, '24']) {
      await denied('organize_swedish', { sources, groups: [{ ...swedishA, reservedSeats }, swedishB, sva] }, '22023', 'study_group_invalid');
    }
    await denied('organize_swedish', { sources, groups: [swedishA, swedishB, { ...sva, simultaneousSetId: randomUUID() }] },
      '22023', 'study_group_swedish_complete');
    // Two otherwise independent organisations cannot silently take over each other's simultaneous series.
    await assert.rejects(tx.savepoint(async t => {
      await write(t, 'organize_swedish', { sources: [sources[0]], groups: [swedishA, { ...sva, classIds: [classA] }] });
      await write(t, 'organize_swedish', { sources: [sources[1]], groups: [swedishB, { ...sva, groupId: randomUUID(), classIds: [classB] }] });
    }), { code: '22023', hint: 'study_group_swedish_complete' });
    // Synthetic variation of one approved timetable in this savepoint only. Restore all guards before calling the command.
    await assert.rejects(tx.savepoint(async t => {
      const [{ plan_id, row_key, school_minutes }] = await t`select c.plan_id,c.row_key,c.school_minutes
        from public.study_group_swedish_sources(${unitId},${schoolYear}) s
        join public.timplan_time_cells_v2 c on c.plan_id=s.timplan_id
        where s.class_id=${classB} and s.level_no=1 and c.row_key=${sources[1].sourceKey.split(':').slice(3).join(':')}`;
      const term = school_minutes.findIndex(minutes => minutes > 0);
      assert.ok(term === 0 || term === 1);
      school_minutes[term] += 60;
      await t`set local session_replication_role=replica`;
      await t`update public.timplan_time_cells_v2 set school_minutes=${t.json(school_minutes)} where plan_id=${plan_id} and row_key=${row_key}`;
      await t`set local session_replication_role=origin`;
      await write(t, 'organize_swedish', payload);
    }), { code: '22023', hint: 'study_group_swedish_time' });
    assert.deepEqual(await read(), original);
    console.log('PASS Fel skola, felaktig salreserv, ofullständig serie och olika timplanstider stoppas utan delvis sparade grupper.');
    const created = await write(tx, 'organize_swedish', payload, commandId);
    assert.deepEqual(created.read.svenskaSources.find(s => s.sourceKey === sources[0].sourceKey).groupIds,
      [sva.groupId, swedishA.groupId].sort());
    assert.equal((await write(tx, 'organize_swedish', payload, commandId)).receipt.replayed, true);
    assert.deepEqual(created.read.pupils, original.pupils);
    assert.deepEqual(created.read.memberships, original.memberships);
    assert.deepEqual(await read(), created.read);
    const plan = await readPlan();
    assert.ok(sources.every(s => !plan.classes.find(c => c.classId === s.classId).needs.some(n => n.sourceKey === s.sourceKey)));
    const groups = plan.groups.filter(g => g.svenska);
    assert.equal(groups.length, 3);
    const expected = original.svenskaSources.find(s => s.sourceKey === sources[0].sourceKey);
    assert.ok(groups.every(g => g.needHt === expected.needHt && g.needVt === expected.needVt));
    console.log('PASS Tre prognosgrupper ersätter klassernas gemensamma alternativrader utan att skapa elever eller medlemskap.');

    for (const [index, group] of payload.groups.entries()) {
      const need = groups.find(g => g.groupId === group.groupId);
      assert.equal(need.levelCode, group.subjectCode + '1000X');
      assert.deepEqual(need.svenska, { forecast: group.forecast, reservedSeats: group.reservedSeats, simultaneousSetId });
      const preview = await yearPreview(tx, { ...scope, mode: 'row', sourceKey: need.sourceKey, rowId: null });
      const candidate = preview.candidates.find(c => c.personId === teachers[index].personId);
      assert.ok(candidate);
      await yearSend(tx, unitId, schoolYear, 'save_row', yearRowPayload(preview, yearManual(candidate),
        { sourceKind: 'study_group', teacherHt: need.needHt, teacherVt: need.needVt }));
      const [{ snapshot }] = await tx`select snapshot from public.study_group_snapshots where group_id=${group.groupId}`;
      assert.deepEqual(snapshot.svenska, need.svenska);
    }
    const assignments = async () => (await readPlan()).rows.filter(row => groups.some(group => group.groupId === row.groupId));
    const assigned = await assignments();
    assert.equal(assigned.length, 3);
    for (const [index, group] of payload.groups.entries()) {
      const row = assigned.find(r => r.groupId === group.groupId);
      assert.equal(row.personId, teachers[index].personId);
      assert.equal(row.teacherHt, expected.needHt);
      assert.equal(row.teacherVt, expected.needVt);
    }
    console.log('PASS Alla grupper bemannas före elevplacering och behåller prognos, salreserv och serie i sina versioner.');

    const pupil = fixture.pupils.inGroup;
    const startsOn = `${schoolYear}-09-01`, endsOn = `${schoolYear + 1}-06-30`;
    const member = { pupilId: pupil, startsOn, endsOn, source: 'manual', sourceRef: null };
    await denied('add_members', { groupId: sva.groupId, members: [member] }, '22023', 'study_group_swedish_class_period');
    await tx`update public.pupil_class_memberships set class_id=${classA},starts_on=${startsOn},ends_on=${endsOn} where pupil_id=${pupil} and unit_id=${unitId}`;
    const added = await write(tx, 'add_members', { groupId: sva.groupId, members: [member] });
    assert.equal(added.read.memberships.find(m => m.pupilId === pupil && m.groupId === sva.groupId).groupId, sva.groupId);
    assert.equal(added.read.groups.find(g => g.id === sva.groupId).revision, 1);
    await denied('add_members', { groupId: swedishA.groupId, members: [member] }, '40001', 'study_group_member_overlap');
    assert.deepEqual(await assignments(), assigned);
    console.log('PASS Elevplacering behåller grupp och lärartilldelning samt förhindrar dubbel placering.');

    const review = { ...payload, groups: payload.groups.map(g => ({ ...g, expectedRevision: 1 })) };
    const reviewId = randomUUID();
    const noChange = await write(tx, 'organize_swedish', review, reviewId);
    assert.ok(noChange.read.groups.every(g => g.revision === 1));
    assert.deepEqual(await assignments(), assigned);
    await denied('organize_swedish', { sources, groups: review.groups.filter(g => g.groupId !== sva.groupId) },
      '22023', 'study_group_swedish_complete');
    await denied('organize_swedish', { ...review, groups: payload.groups }, '40001', 'study_group_revision_conflict');
    console.log('PASS Förnyad avstämning behåller identiteter och en fjärrändring kan inte skrivas över.');

    const retired = await write(tx, 'retire_group', { groupId: swedishB.groupId, expectedRevision: 1 });
    assert.equal(retired.read.groups.find(g => g.id === swedishB.groupId).active, false);
    assert.deepEqual(retired.read.svenskaSources.find(s => s.classId === classB && s.level === 1).groupIds, [sva.groupId]);
    assert.ok(!(await readPlan()).groups.some(g => g.groupId === swedishB.groupId));
    console.log('PASS En grupp utan deltagare kan avvecklas och kvarvarande grupp bär klassens undervisningsbehov.');

    const knownGroupId = randomUUID();
    const knownDraft = { id: knownGroupId, expectedRevision: 0, name: 'Svenska med kända deltagare', startsOn, endsOn,
      course: { subjectCode: 'SVEN', subjectVersion: Number(/:SVEN:(\d+):SVEN1000X/u.exec(sources[1].sourceKey)[1]), itemCode: 'SVEN1000X', points: 100, languageCode: null },
      minutesHt: expected.needHt, minutesVt: expected.needVt, parallelSetId: knownGroupId, classIds: [classB], origin: { kind: 'classes' } };
    await write(tx, 'save_group', knownDraft);
    const adopt = { ...swedishB, groupId: knownGroupId, name: knownDraft.name, forecast: null, expectedRevision: 1 };
    const otherGroups = review.groups.filter(g => g.groupId !== swedishB.groupId);
    await denied('organize_swedish', { sources, groups: [...otherGroups, adopt] }, '22023', 'study_group_swedish_period');
    await write(tx, 'save_group', { ...knownDraft, startsOn: `${schoolYear}-07-01`, expectedRevision: 1 });
    const knownPupil = fixture.pupils.inGroup2;
    await tx`update public.pupil_class_memberships set class_id=${classB},starts_on=${startsOn},ends_on=${endsOn} where pupil_id=${knownPupil} and unit_id=${unitId}`;
    await write(tx, 'add_members', { groupId: knownGroupId, members: [{ ...member, pupilId: knownPupil }] });
    const adopted = await write(tx, 'organize_swedish', { sources, groups: [...otherGroups, { ...adopt, expectedRevision: 2 }] });
    assert.equal(adopted.read.groups.find(g => g.id === knownGroupId).svenska.forecast, null);
    assert.ok(adopted.read.memberships.some(m => m.groupId === knownGroupId && m.pupilId === knownPupil));
    console.log('PASS En befintlig grupp med kända deltagare behåller ID och deltagare, och kursperioden måste täckas.');

    const revisions = (read, groups) => groups.map(g => ({ ...g, expectedRevision: read.groups.find(x => x.id === g.groupId).revision }));
    const resize = revisions(adopted.read, [{ ...swedishA, reservedSeats: 18 }, sva, adopt]);
    const changed = await write(tx, 'organize_swedish', { sources, groups: resize });
    assert.equal(changed.read.groups.find(g => g.id === swedishA.groupId).revision, 2);
    assert.equal(changed.read.groups.find(g => g.id === sva.groupId).revision, 1);
    await denied('organize_swedish', { sources, groups: resize }, '40001', 'study_group_revision_conflict');
    const free = revisions(changed.read, resize);
    for (const group of free) delete group.simultaneousSetId;
    const separated = await write(tx, 'organize_swedish', { sources, groups: free });
    assert.equal(separated.read.groups.find(g => g.id === swedishA.groupId).revision, 3);
    assert.deepEqual(separated.read.groups.find(g => g.id === sva.groupId).svenska, { forecast: 8, reservedSeats: 12 });
    const legacy = revisions(separated.read, free);
    for (const group of legacy) delete group.reservedSeats;
    const oldShape = await write(tx, 'organize_swedish', { sources, groups: legacy });
    assert.deepEqual(oldShape.read.groups.find(g => g.id === knownGroupId).svenska, { forecast: null });
    assert.deepEqual(oldShape.read.memberships, adopted.read.memberships);
    const [{ snapshot }] = await tx`select snapshot from public.study_group_snapshots where group_id=${sva.groupId} and revision=1`;
    assert.deepEqual(snapshot.svenska, { forecast: 8, reservedSeats: 12, simultaneousSetId });
    console.log('PASS Ändrad salreserv och fria tider ger nya revisioner. Äldre dokumentform, frysta versioner och medlemskap bevaras.');

    const [{ envelope }] = await tx`select envelope from public.study_group_commands where command_id=${reviewId}`;
    assert.deepEqual(envelope.result, { receipt: noChange.receipt });
    assert.ok(noChange.read.pupils.some(p => p.id === pupil));
    assert.ok(noChange.read.memberships.some(m => m.pupilId === pupil));
    await tx`update public.pupils set protected_identity=true where id=${pupil}`;
    const retry = await write(tx, 'organize_swedish', review, reviewId);
    assert.equal(retry.receipt.replayed, true);
    assert.deepEqual(retry.read, await read());
    assert.deepEqual(retry.read.groups, oldShape.read.groups);
    assert.ok(!retry.read.pupils.some(p => p.id === pupil));
    assert.ok(!retry.read.memberships.some(m => m.pupilId === pupil));
    await assert.rejects(tx.savepoint(t => write(t, 'organize_swedish', payload, reviewId)),
      { code: '40001', hint: 'study_group_command_conflict' });
    console.log('PASS Omförsök ger aktuella grupper och döljer numera skyddad elev. Kvittot lagrar inga elevuppgifter.');
  });
} finally {
  await instance.end();
}
