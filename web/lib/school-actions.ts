import type { ElevmottagandeRead } from './elevmottagande.ts';
import type { SchemaForslag } from './schema-contract.ts';

export function schoolActionDate(today: string, year: number) {
  return today < `${year}-07-01` ? `${year}-07-01` : today > `${year + 1}-06-30` ? `${year + 1}-06-30` : today;
}

/** Endast uppgifter som redan ingår i det granskade urvalet. Lämna aldrig ut elevrader eller kommandonycklar. */
export function summarizeIntake(read: ElevmottagandeRead) {
  const next = new Map<string, string>(), counts = new Map<string, { unplaced: number; possible: number }>();
  for (const row of read.rows) {
    if (row.classification === 'booked' && row.membership) {
      const { classId, startsOn } = row.membership;
      if (startsOn < (next.get(classId) ?? '9999-12-31')) next.set(classId, startsOn);
    }
    if (row.classification !== 'unplaced') continue;
    const count = counts.get(row.offeringId) ?? { unplaced: 0, possible: 0 };
    count.unplaced++;
    if (read.canAllocate && row.canAllocate) count.possible++;
    counts.set(row.offeringId, count);
  }
  return { unitId: read.unitId, schoolYear: read.schoolYear, on: read.on,
    cohorts: read.offerings.map(({ id, name }) => ({ id, name, ...(counts.get(id) ?? { unplaced: 0, possible: 0 }),
      classes: read.classes.filter(c => c.offeringId === id).map(c => ({ id: c.id, name: c.name, count: c.count,
        startsOn: c.startsOn, endsOn: c.endsOn, next: next.get(c.id) ?? null, timetable: !!c.timetable })) })) };
}
export type IntakeSummary = ReturnType<typeof summarizeIntake>;
export type Cohort = IntakeSummary['cohorts'][number];
export type CohortClass = Cohort['classes'][number];
export type IntakeTarget = { offeringId: string; classId?: string; on: string; unplaced: boolean };

export function intakeTarget(cohort: Cohort, on: string, item?: CohortClass): IntakeTarget {
  const future = item && !item.count && item.next;
  const start = item?.startsOn && item.startsOn > on ? item.startsOn : on;
  return { offeringId: cohort.id, classId: item?.id, on: future || start, unplaced: !future && cohort.possible > 0 };
}
export function cohortText(cohort: Cohort, on: string) {
  const { unplaced, possible } = cohort;
  return !unplaced ? `Inga ofördelade elever syns i kullen ${on}.`
    : `${unplaced} ${unplaced === 1 ? 'elev' : 'elever'} i kullen saknar klass i urvalet för ${on}.`
      + (possible === unplaced ? '' : possible ? ` Du kan fördela ${possible} här.` : ' Kontrollera placeringen hos den som ansvarar för elevregistret.');
}

/** En orsak per kull och en egen väg per tom klass. En placerad elev innebär inte att kullen är färdig. */
export function preparationTasks(basis: SchemaForslag, summary: IntakeSummary | null) {
  const { participants, resurser } = basis;
  const available = summary?.unitId === basis.unitId && summary.schoolYear === basis.schoolYear ? summary.cohorts : [];
  const included = new Set(resurser.klass.map(c => c.ref));
  const unknown = new Set(participants?.emptyClasses);
  const cohorts = available.flatMap(cohort => {
    const classes = cohort.classes.filter(c => included.has(c.id));
    const empty = classes.filter(c => unknown.delete(c.id));
    return empty.length || (cohort.unplaced && classes.length) ? [{ cohort, classes, empty }] : [];
  });
  const missing = resurser.klass.filter(c => unknown.has(c.ref));
  const groups = (participants?.emptyGroups ?? []).map(g => ({ ...g, name: resurser.grupp.find(x => x.ref === g.id)!.name }));
  return { cohorts, missing, groups, count: cohorts.length + missing.length + groups.length };
}
