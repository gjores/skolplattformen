import { aktivitetsPassId, aktiviteternasFel, parseAktiviteter, type SchemaAktivitet, type SchemaAktivitetsMeta } from './schema-aktiviteter.ts';
/**
 * Schemamotorns kontrakt v4/v5 sett från appen. v5 tillför gemensamma årsbudgetar; omarkerade äldre underlag använder fortfarande v4.
 * v2 tillförde marginal, v3 sökstatistik och v4 placeringsförslag. Typerna speglar `schemamotor/crates/model`;
 * motorns svar tolkas strikt mot det skickade underlaget innan något av det används.
 */
export const SCHEMA_MOTOR_VERSION = 5 as const;
export type SchemaMotorVersion = 4 | typeof SCHEMA_MOTOR_VERSION;
/**
 * Appens kontrakt mellan webbläsaren och schemarutterna. v3 (05.2-SM-VILLKOR-DIREKT): kontroll, möjliga starttider och Följ passet bär nuvarande villkor och
 * grundens fingeravtryck, och prövar tidsvillkor direkt. v4 (05.2-SM-VILLKORSTABELL): ny villkorstyp `dag`, längsta dag per lärare. Motorns kontrakt
 * (`SCHEMA_MOTOR_VERSION`) var oförändrat; fältet `teachers[].max_min_per_day` fanns redan. v5 tillförde aktiviteter och datum, v6 lås och sökstatistik.
 * v7 (05.2-SM-PLACERING) tillför begärda placeringsförslag; motorns v4 har ett separat strikt förslagskontrakt. v8 tillför stabil undervisningsfördelning.
 */
import { checkSchemaBlock, parseSchemaBlock, type SchemaBlockStatus, type SchemaEgetBlock } from './schema-block.ts';
import { medSkolsalar } from './skolsalar.ts';
import { checkSalregister, parseSalbehov, parseSalregister, type SchemaSalKapacitet, type SchemaSalbehov, type SchemaSalregister } from './schema-salregister.ts';
export const SCHEMA_CONTRACT_VERSION = 8 as const;
export const SCHEMA_TERMS = ['ht', 'vt'] as const;
export type SchemaTerm = typeof SCHEMA_TERMS[number];
/** Det schemat gäller: hela läsåret eller en termin (05.2-SM-LASAR-VILLKOR, L1). */
export const SCHEMA_PERIODS = ['lasar', 'ht', 'vt'] as const;
export type SchemaPeriod = typeof SCHEMA_PERIODS[number];
export const schemaTerms = (period: SchemaPeriod): SchemaTerm[] => period === 'lasar' ? [...SCHEMA_TERMS] : [period];
export const SCHEMA_LIMITS = { lessons: 20000, diagnoses: 500, message: 2000, violations: 20000, shownViolations: 200 } as const;
export const SCHEMA_STATUSES = ['complete', 'time_limit', 'infeasible', 'input_missing', 'cancelled'] as const;
export type SchemaStatus = typeof SCHEMA_STATUSES[number];

export type SchemaInterval = { day: number; start_min: number; end_min: number };
export type SchemaAktivitetsResurser = { sal?: true; fast?: true; valdAnsvarig?: string; ansvariga?: { id: string; ref: string; fonstren: SchemaInterval[]; marginal: { before_min: number; after_min: number } }[] };
export type SchemaProblem = {
  version: SchemaMotorVersion; id: string;
  time: { step_min: number; start_grid_min: number; days: { start_min: number; end_min: number }[] };
  periods?: { id: string }[];
  /** Ordinarie skoldagar för faktiska deltagandekluster, per motortermin. En äldre enperiodsgrund använder "" som period. */
  student_day_balance?: { cluster: string; period: string; days: number[] }[];
  /** Appens valbara resurser för aktiviteter. Personreferenserna tas bort före anrop till Rusttjänsten. */
  aktivitetsResurser?: Record<string, SchemaAktivitetsResurser>;
  /** Interna samplaceringskopplingar och referensschema, aldrig externa personidentiteter. */
  links?: { kind: 'simultaneous' | 'no_overlap'; lessons: string[] }[];
  reference?: { lesson: string; day: number; start_min: number; rooms?: string[] }[];
  teachers: { id: string; max_min_per_day?: number }[];
  /** `capacity` och `features` kommer från salregistret (05.2-SM-UXF-21); motorn prövar dem mot passets krav. */
  rooms?: { id: string; capacity?: number; features?: string[]; unavailable?: SchemaInterval[] }[];
  clusters: { id: string; size: number }[];
  groups: { id: string; clusters: string[] }[];
  /** Utan budget: oberoende termrad. Med budget (v5): periodradernas bidrag summeras till samma intervall inom aktiviteten. */
  activities: { id: string; time?: { period?: string; budget?: string; weekday_days: number[]; min_min: number; max_min: number }[] }[];
  /**
   * `margin`: tid före och efter passet per part (elever, lärare, sal) som följer passet. Den upptar parten men räknas aldrig som undervisning
   * (05.2-SM-MARGINAL). `counted_min` används inte längre av appen.
   */
  lessons: { id: string; activity: string; duration_min: number; counted_min?: number; teachers: string[]; groups: string[]; periods?: string[];
    /** Återkommande egna aktiviteter upptar elevernas tid och räknas separat från antalet undervisningspass. */
    instructional?: boolean;
    locked?: { day: number; start_min: number; rooms?: string[] };
    margin?: Record<'students' | 'teachers' | 'rooms', { before_min: number; after_min: number }>;
    /** Tillåtna fönster: passet ska ligga helt inom ett av dem. Saknas fältet gäller hela skoldagen. */
    allowed?: SchemaInterval[]; rooms?: { count: 1; allowed: string[]; features?: string[]; min_capacity?: number } }[];
  rules: { student_max_min_per_day?: number; break_min: number; lunch: { window_start_min: number; window_end_min: number; length_min: number; teachers: boolean } | null; same_day: 'forbid' | 'avoid' | 'allow' };
  weights: { late_after_min: number | null; student_day_balance?: number };
};
/** `room`: salens löpnummer när passet ska ha en sal (05.2-SM-VILLKOR-PER-RESURS, R6). */
export type SchemaPlacement = { lesson: string; day: number; startMin: number; room: string | null; ansvarig?: string };
export type SchemaDiagnosis = { code: string; message: string; proof: boolean; lessons?: string[]; resources?: string[] };
export type SchemaDiagnosResurs = { typ: 'larare' | 'klass' | 'grupp' | 'sal' | 'undervisning'; id: string; label: string };
export type SchemaSearchStatistics = { lessons: { lesson: string; title: string; attempts: number; moves: number; backtracks: number; ejections: number }[];
  bottlenecks: { code: string; count: number; resource: SchemaDiagnosResurs | null }[]; iterations: number };
export type SchemaMotorStatistics = { lessons: Omit<SchemaSearchStatistics['lessons'][number], 'title'>[];
  bottlenecks: { code: string; count: number; resource: string | null }[]; iterations: number };
export type SchemaSolution = { status: SchemaStatus; placements: SchemaPlacement[]; unplaced: string[]; diagnoses: SchemaDiagnosis[];
  metrics: { studentGapMin: number; teacherGapMin: number; studentDayShortfall?: number; studentDayConcentration?: number }; elapsedMs: number; statistics?: SchemaMotorStatistics };

/**
 * Villkoren för schemat, satta av den som tar fram förslaget (05.2-SM-LASAR-VILLKOR, V1–V2). Alla tider är minuter efter midnatt
 * på 5-minutersrutnätet. `null` betyder att villkoret inte används.
 */
export type SchemaVillkor = {
  /** Årsbudget och ett gemensamt veckomönster när resurserna medger det. Frånvaro behåller den äldre termmodellen. */
  timeBasis?: 'lasar';
  /** Antal lektioner per vecka för en serverhärledd undervisningsreferens. Frånvaro/tom lista återgår till generella villkor och automatisk uppdelning. */
  fordelning?: SchemaFordelningVal[];
  /** Egna återkommande aktiviteter, utan timplanetid. Lever bara i utkastet (05.2-SM-AKTIVITETER). */
  aktiviteter?: SchemaAktivitet[];
  /** Skoldagen måndag–fredag. */
  days: { startMin: number; endMin: number }[];
  breakMin: number; startGridMin: number;
  lunch: { startMin: number; endMin: number; lengthMin: number; teachers: boolean } | null;
  maxLessonMin: number; minLessonMin: number; sameDay: 'forbid' | 'avoid' | 'allow';
  lateAfterMin: number | null; studentMaxMinPerDay: number | null; teacherMaxMinPerDay: number | null;
  /** Skolans salar, som namn. Utan salregister får motorn dem som löpnummer i listans ordning; med register följer listan registrets namn. */
  salar: string[];
  /** Salregister med stabila ID, platser och utrustning, och salbehov per ämne eller undervisning (05.2-SM-UXF-21). Valfria: äldre utkast saknar dem. */
  salregister?: SchemaSalregister;
  salbehov?: SchemaSalbehov[];
  /** Egna samtidighetsblock (05.2-SM-UXF-51). Ingår i grunden: ett nytt eller ändrat block kräver nytt förslag. */
  block?: SchemaEgetBlock[];
  /** Egna villkor för en klass, en grupp, ett ämne, en lärare eller en sal. */
  egna: SchemaRegel[];
};
/**
 * Ett eget villkor (05.2-SM-VILLKOR-PER-RESURS, R2–R6). `ref` är appens ID för klass, grupp och lärare, undervisningens namn för ämne och salens namn för sal.
 * Villkoren styr när och var passen läggs och hur veckotiden delas i pass, aldrig hur mycket tid som läggs (T1).
 */
