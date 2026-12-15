'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { NationellProvbokning } from '@/lib/nationella-prov.ts';
import { SCHEMA_NYTT_PROV_PROBLEMTEXT, type SchemaNyttProvHinder } from '@/lib/schema-nytt-prov.ts';
import { parseSchemaProvresursForslag, parseSchemaProvresursKvitto, type SchemaProvresursGrund, type SchemaProvresursPreview,
  type SchemaProvresursForslag, type SchemaProvresursApply } from '@/lib/schema-provresurser.ts';
import { api, ApiError } from '@/lib/server-client.ts';
import { useTaskContext } from '../task-dialog';
import { Provkonflikter } from './provkonflikter.tsx';
import { schemaDateText } from '@/lib/schema-vecka.ts';
import { clock } from './delat.ts';

type Underlag = {
  bokningar: NationellProvbokning[];
  deltagare: (b: NationellProvbokning) => string;
  salar: ReadonlyMap<string, string>;
  vakter: ReadonlyMap<string, string>;
};

function resurser(b: Pick<NationellProvbokning, 'salId' | 'vakter'>, data: Underlag) {
  return [b.salId ? data.salar.get(b.salId) ?? 'Okänd sal' : 'Sal saknas',
    b.vakter.length ? b.vakter.map(ref => data.vakter.get(ref) ?? 'Okänd provvakt').join(', ') : 'Provvakt saknas'].join(' · ');
}

function ursprung(b: NationellProvbokning) {
  const automatiska = new Set(b.motorval?.vakter?.map(v => v.ref));
  const antal = Number(!!b.salId) + b.vakter.length;
  const auto = Number(!!b.motorval?.sal) + b.vakter.filter(v => automatiska.has(v)).length;
  if (!antal) return 'Inga val ännu';
  return antal === auto ? 'Automatiska val' : auto ? 'Delvis manuella val' : 'Manuella val eller äldre bokning';
}

function Bokning({ b, data }: { b: NationellProvbokning; data: Underlag }) {
  return <span className="block min-w-0">
    <span className="block font-medium">{b.namn} · {data.deltagare(b)}</span>
    <span className="block text-sm text-muted-foreground"><time dateTime={b.datum}>{schemaDateText(b.datum)} {b.datum.slice(0, 4)}</time> · {clock(b.startMin)}–{clock(b.slutMin)}</span>
  </span>;
}

type Fel = { text: string; hinder?: SchemaNyttProvHinder; lasOm?: 'prov' | 'schema' | 'underlag' | 'okant' };

function provfel(error: unknown, sparar: boolean): Fel {
  if (error instanceof ApiError) {
    if (error.reason === 'schema_nytt_prov_unresolved') return {
      text: 'Det gick inte att bemanna och placera proven med alla lektioner kvar. Inget har ändrats.',
      hinder: error.schemaNyttProv ?? undefined,
    };
    if (error.reason === 'schema_draft_conflict') return { text: 'En nyare version av schemat finns. Läs in den innan du väljer prov igen.', lasOm: 'schema' };
    if (error.reason === 'schema_draft_source_changed' || error.reason === 'schema_nytt_prov_calendar') return {
      text: error.reason === 'schema_nytt_prov_calendar' ? 'Kontrollera läsårskalendern. Provdagarna behöver finnas i aktuellt underlag.'
        : 'Det går inte att kontrollera alla sparade pass mot det aktuella underlaget. Kontrollera lektioner, salar och skoldagar. Alla flyttar ligger kvar.',
      lasOm: 'underlag',
    };
    if (error.status === 409) return { text: 'Provplanen eller underlaget har ändrats. Läs in aktuella bokningar och välj prov på nytt.', lasOm: 'prov' };
    if (error.status === 403) return { text: 'Endast rektor för skolan kan planera om provens salar och provvakter.' };
    if (error.status === 400) return { text: 'Kontrollera att bokningarna hör till det valda läsåret och perioden.', lasOm: 'prov' };
  }
  return sparar ? { text: 'Sparandet har inte bekräftats. Hämta provbokningarna och kontrollera sal och provvakter innan du gör fler ändringar.', lasOm: 'okant' }
    : { text: 'Förslaget kunde inte hämtas. Inget har sparats. Försök igen.' };
}

