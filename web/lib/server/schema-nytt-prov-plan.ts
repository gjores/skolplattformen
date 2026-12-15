import { provRensaMotorval, type NationellaProvRegister, type NationellProvbokning } from '../nationella-prov.ts';
import { SCHEMA_LIMITS, type SchemaDatedDay, type SchemaForslag, type SchemaForslagLesson, type SchemaKontrollRequest, type SchemaPeriod } from '../schema-contract.ts';
import { schemaDatumUnderlag } from '../schema-datum-underlag.ts';
import { mojligaSalbyten, sammaSalbyte, type DateratSalbyte } from '../schema-daterat-salbyte.ts';
import { parseSchemaDatumAndringar, SchemaDatumError, schemaDatumErsatt, schemaDatumNyckel, schemaDatumOriginal, schemaDatumTermTillaten,
  type SchemaDatumAndring, type SchemaDatumAvvikelse, type SchemaDatumTillfalle } from '../schema-datum.ts';
import { schemaDateradAktivitetsdefinition, type SchemaAktivitetsForslag } from '../schema-daterad-aktivitet.ts';
import { schemaDraftHash, type SchemaDraft } from '../schema-draft-contract.ts';
import { SCHEMA_NYTT_PROV_VISNINGSGRANS as GRANS, SCHEMA_NYTT_PROV_PROBLEMTEXT, type SchemaNyttProvBokningshinder, type SchemaNyttProvProblem,
  type SchemaNyttProvDatumkonflikt, type SchemaNyttProvGrundschema, type SchemaNyttProvKonfliktpass } from '../schema-nytt-prov.ts';
import { schemaOmrakning } from '../schema-omrakning.ts';
import { schemaProvBerakning, type SchemaLastVaktHinder, type SchemaProvBerakningIndata, type SchemaProvBerakningResultat } from '../schema-provberakning.ts';
import { schemaProvdagProjektion } from '../schema-provdag-projektion.ts';
import { schemaProvResultHash } from '../schema-provforslag.ts';
import type { SchemaUnderlag } from '../schema-underlag.ts';
import { schemaDatumGrund, valideraSchemaDatum } from './schema-datum.ts';
import { kontrolleraAktivitetensProv, planeraDateradAktivitet } from './schema-daterad-aktivitet.ts';
import type { readDraftBasis } from './schema-draft.ts';
import { validateSchema } from './schemamotor.ts';

type TidigareUtkast = Pick<SchemaDraft, 'id' | 'base' | 'datedOverrides' | 'datedActivities' | 'datedActivityDefinitions'>;
type Planeringsval = { validate?: SchemaProvBerakningIndata['validate']; tidigasteErsattning?: string; draft?: TidigareUtkast | null;
  jamforSalar?: boolean; salbyte?: DateratSalbyte };
type Provplanering = { result: SchemaProvBerakningResultat; bokningar: NationellProvbokning[]; dateIssues: number;
  bokningarMedHinder: SchemaNyttProvBokningshinder[]; datumkonflikter: SchemaNyttProvDatumkonflikt[];
  datedOverrides: SchemaDatumAndring[]; bevaradeDatum: SchemaDatumAndring[];
  dateradAktivitet?: SchemaAktivitetsForslag; salbyte?: DateratSalbyte; salgrund?: string;
  saljamforelse?: { fran: string; alternativ: Provplanering[] } };
const idag = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm' }).format(new Date());

/** Ett okänt datum behålls så att beräkningen kan visa hindret. */
export function provForPeriod(bokningar: readonly NationellProvbokning[], dates: readonly Pick<SchemaDatedDay, 'date' | 'term'>[] | undefined,
  period: SchemaPeriod): NationellProvbokning[] {
  const terminer = new Map(dates?.map(dag => [dag.date, dag.term]));
  return bokningar.filter(bokning => {
    const termin = terminer.get(bokning.datum);
    return termin == null || schemaDatumTermTillaten(period, termin);
  });
}