export const SCHEMA_REGEL_SLAG = ['klass', 'grupp', 'amne', 'larare', 'sal', 'pass'] as const;
export type SchemaRegelSlag = typeof SCHEMA_REGEL_SLAG[number];
/** Parterna en marginal kan uppta, och de den kan visas för i elevernas och lärarnas schema (05.2-SM-MARGINAL, N97, N100). */
export const SCHEMA_MARGINAL_DELAR = ['elever', 'larare', 'sal'] as const;
export type SchemaMarginalDel = typeof SCHEMA_MARGINAL_DELAR[number];
export const SCHEMA_MARGINAL_SYNLIG = ['elever', 'larare'] as const;
/**
 * Marginal före och efter ett pass (05.2-SM-MARGINAL): följer passet när det flyttas, upptar de valda parterna och syns i schemat med etiketten.
 * `when` är alltid `alltid`; "vid byte av plats" kräver salsregister. `visibleFor` sparas men används först när schemat visas för elever och lärare.
 * För `sal` gäller marginalen pass som får ligga i salen, för `pass` ett enskilt pass i underlaget (`pass-n`).
 */
export type SchemaMarginal = { typ: 'marginal'; beforeMin: number; afterMin: number; occupies: SchemaMarginalDel[]; label: string;
  visibleFor: (typeof SCHEMA_MARGINAL_SYNLIG[number])[]; when: 'alltid' };
export type SchemaRegel = { slag: SchemaRegelSlag; ref: string } & (
  | { typ: 'sparrad' | 'tillaten'; days: number[]; startMin: number; endMin: number }
  | SchemaMarginal
  | { typ: 'langd'; maxMin: number }
  | { typ: 'antal'; count: number }
  /** Längsta undervisningsdag för en lärare (05.2-SM-VILLKORSTABELL, Q126). Det lägsta av lärarens och skolans värde gäller. */
  | { typ: 'dag'; maxMin: number }
  | { typ: 'sal'; rooms: string[] });
export type SchemaRegelTyp = SchemaRegel['typ'];
/**
 * Grund och tidsvillkor (05.2-SM-VILLKOR-DIREKT, beslut B 2026-11-14). Grunden avgör vilka pass som finns: längsta och kortaste pass, salarna (salarnas
 * löpnummer) och egna villkor för passlängd och antal pass. Ändras grunden krävs ett nytt förslag. Allt annat är tidsvillkor och prövas direkt mot
 * nuvarande placeringar: skoldagen, rasten, startrutnätet, lunchen, samma ämne samma dag, sena pass, längsta dag och egna villkor för spärrad och tillåten tid,
 * sal, marginal och längsta dag per lärare (`dag`). Ett tidsvillkor som ändå ändrar passen (en spärr som stänger alla dagar där passen kunde ge sin tid, så att längderna väljs om) ger ett
 * annat grundfingeravtryck i underlaget och kräver då också ett nytt förslag.
 */
export const SCHEMA_GRUND_TYPER: readonly SchemaRegelTyp[] = ['langd', 'antal'];
export function schemaGrund(v: SchemaVillkor): Pick<SchemaVillkor, 'maxLessonMin' | 'minLessonMin' | 'salar' | 'egna' | 'aktiviteter' | 'fordelning' | 'timeBasis' | 'block'> {
  return { ...(v.timeBasis === 'lasar' ? { timeBasis: v.timeBasis } : {}), ...(v.block?.length ? { block: v.block } : {}), ...(v.aktiviteter?.length ? { aktiviteter: v.aktiviteter } : {}), ...(v.fordelning?.length ? { fordelning: [...v.fordelning].sort((a, b) => a.ref.localeCompare(b.ref)) } : {}),
    // Med salregister är grunden de överförda äldre namnen (`arv`): varken överföringen eller ändringar i registret ändrar vilka pass som finns.
    maxLessonMin: v.maxLessonMin, minLessonMin: v.minLessonMin, salar: v.salregister ? v.salregister.arv : v.salar,
    egna: v.egna.filter(r => SCHEMA_GRUND_TYPER.includes(r.typ)).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) };
}
/** Samma grund: villkoren skiljer sig bara i tidsvillkor och kan prövas mot förslagets pass. */
export const sammaGrund = (a: SchemaVillkor, b: SchemaVillkor) => villkorNyckel(schemaGrund(a)) === villkorNyckel(schemaGrund(b));
/** Villkoren som text i fast fältordning, för att jämföra villkor (som i servern efter tolkning). Villkor som inte går att tolka jämförs som de är. */
export function villkorNyckel(v: unknown): string {
  const sorted = (x: unknown): unknown => Array.isArray(x) ? x.map(sorted)
    : x !== null && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().filter(k => !(k === 'fordelning' && Array.isArray((x as Record<string, unknown>)[k]) && ((x as Record<string, unknown>)[k] as unknown[]).length === 0))
      .map(k => { const value = (x as Record<string, unknown>)[k]; return [k, sorted(k === 'fordelning' && Array.isArray(value) ? [...value].sort((a, b) => String(a?.ref).localeCompare(String(b?.ref))) : value)]; })) : x;
  return JSON.stringify(sorted(v));
}
/** Vilka villkor som kan ställas för vad. */
export const SCHEMA_REGEL_TYPER: Record<SchemaRegelSlag, SchemaRegelTyp[]> = {
  klass: ['sparrad', 'tillaten', 'marginal', 'langd', 'antal', 'sal'], grupp: ['sparrad', 'tillaten', 'marginal', 'langd', 'antal', 'sal'],
  amne: ['sparrad', 'tillaten', 'marginal', 'langd', 'antal', 'sal'], larare: ['sparrad', 'tillaten', 'marginal', 'sal', 'dag'], sal: ['sparrad', 'tillaten', 'marginal'], pass: ['marginal'] };
export const SCHEMA_VILLKOR_LIMITS = { dayFrom: 6 * 60, dayTo: 20 * 60, daySpan: [60, 600], breakMin: [0, 30], startGrid: [5, 10, 15, 20, 30], lunchLength: [20, 90],
  maxLesson: [30, 180], minLesson: 10, perDay: [120, 600],
  salar: 100, salNamn: 60, egna: 200, fordelning: 2000, ref: 2000, marginal: [0, 60], etikett: 40, antal: [1, 10] } as const;
