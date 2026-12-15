import type { SchemaCheck, SchemaPlacement, SchemaProblem } from './schema-contract.ts';
import type { SchemaPositions } from './schema-lagen.ts';
import { salLedig } from './schema-utan-sal.ts';

/** En sökning ändrar bara en placering som har ett konstaterat fel eller saknas.
 * Frekventast berört pass först, sedan minsta ingrepp. Ett lås släpps aldrig. */
export type PlacementIssue = { code: string; lessons: string[] };
export type CheckPositions = (problem: SchemaProblem, placements: SchemaPlacement[], lesson: string, pupil: null) => Promise<SchemaPositions>;
type Adjustment = { lesson: string; before?: SchemaPlacement; after: SchemaPlacement; issue: PlacementIssue };
type Search = {
  problem: SchemaProblem; placements: SchemaPlacement[]; fixed: ReadonlySet<string>;
  validate: (placements: SchemaPlacement[]) => Promise<PlacementIssue[]>;
  positions: CheckPositions; budget: { left: number }; dated?: boolean;
  allowed?: (candidate: SchemaPlacement) => boolean;
};
export function distinctIssues(issues: SchemaCheck['violations'] | PlacementIssue[]) {
  const found = new Map<string, PlacementIssue>();
  for (const issue of issues) {
    const lessons = [...new Set(issue.lessons)].sort();
    found.set(JSON.stringify([issue.code, lessons]), { code: issue.code, lessons });
  }
  return found;
}

export async function adaptPlacements({ problem, placements, fixed, validate, positions, budget, dated, allowed }: Search) {
  const changes: Adjustment[] = [];
  let current = placements, issues = distinctIssues(await validate(current));
  const lessons = new Map(problem.lessons.map(l => [l.id, l]));
  const protectedIds = new Set(fixed);
  while (issues.size && budget.left > 0) {
    const byLesson = new Map<string, PlacementIssue[]>();
    for (const issue of issues.values()) for (const id of issue.lessons) {
      if (!protectedIds.has(id) && lessons.has(id) && !lessons.get(id)!.locked)
        byLesson.set(id, [...byLesson.get(id) ?? [], issue]);
    }
    const affected = [...byLesson].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
    let improved = false;
    // Vid en dubbelbokning kan det andra passet ha fler godkända salar.
    // Pröva därför salbyte för båda innan någon får en annan tid.
    const attempts = [true, false].flatMap(roomOnly => affected.map(([lesson, [issue]]) => ({ lesson, issue, roomOnly })));
    for (const { lesson, issue, roomOnly } of attempts) {
      if (budget.left <= 0) break;
      if (roomOnly && !issue.code.startsWith('room_') && issue.code !== 'exam') continue;
      const before = current.find(p => p.lesson === lesson);
      const others = current.filter(p => p.lesson !== lesson);
      const requirements = lessons.get(lesson)!.rooms;
      const candidates: SchemaPlacement[] = [];
      const add = (day: number, startMin: number, room: string | null) => {
        if (dated && before?.day !== day || before?.day === day && before.startMin === startMin && before.room === room) return;
        if (requirements && (!room || !requirements.allowed.includes(room)) || !requirements && room) return;
        const candidate = { ...before, lesson, day, startMin, room };
        if (!allowed || allowed(candidate)) candidates.push(candidate);
      };
      const tryPlacement = async (after: SchemaPlacement) => {
        if (budget.left <= 0) return false;
        budget.left--;
        const next = before ? current.map(p => p.lesson === lesson ? after : p) : [...current, after];
        const remaining = distinctIssues(await validate(next));
        // Ett halvt löst pass skulle annars bli låst i nästa steg, t.ex. när
        // en ny sal löser salfelet men läraren fortfarande är dubbelbokad.
        if (remaining.size >= issues.size || [...remaining].some(([key, item]) => !issues.has(key) || item.lessons.includes(lesson))) return false;
        current = next;
        issues = remaining;
        changes.push({ lesson, before, after, issue });
        protectedIds.add(lesson);
        return true;
      };
      if (roomOnly) {
        if (before && requirements) for (const room of requirements.allowed) {
          if (room !== before.room && salLedig(problem, others, lesson, room, before.day, before.startMin))
            add(before.day, before.startMin, room);
          if (candidates.length === 4) break;
        }
        if (before?.room && !requirements) add(before.day, before.startMin, null);
        for (const candidate of candidates) if (await tryPlacement(candidate)) { improved = true; break; }
        if (improved) break;
        continue;
      }
      if (budget.left <= 0) break;
      budget.left--;
      // Skicka inga utgångna salar. Utelämna själva passet om dess gamla sal
      // saknas, så att motorn söker med det aktuella salkravet.
      const basis = current.map(p => p.room && !lessons.get(p.lesson)?.rooms?.allowed.includes(p.room) ? { ...p, room: null } : p)
        .filter(p => p.lesson !== lesson || !requirements || p.room);
      const options = await positions(problem, basis, lesson, null);
      const distance = (day: number, start: number) => before ? (day === before.day ? 0 : 1440) + Math.abs(start - before.startMin) : 0;
      for (const p of options.positions.filter(p => p.state === 'fri' || p.state === 'onskemal')
        .sort((a, b) => distance(a.day, a.startMin) - distance(b.day, b.startMin) || a.costDelta - b.costDelta
          || a.day - b.day || a.startMin - b.startMin)) add(p.day, p.startMin, p.room);
      for (const candidate of candidates.slice(0, 5)) if (await tryPlacement(candidate)) { improved = true; break; }
      if (improved) break;
    }
    if (!improved) break;
  }
  return { placements: current, changes, issues: [...issues.values()] };
}
