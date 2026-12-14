/** Provplaneringen kan följa ett nytt förslag. Skrivningen har ett eget, revisionsbundet kvitto. */
import { SCHEMA_LIMITS, SchemaContractError, parseSchemaForslag, type SchemaForslag, type SchemaForslagRequest } from './schema-contract.ts';
import { parseSchemaDatumAndringar, SCHEMA_DATUM_LIMIT, schemaDatumDate, type SchemaDatumAndring } from './schema-datum.ts';
import { parseSchemaAktivitetsForslag, type SchemaAktivitetsForslag, type SchemaDateradAktivitetInput } from './schema-daterad-aktivitet.ts';
import { parseSchemaDraftSave, parseSchemaDraftScope, type SchemaDraftSave, type SchemaDraftScope } from './schema-draft-contract.ts';
import type { SchemaLastVaktHinder, SchemaProvBerakningResultat } from './schema-provberakning.ts';
import { SCHEMA_PROV_PROBLEM_CODES, type SchemaProvProblem } from './schema-provforslag.ts';
import { lasSalbyte, type DateratSalbyte } from './schema-daterat-salbyte.ts';

type Provgrund = { provrevision: number; sourceHash: string; resultHash: string; salbyte?: DateratSalbyte };
export type SchemaSaljamforelse = { hinder: SchemaNyttProvHinder; fran: string; alternativ: SchemaNyttProvPlanering[] };
export type SchemaNyttProvPlanering = Provgrund & { draftId: string | null; expectedRevision: number; bookings: number; moveCount: number; replacedMinutes: number;
  dateradAktivitet?: SchemaAktivitetsForslag; undervisning?: SchemaProvBerakningResultat['bortfall']; bevaradeDatum?: SchemaDatumAndring[] };
export type SchemaNyttProvSave = { save: SchemaDraftSave; prov: Provgrund };
export type SchemaNyttProvSaveReply = SchemaDraftScope & { draftId: string; commandId: string; revision: number };
export type SchemaNyttProvProblem = SchemaProvProblem | SchemaLastVaktHinder;
export type SchemaNyttProvBokningshinder = { id: string; namn: string; datum: string; deltagarnamn: string; problem: SchemaNyttProvProblem[] };
type VisatPass = { id: string; titel: string; deltagarnamn: string | null };
export type SchemaNyttProvKonfliktpass = VisatPass & { datum: string; startMin: number | null; slutMin: number | null;
  originalDatum: string | null; tillfallesId: string | null };
export type SchemaNyttProvDatumkonflikt = { datum: string; kod: string; meddelande: string; bokningIds: string[]; pass: SchemaNyttProvKonfliktpass[] };
export type SchemaNyttProvGrundschema = { antalPass: number; placerade: number;
  pass: (VisatPass & { dag: number; startMin: number; slutMin: number })[] };
export type SchemaNyttProvHinder = { bookings: number; resourceIssues: number; remainingMinutes: number; dateIssues: number;
  unplaced?: number; bokningarMedHinder?: SchemaNyttProvBokningshinder[]; datumkonflikter?: SchemaNyttProvDatumkonflikt[];
  grundschema?: SchemaNyttProvGrundschema };
export const SCHEMA_NYTT_PROV_VISNINGSGRANS = { konflikter: SCHEMA_LIMITS.shownViolations, konfliktpass: 40, grundpass: 2000, titel: 240, deltagarnamn: 500 } as const;