export function defaultSchemaVillkor(): SchemaVillkor {
  return { timeBasis: 'lasar', days: Array.from({ length: 5 }, () => ({ startMin: 8 * 60, endMin: 16 * 60 + 30 })), breakMin: 10, startGridMin: 10,
    lunch: { startMin: 10 * 60 + 30, endMin: 13 * 60 + 30, lengthMin: 40, teachers: true }, maxLessonMin: 80, minLessonMin: 20, sameDay: 'avoid',
    lateAfterMin: 15 * 60 + 30, studentMaxMinPerDay: null, teacherMaxMinPerDay: null, salar: [], egna: [] };
}
const WEEKDAY_NAMES = ['Måndag', 'Tisdag', 'Onsdag', 'Torsdag', 'Fredag'];
/** Villkorens gränser i klartext. Tom lista: villkoren kan användas. Samma prövning görs i vyn och på servern. */
export function checkSchemaVillkor(v: SchemaVillkor): string[] {
  const L = SCHEMA_VILLKOR_LIMITS, issues: string[] = v.aktiviteter === undefined ? [] : aktiviteternasFel(v.aktiviteter);
  if (Object.hasOwn(v, 'timeBasis') && v.timeBasis !== 'lasar') issues.push('Välj läsårets tid som beräkningsgrund.');
  if (v.fordelning !== undefined) {
    if (!Array.isArray(v.fordelning) || v.fordelning.length > L.fordelning) issues.push(`Lektionsfördelningen får omfatta högst ${L.fordelning} undervisningar.`);
    else {
      const refs = new Set<string>();
      v.fordelning.forEach(value => {
        if (!value || typeof value !== 'object' || typeof value.ref !== 'string' || value.ref.length > L.ref || value.ref !== value.ref.trim()
          || !/^(?:undervisning|samlasning|valbart-block):[^\p{Cc}]+$/u.test(value.ref) || refs.has(value.ref)) issues.push('Varje lektionsfördelning ska ha en egen giltig undervisningsreferens.');
        else refs.add(value.ref);
        if (!Number.isSafeInteger(value?.antal) || value.antal < L.antal[0] || value.antal > L.antal[1]) issues.push('Välj 1–10 lektioner per vecka för undervisningen.');
      });
    }
  }
  const whole = (n: unknown, low: number, high: number): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= low && n <= high && n % 5 === 0;
  if (!Array.isArray(v.days) || v.days.length !== 5) return ['Skoldagen ska anges för måndag–fredag.'];
  v.days.forEach((day, i) => {
    if (!whole(day?.startMin, L.dayFrom, L.dayTo) || !whole(day?.endMin, L.dayFrom, L.dayTo)) issues.push(`${WEEKDAY_NAMES[i]}: skoldagen ska ligga mellan 06:00 och 20:00, på hela fem minuter.`);
    else if (day.endMin - day.startMin < L.daySpan[0] || day.endMin - day.startMin > L.daySpan[1]) issues.push(`${WEEKDAY_NAMES[i]}: skoldagen ska vara mellan 1 och 10 timmar lång.`);
  });
  if (!whole(v.breakMin, L.breakMin[0], L.breakMin[1])) issues.push('Rasten ska vara 0–30 minuter, i steg om fem.');
  if (!L.startGrid.some(n => n === v.startGridMin)) issues.push('Starttider ska vara var 5:e, 10:e, 15:e, 20:e eller 30:e minut.');
  if (v.lunch !== null) {
    if (typeof v.lunch !== 'object' || typeof v.lunch.teachers !== 'boolean' || !whole(v.lunch.startMin, L.dayFrom, L.dayTo) || !whole(v.lunch.endMin, L.dayFrom, L.dayTo) || !whole(v.lunch.lengthMin, L.lunchLength[0], L.lunchLength[1]))
      issues.push('Lunchen ska vara 20–90 minuter inom ett fönster mellan 06:00 och 20:00, på hela fem minuter.');
    else if (v.lunch.startMin + v.lunch.lengthMin > v.lunch.endMin) issues.push('Lunchen ryms inte i lunchfönstret.');
  }
  if (!whole(v.maxLessonMin, L.maxLesson[0], L.maxLesson[1])) issues.push('Längsta pass ska vara 30–180 minuter, i steg om fem.');
  else if (!whole(v.minLessonMin, L.minLesson, Math.floor(v.maxLessonMin / 10) * 5)) issues.push('Kortaste pass ska vara minst 10 minuter och högst hälften av längsta pass, i steg om fem.');
  if (v.sameDay !== 'forbid' && v.sameDay !== 'avoid' && v.sameDay !== 'allow') issues.push('Välj hur samma ämne samma dag ska hanteras.');
  if (v.lateAfterMin !== null && !whole(v.lateAfterMin, L.dayFrom, L.dayTo)) issues.push('Klockslaget för sen dag ska ligga mellan 06:00 och 20:00, på hela fem minuter.');
  for (const [value, who] of [[v.studentMaxMinPerDay, 'elever'], [v.teacherMaxMinPerDay, 'lärare']] as const)
    if (value !== null && !whole(value, L.perDay[0], L.perDay[1])) issues.push(`Högsta undervisningstid per dag för ${who} ska vara 2–10 timmar, i steg om fem minuter.`);
  const names = (value: unknown, limit: number): value is string[] => Array.isArray(value) && value.length <= limit
    && value.every(x => typeof x === 'string' && x.length > 0 && x.length <= L.salNamn && x === x.trim()) && new Set(value.map(x => (x as string).toLowerCase())).size === value.length;
  if (!names(v.salar, L.salar)) return [...issues, `Salar ska ha olika namn om högst ${L.salNamn} tecken, och vara högst ${L.salar}.`];
  const salfel = checkSalregister(v.salregister, v.salbehov, v.salar);
  if (salfel.length) return [...issues, ...salfel];
  const blockfel = checkSchemaBlock(v.block);
  if (blockfel.length) return [...issues, ...blockfel];
  if (!Array.isArray(v.egna) || v.egna.length > L.egna) return [...issues, `Egna villkor får vara högst ${L.egna}.`];
  v.egna.forEach((r, i) => {
    const issue = (text: string) => issues.push(`Eget villkor ${i + 1}: ${text}`);
    if (r === null || typeof r !== 'object' || !SCHEMA_REGEL_SLAG.includes(r.slag) || typeof r.ref !== 'string' || !r.ref || r.ref.length > L.ref) return issue('välj vad villkoret gäller.');
    if (!SCHEMA_REGEL_TYPER[r.slag].includes(r.typ)) return issue('villkoret kan inte ställas för det valda.');
    if (r.slag === 'sal' && !v.salar.includes(r.ref)) return issue('salen finns inte bland salarna.');
    if (r.typ === 'sparrad' || r.typ === 'tillaten') {
      if (!Array.isArray(r.days) || !r.days.length || new Set(r.days).size !== r.days.length || r.days.some(d => !Number.isSafeInteger(d) || d < 0 || d > 4)) return issue('välj minst en veckodag.');
      if (!whole(r.startMin, 0, 1435) || !whole(r.endMin, 5, 1440) || r.startMin >= r.endMin) return issue('tiden ska sluta efter att den börjar, på hela fem minuter.');
    } else if (r.typ === 'marginal') {
      if (!whole(r.beforeMin, L.marginal[0], L.marginal[1]) || !whole(r.afterMin, L.marginal[0], L.marginal[1]) || r.beforeMin + r.afterMin === 0) return issue('marginalen ska vara 0–60 minuter före och efter passet, i steg om fem, och inte noll åt båda hållen.');
      const subset = (x: unknown, of: readonly string[]) => Array.isArray(x) && new Set(x).size === x.length && x.every(y => of.includes(y));
      if (!subset(r.occupies, SCHEMA_MARGINAL_DELAR) || !r.occupies.length) return issue('välj vad marginalen upptar: eleverna, läraren eller salen.');
      if (typeof r.label !== 'string' || !r.label || r.label !== r.label.trim() || r.label.length > L.etikett) return issue(`ge marginalen en etikett om högst ${L.etikett} tecken.`);
      if (!subset(r.visibleFor, SCHEMA_MARGINAL_SYNLIG) || r.when !== 'alltid') return issue('marginalen gäller alltid; "vid byte av plats" kräver salsregister.');
    }
    else if (r.typ === 'langd') { if (!whole(r.maxMin, L.maxLesson[0], L.maxLesson[1])) return issue('längsta pass ska vara 30–180 minuter, i steg om fem.'); }
    else if (r.typ === 'antal') { if (!Number.isSafeInteger(r.count) || r.count < L.antal[0] || r.count > L.antal[1]) return issue('antalet pass per vecka ska vara 1–10.'); }
    else if (r.typ === 'dag') { if (!whole(r.maxMin, L.perDay[0], L.perDay[1])) return issue('längsta dag för läraren ska vara 2–10 timmar, i steg om fem minuter.'); }
    else if (r.typ === 'sal') { if (!names(r.rooms, L.salar) || !r.rooms.length || r.rooms.some(x => !v.salar.includes(x))) return issue('välj minst en av skolans salar.'); }
  });
  return issues;
}
export type SchemaLas = { grundFingerprint: string; placements: SchemaPlacement[] };
export type SchemaForslagRequest = { unitId: string; schoolYear: number; period: SchemaPeriod; villkor: SchemaVillkor; locks?: SchemaLas };
/** Elever och gruppmedlemskap som underlag för elevkluster. Stannar på servern; motorn får bara klustrens storlek. */
export type SchemaMembers = { pupils: { id: string; classIds: string[] }[]; memberships: { groupId: string; pupilId: string; startsOn: string; endsOn: string | null }[] };
/**
 * Läsårets tid per termin: skoldagar per veckodag (måndag–fredag) för skolan och per klass med egna lärotider.
 * `forval` betyder att läsårskalender saknas och att ett fast antal veckor har antagits.
 */
export type SchemaTermTime = { span: { start: string; end: string } | null; perWeekday: number[]; classes: Record<string, number[]>;
  /** Terminens veckor i ordning med skoldagar per veckodag, för skolan och per klass (05.2-SM-TIMPLAN-VECKA, W1). `monday` saknas utan kalender. */
  weeks: { monday: string | null; label: string; perWeekday: number[]; classes: Record<string, number[]> }[] };
/** Kalenderdag utan elevuppgifter. Internt använder `classes` appens klass-ID, i klientens kalender bara förslagets klasslöpnummer. */
export type SchemaDatedDay = { date: string; term: SchemaTerm | null; schoolDay: boolean; reason: string | null;
  classes: Record<string, { schoolDay: boolean; reason: string | null }> };
export type SchemaDatedCalendar = { start: string; end: string; days: SchemaDatedDay[] };
export type SchemaTime = { source: 'kalender' | 'forval'; version: number | null; status: string | null; current: boolean; terms: Record<SchemaTerm, SchemaTermTime>;
  /** Faktiska dagar inklusive lov och helger. Saknas i äldre eller antaget underlag; då visas bara grundschemat. */
  dates?: SchemaDatedDay[] };
/**
 * `aldre`: salarna kommer från ett äldre salvillkor. `obesvarat`: undervisningen har inget salbehov. `elever`: elever i passets grupper, `null` när det inte går att räkna.
 * `hinder`: ingen sal uppfyller kraven, i klartext. `kapacitet`: per tillåten sal om platserna räcker, är för få eller inte går att kontrollera.
 */
export type SchemaPassSal = { /** Undervisningens referens, samma som i `fordelning`. */ undervisning: string; lage: SchemaSalbehov['lage'] | 'aldre' | 'obesvarat'; kalla: 'eget' | 'amne' | 'standard' | null; elever: number | null; hinder?: string; kapacitet?: Record<string, SchemaSalKapacitet> };
export type SchemaForslagLesson = { locked?: boolean; egenAktivitet?: SchemaAktivitetsMeta; id: string; title: string; classIds: string[]; teacherIds: string[]; durationMin: number; vacant: boolean;
  ansvarig?: string;
  /** Den längsta marginalen efter och före passet för någon av passets parter (05.2-SM-MARGINAL). Passet och marginalen ska rymmas i skoldagen. */
  marginMin: number; marginBeforeMin: number;
  /** Salar passet får ligga i (tom: passet har ingen sal) och salen det ligger i. */
  roomIds: string[]; roomId: string | null;
  /** Salbehovet bakom `roomIds`, bara när skolan har salregister (05.2-SM-UXF-21). */
  sal?: SchemaPassSal;
  /** Undervisningens referens, samma som i `fordelning`. Saknas för egna aktiviteter. Används för att välja pass till samtidighetsblock (05.2-SM-UXF-51). */
  undervisning?: string;
  /** Terminen passet går, när det inte går hela den valda perioden. */
  term: SchemaTerm | null; day: number | null; startMin: number | null };