export function OmplaneraProv({ data, hinder, grund, disabled, onSessionLost, onReload, onReadDraft, onBooking, onBasis, onSaved }: {
  data: Underlag; hinder?: SchemaNyttProvHinder; grund: Omit<SchemaProvresursGrund, 'bokningIds'>;
  onBooking: (ref: string) => void; onBasis: () => void;
  disabled: boolean; onSessionLost: () => void; onReload: () => void; onReadDraft: () => void; onSaved: (antal: number, revision: number) => void;
}) {
  const bekraftaId = useId();
  const nu = new Date();
  const idag = useTaskContext()?.today ?? nu.toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' });
  const tid = nu.toLocaleTimeString('sv-SE', { timeZone: 'Europe/Stockholm', hour: '2-digit', minute: '2-digit' });
  const passerat = (b: NationellProvbokning) => b.datum < idag || b.datum === idag && clock(b.startMin) <= tid;
  const [val, setVal] = useState<Set<string> | null>(null);
  const [bekraftat, setBekraftat] = useState(false);
  const [plan, setPlan] = useState<{ svar: SchemaProvresursForslag; begaran: SchemaProvresursApply } | null>(null);
  const [fel, setFel] = useState<Fel | null>(null), [vantar, setVantar] = useState(false);
  const knapp = useRef<HTMLButtonElement>(null), kontroll = useRef<AbortController | null>(null);
  const rubrik = useRef<HTMLHeadingElement>(null), besked = useRef<HTMLDivElement>(null);
  useEffect(() => () => kontroll.current?.abort(), []);
  useEffect(() => { if (fel) besked.current?.focus(); else if (plan) rubrik.current?.focus(); }, [fel, plan]);
  const berorda = new Set([...(hinder?.bokningarMedHinder ?? []).map(b => b.id),
    ...(hinder?.datumkonflikter ?? []).flatMap(k => k.bokningIds)]);
  const rader = data.bokningar.toSorted((a, b) => Number(berorda.has(b.id)) - Number(berorda.has(a.id)) || Number(passerat(a)) - Number(passerat(b)));
  const valda = rader.filter(b => val?.has(b.id));
  const passerade = new Set(plan?.svar.passeradeIds);
  const last = disabled || vantar || !!fel?.lasOm;
  const stopp = last || !valda.length || (passerade.size > 0 && !bekraftat);

  function stang() {
    if (kontroll.current) return;
    if (fel?.lasOm === 'okant') onReload();
    setVal(null); setPlan(null); setFel(null); setBekraftat(false);
  }

  async function utfor() {
    if (stopp || kontroll.current) return;
    const controller = new AbortController();
    kontroll.current = controller;
    setVantar(true); setFel(null);
    const path = '/api/schema/provresurser';
    try {
      if (!plan) {
        const input: SchemaProvresursPreview = { ...grund, action: 'preview', bokningIds: valda.map(b => b.id) };
        const svar = parseSchemaProvresursForslag(await api.post<unknown>(path, input, controller.signal), input);
        if (controller.signal.aborted) return;
        if (svar.tilldelningar.some(ny => !data.salar.get(ny.salId) || ny.vakter.some(ref => !data.vakter.get(ref)))) {
          setFel({ text: 'En föreslagen sal eller provvakt saknas i listan. Läs in provplanen igen så att du kan granska namnen.', lasOm: 'prov' });
          return;
        }
        setPlan({ svar, begaran: { ...input, action: 'apply', commandId: crypto.randomUUID(),
          sourceHash: svar.sourceHash, resultHash: svar.resultHash } });
      } else {
        const kvitto = parseSchemaProvresursKvitto(await api.post<unknown>(path, plan.begaran, controller.signal), plan.begaran);
        if (controller.signal.aborted) return;
        setVal(null); setPlan(null); setBekraftat(false);
        onSaved(plan.begaran.bokningIds.length, kvitto.provrevision);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && error.status === 401) onSessionLost();
      else setFel(provfel(error, !!plan));
    } finally {
      if (kontroll.current === controller) { kontroll.current = null; setVantar(false); }
    }
  }

  return <>
    <Button ref={knapp} type="button" variant="outline" aria-haspopup="dialog" disabled={disabled} onClick={() => setVal(new Set())}>Planera om valda prov…</Button>
    <Dialog open={val !== null} onOpenChange={open => { if (!open) stang(); }}>
      <DialogContent finalFocus={knapp} showCloseButton={false} className="max-h-[90dvh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Planera om prov</DialogTitle>
          <DialogDescription>Du ändrar bara sal och provvakter för valda prov i det sparade schemat. Manuella val kan ersättas. Datum, provtider, deltagare och alla lektionsflyttar ligger kvar.</DialogDescription>
        </DialogHeader>
        <div className="schema-workspace min-h-0 space-y-3 overflow-y-auto" aria-busy={vantar}>
          {fel && <div tabIndex={-1} ref={besked} className="space-y-2 rounded-lg border border-border p-3">
            <p role="alert" className="font-medium text-destructive">{fel.text}</p>
            {fel.hinder?.bokningarMedHinder?.map(b => <div key={b.id} className="text-sm">
              <strong>{b.namn} · {b.deltagarnamn} · {schemaDateText(b.datum)}</strong>
              {b.problem.map(p => <p key={p}>{p === 'last_pass_krock' ? 'En lektion krockar med provet. Det går inte att lösa genom att bara byta sal och provvakter.'
                : p === 'vakt_saknas' ? 'Det gick inte att hitta tillräckligt många lediga provvakter för hela provtiden.' : SCHEMA_NYTT_PROV_PROBLEMTEXT[p]}</p>)}
              <Button type="button" variant="outline" className="mt-2" onClick={() => { stang(); onBooking(b.id); }}>Öppna provbokningen<span className="sr-only"> {b.namn} för {b.deltagarnamn}</span></Button>
            </div>)}
            {!!fel.hinder?.datumkonflikter?.length && <Provkonflikter conflicts={fel.hinder.datumkonflikter}
              bookingNames={new Map(valda.map(b => [b.id, `${b.namn} · ${data.deltagare(b)}`]))}
              onOpenBooking={ref => { stang(); onBooking(ref); }}/>}
            {fel.lasOm && <Button type="button" variant="outline" onClick={() => {
              stang();
              if (fel.lasOm === 'underlag') return onBasis();
              if (fel.lasOm === 'schema') onReadDraft();
              if (fel.lasOm === 'okant') onBooking(valda[0].id);
              else onReload();
            }}>
              {fel.lasOm === 'underlag' ? 'Kontrollera schemaunderlaget' : fel.lasOm === 'schema' ? 'Läs in schemat igen'
                : fel.lasOm === 'okant' ? 'Hämta aktuella provbokningar' : 'Läs in provplanen igen'}
            </Button>}
          </div>}
          {plan ? <section className="space-y-2">
            <h3 ref={rubrik} tabIndex={-1} className="font-semibold">Omplanerade prov</h3>
            <p className="text-sm">När du sparar blir sal och provvakter automatiska val. Det gäller även om förslaget är samma som ditt manuella val.</p>
            {passerade.size > 0 && <p role="alert" className="rounded-lg bg-(--warning-surface) p-3 text-sm text-foreground">
              {valda.length === 1 ? 'Provets starttid har passerat.' : `Starttiden har passerat för ${passerade.size} av ${valda.length} valda prov.`} Det du sparar ändrar planeringen i efterhand. Kontrollera vilka salar och provvakter som användes.
            </p>}
            <ul className="divide-y divide-border">{valda.map(b => {
              const ny = plan.svar.tilldelningar.find(rad => rad.id === b.id)!;
              return <li key={b.id} className="grid items-center gap-3 py-3 text-sm sm:grid-cols-3">
                <div><Bokning b={b} data={data}/>{passerade.has(b.id) && <span className="status-badge warning mt-1">Starttiden har passerat</span>}</div>
                <div><p className="text-muted-foreground">Nu · {ursprung(b)}</p>{resurser(b, data)}</div>
                <div><p className="font-medium">Förslag</p>{resurser(ny, data)}</div>
              </li>;
            })}</ul>
            {passerade.size > 0 && <div className="space-y-2 rounded-lg border border-border bg-(--warning-surface) p-3 text-sm text-foreground">
              <label htmlFor={bekraftaId} className="flex min-h-11 cursor-pointer items-center gap-2 font-medium">
                <Checkbox id={bekraftaId} checked={bekraftat} disabled={last} onCheckedChange={setBekraftat}/>
                Jag vill ändra provplanen trots att starttiden har passerat
              </label>
            </div>}
          </section> : <fieldset className="min-w-0" disabled={last}>
            <legend className="pb-2 font-semibold">Provbokningar ({rader.length})</legend>
            <div className="divide-y divide-border rounded-lg border border-border">
              {rader.map(b => <label key={b.id} className="grid cursor-pointer grid-cols-[auto_1fr] items-center gap-3 p-3 hover:bg-muted has-checked:bg-accent has-disabled:cursor-default sm:grid-cols-[auto_1fr_1fr]">
                <Checkbox checked={!!val?.has(b.id)} disabled={last} onCheckedChange={checked => {
                  const next = new Set(val);
                  if (checked) next.add(b.id); else next.delete(b.id);
                  setVal(next); setFel(null);
                }}/>
                <span><Bokning b={b} data={data}/>{berorda.has(b.id) && <span className="status-badge warning mt-1">Berörs av avvikelse</span>}
                  {passerat(b) && <span className="status-badge warning mt-1">Starttiden har passerat</span>}</span>
                <span className="col-start-2 text-sm sm:col-start-3">{resurser(b, data)}<span className="block text-muted-foreground">{ursprung(b)}</span></span>
              </label>)}
            </div>
          </fieldset>}
        </div>
        <DialogFooter className="items-center">
          <output className="mr-auto text-sm">{vantar ? plan ? 'Sparar…' : 'Kontrollerar…' : passerade.size && !bekraftat ? 'Bekräfta under listan' : `${valda.length} av ${rader.length} valda`}</output>
          {plan && !fel?.lasOm && <Button type="button" variant="ghost" disabled={last} onClick={() => { setPlan(null); setFel(null); setBekraftat(false); }}>Ändra urval</Button>}
          <DialogClose render={<Button type="button" variant="outline" disabled={vantar}/>}>{fel?.lasOm === 'okant' ? 'Stäng och läs om' : 'Avbryt'}</DialogClose>
          {!fel?.lasOm && <Button type="button" disabled={stopp} onClick={() => void utfor()}>
            {plan ? 'Spara sal och provvakter' : 'Granska nya salar och provvakter'}
          </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
