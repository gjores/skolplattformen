'use client';

import { useId, type Ref } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { SchemaNyttProvDatumkonflikt } from '@/lib/schema-nytt-prov.ts';
import { schemaDateText } from '@/lib/schema-vecka.ts';
import { clock } from './delat.ts';

type Props = {
  conflicts: readonly SchemaNyttProvDatumkonflikt[];
  headingRef?: Ref<HTMLHeadingElement>;
  bookingNames?: ReadonlyMap<string, string>;
  onOpenBooking?: (id: string) => void;
};

const conflictCard = 'min-w-0 rounded-md border border-destructive bg-(--destructive-surface) p-2';

export function Provkonflikter({ conflicts, headingRef, bookingNames, onOpenBooking }: Props) {
  const heading = useId();
  if (!conflicts.length) return null;

  const days = new Map<string, SchemaNyttProvDatumkonflikt[]>();
  for (const conflict of [...conflicts].sort((a, b) => a.datum.localeCompare(b.datum))) {
    const sameDay = days.get(conflict.datum);
    if (sameDay) sameDay.push(conflict);
    else days.set(conflict.datum, [conflict]);
  }

  return <section aria-labelledby={heading} className="min-w-0 space-y-3">
    <h3 id={heading} ref={headingRef} tabIndex={-1} className="font-semibold">Provkrockar i schemat</h3>
    {[...days].map(([date, items]) => <section key={date} aria-label={schemaDateText(date)}
      className="min-w-0 space-y-2 rounded-lg border border-border bg-card p-3">
      <h4 className="font-semibold"><time dateTime={date}>{schemaDateText(date)}</time></h4>
      <ul className="space-y-3">
        {items.map((item, index) => {
          const markering = /krock|clash|overlap/u.test(item.kod) ? 'Krock' : 'Avvikelse';
          const passes = [...item.pass].sort((a, b) => a.datum.localeCompare(b.datum)
            || (a.startMin ?? 1440) - (b.startMin ?? 1440) || a.titel.localeCompare(b.titel, 'sv'));
          return <li key={item.kod + '-' + index} className="min-w-0 space-y-2">
            <p className={passes.length ? 'wrap-anywhere text-sm' : conflictCard + ' flex flex-wrap items-baseline gap-2 wrap-anywhere text-sm'}>
              {!passes.length && <Badge variant="destructive">{markering}</Badge>}{item.meddelande}
            </p>
            {passes.length > 0 && <ul aria-label="Pass som krockar" className="grid gap-2 sm:grid-cols-2">
              {passes.map(pass => <li key={pass.tillfallesId ?? pass.id} data-provkonflikt-tillfalle={pass.tillfallesId ?? undefined}
                className={conflictCard + ' space-y-1 wrap-anywhere'}>
                <div className="flex flex-wrap items-baseline gap-2"><Badge variant="destructive">{markering}</Badge><strong>{pass.titel}</strong></div>
                {(pass.datum !== date || pass.startMin !== null) && <p className="text-sm">
                  {pass.datum !== date && <time dateTime={pass.datum}>{schemaDateText(pass.datum)}</time>}
                  {pass.datum !== date && pass.startMin !== null && ' · '}
                  {pass.startMin !== null && <time dateTime={clock(pass.startMin)}>{clock(pass.startMin)}</time>}
                  {pass.startMin !== null && pass.slutMin !== null && <>–<time dateTime={clock(pass.slutMin)}>{clock(pass.slutMin)}</time></>}
                </p>}
                {pass.deltagarnamn && <p className="text-sm text-muted-foreground">{pass.deltagarnamn}</p>}
              </li>)}
            </ul>}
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