/**
 * Kontroll av ett för hand ändrat förslag (05.2-SM-FLYTT, F1–F3): alla lagda pass skickas med nuvarande villkor och förslagets grundfingeravtryck
 * (05.2-SM-VILLKOR-DIREKT). Servern bygger underlaget med villkoren; skiljer sig grunden svarar den 409.
 */
export type SchemaKontrollRequest = SchemaForslagRequest & { contractVersion: typeof SCHEMA_CONTRACT_VERSION; grundFingerprint: string; placements: SchemaPlacement[] };
export type SchemaRawViolation = { code: string; message: string; lessons: string[]; resources: string[] };
export type SchemaViolation = { code: string; message: string; lessons: string[] };
export type SchemaKvalitetsval = { slag: 'klass' | 'grupp'; ref: string; term: SchemaTerm };
export type SchemaLektionsdagar = {
  dagar: { dag: number; min: number; max: number; ensammaElever: number; pass?: string }[];
  ensammaElevdagar: number;
  understigerMalElevdagar: number;
  elever: number;
};
export type SchemaKvalitetsrad = SchemaKvalitetsval & {
  hal: { dag: number; min: number; fran: number; till: number; pass: string } | null;
  sluttid: { dag: number; min: number; pass: string };
  kortasteDag: number;
  langstaDag: number;
  lektionsdagar?: SchemaLektionsdagar;
};
/** Regelbrott i hela schemat efter en flytt. `total` kan vara större än antalet som visas. */
export type SchemaCheck = { violations: SchemaRawViolation[]; metrics: SchemaSolution['metrics'] & { cost?: number } };
/** `fingerprint` gäller underlaget med villkoren kontrollen prövade, `grundFingerprint` grunden (samma som förslagets). */
export type SchemaKontroll = { contractVersion: typeof SCHEMA_CONTRACT_VERSION; grundFingerprint: string; fingerprint: string; violations: SchemaViolation[]; total: number;
  teachings: SchemaForslagTeaching[]; trims: SchemaTrim[]; metrics: SchemaForslag['metrics'];
  elevkvalitet?: SchemaKvalitetsrad[];
  /** Salen för varje lagt pass som ska ha en sal. */
  rooms: Record<string, string> };
/**
 * Justerad längd för ett lagt pass en termin (05.2-SM-TIMPLAN-VECKA, W3): passet slutar `fixedMin` minuter tidigare alla veckor, och dessutom
 * sammanlagt `extraMin` minuter tidigare vid `extraCount` tillfällen. Bara pass som justeras finns med.
 */
export type SchemaTrim = { lesson: string; term: SchemaTerm; fixedMin: number; extraCount: number; extraMin: number;
  /** Full kortning (inklusive fixedMin) vid varje faktiskt kortat tillfälle, från samma beräkning som timplanssumman. */
  occasions?: { date: string; minutes: number }[] };
export type SchemaOmission = { title: string; classes: string[]; reason: 'no_time' | 'too_short' | 'no_days' | 'stale' };
/**
 * Timplanen är ram (T1): `deviation` säger om och varför utlagd tid inte är timplanens. Tillåten tid per termin är `needMin` till och med `maxMin`:
 * timplanens minuter och avrundning uppåt under 5 minuter per vecka (05.2-SM-TIMPLAN-EXAKT, E2). `unplaced`: pass utan tid. `weekly`: passlängderna
 * kan inte ge den tiden på några veckodagar. `calendar`: passen ligger så att tiden blir under timplanen eller över avrundningen.
 */
export type SchemaTimplanDeviation = 'unplaced' | 'weekly' | 'calendar';
/**
 * Tid räknad på faktiska tillfällen (05.2-SM-TIMPLAN-VECKA): `baseMin` är grundmönstrets tid, `plannedMin` tiden efter att `trimmedCount` tillfällen
 * slutar tidigare (sammanlagt `trimmedMin`). `perWeek` och `trimPerWeek` följer `time.weekLabels`.
 */
export type SchemaForslagTeaching = { ref: string; title: string; classes: string[]; needMin: number; weeklyMin: number; plannedMin: number; unplaced: number;
  /** I årsmodellen är needMin/maxMin läsårets gemensamma intervall; termraderna är enbart fördelning och utfall. */
  timeBasis?: 'lasar'; maxMin?: number;
  terms: { term: SchemaTerm; needMin: number; maxMin: number; baseMin: number; plannedMin: number; trimmedMin: number; trimmedCount: number }[];
  perWeek: number[]; trimPerWeek: number[]; deviation: SchemaTimplanDeviation | null };
/** Det egna villkor kan ställas för. `ref` är det villkoret bär; namnet visas. */
export type SchemaResurs = { ref: string; name: string };
export type SchemaFordelningVal = { ref: string; antal: number };
export type SchemaFordelningRad = { ref: string; title: string; classes: string[]; typ: 'undervisning' | 'samlasning' | 'block'; antal: number | null;
  terms: { term: SchemaTerm; needMin: number; plannedMin: number; antalPass: number }[]; begransning: string | null };
export type SchemaForslag = {
  /** Serverhärledda faktiska undervisningar för fördelning av timplanens tid; inga nya timmar skapas av ett valt lektionsantal. */
  fordelning: SchemaFordelningRad[];
  /** Serverhärledda samplaceringskopplingar. Behövs för att klienten ska kunna pröva hela roten till ett placeringsförslag. */
  links?: SchemaProblem['links'];
  /** Lås som prövats av servern; bevaras även om förslaget inte går att lägga. */
  locks?: SchemaPlacement[];
  contractVersion: typeof SCHEMA_CONTRACT_VERSION; unitId: string; schoolYear: number; period: SchemaPeriod; schoolName: string;
  /** Villkoren förslaget räknades med. */
  villkor: SchemaVillkor;
  /** Egna samtidighetsblocks status i det här underlaget (05.2-SM-UXF-51). */
  block?: SchemaBlockStatus[];
  /** Hela serier från organisationen. Ingår inte i schemaläggarens egna block. */
  svenskaSerier?: { id: string; namn: string; status: 'aktivt' | 'hinder'; text: string; lessons: string[] }[];
  /** Klasser, grupper, ämnen och lärare i underlaget, för egna villkor. Bara här bär svaret appens ID; pass, klasser och lärare i schemat har löpnummer för körningen. */
  resurser: Record<Exclude<SchemaRegelSlag, 'sal'>, SchemaResurs[]>;
  /** Salarnas löpnummer och namn. */
  rooms: { id: string; name: string }[];
  /** Egna villkor (plats i `villkor.egna`) som inte träffade något i underlaget och därför inte användes. */
  egnaUtanTraff: number[];
  /**
   * Underlagets fingeravtryck, över hela underlaget, och grundens, över det som avgör vilka pass som finns (05.2-SM-VILLKOR-DIREKT). Ändras grunden gäller
   * förslaget inte längre för flytt. Ingen säkerhetsfunktion; servern bygger alltid underlaget själv.
   */
  fingerprint: string; grundFingerprint: string; startGridMin: number;
  time: { source: SchemaTime['source']; version: number | null; status: string | null; current: boolean; schoolDays: number; weeks: number;
    terms: { term: SchemaTerm; schoolDays: number }[]; weekLabels: string[]; calendar?: SchemaDatedCalendar | null };
  /** Tillgängligt vid en ny underlagsläsning. Ska inte användas som medlemsregister. */
  participants?: { emptyClasses: string[]; emptyGroups: { id: string; blockId: string | null }[]; teachingRefs: { classIds: string[]; ref: string }[] };
  members: { pupils: number; groupsWithoutMembers: string[]; classesWithoutPupils: string[]; withoutChoice: { title: string; count: number }[];
    svenskaPrognoser?: { title: string; forecast: number | null; reservedSeats?: number; known: number }[] };
  teachings: SchemaForslagTeaching[]; trims: SchemaTrim[];
  basis: { versionNo: number; status: string } | null;
  status: SchemaStatus; days: { startMin: number; endMin: number }[];
  classes: { id: string; name: string }[]; teachers: { id: string; name: string }[];
  lessons: SchemaForslagLesson[]; omitted: SchemaOmission[]; diagnoses: { message: string; proof: boolean }[];
  statistics?: SchemaSearchStatistics;
  elevkvalitet?: SchemaKvalitetsrad[];
  metrics: { lessons: number; placed: number; unplaced: number; studentGapMin: number; teacherGapMin: number }; elapsedMs: number;
};

