import type { SchemaForslag } from './schema-contract.ts';
import { parseSchemaDatumAndringar, schemaDatumNyckel, type SchemaDatumAndring } from './schema-datum.ts';
import type { SchemaDatumDagUnderlag } from './schema-datum-underlag.ts';
import { salLedig } from './schema-utan-sal.ts';

export type DateratSalbyte = { fran: string; till: SchemaDatumAndring };

/** Bara en ny sal på den faktiskt krockande förekomsten. Passnyckeln är originalets,
 * även när en tidigare flytt har ändrat datum, tid eller sal. */
export function mojligaSalbyten(dag: SchemaDatumDagUnderlag, berorda: string[], lasta: string[],
  salar: NonNullable<SchemaForslag['villkor']['salregister']>['salar']): DateratSalbyte[] {
  const par = [...dag.occurrences].filter(([, o]) => berorda.includes(o.key));
  if (par.length !== 2 || berorda.length !== 2) return [];
  const fran = par[0][1].lesson.roomId;
  if (!fran || fran !== par[1][1].lesson.roomId) return [];
  return par.flatMap(([id, o]) => {
    const pass = o.lesson, startMin = pass.startMin, day = pass.day;
    if (day === null || startMin === null || pass.egenAktivitet || pass.locked || lasta.includes(pass.id)) return [];
    const grupper = dag.problem.lessons.find(l => l.id === id)?.groups ?? [];
    const deltagare = new Set(grupper.flatMap(g => [...dag.pupilsByGroup.get(g) ?? []])).size;
    return salar.flatMap(sal => {
      if (sal.id === fran || !pass.roomIds.includes(sal.id) || sal.platser === null
        || sal.platser < Math.max(deltagare, pass.sal?.elever ?? 0)
        || !salLedig(dag.problem, dag.placements, id, sal.id, day, startMin)) return [];
      return [{ fran, till: { lesson: pass.id, originalDate: o.originalDate, date: dag.date, startMin, durationMin: o.length, room: sal.id } }];
    });
  });
}

export function sammaSalbyte(a: DateratSalbyte, b: DateratSalbyte): boolean {
  return a.fran === b.fran && schemaDatumNyckel(a.till) === schemaDatumNyckel(b.till) && a.till.date === b.till.date
    && a.till.startMin === b.till.startMin && a.till.durationMin === b.till.durationMin && a.till.room === b.till.room;
}

export function lasSalbyte(fran: unknown, till: unknown): DateratSalbyte | null {
  if (typeof fran !== 'string' || !/^sal-\d{1,3}$/u.test(fran)) return null;
  const [a] = parseSchemaDatumAndringar([till]);
  return a.room === null || a.room === fran ? null : { fran, till: a };
}
