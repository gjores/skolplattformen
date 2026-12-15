'use client';

import { useId, useState, type Ref } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { SchemaNyttProvDatumkonflikt, SchemaNyttProvPlanering, SchemaSaljamforelse } from '@/lib/schema-nytt-prov.ts';
import type { SchemaForslag } from '@/lib/schema-contract.ts';
import { schemaDatumNyckel } from '@/lib/schema-datum.ts';
import { schemaDateText } from '@/lib/schema-vecka.ts';
import { clock } from './delat.ts';

export type Salprov = {
  forslag: SchemaForslag;
  val: SchemaSaljamforelse;
  onSelect: (plan: SchemaNyttProvPlanering) => void;
  onKeep: () => void;
  stale: boolean;
  disabled: boolean;
};

type Props = {
  conflicts: readonly SchemaNyttProvDatumkonflikt[];
  headingRef?: Ref<HTMLHeadingElement>;
  bookingNames?: ReadonlyMap<string, string>;
  onOpenBooking?: (id: string) => void;
  salprov?: Salprov;
};

const conflictCard = 'min-w-0 rounded-md border border-destructive bg-(--destructive-surface) p-2';

export function Provkonflikter({ conflicts, headingRef, bookingNames, onOpenBooking, salprov }: Props) {
  const heading = useId();
  const [val, setValt] = useState<SchemaNyttProvPlanering | null>(null);
  const valt = val && salprov?.val.alternativ.includes(val) ? val : null;
  if (!conflicts.length) return null;
  const namn = (id: string | null) => salprov?.forslag.rooms.find(s => s.id === id)?.name;
  const fran = salprov && namn(salprov.val.fran);
  const till = valt?.salbyte?.till;
  const valtPass = till && conflicts.flatMap(item => item.pass).find(p => p.tillfallesId === schemaDatumNyckel(till));

  const days = new Map<string, SchemaNyttProvDatumkonflikt[]>();
  for (const conflict of [...conflicts].sort((a, b) => a.datum.localeCompare(b.datum))) {
    const sameDay = days.get(conflict.datum);
    if (sameDay) sameDay.push(conflict);
    else days.set(conflict.datum, [conflict]);
  }

  return <section aria-labelledby={heading} className="min-w-0 space-y-3">
    <h3 id={heading} ref={headingRef} tabIndex={-1} className="font-semibold">{salprov ? 'Salskrock i förslaget' : 'Provkrockar i schemat'}</h3>
    {[...days].map(([date, items]) => <section key={date} aria-label={schemaDateText(date)}
      className="min-w-0 space-y-2 rounded-lg border border-border bg-card p-3">
      <h4 className="font-semibold"><time dateTime={date}>{schemaDateText(date)}</time></h4>
      <ul className="space-y-3">
        {items.map((item, index) => {
          const markering = /krock|clash|overlap/u.test(item.kod) ? 'Krock' : 'Avvikelse';
          const passes = [...item.pass].sort((a, b) => a.datum.localeCompare(b.datum)
            || (a.startMin ?? 1440) - (b.startMin ?? 1440) || a.titel.localeCompare(b.titel, 'sv'));
          const start = Math.max(...passes.map(p => p.startMin ?? 1440)), slut = Math.min(...passes.map(p => p.slutMin ?? 0));
          return <li key={item.kod + '-' + index} className="min-w-0 space-y-2">
            <p className={passes.length ? 'wrap-anywhere text-sm' : conflictCard + ' flex flex-wrap items-baseline gap-2 wrap-anywhere text-sm'}>
              {!passes.length && <Badge variant="destructive">{markering}</Badge>}{fran
                ? start < slut ? `${fran} är dubbelbokad ${clock(start)}–${clock(slut)} (${slut - start} minuter).`
                  : `Passen behöver ${fran} samtidigt när marginalerna räknas med.`
                : item.meddelande}
            </p>
            {passes.length > 0 && <ul aria-label="Pass som krockar" className="grid gap-2 sm:grid-cols-2">
              {passes.map(pass => <li key={pass.tillfallesId ?? pass.id} data-provkonflikt-tillfalle={pass.tillfallesId ?? undefined}
                className={conflictCard + ' space-y-1 wrap-anywhere'}>
                <div className="flex flex-wrap items-baseline gap-2"><Badge variant="destructive">{markering}</Badge><strong>{pass.titel}</strong></div>
                {(pass.datum !== date || pass.startMin !== null) && <p className="text-sm">
                  {pass.datum !== date && <time dateTime={pass.datum}>{schemaDateText(pass.datum)}</time>}
                  {pass.datum !== date && pass.startMin !== null && ' · '}
                  {pass.startMin !== null && <time dateTime={clock(pass.startMin)}>{clock(pass.startMin)}</time>}
                  {pass.startMin !== null && pass.slutMin !== null && <>–<time dateTime={clock(pass.slutMin)}>{clock(pass.slutMin)}</time></>}{fran && ` · ${fran}`}
                </p>}
                {pass.deltagarnamn && <p className="text-sm text-muted-foreground">{pass.deltagarnamn}</p>}
                {pass.originalDatum && pass.originalDatum !== pass.datum && <p className="text-sm">Flyttat från {schemaDateText(pass.originalDatum)}</p>}
                {salprov && <div className="mt-2 flex flex-wrap gap-2">
                  {salprov.val.alternativ.filter(plan => plan.salbyte && schemaDatumNyckel(plan.salbyte.till) === pass.tillfallesId).map(plan => {
                    const sal = plan.salbyte!.till.room, platser = salprov.forslag.villkor.salregister?.salar.find(s => s.id === sal)?.platser;
                    return <Button key={sal} type="button" variant={plan === valt ? 'default' : 'outline'} aria-pressed={plan === valt}
                      disabled={salprov.disabled || salprov.stale} onClick={() => setValt(plan)}>
                      Pröva {namn(sal)}{platser ? ` · ${platser} platser` : ''} · {schemaDateText(pass.datum)}<span className="sr-only"> för {pass.titel}</span>
                    </Button>;
                  })}
                  {!salprov.val.alternativ.some(p => p.salbyte && schemaDatumNyckel(p.salbyte.till) === pass.tillfallesId) &&
                    <p className="text-sm">{salprov.forslag.locks?.some(l => l.lesson === pass.id)
                      ? 'Passet är låst.' : 'Inget kontrollerat salbyte hittades för det här tillfället.'}</p>}
                </div>}
              </li>)}
            </ul>}
            {salprov && <div className="space-y-2 text-sm text-foreground">
              {salprov.stale ? <p role="alert">Utkastet har ändrats. Räkna om för att pröva nya salar.</p>
                : valt && till && valtPass ? <div aria-live="polite" className="space-y-1 rounded-lg border border-border bg-muted p-3">
                  <p className="font-semibold">{valtPass.titel} · {fran} → {namn(till.room)}</p>
                  <p>{schemaDateText(till.date)} · {clock(till.startMin)}–{clock(till.startMin + till.durationMin)}. Datumkontrollen är godkänd.</p>
                  <p>Bara salen för detta tillfälle ändras i förslaget. Alla tider, lås och andra tillfällen ligger kvar.</p>
                  <p>Jämför hela förslaget med ditt sparade schema innan du väljer vad du vill behålla.</p>
                </div> : <p>Prova en ledig sal för ett av passen. Bara det valda tillfället påverkas i förslaget.</p>}
              <div className="flex flex-wrap gap-2">
                {valt && !salprov.stale && <Button type="button" disabled={salprov.disabled} onClick={() => salprov.onSelect(valt)}>Granska förslaget med salbytet</Button>}
                <Button type="button" variant="outline" disabled={salprov.disabled} onClick={salprov.onKeep}>Behåll nuvarande schema</Button>
              </div>
            </div>}
            {onOpenBooking && item.bokningIds.length > 0 && <div className="flex flex-wrap gap-2">
              {item.bokningIds.map((id, i) => <Button key={id} type="button" variant="outline"
                className="h-auto min-h-(--control-height) max-w-full whitespace-normal text-left" onClick={() => onOpenBooking(id)}>
                Öppna {bookingNames?.get(id) ?? (item.bokningIds.length > 1 ? `provbokning ${i + 1}` : 'provbokningen')}
              </Button>)}
            </div>}
          </li>;
        })}
      </ul>
    </section>)}
  </section>;
}
