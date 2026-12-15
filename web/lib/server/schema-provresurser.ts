/** Omval av resurser använder enbart sparade placeringar. Inget schemakommando och ingen ersättningslektion. */
import { NATIONELLA_PROV_VERSION, NationellaProvError, parseNationellaProvSave, provMotorTilldelning, type NationellProvbokning } from '../nationella-prov.ts';
import { SchemaContractError, villkorNyckel, type SchemaForslag } from '../schema-contract.ts';
import { schemaDateradeAktivitetsbortfall, schemaDateradeAktivitetsflyttar } from '../schema-daterad-aktivitet.ts';
import { SchemaDatumError, schemaDatumTermTillaten } from '../schema-datum.ts';
import { SCHEMA_DRAFT_VERSION, schemaDraftHash, type SchemaDraftScope } from '../schema-draft-contract.ts';
import { SchemaFordelningError } from '../schema-fordelning.ts';
import type { SchemaProvBerakningIndata } from '../schema-provberakning.ts';
import { schemaProvdagProjektion } from '../schema-provdag-projektion.ts';
import { parseSchemaProvresursRequest, type SchemaProvresursForslag, type SchemaProvresursGrund, type SchemaProvresursKvitto } from '../schema-provresurser.ts';
import { buildSchemaUnderlag, schemaForslag } from '../schema-underlag.ts';
import { AuditUnavailable, protectedRoute, requireSameOrigin, type Context } from './authz.ts';
import { Deny, type Tx } from './db.ts';
import { logEvent } from './events.ts';
import { json } from './http.ts';
import { readNationellaProv, sparaNationellaProv } from './nationella-prov.ts';
import { kontrolleraAktivitetensProv } from './schema-daterad-aktivitet.ts';
import { readDraftBasis, readSchemaDraftSnapshot, schemaDraftRequest } from './schema-draft.ts';
import { schemaNyttProvKallHash } from './schema-nytt-prov-kalla.ts';
import { laggTillKrock, provDatumkonflikter, raknaMedBokningshinder } from './schema-nytt-prov-plan.ts';

const conflict = (reason = 'schema_provforslag_changed') => new Deny('conflict', 409, { reason });
const stale = () => conflict('schema_draft_source_changed');
const event = ({ unitId, schoolYear }: SchemaProvresursGrund, action: string) =>
  ({ action, objectType: 'nationella_prov', objectId: unitId, details: { unitId, schoolYear } });

function passeradeProv(bokningar: NationellProvbokning[]) {
  const nu = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const del = (typ: string) => nu.find(p => p.type === typ)!.value;
  const idag = [del('year'), del('month'), del('day')].join('-'), minut = Number(del('hour')) * 60 + Number(del('minute'));
  return bokningar.filter(b => b.datum < idag || b.datum === idag && b.startMin <= minut).map(b => b.id).sort();
}

async function lasGrund(request: Request, tx: Tx, ctx: Context, input: SchemaProvresursGrund) {
  const { unitId, schoolYear, period, bokningIds } = input;
  const scope: SchemaDraftScope = { contractVersion: SCHEMA_DRAFT_VERSION, unitId, schoolYear, period };
  const draft = await readSchemaDraftSnapshot(tx, ctx, scope);
  if (!draft || draft.id !== input.draftId || draft.revision !== input.expectedRevision || draft.contentHash !== input.contentHash) throw conflict('schema_draft_conflict');
  if (!draft.base || draft.requiresRecalculation || !draft.placements.length || draft.base.metrics.unplaced || !draft.basisVillkor
    || draft.datedActivityDefinitions?.length) throw stale();
  const register = await readNationellaProv(tx, ctx, unitId, schoolYear);
  await logEvent(tx, ctx, { ...event(input, 'nationella_prov_read'), outcome: 'ok' });
  if (!register || register.revision !== input.provrevision) throw conflict();
  const requestInput = { unitId, schoolYear, period, villkor: draft.workingVillkor };
  const source = await readDraftBasis(request, tx, ctx, requestInput);
  const dates = source.basis.time?.dates;
  if (!source.basis.time?.current || !dates?.length) throw conflict('schema_nytt_prov_calendar');
  const dagar = new Set(dates.filter(d => schemaDatumTermTillaten(period, d.term)).map(d => d.date));
  const valda = register.document.bokningar.filter(b => bokningIds.includes(b.id) && dagar.has(b.datum));
  if (valda.length !== bokningIds.length) throw conflict();
  const sourceHash = await schemaDraftHash({ bokningIds, period, grund: await schemaNyttProvKallHash(source, draft, register, requestInput.villkor) });
  return { sourceHash, source, draft, register, requestInput, valda };
}

type Grund = Awaited<ReturnType<typeof lasGrund>>;

/** Deltagare, salutbud och kapacitetskrav kan ha ändrats. Lektionsidentiteter och placeringar måste vara desamma.
 * Jämför de faktiska passen i stället för grundFingerprint som även innehåller elevkluster. */