function provresultatKomplett(resultat: SchemaProvBerakningResultat): boolean {
  return resultat.bokningar.length > 0 && resultat.bokningar.every(bokning => bokning.sal !== null && bokning.vakter.length > 0 && bokning.problem.length === 0)
    && resultat.bortfall.every(rad => rad.kvarMin === 0);
}

export function nyttSchemaProvKomplett({ result, dateIssues }: Pick<Provplanering, 'result' | 'dateIssues'>): boolean {
  return dateIssues === 0 && provresultatKomplett(result);
}

export async function nyttSchemaProvResultHash(plan: Provplanering) {
  const prov = await schemaProvResultHash(plan.result);
  return schemaDraftHash({ prov, datedOverrides: plan.datedOverrides, aktivitet: plan.dateradAktivitet ?? null,
    ...(plan.salbyte && { salbyte: plan.salbyte, salgrund: plan.salgrund }) });
}

/** Motorval för andra utkast och för andra terminer ska finnas kvar som de är. */
export function provUtanEgnaMotorval(register: NationellaProvRegister, draftId: string | null,
  dates: readonly Pick<SchemaDatedDay, 'date' | 'term'>[] | undefined, period: SchemaPeriod): NationellProvbokning[] {
  if (!draftId) return register.document.bokningar;
  const urval = new Set(provForPeriod(register.document.bokningar, dates, period).map(b => b.id));
  const rena = provRensaMotorval(register.document, draftId).bokningar;
  return register.document.bokningar.map((b, index) => urval.has(b.id) ? rena[index] : b);
}

const visningstext = (value: string, limit: number) => value.replace(/\p{Cc}/gu, ' ').trim().slice(0, limit);

function passetiketter(underlag: SchemaUnderlag) {
  const gruppnamn = new Map(underlag.labels.classes.map(c => [c.id, c.name]));
  const deltagare = new Map(underlag.problem.lessons.map(pass => [pass.id, [...new Set(pass.groups.flatMap(id => {
    const namn = underlag.labels.names[id] ?? gruppnamn.get(id);
    return namn ? [namn] : [];
  }))].join(', ')]));
  return ({ id, title }: SchemaForslagLesson) => ({ id, titel: visningstext(title, GRANS.titel),
    deltagarnamn: visningstext(deltagare.get(id) ?? '', GRANS.deltagarnamn) || null });
}

/** Begränsad läsvy av just den grund som beräkningen använde. Inga elev- eller resursidentiteter följer med. */
export function nyttSchemaProvGrundschema(forslag: SchemaForslag, underlag: SchemaUnderlag): SchemaNyttProvGrundschema {
  const etikett = passetiketter(underlag);
  const pass = forslag.lessons.flatMap(l => l.day === null || l.startMin === null ? [] : [
    { ...etikett(l), dag: l.day, startMin: l.startMin, slutMin: l.startMin + l.durationMin },
  ]);
  pass.sort((a, b) => a.dag - b.dag || a.startMin - b.startMin || a.titel.localeCompare(b.titel, 'sv') || a.id.localeCompare(b.id));
  return { antalPass: forslag.metrics.lessons, placerade: pass.length, pass: pass.slice(0, GRANS.grundpass) };
}

type Krockkod = 'aktivitet_krock' | 'prov_krock_med_undervisning';
type Krock = { tillfalle: SchemaDatumTillfalle; bokningIds: Set<string>; kod: Krockkod };

export function laggTillKrock(krockar: Map<string, Krock>, tillfalle: SchemaDatumTillfalle, bokningIds: string[], kod: Krockkod) {
  const key = `${kod}:${tillfalle.key}`, tidigare = krockar.get(key);
  if (tidigare) {
    for (const id of bokningIds) tidigare.bokningIds.add(id);
  } else {
    krockar.set(key, { tillfalle, bokningIds: new Set(bokningIds), kod });
  }
}