export class SchemaContractError extends TypeError {
  constructor() { super('Schemaunderlaget kunde inte kontrolleras.'); this.name = 'SchemaContractError'; }
}
/** Begäran med en annan kontraktsversion än appens: nekas med egen orsak, så att en gammal sida inte prövas mot nya regler. */
export class SchemaVersionError extends SchemaContractError {
  constructor() { super(); this.name = 'SchemaVersionError'; }
}
function bad(): never { throw new SchemaContractError(); }
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) bad();
  return value as Record<string, unknown>;
}
function int(value: unknown, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) bad();
  return value;
}
function list(value: unknown, maximum: number): unknown[] {
  if (!Array.isArray(value) || value.length > maximum) bad();
  return value;
}
function text(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || value.length > maximum) bad();
  return value;
}

const FINGERPRINT = /^[0-9a-f]{28}$/u;
/** Ett eget villkor i fast form: exakt fälten för sin typ. Värdena prövas av `checkSchemaVillkor`. */
function regel(value: unknown): SchemaRegel {
  const r = record(value), base = { slag: r.slag as SchemaRegelSlag, ref: text(r.ref, SCHEMA_VILLKOR_LIMITS.ref) };
  const keys = (n: number) => { if (Object.keys(r).length !== n) bad(); };
  if (r.typ === 'sparrad' || r.typ === 'tillaten') { keys(6); return { ...base, typ: r.typ, days: list(r.days, 5).map(d => int(d, 0, 4)), startMin: int(r.startMin, 0, 1440), endMin: int(r.endMin, 0, 1440) }; }
  if (r.typ === 'marginal') {
    keys(9);
    const parts = <T extends string>(x: unknown, of: readonly T[]) => list(x, of.length).map(y => of.find(z => z === y) ?? bad());
    return { ...base, typ: 'marginal', beforeMin: int(r.beforeMin, 0, 1440), afterMin: int(r.afterMin, 0, 1440), occupies: parts(r.occupies, SCHEMA_MARGINAL_DELAR),
      label: text(r.label, SCHEMA_VILLKOR_LIMITS.etikett), visibleFor: parts(r.visibleFor, SCHEMA_MARGINAL_SYNLIG), when: r.when === 'alltid' ? 'alltid' : bad() };
  }
  if (r.typ === 'langd') { keys(4); return { ...base, typ: 'langd', maxMin: int(r.maxMin, 0, 1440) }; }
  if (r.typ === 'antal') { keys(4); return { ...base, typ: 'antal', count: int(r.count, 0, 1000) }; }
  if (r.typ === 'dag') { keys(4); return { ...base, typ: 'dag', maxMin: int(r.maxMin, 0, 1440) }; }
  if (r.typ === 'sal') { keys(4); return { ...base, typ: 'sal', rooms: list(r.rooms, SCHEMA_VILLKOR_LIMITS.salar).map(x => text(x, SCHEMA_VILLKOR_LIMITS.salNamn)) }; }
  return bad();
}
/** Villkoren i fast form: okända eller saknade fält och värden utanför gränserna nekas. */
export function parseSchemaVillkor(value: unknown): SchemaVillkor {
  const r = record(value), keys = Object.keys(defaultSchemaVillkor()).filter(k => k !== 'timeBasis');
  if (keys.some(key => !Object.hasOwn(r, key)) || Object.keys(r).some(k => !keys.includes(k) && !['aktiviteter', 'fordelning', 'timeBasis', 'salregister', 'salbehov', 'block'].includes(k))) bad();
  const minutes = (n: unknown) => n === null ? null : int(n, 0, 1440);
  const days = list(r.days, 5).map(raw => { const day = record(raw); if (Object.keys(day).length !== 2) bad(); return { startMin: int(day.startMin, 0, 1440), endMin: int(day.endMin, 0, 1440) }; });
  let lunch: SchemaVillkor['lunch'] = null;
  if (r.lunch !== null) {
    const l = record(r.lunch);
    if (Object.keys(l).length !== 4 || typeof l.teachers !== 'boolean') bad();
    lunch = { startMin: int(l.startMin, 0, 1440), endMin: int(l.endMin, 0, 1440), lengthMin: int(l.lengthMin, 0, 1440), teachers: l.teachers };
  }
  const villkor: SchemaVillkor = { days, breakMin: int(r.breakMin, 0, 1440), startGridMin: int(r.startGridMin, 1, 1440), lunch, maxLessonMin: int(r.maxLessonMin, 0, 1440), minLessonMin: int(r.minLessonMin, 0, 1440),
    sameDay: r.sameDay as SchemaVillkor['sameDay'], lateAfterMin: minutes(r.lateAfterMin), studentMaxMinPerDay: minutes(r.studentMaxMinPerDay), teacherMaxMinPerDay: minutes(r.teacherMaxMinPerDay),
    salar: list(r.salar, SCHEMA_VILLKOR_LIMITS.salar).map(x => text(x, SCHEMA_VILLKOR_LIMITS.salNamn)), egna: list(r.egna, SCHEMA_VILLKOR_LIMITS.egna).map(regel) };
  if (Object.hasOwn(r, 'timeBasis')) { if (r.timeBasis !== 'lasar') bad(); villkor.timeBasis = 'lasar'; }
  if (Object.hasOwn(r, 'aktiviteter')) { try { villkor.aktiviteter = parseAktiviteter(r.aktiviteter); } catch { bad(); } }
  if (Object.hasOwn(r, 'salregister')) { try { villkor.salregister = parseSalregister(r.salregister); } catch { bad(); } }
  if (Object.hasOwn(r, 'salbehov')) { try { villkor.salbehov = parseSalbehov(r.salbehov); } catch { bad(); } }
  if (Object.hasOwn(r, 'block')) { try { villkor.block = parseSchemaBlock(r.block); } catch { bad(); } }
  if (Object.hasOwn(r, 'fordelning')) {
    const values = list(r.fordelning, SCHEMA_VILLKOR_LIMITS.fordelning).map(raw => {
      const item = record(raw); if (Object.keys(item).length !== 2) bad();
      return { ref: text(item.ref, SCHEMA_VILLKOR_LIMITS.ref), antal: int(item.antal, 1, 10) };
    });
    if (values.length) villkor.fordelning = values.sort((a, b) => a.ref.localeCompare(b.ref));
  }
  if (checkSchemaVillkor(villkor).length) bad();
  return villkor;
}
export function parseSchemaForslagRequest(value: unknown, keys = 4): SchemaForslagRequest {
  const r = record(value);
  const hasLocks = Object.hasOwn(r, 'locks');
  if (Object.keys(r).length !== keys + Number(hasLocks)) bad();
  const locks = hasLocks ? parseSchemaLas(r.locks) : undefined;
  const unitId = text(r.unitId, 36).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(unitId)) bad();
  const period = SCHEMA_PERIODS.find(p => p === r.period) ?? bad();
  return { unitId, schoolYear: int(r.schoolYear, 2000, 2100), period, villkor: parseSchemaVillkor(r.villkor), ...(locks ? { locks } : {}) };
}

/** Lås är utkastets metadata, aldrig en klientangiven ändring av undervisningsunderlaget. */
export function parseSchemaLas(value: unknown): SchemaLas {
  const r = record(value);
  if (Object.keys(r).length !== 2 || typeof r.grundFingerprint !== 'string' || !FINGERPRINT.test(r.grundFingerprint)) bad();
  const seen = new Set<string>();
  const placements = list(r.placements, SCHEMA_LIMITS.lessons).map(raw => {
    const p = record(raw), lesson = text(p.lesson, 100);
    const ansvarig = placeradAnsvarig(p);
    if (Object.keys(p).length !== (ansvarig === undefined ? 4 : 5) || !/^pass-\d{1,10}$/u.test(lesson) || seen.has(lesson) || p.room !== null && !ROOM.test(text(p.room, 10))) bad();
    seen.add(lesson);
    return { lesson, day: int(p.day, 0, 6), startMin: int(p.startMin, 0, 1440), room: p.room as string | null, ...(ansvarig !== undefined && { ansvarig }) };
  });
  return { grundFingerprint: r.grundFingerprint, placements };
}