function bevaratSchema({ source, draft, requestInput }: Grund) {
  const fore = draft.base!;
  const underlag = buildSchemaUnderlag(source.plan, requestInput, source.basis);
  if (!source.datedBasis.complete || source.plan.unitId !== fore.unitId || source.plan.schoolYear !== fore.schoolYear
    || underlag.omitted.some(o => o.reason === 'stale') || underlag.problem.lessons.length !== draft.placements.length) throw stale();
  const forslag = schemaForslag(source.plan, requestInput, underlag, { status: 'complete', placements: draft.placements, unplaced: [],
    diagnoses: [], metrics: { teacherGapMin: 0, studentGapMin: 0 }, elapsedMs: 0 }, false);
  const likhet = (f: SchemaForslag) => [f.classes, f.teachers, f.trims, f.time.calendar, f.days,
    f.lessons.map(l => [l.id, l.undervisning, l.egenAktivitet?.id, l.classIds, l.teacherIds, l.ansvarig,
      l.term, l.day, l.startMin, l.durationMin, l.roomId, l.marginBeforeMin, l.marginMin])];
  if (villkorNyckel(likhet(fore)) !== villkorNyckel(likhet(forslag))) throw stale();
  const aktiviteter = draft.datedActivities ?? [];
  const datedOverrides = schemaDateradeAktivitetsflyttar(draft.datedOverrides, aktiviteter);
  const salar = new Map(forslag.rooms.map(s => [s.id, s.name]));
  const anvanda = new Set([...draft.placements, ...datedOverrides].map(p => p.room));
  if (fore.rooms.some(s => anvanda.has(s.id) && salar.get(s.id) !== s.name)) throw stale();
  return { underlag, forslag, aktiviteter, datedOverrides, borttagnaTillfallen: schemaDateradeAktivitetsbortfall(aktiviteter) };
}

function frigjord({ motorval: _motorval, ...bokning }: NationellProvbokning): NationellProvbokning {
  return { ...bokning, salId: null, vakter: [] };
}

async function berakna(grund: Grund) {
  const { valda, register, source, draft, sourceHash } = grund;
  const { underlag, forslag, aktiviteter, datedOverrides, borttagnaTillfallen } = bevaratSchema(grund);
  const antalVakter = new Map(valda.map(b => [b.id, Math.max(1, b.vakter.length)]));
  const datum = new Set(valda.map(b => b.datum));
  // Även omarkerade prov på samma datum reserverar sal och samtliga vakter, även vid delvis tomma val.
  const sammaDatum = register.document.bokningar.filter(b => datum.has(b.datum));
  const bas: SchemaProvBerakningIndata = {
    plan: source.plan, underlag, forslag, datedBasis: source.datedBasis, datedOverrides, borttagnaTillfallen,
    bokningar: sammaDatum.map(b => antalVakter.has(b.id) ? frigjord(b) : b),
    resursomval: { antalVakter, aktiviteter }, befintligtSchema: true,
    salar: source.basis.skolsalar?.salar ?? [], vakter: source.schoolDuties,
    validate: async () => { throw stale(); }, // Inga nya undervisningstider får prövas.
  };
  const prova = async (bokningar: NationellProvbokning[], slutkontroll = false) => {
    const svar = await raknaMedBokningshinder({ ...bas, bokningar });
    const { result, bokningarMedHinder } = svar;
    if (result.ersattningar.length || result.bokningar.length !== valda.length) throw stale();
    const valdaNu = bokningar.filter(b => antalVakter.has(b.id));
    if (aktiviteter.length) for (const bokning of valdaNu) {
      try { kontrolleraAktivitetensProv(aktiviteter, [bokning], source.plan); }
      catch (fel) {
        if (!(fel instanceof Deny) || fel.details?.reason !== 'schema_daterad_aktivitet_prov') throw fel;
        const rad = bokningarMedHinder.find(b => b.id === bokning.id);
        if (rad) {
          if (!rad.problem.includes('aktivitet_krock')) rad.problem.push('aktivitet_krock');
        } else {
          const { id, namn, datum, deltagarnamn } = result.bokningar.find(b => b.id === bokning.id)!;
          bokningarMedHinder.push({ id, namn, datum, deltagarnamn, problem: ['aktivitet_krock'] });
        }
      }
    }
    const dateIssues = slutkontroll ? schemaProvdagProjektion({ ...bas, bokningar: valdaNu }, [...datum],
      (pass, ids) => laggTillKrock(svar.krockar, pass, ids, 'prov_krock_med_undervisning')).installda.length : 0;
    if (bokningarMedHinder.length || result.bortfall.length || dateIssues) {
      throw new Deny('conflict', 409, { reason: 'schema_nytt_prov_unresolved', bookings: valda.length,
        resourceIssues: bokningarMedHinder.length, dateIssues, remainingMinutes: result.bortfall.reduce((n, r) => n + r.kvarMin, 0),
        bokningarMedHinder, datumkonflikter: provDatumkonflikter(underlag, forslag, svar, datedOverrides) });
    }
    return result.bokningar.map(b => {
      if (!b.sal || b.vakter.length !== antalVakter.get(b.id)) throw conflict();
      return { id: b.id, salId: b.sal.id, vakter: b.vakter.map(v => v.ref) };
    });
  };
  const tilldelningar = await prova(bas.bokningar);
  const perId = new Map(tilldelningar.map(b => [b.id, b]));
  const bokningar = register.document.bokningar.map(b => {
    const val = perId.get(b.id);
    return val ? provMotorTilldelning(frigjord(b), val.salId, val.vakter, draft.id) : b;
  });
  const kontroll = await prova(bokningar.filter(b => datum.has(b.datum)), true);
  if (villkorNyckel(kontroll) !== villkorNyckel(tilldelningar)) throw conflict();
  const passeradeIds = passeradeProv(valda);
  return { bokningar, tilldelningar, passeradeIds, resultHash: await schemaDraftHash({ sourceHash, tilldelningar, passeradeIds }) };
}