const bad = (): never => { throw new SchemaContractError(); };
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : bad();
function keys(value: unknown, expected: string[]) {
  const r = object(value);
  return Object.keys(r).length === expected.length && expected.every(key => Object.hasOwn(r, key)) ? r : bad();
}
const int = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : bad();
const hash = (value: unknown) => typeof value === 'string' && /^sha256:[0-9a-f]{64}$/u.test(value) ? value : bad();
const uuid = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value) ? value : bad();
const text = (value: unknown, max: number) => typeof value === 'string' && value.length > 0 && value.length <= max && !/\p{Cc}/u.test(value) ? value : bad();
const problemCodes = new Set<SchemaNyttProvProblem>([...SCHEMA_PROV_PROBLEM_CODES, 'last_vakt_skoluppdrag_saknas', 'last_vakt_tid_sparrad']);
export const SCHEMA_NYTT_PROV_PROBLEMTEXT: Record<SchemaNyttProvProblem, string> = {
  deltagare_saknas: 'Deltagarna saknas i det aktuella underlaget.',
  datum_utan_undervisning: 'Datumet är ingen undervisningsdag i vald period.',
  provkrock: 'Deltagarna har ett annat prov samtidigt.',
  sal_saknas: 'Ingen ledig sal rymmer deltagarna.',
  last_sal_olamplig: 'Den valda salen är upptagen, saknas eller rymmer för få elever.',
  vakt_saknas: 'Ingen ledig provvakt hittades för hela provtiden.',
  last_vakt_skoluppdrag_saknas: 'Den valda provvakten saknar giltigt skoluppdrag på provdagen.',
  last_vakt_tid_sparrad: 'Den valda provvakten har ett tidsvillkor som hindrar provvakten under provtiden.',
  last_vakt_upptagen: 'Den valda provvakten krockar med kvarvarande undervisning eller ett annat prov.',
  aktivitet_krock: 'En aktivitet krockar med provet.',
  last_pass_krock: 'Ett låst eller redan daterat undervisningspass krockar med provet.',
  provtid_utanfor_skoltid: 'Provtiden ligger utanför skolans tider.',
};

function parseBokningarMedHinder(value: unknown, bookings: number): SchemaNyttProvBokningshinder[] | undefined {
  if (!Array.isArray(value) || value.length > bookings) return undefined;
  try {
    const seen = new Set<string>();
    return value.map(raw => {
      const row = keys(raw, ['id', 'namn', 'datum', 'deltagarnamn', 'problem']), id = uuid(row.id);
      if (seen.has(id) || !Array.isArray(row.problem) || !row.problem.length || row.problem.length > problemCodes.size) return bad();
      const problem = row.problem.map(p => problemCodes.has(p as SchemaNyttProvProblem) ? p as SchemaNyttProvProblem : bad());
      if (new Set(problem).size !== problem.length) return bad();
      seen.add(id);
      return { id, namn: text(row.namn, 160), datum: schemaDatumDate(row.datum), deltagarnamn: text(row.deltagarnamn, 500), problem };
    });
  } catch { return undefined; }
}

function parseVisatPass(row: Record<string, unknown>, kanVaraProv: boolean): VisatPass {
  const id = text(row.id, 100);
  if (!/^pass-\d{1,8}$/u.test(id)) {
    if (!kanVaraProv || !id.startsWith('prov-')) return bad();
    uuid(id.slice(5));
  }
  return { id, titel: text(row.titel, SCHEMA_NYTT_PROV_VISNINGSGRANS.titel),
    deltagarnamn: row.deltagarnamn === null ? null : text(row.deltagarnamn, SCHEMA_NYTT_PROV_VISNINGSGRANS.deltagarnamn) };
}

function parsePassTid(row: Record<string, unknown>) {
  const startMin = int(row.startMin, 0, 1439), slutMin = int(row.slutMin, startMin + 1, 1440);
  return { startMin, slutMin };
}

function parseGrundschema(value: unknown): SchemaNyttProvGrundschema | undefined {
  if (value === undefined) return undefined;
  const r = keys(value, ['antalPass', 'placerade', 'pass']), antalPass = int(r.antalPass, 0, SCHEMA_LIMITS.lessons), placerade = int(r.placerade, 0, antalPass);
  if (!Array.isArray(r.pass) || r.pass.length !== Math.min(placerade, SCHEMA_NYTT_PROV_VISNINGSGRANS.grundpass)) return bad();
  const pass = r.pass.map(value => {
    const row = keys(value, ['id', 'titel', 'deltagarnamn', 'dag', 'startMin', 'slutMin']);
    return { ...parseVisatPass(row, false), dag: int(row.dag, 0, 6), ...parsePassTid(row) };
  });
  if (new Set(pass.map(p => p.id)).size !== pass.length) return bad();
  return { antalPass, placerade, pass };
}

