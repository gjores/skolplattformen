'use client';

import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { parseSchemaForslag, type SchemaForslag, type SchemaForslagRequest } from '@/lib/schema-contract.ts';
import type { SchemaSolveTimeMs } from '@/lib/schema-fortsatt.ts';
import { SCHEMA_NYTT_PROV_PROBLEMTEXT, type SchemaNyttProvHinder } from '@/lib/schema-nytt-prov.ts';
import { api, ApiError } from '@/lib/server-client.ts';
import { clock } from './delat.ts';
import { schemaDateText } from '@/lib/schema-vecka.ts';
import { Provkonflikter, type Salprov } from './provkonflikter.tsx';

type Visning = { status: 'laddar' | 'fel' | 'fryst' } | { status: 'klar'; forslag: SchemaForslag };
type Grund = NonNullable<SchemaNyttProvHinder['grundschema']>;
const dagar = ['Måndag', 'Tisdag', 'Onsdag', 'Torsdag', 'Fredag'];

export function Provhinder({ hinder, request, solveTimeMs, disabled, headingRef, onBookings, onBooking, onBasis, onSessionLost, salprov, omval, namn }: {
  salprov?: Salprov;
  omval?: ReactNode; namn?: ReadonlyMap<string, string>;
  hinder: SchemaNyttProvHinder; request: SchemaForslagRequest; solveTimeMs: SchemaSolveTimeMs; disabled: boolean;
  headingRef: Ref<HTMLHeadingElement>; onBookings: () => void;
  onBooking: (ref: string, resurs?: 'sal' | 'provvakt') => void; onBasis: () => void; onSessionLost: () => void;
}) {
  const [visning, setVisning] = useState<Visning | null>(null);
  const controller = useRef<AbortController | null>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const foreProv = hinder.unplaced !== undefined;
  const konflikter = hinder.datumkonflikter ?? [];
  const harKonflikter = konflikter.length > 0;
  const bokningsnamn = new Map(namn);
  for (const b of hinder.bokningarMedHinder ?? []) bokningsnamn.set(b.id, `${b.namn} · ${b.deltagarnamn}`);
  const dagarMedHinder = [...new Set(konflikter.map(k => k.datum))].sort();

  function stang() {
    controller.current?.abort();
    controller.current = null;
    setVisning(null);
  }

  async function forhandsgranska() {
    if (disabled || controller.current) return;
    if (hinder.grundschema || harKonflikter) { setVisning({ status: 'fryst' }); return; }
    const abort = new AbortController();
    controller.current = abort;
    setVisning({ status: 'laddar' });
    try {
      const raw = await api.post<unknown>('/api/schema/forslag', { ...request, solveTimeMs }, abort.signal);
      if (!abort.signal.aborted) setVisning({ status: 'klar', forslag: parseSchemaForslag(raw, request) });
    } catch (error) {
      if (abort.signal.aborted) return;
      if (error instanceof ApiError && error.status === 401) { stang(); onSessionLost(); }
      else setVisning({ status: 'fel' });
    } finally {
      if (controller.current === abort) controller.current = null;
    }
  }

  return <section className="min-w-0 space-y-3 rounded-lg border border-border border-s-4 border-s-destructive bg-card p-4 text-card-foreground">
    <div role="alert" className="space-y-2">
      <h3 ref={headingRef} tabIndex={-1} className="font-semibold text-destructive">{salprov ? 'Två pass behöver samma sal i det nya förslaget' : foreProv ? 'Grundschemat behöver ses över' : 'Provplaneringen behöver ses över'}</h3>
      {foreProv ? <p>{hinder.unplaced
        ? `${hinder.unplaced} pass saknar tid. Provbokningarna prövas när undervisningspassen har fått tider.`
        : 'Underlaget gav inga undervisningspass att placera. Kontrollera tjänstefördelningen och valda villkor.'}</p> : <>
        <p>{salprov ? 'Det sparade schemat är oförändrat. Du kan pröva en annan sal för bara ett tillfälle.' : 'Veckans pass fick tider. Kontrollen av provdagar och ersättningslektioner stoppade förslaget.'}</p>
        <ul className="list-disc space-y-1 pl-5">
          {hinder.resourceIssues > 0 && <li>{hinder.resourceIssues} av {hinder.bookings} provbokningar behöver ses över.</li>}
          {hinder.remainingMinutes > 0 && <li>{hinder.remainingMinutes} minuter undervisning återstår att ersätta.</li>}
          {hinder.dateIssues > 0 && <li>{hinder.dateIssues} {hinder.dateIssues === 1 ? 'avvikelse gäller ett enskilt datum.' : 'avvikelser gäller enskilda datum. Flera kan gälla samma prov eller lektion.'}</li>}
        </ul>
      </>}
      <p className="text-sm text-muted-foreground">Inga ändringar har sparats i schemat eller provplanen.</p>
    </div>
    {!salprov && harKonflikter && <div className="divide-y divide-border rounded-md border border-border">
      {dagarMedHinder.slice(0, 3).map(datum => {
        const poster = konflikter.filter(k => k.datum === datum);
        const berorda = [...new Set(poster.flatMap(k => k.pass.map(p => [p.titel, p.deltagarnamn].filter(Boolean).join(' · '))))];
        return <div key={datum} className="grid gap-1 px-3 py-2 text-sm sm:grid-cols-[10rem_1fr]">
          <time className="font-medium" dateTime={datum}>{schemaDateText(datum)}</time>
          <div className="min-w-0"><p>{poster[0].meddelande}</p>
            {berorda.length > 0 && <p className="text-muted-foreground">{berorda.slice(0, 2).join(' / ')}{berorda.length > 2 && ` och ${berorda.length - 2} till`}</p>}
          </div>
        </div>;
      })}
      {dagarMedHinder.length > 3 && <p className="px-3 py-2 text-sm">Ytterligare {dagarMedHinder.length - 3} datum i förhandsgranskningen.</p>}
    </div>}
    {!salprov && !foreProv && harKonflikter && !konflikter.some(k => k.bokningIds.length) && !hinder.resourceIssues &&
      <p className="text-sm">Kontrollen pekar inte ut en viss provbokning. Granska passen som krockar innan du väljer prov.</p>}
    <div className="flex flex-wrap gap-2">
      {foreProv
        ? <><Button type="button" disabled={disabled} onClick={onBasis}>Kontrollera schemaunderlaget</Button>{omval}</>
        : <>
          <Button type="button" ref={previewButton} variant={harKonflikter ? 'default' : 'outline'} disabled={disabled}
            onClick={() => void forhandsgranska()}>{salprov ? 'Pröva salbyte' : harKonflikter ? 'Visa krockarna i förslaget' : 'Förhandsgranska grundschemat'}</Button>
          {omval}
          {!salprov && <Button type="button" variant={harKonflikter ? 'outline' : 'default'} disabled={disabled} onClick={onBookings}>Granska provbokningarna</Button>}
          {salprov && <Button type="button" variant="outline" disabled={disabled} onClick={salprov.onKeep}>Behåll nuvarande schema</Button>}
        </>}
    </div>
    {!!hinder.bokningarMedHinder?.length && <ul aria-label="Provbokningar som behöver ses över" className="divide-y divide-border rounded-md border border-border bg-card text-foreground">
      {hinder.bokningarMedHinder.map(bokning => <li key={bokning.id} className="space-y-1 border-s-2 border-destructive bg-(--destructive-surface) px-3 py-2">
        <p className="font-medium">{bokning.namn} · {bokning.deltagarnamn} · <time dateTime={bokning.datum}>{schemaDateText(bokning.datum)}</time></p>
        <ul className="list-disc space-y-1 pl-5 text-sm">{bokning.problem.map(problem => <li key={problem}>{SCHEMA_NYTT_PROV_PROBLEMTEXT[problem]}</li>)}</ul>
        <Button type="button" variant="outline" disabled={disabled} onClick={() => {
          const sal = bokning.problem.some(problem => problem === 'sal_saknas' || problem === 'last_sal_olamplig');
          const vakt = bokning.problem.some(problem => problem === 'vakt_saknas' || problem.startsWith('last_vakt_'));
          onBooking(bokning.id, sal ? 'sal' : vakt ? 'provvakt' : undefined);
        }}>Öppna provbokningen<span className="sr-only"> {bokning.namn} för {bokning.deltagarnamn}</span></Button>
      </li>)}
    </ul>}
    <Dialog open={visning !== null} onOpenChange={open => { if (!open) stang(); }}>
      <DialogContent finalFocus={previewButton} showCloseButton={false} className="max-h-[85vh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{harKonflikter ? 'Förhandsgranskning av schemaförslaget' : 'Förhandsgranskning av grundschemat'}</DialogTitle>
          <DialogDescription>{salprov ? 'Välj ett pass och jämför salarna på det aktuella datumet.' : harKonflikter ? 'De röda raderna visar berörda pass och provdagar i beräkningen som stannade.'
            : 'Här visas undervisningspassen före provdagarnas ändringar.'} Förhandsgranskningen sparar inget.</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 space-y-3 overflow-y-auto">
          {visning?.status === 'laddar' && <output>Räknar på grundschemat…</output>}
          {visning?.status === 'fel' && <p role="alert">Grundschemat kunde inte förhandsgranskas. Stäng och försök igen.</p>}
          {visning?.status === 'klar' && <Grundschema schema={grundschemaFranForslag(visning.forslag)}/>}
          {visning?.status === 'fryst' && <>
            {harKonflikter && <Provkonflikter conflicts={konflikter} bookingNames={bokningsnamn} salprov={salprov}
              onOpenBooking={id => { stang(); onBooking(id); }}/>}
            {hinder.grundschema && (harKonflikter ? <details className="rounded-lg border border-border p-3">
              <summary className="cursor-pointer font-medium">Visa grundschemat</summary><Grundschema schema={hinder.grundschema}/>
            </details> : <Grundschema schema={hinder.grundschema}/>)}
          </>}
        </div>
        <DialogFooter><DialogClose render={<Button type="button" variant="outline"/>}>Stäng</DialogClose></DialogFooter>
      </DialogContent>
    </Dialog>
  </section>;
}

