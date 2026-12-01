#!/usr/bin/env node
// Proven startar en ny PostgreSQL med syntetiska elever och hela migrationskedjan.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createEphemeralMigratedDb } from './ephemeral-migrated-db.mjs';
import { createTjanstFixture } from './tjanst-fixtures.mjs';
import { seedIndividualStudyPlanPupils } from './verify-individual-study-plan-sql.mjs';

const hash = 'sha256:' + 'b'.repeat(64);
const htDays = ['2026-08-17', '2026-09-01', '2026-10-12', '2026-12-18', '2027-01-05'];
const vtDays = ['2027-01-11', '2027-05-18', '2027-06-11'];
const planned = date => ({ kind: 'day', date });
const term = value => ({ kind: 'term', schoolYear: 2026, term: value });

function level(label, itemCode, plannedStart, plannedEnd, actual = {}, kind = 'gy25_level') {
  const attempt = { id: randomUUID(), plannedStart, plannedEnd, actual: { certainty: 'recorded', start: null, end: null, ...actual } };
  return { id: randomUUID(), label, kind, subjectCode: kind === 'gy25_level' ? itemCode.slice(0, 4) : null,
    subjectVersion: kind === 'gy25_level' ? 1 : null, itemCode, languageCode: null, attempts: [attempt] };
}

async function seedPlan(tx, fixture, pupil, levels, decisions, state = 'current', effectiveOn = '2026-08-17') {
  const planId = randomUUID();
  await tx`insert into public.individual_study_plans(id,placement_id,customer_id,pupil_id,unit_id,offering_id)
    values(${planId},${pupil.placementId},${fixture.id(1)},${pupil.pupilId},${pupil.unitId},${pupil.offeringId})`;
  const content = { path: { regime: 'national_gy25' }, source: { catalogId: null }, levels, decisions };
  await tx`insert into public.individual_study_plan_revisions(plan_id,revision,state,effective_on,source_token,content,actor_identity_id,assignment_id)
    values(${planId},1,${state},${state === 'draft' ? null : effectiveOn},${hash},${tx.json(content)},
      ${fixture.identity('principalA')},${fixture.roles.principalA})`;
  return planId;
}

async function seedSchedule(tx, fixture, unitId, period) {
  const draftId = randomUUID();
  const scope = { unitId, schoolYear: 2026, period };
  const document = { base: { time: { calendar: { days: [htDays, vtDays].flatMap((dates, index) =>
    dates.map(date => ({ date, schoolDay: true, term: index === 0 ? 'ht' : 'vt' }))) } },
  metrics: { placed: 1, unplaced: 0 } }, control: { total: 0 }, intentional: [], requiresRecalculation: false };
  await tx`insert into public.schema_drafts(id,customer_id,organizer_id,unit_id,school_year,period,name,revision,created_by_identity_id,created_by_assignment_id)
    values(${draftId},${fixture.id(1)},${fixture.id(2)},${unitId},2026,${period},'Syntetisk täckning',1,
      ${fixture.identity('principalA')},${fixture.roles.principalA})`;
  await tx`insert into public.schema_draft_revisions(draft_id,revision,customer_id,organizer_id,document,content_hash,source_hash,actor_identity_id,assignment_id)
    values(${draftId},1,${fixture.id(1)},${fixture.id(2)},${tx.json(document)},${hash},${hash},
      ${fixture.identity('principalA')},${fixture.roles.principalA})`;
  return { ...scope, draftId, revision: 1 };
}