function parseDatumkonflikter(value: unknown, bookings: number): SchemaNyttProvDatumkonflikt[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > SCHEMA_NYTT_PROV_VISNINGSGRANS.konflikter) return bad();
  return value.map(value => {
    const row = keys(value, ['datum', 'kod', 'meddelande', 'bokningIds', 'pass']);
    const { bokningIds: ids } = row, kod = text(row.kod, 100);
    if (!/^[a-z][a-z0-9_]*$/u.test(kod) || !Array.isArray(ids) || ids.length > bookings || new Set(ids).size !== ids.length
      || !Array.isArray(row.pass) || row.pass.length > SCHEMA_NYTT_PROV_VISNINGSGRANS.konfliktpass) return bad();
    const bokningIds = ids.map(uuid);
    const pass = row.pass.map(value => {
      const p = keys(value, ['id', 'titel', 'deltagarnamn', 'datum', 'startMin', 'slutMin', 'originalDatum', 'tillfallesId']);
      const visat = parseVisatPass(p, true);
      const originalDatum = p.originalDatum === null ? null : schemaDatumDate(p.originalDatum);
      const tillfallesId = originalDatum === null ? null : `${visat.id}@${originalDatum}`;
      if (p.tillfallesId !== tillfallesId || visat.id.startsWith('prov-') && (originalDatum !== null || !bokningIds.includes(visat.id.slice(5)))) return bad();
      const tid = p.startMin === null && p.slutMin === null ? { startMin: null, slutMin: null } : parsePassTid(p);
      return { ...visat, datum: schemaDatumDate(p.datum), ...tid, originalDatum, tillfallesId };
    });
    const passIds = pass.map(p => p.tillfallesId ?? `${p.id}@${p.datum}`);
    if (new Set(passIds).size !== passIds.length) return bad();
    return { datum: schemaDatumDate(row.datum), kod, meddelande: text(row.meddelande, SCHEMA_LIMITS.message), bokningIds, pass };
  });
}

export function parseSchemaNyttProvHinder(value: unknown): SchemaNyttProvHinder | null {
  try {
    const h = object(value), bookings = int(h.bookings, 0, 200);
    const bokningarMedHinder = parseBokningarMedHinder(h.bokningarMedHinder, bookings);
    let datumkonflikter: SchemaNyttProvDatumkonflikt[] | undefined, grundschema: SchemaNyttProvGrundschema | undefined;
    try { datumkonflikter = parseDatumkonflikter(h.datumkonflikter, bookings); } catch { /* Bevara det befintliga samlingsbeskedet. */ }
    try { grundschema = parseGrundschema(h.grundschema); } catch { /* Ett ogiltigt förslag får inte visas. */ }
    return { bookings, resourceIssues: int(h.resourceIssues, 0, 20_000), remainingMinutes: int(h.remainingMinutes, 0, 12_000_000),
      dateIssues: int(h.dateIssues, 0, 20_000), ...(h.unplaced === undefined ? {} : { unplaced: int(h.unplaced, 0, 20_000) }),
      ...(bokningarMedHinder === undefined ? {} : { bokningarMedHinder }),
      ...(datumkonflikter === undefined ? {} : { datumkonflikter }), ...(grundschema === undefined ? {} : { grundschema }) };
  } catch { return null; }
}

const provKeys = ['provrevision', 'sourceHash', 'resultHash'];
function parseProv(r: Record<string, unknown>): Provgrund {
  const prov = { provrevision: int(r.provrevision, 1, 2147483647), sourceHash: hash(r.sourceHash), resultHash: hash(r.resultHash) };
  if (!Object.hasOwn(r, 'salbyte')) return prov;
  const s = keys(r.salbyte, ['fran', 'till']);
  return { ...prov, salbyte: lasSalbyte(s.fran, s.till) ?? bad() };
}

function parseUndervisning(value: unknown): SchemaProvBerakningResultat['bortfall'] {
  if (!Array.isArray(value) || value.length > SCHEMA_DATUM_LIMIT) return bad();
  const seen = new Set<string>();
  return value.map(raw => {
    const row = keys(raw, ['ref', 'title', 'bortfallMin', 'ersattMin', 'kvarMin']);
    const ref = text(row.ref, 2000), bortfallMin = int(row.bortfallMin, 1, 12_000_000), ersattMin = int(row.ersattMin, 0, bortfallMin);
    if (seen.has(ref) || row.kvarMin !== bortfallMin - ersattMin) return bad();
    seen.add(ref);
    return { ref, title: text(row.title, 2000), bortfallMin, ersattMin, kvarMin: bortfallMin - ersattMin };
  });
}

