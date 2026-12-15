/** Endast provresurser. Utkast, deltagare, tillfällen och provtider är alltid serverns sparade uppgifter. */
import { SchemaContractError, type SchemaPeriod } from './schema-contract.ts';

export type SchemaProvresursGrund = {
  unitId: string; schoolYear: number; period: SchemaPeriod; draftId: string; expectedRevision: number; contentHash: string;
  provrevision: number; bokningIds: string[];
};
export type SchemaProvresursPreview = SchemaProvresursGrund & { action: 'preview' };
export type SchemaProvresursApply = SchemaProvresursGrund & { action: 'apply'; commandId: string; sourceHash: string; resultHash: string };
export type SchemaProvresursForslag = SchemaProvresursGrund & {
  sourceHash: string; resultHash: string; passeradeIds: string[]; tilldelningar: { id: string; salId: string; vakter: string[] }[];
};
export type SchemaProvresursKvitto = { commandId: string; draftId: string; revision: number; provrevision: number };

const bad = (): never => { throw new SchemaContractError(); };
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : bad();
function keys(value: unknown, expected: string[]) {
  const r = object(value);
  return Object.keys(r).length === expected.length && expected.every(key => Object.hasOwn(r, key)) ? r : bad();
}
const int = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : bad();
const hash = (value: unknown) => typeof value === 'string' && /^sha256:[0-9a-f]{64}$/u.test(value) ? value : bad();
const uuid = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value) ? value : bad();

function parseBokningIds(raw: unknown): string[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 200) return bad();
  const ids = raw.map(uuid);
  return new Set(ids).size === ids.length ? ids.sort() : bad();
}

const grundKeys = ['unitId', 'schoolYear', 'period', 'draftId', 'expectedRevision', 'contentHash', 'provrevision', 'bokningIds'];
function grund(r: Record<string, unknown>): SchemaProvresursGrund {
  if (r.period !== 'ht' && r.period !== 'vt' && r.period !== 'lasar') return bad();
  return { unitId: uuid(r.unitId), schoolYear: int(r.schoolYear, 1900, 2200), period: r.period, draftId: uuid(r.draftId),
    expectedRevision: int(r.expectedRevision, 1, 2147483647), contentHash: hash(r.contentHash),
    provrevision: int(r.provrevision, 1, 2147483646), bokningIds: parseBokningIds(r.bokningIds) };
}

export function parseSchemaProvresursRequest(raw: unknown): SchemaProvresursPreview | SchemaProvresursApply {
  const r = object(raw);
  if (r.action === 'preview') return { ...grund(keys(r, [...grundKeys, 'action'])), action: r.action };
  if (r.action !== 'apply') return bad();
  return { ...grund(keys(r, [...grundKeys, 'action', 'commandId', 'sourceHash', 'resultHash'])), action: r.action,
    commandId: uuid(r.commandId), sourceHash: hash(r.sourceHash), resultHash: hash(r.resultHash) };
}

export function parseSchemaProvresursForslag(raw: unknown, preview: SchemaProvresursPreview): SchemaProvresursForslag {
  const r = keys(raw, [...grundKeys, 'sourceHash', 'resultHash', 'passeradeIds', 'tilldelningar']);
  const scope = grund(r), { bokningIds } = scope;
  if (JSON.stringify(scope) !== JSON.stringify(grund(preview)) || !Array.isArray(r.tilldelningar) || r.tilldelningar.length !== bokningIds.length) return bad();
  if (!Array.isArray(r.passeradeIds)) return bad();
  const passeradeIds = r.passeradeIds.length ? parseBokningIds(r.passeradeIds) : [];
  if (passeradeIds.some(id => !bokningIds.includes(id))) return bad();
  const kvar = new Set(bokningIds);
  const tilldelningar = r.tilldelningar.map(value => {
    const rad = keys(value, ['id', 'salId', 'vakter']), id = uuid(rad.id);
    if (!kvar.delete(id) || typeof rad.salId !== 'string' || !/^sal-[1-9]\d{0,8}$/u.test(rad.salId)
      || !Array.isArray(rad.vakter) || !rad.vakter.length || rad.vakter.length > 20) return bad();
    const vakter = rad.vakter.map(uuid);
    if (new Set(vakter).size !== vakter.length) return bad();
    return { id, salId: rad.salId, vakter };
  });
  return { ...scope, sourceHash: hash(r.sourceHash), resultHash: hash(r.resultHash), passeradeIds, tilldelningar };
}

export function parseSchemaProvresursKvitto(raw: unknown, apply: SchemaProvresursApply): SchemaProvresursKvitto {
  const r = keys(raw, ['commandId', 'draftId', 'revision', 'provrevision']);
  if (r.commandId !== apply.commandId || r.draftId !== apply.draftId || r.revision !== apply.expectedRevision || r.provrevision !== apply.provrevision + 1) return bad();
  return { commandId: r.commandId, draftId: r.draftId, revision: r.revision, provrevision: r.provrevision };
}