async function seedPublication(tx, fixture, { unitId, schoolYear, period, draftId, revision }, tracks) {
  const publicationId = randomUUID();
  await tx`insert into public.schema_publications(id,customer_id,organizer_id,unit_id,school_year,period,draft_id,draft_revision,
    content_hash,command_id,command_hash,actor_identity_id,assignment_id)
    values(${publicationId},${fixture.id(1)},${fixture.id(2)},${unitId},${schoolYear},${period},${draftId},${revision},
      ${hash},${randomUUID()},${Buffer.from('synthetic')},${fixture.identity('principalA')},${fixture.roles.principalA})`;
  for (const track of tracks) {
    await tx`insert into public.schema_publication_study_tracks(publication_id,kind,target_id,subject_code,subject_version,item_code,language_code,term,days)
      values(${publicationId},${track.kind},${track.targetId},${track.subjectCode},${track.subjectVersion},${track.itemCode},
        ${track.languageCode},${track.term},${track.days}::date[])`;
    for (const pass of track.passes ?? []) {
      const passId = randomUUID();
      await tx`insert into public.schema_publication_occurrences(id,publication_id,lesson_id,original_on,on_day,start_min)
        values(${passId},${publicationId},${pass.lessonId},${pass.originalOn},${pass.on},${pass.startMin})`;
      await tx`insert into public.schema_publication_study_pass_targets(pass_id,kind,target_id,subject_code,subject_version,item_code,language_code,term)
        values(${passId},${track.kind},${track.targetId},${track.subjectCode},${track.subjectVersion},${track.itemCode},
          ${track.languageCode},${track.term})`;
    }
  }
  return { publicationId, unitId, schoolYear, period };
}