export async function raknaMedBokningshinder(indata: SchemaProvBerakningIndata) {
  const vakthinder = new Map<string, SchemaLastVaktHinder[]>();
  const krockar = new Map<string, Krock>();
  const result = await schemaProvBerakning({ ...indata,
    onLastVaktHinder: (id, hinder) => vakthinder.set(id, [...(vakthinder.get(id) ?? []), hinder]),
    onKvarvarandeKrock: (tillfalle, bokningIds, kod) => laggTillKrock(krockar, tillfalle, bokningIds, kod) });
  const bokningarMedHinder = result.bokningar.flatMap(({ id, namn, datum, deltagarnamn, problem }) => {
    if (!problem.length) return [];
    const specificerade = [...new Set(problem.flatMap<SchemaNyttProvProblem>(kod => kod === 'last_vakt_upptagen' ? vakthinder.get(id) ?? [kod] : [kod]))];
    return [{ id, namn, datum, deltagarnamn, problem: specificerade }];
  });
  return { result, bokningarMedHinder, krockar };
}

export function provDatumkonflikter(underlag: SchemaUnderlag, forslag: SchemaForslag, beraknat: Awaited<ReturnType<typeof raknaMedBokningshinder>>,
  overrides: SchemaDatumAndring[], violations: SchemaDatumAvvikelse[] = []): SchemaNyttProvDatumkonflikt[] {
  const etikett = passetiketter(underlag), andringar = new Map(overrides.map(a => [schemaDatumNyckel(a), a]));
  const pass = new Map(forslag.lessons.map(l => [l.id, l]));
  const actual = (t: SchemaDatumTillfalle): SchemaNyttProvKonfliktpass => ({
    ...etikett(t.lesson), datum: t.date, startMin: t.lesson.startMin, slutMin: t.lesson.startMin === null ? null : t.lesson.startMin + t.length,
    originalDatum: t.originalDate, tillfallesId: t.key,
  });
  const bokningarPerTillfalle = new Map<string, Set<string>>();
  for (const { tillfalle, bokningIds } of beraknat.krockar.values()) {
    const ids = bokningarPerTillfalle.get(tillfalle.key) ?? new Set<string>();
    for (const id of bokningIds) ids.add(id);
    bokningarPerTillfalle.set(tillfalle.key, ids);
  }
  const passkrockar = [...beraknat.krockar.values()].map(({ tillfalle, bokningIds, kod }) => ({
    datum: tillfalle.date, kod, bokningIds: [...bokningIds],
    meddelande: kod === 'aktivitet_krock' ? SCHEMA_NYTT_PROV_PROBLEMTEXT.aktivitet_krock
      : 'Undervisningspasset krockar med provet. Ett ersättningstillfälle som klarar kontrollen saknas.',
    pass: [actual(tillfalle)],
  }));
  const tidPerBokning = new Map(beraknat.result.bokningar.map(b => [b.id, b]));
  const bokningskrockar = beraknat.bokningarMedHinder.flatMap(b => b.problem.map(kod => {
    const tid = tidPerBokning.get(b.id);
    return { datum: b.datum, kod, meddelande: SCHEMA_NYTT_PROV_PROBLEMTEXT[kod], bokningIds: [b.id],
      pass: [{ id: `prov-${b.id}`, titel: visningstext(b.namn, GRANS.titel),
        deltagarnamn: visningstext(b.deltagarnamn, GRANS.deltagarnamn) || null, datum: b.datum,
        startMin: tid?.startMin ?? null, slutMin: tid?.slutMin ?? null, originalDatum: null, tillfallesId: null }] };
  }));
  const valideringskrockar = violations.map(v => {
    const tillfallen = v.occurrences.slice(0, GRANS.konfliktpass).flatMap(key => {
      const [lesson, originalDate] = key.split('@');
      const o = schemaDatumOriginal(forslag, { lesson, originalDate });
      if (!o) return [];
      const a = andringar.get(key);
      return [a ? { ...actual(o), datum: a.date, startMin: a.startMin, slutMin: a.startMin + a.durationMin } : actual(o)];
    });
    const kanda = new Set(tillfallen.map(t => t.id));
    for (const id of v.lessons) {
      if (tillfallen.length >= GRANS.konfliktpass) break;
      const l = pass.get(id);
      if (l && !kanda.has(id)) tillfallen.push({ ...etikett(l), datum: v.date, startMin: null, slutMin: null, originalDatum: null, tillfallesId: null });
    }
    return {
      datum: v.date, kod: v.code, meddelande: visningstext(v.message, SCHEMA_LIMITS.message) || 'Datumet behöver kontrolleras.',
      bokningIds: [...new Set(v.occurrences.flatMap(key => [...bokningarPerTillfalle.get(key) ?? []]))],
      pass: tillfallen,
    };
  });
  return [...valideringskrockar, ...passkrockar, ...bokningskrockar]
    .sort((a, b) => a.datum.localeCompare(b.datum) || (a.pass[0]?.startMin ?? -1) - (b.pass[0]?.startMin ?? -1) || a.kod.localeCompare(b.kod))
    .slice(0, GRANS.konflikter);
}