function grundschemaFranForslag(forslag: SchemaForslag): Grund {
  const klassnamn = new Map(forslag.classes.map(klass => [klass.id, klass.name]));
  const pass = forslag.lessons.flatMap(l => l.day === null || l.startMin === null ? [] : [{ id: l.id, dag: l.day,
    startMin: l.startMin, slutMin: l.startMin + l.durationMin, titel: l.title,
    deltagarnamn: l.classIds.map(id => klassnamn.get(id)).filter(Boolean).join(', ') || null }]);
  return { antalPass: forslag.metrics.lessons, placerade: forslag.metrics.placed, pass };
}

function Grundschema({ schema }: { schema: Grund }) {
  const pass = schema.pass.toSorted((a, b) => a.dag - b.dag || a.startMin - b.startMin || a.titel.localeCompare(b.titel, 'sv'));
  return <>
    <output>{schema.placerade} av {schema.antalPass} pass har fått en tid.</output>
    {pass.length > 0 && <Table aria-label="Undervisningspass i grundschemat">
      <TableHeader><TableRow><TableHead>Dag</TableHead><TableHead>Tid</TableHead><TableHead>Undervisning</TableHead></TableRow></TableHeader>
      <TableBody>{pass.map(l => <TableRow key={l.id}>
        <TableCell>{dagar[l.dag]}</TableCell>
        <TableCell>{clock(l.startMin)}–{clock(l.slutMin)}</TableCell>
        <TableCell className="whitespace-normal"><p>{l.titel}</p>
          {l.deltagarnamn && <p className="text-muted-foreground">{l.deltagarnamn}</p>}</TableCell>
      </TableRow>)}</TableBody>
    </Table>}
  </>;
}