test('Skyddad publicering visar daterad och individuellt avgränsad studietäckning', { timeout: 180_000 }, async () => {
  const environment = await createEphemeralMigratedDb();
  try {
    const { db } = environment;
    const { fixture, pupils, annual, ht, vt, planId, levels, noPlan } = await db.begin(async tx => {
      const fixture = await createTjanstFixture(tx);
      const pupils = await seedIndividualStudyPlanPupils(tx, { customerId: fixture.id(1), organizerId: fixture.id(2),
        schoolAId: fixture.schools.A, schoolBId: fixture.schools.B });
      const [synthetic] = await tx`select n from (select 'TEST-20100102-'||lpad(i::text,4,'0') n from generate_series(100,300) i) s
        where public.phase4_synthetic_birth_date(n) is not null order by n limit 1`;
      const noPlan = { pupilId: randomUUID(), placementId: randomUUID(), name: 'Syntetisk elev utan plan' };
      await tx`insert into public.synthetic_pupil_numbers(personal_number) values(${synthetic.n})`;
      await tx`insert into public.pupils(id,customer_id,organizer_id,display_name,personal_number,anonymous_name)
        values(${noPlan.pupilId},${fixture.id(1)},${fixture.id(2)},${noPlan.name},${synthetic.n},'Syntetiskt alias utan plan')`;
      await tx`insert into public.pupil_placements(id,customer_id,organizer_id,pupil_id,unit_id,offering_id,starts_on)
        values(${noPlan.placementId},${fixture.id(1)},${fixture.id(2)},${noPlan.pupilId},${pupils.sa.unitId},${pupils.sa.offeringId},'2026-08-17')`;
      const levels = {
        covered: level('Engelska nivå 1', 'ENGE1000X', planned('2026-08-17'), null),
        coveredJanuary: level('Höstterminens sista pass i januari', 'RELI1000X', term('HT'), null),
        missing: level('Svenska nivå 1', 'SVEN1000X', term('HT'), null),
        continued: level('Pågående över terminsgräns', 'MATE1000X', term('HT'), term('VT'),
          { start: { on: '2026-08-17' } }),
        partial: level('Ersättning gäller halva perioden', 'FYSI1000X', term('HT'), null),
        reduced: level('Reducerad', 'BIOL1000X', term('HT'), null),
        ended: level('Redan avslutad', 'GEOG1000X', term('HT'), null, { end: { on: '2026-08-01', kind: 'completed' } }),
        gym: level('Gymnasiearbete', 'GYAR', term('VT'), null, {}, 'diploma_work'),
        endOnly: level('Bara planerat slut', 'KEMI1000X', null, planned('2027-05-18')),
        undated: level('Ingen planerad tid', 'HIST1000X', null, null),
        ambiguous: level('Två möjliga pass', 'SAMI1000X', term('HT'), null),
      };
      const planId = await seedPlan(tx, fixture, pupils.sa, Object.values(levels), [
        { kind: 'reduced', levelIds: [levels.reduced.id], effectiveOn: '2026-08-17', endsOn: null, replacementLevelIds: [] },
        { kind: 'replaced', levelIds: [levels.partial.id], effectiveOn: '2026-10-12', endsOn: null, replacementLevelIds: [] },
      ], 'draft');
      const annual = await seedSchedule(tx, fixture, pupils.sa.unitId, 'lasar');
      const ht = await seedSchedule(tx, fixture, pupils.sa.unitId, 'ht');
      const vt = await seedSchedule(tx, fixture, pupils.sa.unitId, 'vt');
      return { fixture, pupils, annual, ht, vt, planId, levels, noPlan };
    });

    const track = (l, dates, period, passes) => ({ kind: 'class', targetId: pupils.sa.classId, subjectCode: l.subjectCode,
      subjectVersion: l.subjectVersion, itemCode: l.itemCode, languageCode: null, term: period, days: dates, ...(passes && { passes }) });
    const date = '2026-09-01';
    const pass = (lessonId, on = date) => ({ lessonId, originalOn: on, on, startMin: 540 });
    const tracks = [track(levels.covered, [date], 'ht', [pass('pass-1')]),
      track(levels.ambiguous, [date], 'ht', [pass('pass-2'), pass('pass-3')]),
      track(levels.coveredJanuary, ['2027-01-05'], 'ht', [pass('pass-4', '2027-01-05')])];
    const coverage = (request, actor = 'principalA') => db.begin(async tx => {
      await fixture.actor(tx, actor);
      await tx`set local role skolplattform_worker`;
      return (await tx`select public.schema_publication_coverage(${tx.json(request)}) r`)[0].r;
    });
    const result = await coverage({ ...annual, tracks });
    assert.match(result.digest, /^sha256:[0-9a-f]{64}$/u);
    assert.equal(result.pupilsChecked, 2, 'gy25 roster excludes protected and compulsory-school placements');
    assert.equal(result.pupilsWithoutPublishedLessons, 1);
    assert.equal(result.pupilsWithoutStudyPlan, 1);
    assert.equal(result.levelsWithoutPublishedLesson, 4);
    assert.equal(result.unresolvedLevels, 2);
    assert.deepEqual(result.pupils.find(p => p.pupilId === noPlan.pupilId), { ...noPlan, classLabel: null, noLessons: true, planStatus: 'missing', levels: [] });
    const row = result.pupils.find(p => p.pupilId === pupils.sa.pupilId);
    assert.equal(row.classLabel, 'SA26');
    assert.equal(row.planStatus, 'draft');
    assert.deepEqual(Object.fromEntries(row.levels.map(l => [l.label, l.reason])), {
      [levels.missing.label]: 'no_published_lesson', [levels.continued.label]: 'no_published_lesson',
      [levels.partial.label]: 'no_published_lesson', [levels.gym.label]: 'unsupported_level',
      [levels.ambiguous.label]: 'ambiguous_attempt', [levels.endOnly.label]: 'no_published_lesson',
    });
    assert.deepEqual(await coverage({ ...annual, tracks: [...tracks].reverse() }), result);
    await assert.rejects(coverage({ ...annual, tracks }, 'principalB'), error => error?.code === '42501');
    await assert.rejects(coverage({ ...annual, tracks }, 'admin'), error => error?.code === '42501');

    const publication = await db.begin(tx => seedPublication(tx, fixture, annual, tracks));
    assert.deepEqual(await coverage(publication), result);
    assert.deepEqual(await coverage(publication, 'admin'), result);
    assert.deepEqual(await coverage({ ...publication, latest: true }), result);
    await assert.rejects(coverage({ ...publication, period: 'ht' }), error => error?.code === '42501');
    await assert.rejects(coverage({ ...publication, latest: false }), error => error?.code === '22023');
    const pupilCoverage = (on, actor = 'principalA') => db.begin(async tx => {
      await fixture.actor(tx, actor);
      await tx`set local role skolplattform_worker`;
      const { unitId, pupilId, placementId } = pupils.sa;
      const input = { contractVersion: 'individual_study_plan_v1', unitId, pupilId, placementId, planId, revision: 1, on };
      return (await tx`select public.schema_study_uncovered(${tx.json(input)}) r`)[0].r;
    });
    const reasonByLevel = rows => Object.fromEntries(rows.map(row => [row.levelId,row.reason]));
    const before = reasonByLevel(await pupilCoverage('2026-10-01'));
    assert.deepEqual(before, {
      [levels.missing.id]: 'no_published_lesson', [levels.continued.id]: 'no_published_lesson',
      [levels.partial.id]: 'no_published_lesson', [levels.gym.id]: 'unsupported_level',
      [levels.ambiguous.id]: 'ambiguous_attempt', [levels.endOnly.id]: 'no_published_lesson',
    });
    assert.deepEqual(reasonByLevel(await pupilCoverage('2027-01-28')), before);
    assert.deepEqual(await pupilCoverage('2025-11-28'), []);
    await assert.rejects(pupilCoverage('2026-10-01', 'principalB'), error => error?.code === '42501');
    await db.begin(tx => seedPublication(tx, fixture, ht, []));
    const after = { ...before, [levels.covered.id]: 'no_published_lesson', [levels.coveredJanuary.id]: 'no_published_lesson',
      [levels.ambiguous.id]: 'no_published_lesson' };
    assert.deepEqual(reasonByLevel(await pupilCoverage('2026-10-01')), after);
    assert.deepEqual(reasonByLevel(await pupilCoverage('2027-01-28')), after);
    const refreshed = await coverage({ ...publication, latest: true });
    assert.equal(refreshed.pupilsWithoutPublishedLessons, 2);
    assert.equal(refreshed.levelsWithoutPublishedLesson, 7);
    assert.equal(refreshed.unresolvedLevels, 1);
    assert.notEqual(refreshed.digest, result.digest);
    assert.deepEqual(await coverage(publication), result, 'an exact receipt remains tied to its publication');

    await db.begin(tx => seedPublication(tx, fixture, vt, [track(levels.endOnly, [vtDays[1]], 'vt')]));
    assert.deepEqual(reasonByLevel(await pupilCoverage('2026-10-01')), { ...after, [levels.endOnly.id]: 'ambiguous_attempt' });
    const olderEvidence = await coverage({ ...publication, latest: true });
    assert.equal(olderEvidence.pupilsWithoutPublishedLessons, 1, 'a date-only legacy track still maps teaching to the pupil');
    assert.equal(olderEvidence.unresolvedLevels, 2, 'a date-only legacy track needs manual exact matching');
    assert.equal((await db`select count(*)::int as count from public.individual_study_plan_revisions`)[0].count, 1);
    for (const role of ['anon', 'authenticated', 'service_role', 'skolplattform_worker']) {
      const [acl] = await db`select has_function_privilege(${role},'public.schema_publication_coverage(jsonb)','EXECUTE') report,
        has_function_privilege(${role},'public.schema_study_uncovered(jsonb)','EXECUTE') pupil,
        has_function_privilege(${role},'public.schema_publication_coverage_tracks(uuid,text)','EXECUTE') private`;
      assert.deepEqual(acl, { report: role === 'skolplattform_worker', pupil: role === 'skolplattform_worker', private: false });
    }
  } finally { await environment.end(); }
});