/** Bygger och kontrollerar ett daterat provschema för det nya veckomönstret. Skrivningen görs av anroparen. */
export async function planeraNyttSchemaProv(source: Awaited<ReturnType<typeof readDraftBasis>>, input: SchemaKontrollRequest, register: NationellaProvRegister,
  { validate = validateSchema, tidigasteErsattning = idag(), draft, jamforSalar, salbyte }: Planeringsval = {}): Promise<Provplanering> {
  if (source.plan.unitId !== input.unitId || source.plan.schoolYear !== input.schoolYear
    || source.datedBasis.unitId !== input.unitId || source.datedBasis.schoolYear !== input.schoolYear) {
    throw new SchemaDatumError('schema_datum_participants_unavailable');
  }
  const { bokningar } = register.document;
  const { underlag, forslag } = schemaDatumGrund(source, input);
  const kalender = forslag.time.calendar;
  if (!forslag.time.current || !kalender) throw new SchemaDatumError('schema_datum_calendar_missing');
  const tilldelningsgrund = provUtanEgnaMotorval(register, draft?.id ?? null, kalender.days, input.period);
  const valdaProv = provForPeriod(tilldelningsgrund, kalender.days, input.period);
  const bevaradeDatum = draft?.base && draft.datedOverrides.length
    ? schemaOmrakning(draft.base, forslag, draft.datedOverrides).datedOverrides : [];
  const berakning: SchemaProvBerakningIndata = { plan: source.plan, underlag, forslag, datedBasis: source.datedBasis, datedOverrides: bevaradeDatum,
    bokningar: valdaProv, salar: source.basis.skolsalar?.salar ?? [], vakter: source.schoolDuties,
    lastaPass: input.locks?.placements.map(placering => placering.lesson), tidigasteErsattning, validate };
  const beraknat = await raknaMedBokningshinder(berakning);
  const { result, bokningarMedHinder } = beraknat;
  if (!provresultatKomplett(result)) return { result, bokningar, bokningarMedHinder, dateIssues: 0,
    datumkonflikter: provDatumkonflikter(underlag, forslag, beraknat, bevaradeDatum), datedOverrides: bevaradeDatum, bevaradeDatum };

  const ursprung = parseSchemaDatumAndringar([...bevaradeDatum, ...result.ersattningar]);
  const resursval = new Map(result.bokningar.map(prov => [prov.id, prov]));
  const medResurser = tilldelningsgrund.map(bokning => {
    const val = resursval.get(bokning.id);
    return val ? { ...bokning, salId: val.sal!.id, vakter: val.vakter.map(vakt => vakt.ref) } : bokning;
  });
  const dagar = valdaProv.map(prov => prov.datum);
  // Bara datumdelen körs om för salalternativen. Grundschemat, provresurserna och
  // de faktiska ersättningstiderna kommer från samma beräkning hela vägen.
  const kontrollera = async (datedOverrides: SchemaDatumAndring[]): Promise<Provplanering> => {
    const slutligPlan = { ...berakning, bokningar: provForPeriod(medResurser, kalender.days, input.period), datedOverrides };
    const slutkontroll = await raknaMedBokningshinder({ ...slutligPlan, tidigasteErsattning: `${input.schoolYear + 1}-07-01` });
    const datumkontroll = await valideraSchemaDatum(source, underlag, forslag, datedOverrides, dagar, validate);
    // Det sparade resultatet ska också vara konfliktfritt enligt kalenderns visuella datumprojektion.
    const kvarvarande = schemaProvdagProjektion(slutligPlan, dagar,
      (tillfalle, bokningIds) => laggTillKrock(slutkontroll.krockar, tillfalle, bokningIds, 'prov_krock_med_undervisning')).installda.length;
    const dateIssues = Math.max(slutkontroll.result.bortfall.length, kvarvarande)
      + slutkontroll.result.bokningar.reduce((sum, prov) => sum + prov.problem.length, 0) + datumkontroll.total;
    const definition = draft?.datedActivityDefinitions?.[0] ?? (draft?.datedActivities?.[0] && schemaDateradAktivitetsdefinition(draft.datedActivities[0]));
    const dateradAktivitet = definition && dateIssues === 0
      ? await planeraDateradAktivitet(source, underlag, forslag, datedOverrides, definition, input.locks?.placements ?? [], medResurser, validate)
      : undefined;
    if (dateradAktivitet && !dateradAktivitet.blockers.length) kontrolleraAktivitetensProv([dateradAktivitet.activity], medResurser, source.plan);
    return { result, bokningar: dateIssues === 0 ? medResurser : bokningar, bokningarMedHinder: slutkontroll.bokningarMedHinder, dateIssues,
      datumkonflikter: dateIssues ? provDatumkonflikter(underlag, forslag, slutkontroll, datedOverrides, datumkontroll.violations) : [],
      datedOverrides, bevaradeDatum,
      ...(dateradAktivitet && { dateradAktivitet }) };
  };
  const stopp = await kontrollera(ursprung);
  const [krock] = stopp.datumkonflikter;
  if ((!jamforSalar && !salbyte) || stopp.dateIssues !== 1 || krock?.kod !== 'room_clash'
    || krock.pass.length !== 2 || !source.basis.skolsalar || forslag.villkor.salregister?.kalla !== 'skola') return stopp;
  const [dag] = schemaDatumUnderlag(source.plan, underlag, forslag, source.datedBasis,
    ursprung, [krock.datum], true, 'valdaDatum').days;
  if (!dag) return stopp;
  const nycklar = krock.pass.flatMap(p => p.tillfallesId ? [p.tillfallesId] : []);
  const fran = [...dag.occurrences.values()].find(o => nycklar.includes(o.key))?.lesson.roomId;
  if (!fran) return stopp;
  const byten = mojligaSalbyten(dag, nycklar, berakning.lastaPass ?? [], source.basis.skolsalar.salar);
  const sortera = (pass: SchemaKontrollRequest['placements']) => [...pass].sort((a, b) => a.lesson.localeCompare(b.lesson));
  const salgrund = await schemaDraftHash({ grund: forslag.grundFingerprint, placeringar: sortera(input.placements),
    las: sortera(input.locks?.placements ?? []), villkor: forslag.villkor, ursprung });
  const alternativ: Provplanering[] = [];
  for (const nyckel of nycklar) {
    // Högst två färdigkontrollerade val per part. Sparandet prövar bara det uttryckliga valet.
    const urval = byten.filter(b => schemaDatumNyckel(b.till) === nyckel && (!salbyte || sammaSalbyte(b, salbyte)));
    for (const byte of urval.slice(0, 2)) {
      const prov = await kontrollera(schemaDatumErsatt(ursprung, byte.till, byte.till));
      if (!nyttSchemaProvKomplett(prov) || prov.dateradAktivitet?.blockers.length) continue;
      const alternativPlan = { ...prov, salbyte: byte, salgrund };
      if (salbyte) return alternativPlan;
      alternativ.push(alternativPlan);
    }
  }
  return { ...stopp, saljamforelse: { fran, alternativ } };
}