export function parseSchemaNyttProvForslag(value: unknown, expected: SchemaForslagRequest, aktivitet?: SchemaDateradAktivitetInput):
  { forslag: SchemaForslag; provplanering?: SchemaNyttProvPlanering; saljamforelse?: SchemaSaljamforelse } {
  const { provplanering, saljamforelse, ...raw } = object(value);
  const forslag = parseSchemaForslag(raw, expected);
  if (saljamforelse !== undefined) {
    const r = keys(saljamforelse, ['hinder', 'fran', 'alternativ']), hinder = parseSchemaNyttProvHinder(r.hinder);
    if (provplanering !== undefined || !hinder || hinder.dateIssues !== 1 || hinder.datumkonflikter?.length !== 1
      || hinder.datumkonflikter[0].kod !== 'room_clash' || !Array.isArray(r.alternativ) || r.alternativ.length > 4
      || typeof r.fran !== 'string' || !forslag.rooms.some(s => s.id === r.fran)) return bad();
    const konflikt = hinder.datumkonflikter[0];
    const alternativ = r.alternativ.map(value => {
      const plan = parsePlanering(value, aktivitet), byte = plan.salbyte;
      if (!byte || byte.fran !== r.fran) return bad();
      const a = byte.till;
      if (!konflikt.pass.some(p => p.id === a.lesson && p.originalDatum === a.originalDate && p.datum === a.date
        && p.startMin === a.startMin && p.slutMin === a.startMin + a.durationMin)
        || !forslag.lessons.some(l => l.id === a.lesson && !l.locked && a.room && l.roomIds.includes(a.room))
        || !forslag.rooms.some(s => s.id === a.room)) return bad();
      return plan;
    });
    return { forslag, saljamforelse: { hinder, fran: r.fran, alternativ } };
  }
  if (provplanering === undefined) return { forslag };
  const plan = parsePlanering(provplanering, aktivitet);
  if (plan.salbyte) return bad();
  return { forslag, provplanering: plan };
}

function parsePlanering(value: unknown, aktivitet?: SchemaDateradAktivitetInput): SchemaNyttProvPlanering {
  const data = object(value);
  const optional = ['dateradAktivitet', 'undervisning', 'bevaradeDatum', 'salbyte'].filter(key => Object.hasOwn(data, key));
  const p = keys(data, [...provKeys, 'draftId', 'expectedRevision', 'bookings', 'moveCount', 'replacedMinutes', ...optional]);
  const draftId = p.draftId === null ? null : uuid(p.draftId), expectedRevision = int(p.expectedRevision, 0, 2147483646);
  if ((draftId === null) !== (expectedRevision === 0)) return bad();
  if (Object.hasOwn(p, 'dateradAktivitet') !== Boolean(aktivitet)) return bad();
  return { ...parseProv(p), draftId, expectedRevision, bookings: int(p.bookings, 1, 200),
    moveCount: int(p.moveCount, 0, 20000), replacedMinutes: int(p.replacedMinutes, 0, 12000000),
    ...(aktivitet && { dateradAktivitet: parseSchemaAktivitetsForslag(p.dateradAktivitet, aktivitet) }),
    ...(Object.hasOwn(p, 'undervisning') && { undervisning: parseUndervisning(p.undervisning) }),
    ...(Object.hasOwn(p, 'bevaradeDatum') && { bevaradeDatum: parseSchemaDatumAndringar(p.bevaradeDatum) }) };
}

export function parseSchemaNyttProvSave(value: unknown): SchemaNyttProvSave {
  const r = keys(value, ['save', 'prov']), save = parseSchemaDraftSave(r.save);
  if (!save.basisVillkor || !save.grundFingerprint || !save.placements.length || save.datedOverrides.length || save.intentional.length) return bad();
  return { save, prov: parseProv(keys(r.prov, Object.hasOwn(object(r.prov), 'salbyte') ? [...provKeys, 'salbyte'] : provKeys)) };
}

export function parseSchemaNyttProvSaveReply(value: unknown, input: SchemaNyttProvSave): SchemaNyttProvSaveReply {
  const r = object(value), scope = parseSchemaDraftScope(r, ['draftId', 'commandId', 'revision']);
  const { save } = input, draftId = uuid(r.draftId);
  if (scope.unitId !== save.unitId || scope.schoolYear !== save.schoolYear || scope.period !== save.period
    || r.commandId !== save.commandId || r.revision !== save.expectedRevision + 1 || save.draftId !== null && draftId !== save.draftId) return bad();
  return { ...scope, draftId, commandId: save.commandId, revision: save.expectedRevision + 1 };
}
