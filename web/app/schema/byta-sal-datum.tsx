'use client';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { SchemaForslag, SchemaKontrollRequest } from '@/lib/schema-contract.ts';
import type { SchemaDatumAndring, SchemaDatumTillfalle } from '@/lib/schema-datum.ts';
import { schemaDateText, schemaWeekday } from '@/lib/schema-vecka.ts';
import { clock } from './delat.ts';
import { useSalSok } from './use-sal-sok.ts';

export function BytaSalDatum({ occurrence: o, forslag, scope, datedOverrides, reserved, busy, onSelect, onSessionLost, active, onActive }: {
  occurrence: SchemaDatumTillfalle; forslag: SchemaForslag; scope: SchemaKontrollRequest;
  datedOverrides: SchemaDatumAndring[]; reserved: string[]; busy: boolean; active: boolean; onActive: (on: boolean) => void;
  onSelect: (change: SchemaDatumAndring, fingerprint: string) => void; onSessionLost: () => void;
}) {
  const [val, setVal] = useState('');
  const startMin = o.lesson.startMin!;
  const { search, stale, run, cancel } = useSalSok({ ...scope, lesson: o.lesson.id, datedOverrides,
    datedTarget: { date: o.date, originalDate: o.originalDate }, target: { day: schemaWeekday(o.date), startMin } }, forslag.rooms, onSessionLost);
  const resultat = active && !stale && search?.result, from = forslag.rooms.find(s => s.id === o.lesson.roomId);
  const register = forslag.villkor.salregister;
  const platser = (id: string) => register?.salar.find(sal => sal.id === id)?.platser;
  const lista = resultat ? resultat.rooms.filter(sal => sal.status === 'ledig' && sal.id !== o.lesson.roomId && !reserved.includes(sal.id)
    && (!register || platser(sal.id) != null && platser(sal.id)! >= (o.lesson.sal?.elever ?? 0))) : [];
  const vald = lista.find(s => s.id === val);
  return <section className="space-y-2 rounded-lg border border-border bg-muted p-3" aria-label="Byt bara sal">
    <p className="font-semibold">{schemaDateText(o.date)} · {clock(startMin)}–{clock(startMin + o.length)} · {from?.name ?? 'Ingen sal'}</p>
    <p className="text-sm">Behåll tiden och pröva en annan sal för bara det här tillfället.</p>
    {!search?.loading && !resultat && <Button type="button" variant="outline" disabled={busy} onClick={() => { setVal(''); onActive(true); void run(); }}>
      {active && search ? 'Pröva igen' : 'Pröva salbyte'}
    </Button>}
    {!stale && search?.loading && <div className="flex flex-wrap items-center gap-2"><output>Kontrollerar salar…</output>
      <Button type="button" variant="outline" onClick={() => { cancel(); onActive(false); }}>Avbryt sökningen</Button></div>}
    {active && stale && <p role="alert">Schemat har ändrats. Pröva salbytet igen.</p>}
    {active && !stale && search?.error && <p role="alert">{search.error}</p>}
    {resultat && <>
      {!lista.length && <output>Ingen annan sal klarade kontrollen för den valda tiden.</output>}
      {resultat.timedOut && <p>Kontrollen hann inte pröva alla salar.</p>}
      <div className="flex flex-wrap gap-2">
        {lista.map(sal => <Button key={sal.id} type="button" variant={vald?.id === sal.id ? 'default' : 'outline'}
          disabled={busy} aria-pressed={vald?.id === sal.id} onClick={() => setVal(sal.id)}>
          {sal.name}{platser(sal.id) ? ' · ' + platser(sal.id) + ' platser' : ''}
        </Button>)}
      </div>
      {vald && <div className="space-y-2">
        <output className="block"><strong>{from?.name ?? 'Ingen sal'} → {vald.name}</strong>. Övriga tillfällen, lärare och undervisningstid ligger kvar.</output>
        <Button type="button" disabled={busy} onClick={() => onSelect({ lesson: o.lesson.id, originalDate: o.originalDate,
          date: o.date, startMin, durationMin: o.length, room: vald.id }, resultat.fingerprint)}>Spara salbytet i utkastet</Button>
      </div>}
    </>}
    {active && !search?.loading && <Button type="button" variant="ghost" disabled={busy} onClick={() => { setVal(''); cancel(); onActive(false); }}>Avstå från salbytet</Button>}
  </section>;
}