function trims(value: unknown, lessons: Set<string> | null): SchemaTrim[] {
  return list(value, SCHEMA_LIMITS.lessons * 2).map(raw => {
    const x = record(raw);
    if (Object.keys(x).length !== (Object.hasOwn(x, 'occasions') ? 6 : 5) || !SCHEMA_TERMS.includes(x.term as SchemaTerm)) bad();
    const lesson = text(x.lesson, 100);
    if (lessons && !lessons.has(lesson)) bad();
    const seen = new Set<string>();
    const occasions = x.occasions === undefined ? undefined : list(x.occasions, 366).map(raw => {
      const o = record(raw), date = schemaDate(o.date);
      if (Object.keys(o).length !== 2 || seen.has(date)) bad();
      seen.add(date); return { date, minutes: int(o.minutes, 1, 1440) };
    });
    return { lesson, term: x.term as SchemaTerm, fixedMin: int(x.fixedMin, 0, 1440), extraCount: int(x.extraCount, 0, 100_000), extraMin: int(x.extraMin, 0, 10_000_000),
      ...(occasions ? { occasions } : {}) };
  });
}
function schemaDate(value: unknown): string {
  const d = text(value, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(d) || !Number.isFinite(Date.parse(`${d}T00:00:00Z`)) || new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) !== d) bad();
  return d;
}
function datedCalendar(value: unknown): SchemaDatedCalendar | null {
  if (value === undefined || value === null) return null;
  const c = record(value), start = schemaDate(c.start), end = schemaDate(c.end);
  if (Object.keys(c).length !== 3 || start > end || Date.parse(end) - Date.parse(start) > 365 * 86400000) bad();
  let previous = '';
  const status = (raw: unknown) => {
    const s = record(raw);
    if (Object.keys(s).length !== 2 || typeof s.schoolDay !== 'boolean') bad();
    return { schoolDay: s.schoolDay as boolean, reason: s.reason === null ? null : text(s.reason, 200) };
  };
  const days = list(c.days, 366).map(raw => {
    const d = record(raw), date = schemaDate(d.date);
    if (Object.keys(d).length !== 5 || date < start || date > end || date <= previous || d.term !== null && !SCHEMA_TERMS.includes(d.term as SchemaTerm)) bad();
    previous = date;
    const classes = record(d.classes), keys = Object.keys(classes);
    if (keys.length > 2000 || keys.some(id => !/^grupp-\d{1,6}$/u.test(id))) bad();
    return { date, term: d.term as SchemaTerm | null, ...status({ schoolDay: d.schoolDay, reason: d.reason }), classes: Object.fromEntries(keys.map(id => [id, status(classes[id])])) };
  });
  if (!days.length || days[0].date !== start || days.at(-1)!.date !== end || days.length !== Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1) bad();
  return { start, end, days };
}
function teaching(t: SchemaForslagTeaching): void {
  text(t.ref, SCHEMA_VILLKOR_LIMITS.ref);
  text(t.title, 2000); list(t.classes, 2000); int(t.needMin, 0, 10_000_000); int(t.plannedMin, 0, 10_000_000); int(t.weeklyMin, 0, 10_080); int(t.unplaced, 0, 1000);
  if (Object.hasOwn(t, 'timeBasis') || Object.hasOwn(t, 'maxMin')) {
    if (t.timeBasis !== 'lasar') bad();
    int(t.maxMin, t.needMin, 10_000_000);
  }
  if (t.deviation !== null && t.deviation !== 'unplaced' && t.deviation !== 'weekly' && t.deviation !== 'calendar') bad();
  for (const x of list(t.terms, 2) as SchemaForslagTeaching['terms']) { if (!SCHEMA_TERMS.includes(record(x).term as SchemaTerm)) bad(); int(x.needMin, 0, 10_000_000); int(x.maxMin, 0, 10_000_000); int(x.plannedMin, 0, 10_000_000);
    int(x.baseMin, 0, 10_000_000); int(x.trimmedMin, 0, 10_000_000); int(x.trimmedCount, 0, 100_000); }
  for (const w of [...list(t.perWeek, 60), ...list(t.trimPerWeek, 60)]) int(w, 0, 100_000);
  if (t.perWeek.length !== t.trimPerWeek.length) bad();
}
const ROOM = /^sal-\d{1,3}$/u;
const ANSVARIG = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
export function placeradAnsvarig(p: Record<string, unknown>): string | undefined {
  if (!Object.hasOwn(p, 'ansvarig')) return undefined;
  const ref = text(p.ansvarig, 36);
  return ANSVARIG.test(ref) ? ref : bad();
}
/** Placeringarnas form. Att passen finns och ligger en gång prövas mot underlaget med `checkSchemaPlacements`. Gammal kontraktsversion ger `SchemaVersionError`. */
export function parseSchemaKontrollRequest(value: unknown): SchemaKontrollRequest {
  const r = record(value);
  if (r.contractVersion !== SCHEMA_CONTRACT_VERSION) throw new SchemaVersionError();
  const base = parseSchemaForslagRequest(value, 7);
  if (typeof r.grundFingerprint !== 'string' || !FINGERPRINT.test(r.grundFingerprint)) bad();
  const placements = list(r.placements, SCHEMA_LIMITS.lessons).map(raw => {
    const p = record(raw);
    const ansvarig = placeradAnsvarig(p);
    if (Object.keys(p).length !== (ansvarig === undefined ? 4 : 5) || p.room !== null && !ROOM.test(text(p.room, 10))) bad();
    return { lesson: text(p.lesson, 100), day: int(p.day, 0, 6), startMin: int(p.startMin, 0, 1440), room: p.room as string | null, ...(ansvarig !== undefined && { ansvarig }) };
  });
  return { contractVersion: SCHEMA_CONTRACT_VERSION, ...base, grundFingerprint: r.grundFingerprint, placements };
}
/**
 * Passet ska finnas, ligga en gång på en av veckans dagar och rymmas i dygnet. Att det ligger inom skoldagen prövas av kontrollanten (`outside_day`),
 * eftersom skoldagen är ett tidsvillkor som kan ha ändrats efter förslaget (05.2-SM-VILLKOR-DIREKT). En sal som inte är en av passets tillåtna
 * (salvillkoret har ändrats) släpps. Ett pass som ska ha en sal men saknar en får den första tillåtna som är ledig, annars den första tillåtna (R6);
 * en upptagen sal redovisas då av kontrollanten. Med salregister fylls ingen sal i (`fyll` falskt, 05.2-SM-UXF-43): passet står utan sal tills
 * människan eller Tilldela salar väljer en.
 */
export function checkSchemaPlacements(placements: SchemaPlacement[], problem: SchemaProblem, fyll = true): SchemaPlacement[] {
  const lesson = new Map(problem.lessons.map(l => [l.id, l])), seen = new Set<string>();
  for (const p of placements) {
    const l = lesson.get(p.lesson);
    if (l === undefined || l.locked && (p.day !== l.locked.day || p.startMin !== l.locked.start_min) || seen.has(p.lesson) || !problem.time.days[p.day] || p.startMin > 1440 - l.duration_min
      || p.ansvarig !== undefined && !problem.aktivitetsResurser?.[p.lesson]?.ansvariga?.some(a => a.ref === p.ansvarig)) bad();
    seen.add(p.lesson);
  }
  if (problem.lessons.some(l => l.locked && !seen.has(l.id) && !problem.aktivitetsResurser?.[l.id]?.fast)) bad();
  const meets = (a: SchemaPlacement, b: SchemaPlacement) => a.day === b.day && a.startMin < b.startMin + lesson.get(b.lesson)!.duration_min && b.startMin < a.startMin + lesson.get(a.lesson)!.duration_min;
  const result = placements.map(p => ({ ...p, room: p.room !== null && lesson.get(p.lesson)!.rooms?.allowed.includes(p.room) ? p.room : null }));
  for (const p of result) {
    const allowed = lesson.get(p.lesson)!.rooms?.allowed;
    if (fyll && p.room === null && allowed) p.room =allowed.find(room => !result.some(o => o !== p && o.room === room && meets(o, p))) ?? allowed[0];
  }
  return result;
}
/** Kontrollantens svar från motorn: bara pass som finns i underlaget får pekas ut. */
function parseSchemaMotorMetrics(m: Record<string, unknown>): SchemaSolution['metrics'] {
  return { studentGapMin: int(m.student_gap_min, 0, Number.MAX_SAFE_INTEGER), teacherGapMin: int(m.teacher_gap_min, 0, Number.MAX_SAFE_INTEGER),
    ...(m.student_day_shortfall !== undefined && { studentDayShortfall: int(m.student_day_shortfall, 0, Number.MAX_SAFE_INTEGER) }),
    ...(m.student_day_concentration !== undefined && { studentDayConcentration: int(m.student_day_concentration, 0, Number.MAX_SAFE_INTEGER) }) };
}

export function parseSchemaCheck(value: unknown, problem: SchemaProblem): SchemaCheck {
  const s = record(value), known = new Set(problem.lessons.map(l => l.id)), m = record(s.metrics);
  if (s.version !== problem.version || s.problem_id !== problem.id) bad();
  const violations = list(s.violations, SCHEMA_LIMITS.violations).map(raw => {
    const v = record(raw), lessons = list(v.lessons, SCHEMA_LIMITS.lessons).map(id => text(id, 100));
    if (lessons.some(id => !known.has(id))) bad();
    return { code: text(v.code, 100), message: text(v.message, SCHEMA_LIMITS.message), lessons, resources: list(v.resources, SCHEMA_LIMITS.lessons).map(id => text(id, 100)) };
  });
  return { violations, metrics: { ...parseSchemaMotorMetrics(m),
    ...(m.cost === undefined ? {} : { cost: int(m.cost, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) }) } };
}
function parseSchemaLektionsdagar(value: unknown, pass: (value: unknown) => string): SchemaLektionsdagar {
  const row = record(value), elever = int(row.elever, 1, 1_000_000);
  let lastDay = -1;
  const dagar = list(row.dagar, 5).map(raw => {
    const d = record(raw), dag = int(d.dag, lastDay + 1, 4), min = int(d.min, 0, SCHEMA_LIMITS.lessons);
    const max = int(d.max, min, SCHEMA_LIMITS.lessons), ensammaElever = int(d.ensammaElever, 0, elever);
    if (ensammaElever > 0 && (min > 1 || max < 1) || d.pass !== undefined && ensammaElever === 0) bad();
    lastDay = dag;
    return { dag, min, max, ensammaElever, ...(d.pass !== undefined && { pass: pass(d.pass) }) };
  });
  const ensammaElevdagar = dagar.reduce((sum, dag) => sum + dag.ensammaElever, 0);
  if (!dagar.length || row.ensammaElevdagar !== ensammaElevdagar) bad();
  return { dagar, elever, ensammaElevdagar, understigerMalElevdagar: int(row.understigerMalElevdagar, 0, dagar.length * elever) };
}
/** Klientens tolkning av kontrollruttens svar: grunden ska vara förslagets. */
function parseElevkvalitet(value: unknown, lessons?: Set<string>, resources?: SchemaForslag['resurser']): SchemaKvalitetsrad[] {
  const seen = new Set<string>();
  const known = resources && { klass: new Set(resources.klass.map(r => r.ref)), grupp: new Set(resources.grupp.map(r => r.ref)) };
  const pass = (value: unknown) => {
    const id = text(value, 100);
    if (lessons && !lessons.has(id)) bad();
    return id;
  };
  return list(value, 2 * SCHEMA_LIMITS.lessons).map(raw => {
    const row = record(raw), ref = text(row.ref, SCHEMA_VILLKOR_LIMITS.ref), term = row.term as SchemaTerm, slag = row.slag;
    if ((slag !== 'klass' && slag !== 'grupp') || !SCHEMA_TERMS.includes(term) || (known && !known[slag].has(ref))) bad();
    const key = JSON.stringify([term, slag, ref]);
    if (seen.has(key)) bad();
    seen.add(key);
    const last = record(row.sluttid), gap = row.hal === null ? null : record(row.hal);
    const kortasteDag = int(row.kortasteDag, 1, 1440);
    const fran = gap ? int(gap.fran, 0, 1439) : 0, till = gap ? int(gap.till, fran + 1, 1440) : 0;
    return { slag, ref, term, kortasteDag, langstaDag: int(row.langstaDag, kortasteDag, 1440),
      sluttid: { dag: int(last.dag, 0, 6), min: int(last.min, 1, 1440), pass: pass(last.pass) },
      hal: gap ? { dag: int(gap.dag, 0, 6), min: int(gap.min, 1, till - fran), fran, till, pass: pass(gap.pass) } : null,
      ...(row.lektionsdagar !== undefined && { lektionsdagar: parseSchemaLektionsdagar(row.lektionsdagar, pass) }) };
  });
}