export async function schemaProvresurserRoute(request: Request): Promise<Response> {
  const captured: { input?: ReturnType<typeof parseSchemaProvresursRequest>; grund?: Grund } = {};
  const first = await protectedRoute(request, 'schema_provresurser_check', { mutating: false, mfa: true, audit: 'required', functions: ['rektor'] }, async (ctx, tx) => {
    requireSameOrigin(request);
    const input = await schemaDraftRequest(request, parseSchemaProvresursRequest);
    captured.input = input;
    captured.grund = await lasGrund(request, tx, ctx, input);
    return { body: null, event: event(input, 'schema_provresurser_check') };
  });
  if (!first.ok || !captured.input || !captured.grund) return first;
  const { input, grund } = captured;
  const headers = { correlationId: first.headers.get('X-Correlation-Id') ?? '', epoch: Number(first.headers.get('X-Context-Epoch')) };
  let prepared: Awaited<ReturnType<typeof berakna>>;
  try {
    if (input.action === 'apply' && input.sourceHash !== grund.sourceHash) throw conflict();
    prepared = await berakna(grund);
    if (input.action === 'apply' && input.resultHash !== prepared.resultHash) throw conflict();
    if (input.action === 'preview') {
      const { action: _action, ...scope } = input;
      return json({ ...scope, sourceHash: grund.sourceHash, resultHash: prepared.resultHash, passeradeIds: prepared.passeradeIds, tilldelningar: prepared.tilldelningar } satisfies SchemaProvresursForslag, headers);
    }
  } catch (error) {
    if (error instanceof Deny) return json({ code: error.code, details: error.details, correlationId: headers.correlationId }, { ...headers, status: error.status });
    if (error instanceof SchemaDatumError || error instanceof SchemaContractError || error instanceof SchemaFordelningError || error instanceof NationellaProvError) {
      return json({ code: 'conflict', details: { reason: 'schema_draft_source_changed' }, correlationId: headers.correlationId }, { ...headers, status: 409 });
    }
    throw error;
  }
  return protectedRoute(request, 'schema_provresurser_saved', { mutating: true, mfa: true, audit: 'required', functions: ['rektor'] }, async (ctx, tx) => {
    const { unitId, schoolYear, period, commandId, draftId, expectedRevision, provrevision } = input;
    await tx`select pg_advisory_xact_lock(hashtextextended(${commandId}, 2026111901))`;
    await tx`select pg_advisory_xact_lock(hashtextextended(${`${unitId}/${schoolYear}`}, 2026111902))`;
    await tx`select pg_advisory_xact_lock(hashtextextended(${unitId}, 5520))`;
    await tx`select pg_advisory_xact_lock(hashtextextended(${`${unitId}:${schoolYear}:${period}`}, 6117))`;
    const current = await lasGrund(request, tx, ctx, input);
    if (current.sourceHash !== grund.sourceHash || villkorNyckel(passeradeProv(current.valda)) !== villkorNyckel(prepared.passeradeIds)) throw conflict();
    const prov = parseNationellaProvSave({ contractVersion: NATIONELLA_PROV_VERSION, unitId, schoolYear, commandId,
      expectedRevision: provrevision, document: { ...current.register.document, bokningar: prepared.bokningar } });
    const result = await sparaNationellaProv(tx, ctx, prov, { onlyResources: true });
    if (result.replayed) throw conflict('schema_draft_command_conflict');
    try { await logEvent(tx, ctx, { ...event(input, 'nationella_prov_saved'), outcome: 'ok' }); } catch { throw new AuditUnavailable(); }
    const body: SchemaProvresursKvitto = { commandId, draftId, revision: expectedRevision, provrevision: result.register.revision };
    return { body, event: event(input, 'schema_provresurser_saved') };
  });
}