export function parseSchemaKontroll(value: unknown, grundFingerprint: string): SchemaKontroll {
  const k = record(value);
  if (k.contractVersion !== SCHEMA_CONTRACT_VERSION || k.grundFingerprint !== grundFingerprint || typeof k.fingerprint !== 'string' || !FINGERPRINT.test(k.fingerprint)) bad();
  const violations = list(k.violations, SCHEMA_LIMITS.shownViolations).map(raw => {
    const v = record(raw);
    return { code: text(v.code, 100), message: text(v.message, SCHEMA_LIMITS.message), lessons: list(v.lessons, SCHEMA_LIMITS.lessons).map(id => text(id, 100)) };
  });
  const teachings = list(k.teachings, SCHEMA_LIMITS.lessons) as SchemaForslagTeaching[], m = record(k.metrics) as SchemaForslag['metrics'], rooms = record(k.rooms) as Record<string, string>;
  for (const room of Object.values(rooms)) if (!ROOM.test(text(room, 10))) bad();
  for (const t of teachings) teaching(record(t) as SchemaForslagTeaching);
  for (const key of ['lessons', 'placed', 'unplaced', 'studentGapMin', 'teacherGapMin'] as const) int(m[key], 0, Number.MAX_SAFE_INTEGER);
  return { contractVersion: SCHEMA_CONTRACT_VERSION, grundFingerprint, fingerprint: k.fingerprint, violations, total: int(k.total, violations.length, SCHEMA_LIMITS.violations), teachings, trims: trims(k.trims, null), metrics: m, rooms,
    ...(k.elevkvalitet === undefined ? {} : { elevkvalitet: parseElevkvalitet(k.elevkvalitet) }) };
}

/**
 * Motorns svar. Varje pass ska vara känt i underlaget, lagt högst en gång och ligga helt inom sin skoldag;
 * lagda och olagda pass ska tillsammans vara underlagets alla pass. Om reglerna i övrigt hålls prövas av motorns kontrollant.
 */
export function parseSchemaSolution(value: unknown, problem: SchemaProblem): SchemaSolution {
  const s = record(value);
  if (s.version !== problem.version || s.problem_id !== problem.id) bad();
  const status = SCHEMA_STATUSES.find(x => x === s.status) ?? bad();
  const locks = new Map(problem.lessons.filter(l => l.locked).map(l => [l.id, l.locked!]));
  const duration = new Map(problem.lessons.map(l => [l.id, l.duration_min])), wanted = new Map(problem.lessons.map(l => [l.id, l.rooms?.allowed])), seen = new Set<string>();
  const placements = list(s.placements, SCHEMA_LIMITS.lessons).map(raw => {
    const p = record(raw), lesson = text(p.lesson, 100), length = duration.get(lesson);
    if (length === undefined || seen.has(lesson)) bad();
    seen.add(lesson);
    const day = int(p.day, 0, problem.time.days.length - 1), frame = problem.time.days[day];
    const startMin = int(p.start_min, frame.start_min, frame.end_min - length);
    const locked = locks.get(lesson);
    if (locked && (day !== locked.day || startMin !== locked.start_min)) bad();
    // Sal: precis en av de tillåtna när passet ska ha en sal, annars ingen.
    const rooms = list(p.rooms ?? [], 1).map(id => text(id, 10)), allowed = wanted.get(lesson);
    if (allowed ? rooms.length !== 1 || !allowed.includes(rooms[0]) : rooms.length !== 0) bad();
    if (locked?.rooms?.length && JSON.stringify(rooms) !== JSON.stringify(locked.rooms)) bad();
    return { lesson, day, startMin, room: rooms[0] ?? null };
  });
  const unplaced = list(s.unplaced, SCHEMA_LIMITS.lessons).map(raw => {
    const lesson = text(raw, 100);
    if (!duration.has(lesson) || seen.has(lesson)) bad();
    seen.add(lesson);
    return lesson;
  });
  if (seen.size !== duration.size) bad();
  const diagnoses = parseSchemaEngineDiagnoses(s.diagnoses, problem);
  const statistics = parseSchemaMotorStatistics(s.search_statistics, problem);
  const m = record(s.metrics), stats = record(s.stats);
  return { status, placements, unplaced, diagnoses, statistics,
    metrics: parseSchemaMotorMetrics(m),
    elapsedMs: int(stats.elapsed_ms, 0, Number.MAX_SAFE_INTEGER) };
}

/** Motorns diagnoser binds till just det skickade underlagets pass och resurser. */
export function parseSchemaEngineDiagnoses(value: unknown, problem: SchemaProblem): SchemaDiagnosis[] {
  const lessons = new Set(problem.lessons.map(l => l.id));
  const resources = new Set([...problem.teachers, ...problem.groups, ...problem.clusters, ...problem.rooms ?? [], ...problem.activities, ...problem.periods ?? []].map(r => r.id));
  return list(value, SCHEMA_LIMITS.diagnoses).map(raw => {
    const d = record(raw);
    const refs = (v: unknown, known: Set<string>) => list(v ?? [], SCHEMA_LIMITS.lessons).map(x => { const id = text(x, 100); if (!known.has(id)) bad(); return id; });
    if (typeof d.proof !== 'boolean') bad();
    return { code: text(d.code, 100), message: text(d.message, SCHEMA_LIMITS.message), proof: d.proof, lessons: refs(d.lessons, lessons), resources: refs(d.resources, resources) };
  });
}
export function parseSchemaMotorStatistics(value: unknown, problem: SchemaProblem): SchemaMotorStatistics {
  const s = record(value), known = new Set(problem.lessons.map(l => l.id)), seen = new Set<string>();
  const resources = new Set([...problem.teachers, ...problem.groups, ...problem.clusters, ...problem.rooms ?? []].map(r => r.id));
  const lessons = list(s.lessons, 20).map(raw => {
    const l = record(raw), lesson = text(l.lesson, 100);
    if (!known.has(lesson) || seen.has(lesson)) bad(); seen.add(lesson);
    return { lesson, attempts: int(l.attempts, 0, Number.MAX_SAFE_INTEGER), moves: int(l.moves, 0, Number.MAX_SAFE_INTEGER),
      backtracks: int(l.backtracks, 0, Number.MAX_SAFE_INTEGER), ejections: int(l.ejections, 0, Number.MAX_SAFE_INTEGER) };
  });
  const bottlenecks = list(s.bottlenecks, 20).map(raw => {
    const b = record(raw), resource = b.resource === null ? null : text(b.resource, 100);
    if (resource !== null && !resources.has(resource)) bad();
    return { code: text(b.code, 100), resource, count: int(b.count, 1, Number.MAX_SAFE_INTEGER) };
  });
  return { lessons, bottlenecks, iterations: int(s.iterations, 0, Number.MAX_SAFE_INTEGER) };
}

/**
 * Servern lägger in skolans salregister i utkastets villkor (05.2-SM-UXF-23). Svaret jämförs därför med de skickade villkoren efter samma
 * omvandling med serverns salar, så att bara spegeln av skolans register får skilja.
 */
function medServernsSalar(skickat: SchemaVillkor, svar: unknown): SchemaVillkor {
  const r = (svar as Partial<SchemaVillkor> | null)?.salregister;
  return r?.kalla === 'skola' && Array.isArray(r.salar) && typeof r.nasta === 'number' ? medSkolsalar(skickat, { nasta: r.nasta, salar: r.salar }) : skickat;
}
/** Klientens tolkning av ruttens svar: formen prövas så att vyn aldrig ritar ett halvt förslag. */
export function parseSchemaForslag(value: unknown, expected: SchemaForslagRequest): SchemaForslag {
  const f = record(value) as SchemaForslag;
  if (f.contractVersion !== SCHEMA_CONTRACT_VERSION || f.unitId !== expected.unitId || f.schoolYear !== expected.schoolYear
    || f.period !== expected.period || JSON.stringify(parseSchemaVillkor(f.villkor)) !== JSON.stringify(parseSchemaVillkor(medServernsSalar(expected.villkor, f.villkor))) || !SCHEMA_STATUSES.includes(f.status)) bad();
  for (const key of ['days', 'classes', 'teachers', 'lessons', 'omitted', 'diagnoses', 'teachings', 'rooms', 'egnaUtanTraff'] as const) list(f[key], SCHEMA_LIMITS.lessons);
  const fordelningRefs = new Set<string>();
  for (const raw of list(f.fordelning, SCHEMA_VILLKOR_LIMITS.fordelning)) {
    const row = record(raw), ref = text(row.ref, SCHEMA_VILLKOR_LIMITS.ref);
    if (!/^(?:undervisning|samlasning|valbart-block):[^\p{Cc}]+$/u.test(ref) || fordelningRefs.has(ref)) bad();
    fordelningRefs.add(ref); text(row.title, 2000); list(row.classes, 2000).forEach(x => text(x, 2000));
    if (!['undervisning', 'samlasning', 'block'].includes(text(row.typ, 30))) bad();
    if (row.antal !== null) int(row.antal, 1, 10);
    if (row.begransning !== null) text(row.begransning, 2000);
    const seen = new Set<string>();
    for (const value of list(row.terms, 2)) {
      const term = record(value), name = text(term.term, 2);
      if (!SCHEMA_TERMS.includes(name as SchemaTerm) || seen.has(name)) bad(); seen.add(name);
      int(term.needMin, 1, 10_000_000); int(term.plannedMin, 0, 10_000_000); int(term.antalPass, 0, SCHEMA_LIMITS.lessons);
    }
    if (seen.size === 0) bad();
  }
  const statistics = record(f.statistics);
  const statSeen = new Set<string>();
  for (const raw of list(statistics.lessons, 20)) {
    const st = record(raw), lesson = text(st.lesson, 100);
    if (!f.lessons.some(l => l.id === lesson) || statSeen.has(lesson)) bad(); statSeen.add(lesson); text(st.title, 2000);
    for (const k of ['attempts', 'moves', 'backtracks', 'ejections'] as const) int(st[k], 0, Number.MAX_SAFE_INTEGER);
  }
  for (const raw of list(statistics.bottlenecks, 20)) {
    const b = record(raw); text(b.code, 100); int(b.count, 1, Number.MAX_SAFE_INTEGER);
    if (b.resource !== null) { const r = record(b.resource); if (!['larare','klass','grupp','sal','undervisning'].includes(text(r.typ, 30))) bad(); text(r.id, 100); text(r.label, 2000); }
  }
  int(statistics.iterations, 0, Number.MAX_SAFE_INTEGER);
  const resurser = record(f.resurser);
  for (const slag of ['klass', 'grupp', 'amne', 'larare', 'pass'] as const) for (const x of list(resurser[slag], SCHEMA_LIMITS.lessons)) { text(record(x).ref, SCHEMA_VILLKOR_LIMITS.ref); text(record(x).name, 2000); }
  for (const x of f.rooms) { if (!ROOM.test(text(record(x).id, 10))) bad(); text(x.name, SCHEMA_VILLKOR_LIMITS.salNamn); }
  for (const i of f.egnaUtanTraff) int(i, 0, SCHEMA_VILLKOR_LIMITS.egna);
  record(f.metrics); text(f.schoolName, 500); int(f.startGridMin, 1, 1440);
  if (typeof f.fingerprint !== 'string' || !FINGERPRINT.test(f.fingerprint) || typeof f.grundFingerprint !== 'string' || !FINGERPRINT.test(f.grundFingerprint)) bad();
  const time = record(f.time), members = record(f.members);
  if (time.source !== 'kalender' && time.source !== 'forval' || typeof time.weeks !== 'number' || !(time.weeks > 0)) bad();
  int(time.schoolDays, 0, 366); list(time.terms, 2); int(members.pupils, 0, 1_000_000);
  for (const label of list(time.weekLabels, 60)) text(label, 20);
  f.time.calendar = datedCalendar(time.calendar);
  for (const key of ['groupsWithoutMembers', 'classesWithoutPupils', 'withoutChoice'] as const) list(members[key], SCHEMA_LIMITS.lessons);
  if (members.svenskaPrognoser !== undefined) for (const value of list(members.svenskaPrognoser, SCHEMA_LIMITS.lessons)) {
    const row = record(value);
    text(row.title, 240); int(row.known, 0, 1_000_000);
    if (row.forecast !== null || row.reservedSeats === undefined) int(row.forecast, 1, 999);
    if (row.reservedSeats !== undefined) int(row.reservedSeats, 1, 999);
  }
  for (const t of f.teachings) { teaching(t); if (!fordelningRefs.has(t.ref)) bad(); }
  if (f.teachings.some(t => t.perWeek.length !== (time.weekLabels as string[]).length)) bad();
  f.trims = trims(f.trims, new Set(f.lessons.map(l => record(l).id as string)));
  for (const own of expected.villkor.aktiviteter ?? []) {
    if (f.lessons.filter(l => l.egenAktivitet?.id === own.id && l.id === aktivitetsPassId(own.id)).length !== 1) bad();
  }
  for (const l of f.lessons) {
    if (l.ansvarig !== undefined && (placeradAnsvarig(record(l)) === undefined || !l.egenAktivitet || l.day === null
      || !f.villkor.aktiviteter?.some(a => a.id === l.egenAktivitet?.id && a.ansvarigval === 'motor') || !f.resurser.larare.some(a => a.ref === l.ansvarig))) bad();
    if (l.egenAktivitet) {
      const own = f.villkor.aktiviteter?.find(a => a.id === l.egenAktivitet!.id);
      if (!own || l.title !== own.name || l.durationMin !== own.durationMin || l.egenAktivitet.typId !== own.typId || l.egenAktivitet.typ !== own.typ
        || l.egenAktivitet.visibleFor !== own.visibleFor || JSON.stringify(l.egenAktivitet.veckor) !== JSON.stringify(own.veckor)) bad();
    }
    text(l.id, 100); text(l.title, 2000); list(l.classIds, 2000); list(l.teacherIds, 2000); int(l.durationMin, 1, 1440); int(l.marginMin, 0, 60); int(l.marginBeforeMin, 0, 60);
    const rooms = list(l.roomIds, SCHEMA_VILLKOR_LIMITS.salar);
    if (l.roomId !== null && !rooms.includes(l.roomId)) bad();
    if (l.term !== null && !SCHEMA_TERMS.includes(l.term)) bad();
    if (l.undervisning !== undefined && !fordelningRefs.has(text(l.undervisning, SCHEMA_VILLKOR_LIMITS.ref))) bad();
    if (l.day !== null) { int(l.day, 0, f.days.length - 1); int(l.startMin, 0, 1440); }
  }
  const linkedLessons = new Set(f.lessons.map(l => l.id));
  if (f.svenskaSerier !== undefined) for (const raw of list(f.svenskaSerier, SCHEMA_LIMITS.lessons)) {
    const s = record(raw);
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(text(s.id, 36)) || (s.status !== 'aktivt' && s.status !== 'hinder')) bad();
    text(s.namn, 240); text(s.text, 1500);
    const ids = list(s.lessons, SCHEMA_LIMITS.lessons).map(id => text(id, 100));
    if ((s.status === 'aktivt' && ids.length < 2) || new Set(ids).size !== ids.length || ids.some(id => !linkedLessons.has(id))) bad();
  }
  if (f.elevkvalitet !== undefined) parseElevkvalitet(f.elevkvalitet, linkedLessons, f.resurser);
  if (f.block !== undefined) for (const raw of list(f.block, 50)) {
    const b = record(raw); text(b.id, 20); text(b.namn, 60); text(b.text, 4000);
    if (!['aktivt', 'hinder', 'inaktuellt'].includes(text(b.status, 20)) || !(expected.villkor.block ?? []).some(x => x.id === b.id)) bad();
    for (const id of list(b.lessons, 20)) if (!linkedLessons.has(text(id, 100))) bad();
    list(b.grupp, 50).forEach(x => text(x, 20));
  }
  if (f.links !== undefined) for (const raw of list(f.links, SCHEMA_LIMITS.lessons)) {
    const link = record(raw);
    if (link.kind !== 'simultaneous' && link.kind !== 'no_overlap') bad();
    const ids = list(link.lessons, SCHEMA_LIMITS.lessons).map(x => text(x, 100));
    if (ids.length < 2 || new Set(ids).size !== ids.length || ids.some(id => !linkedLessons.has(id))) bad();
  }
  if (f.locks !== undefined) {
    const locks = parseSchemaLas({ grundFingerprint: f.grundFingerprint, placements: f.locks }).placements;
    const expectedLocks = expected.locks?.placements ?? [];
    if (JSON.stringify(locks) !== JSON.stringify(expectedLocks) || locks.some(p => !f.lessons.some(l => l.id === p.lesson))) bad();
    f.locks = locks;
  } else if (expected.locks?.placements.length) bad();
  return f;
}
