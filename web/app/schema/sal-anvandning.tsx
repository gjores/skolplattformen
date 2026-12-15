'use client';
import { useId, useMemo, useState } from 'react';
import { DoorOpenIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { Input } from '@/components/ui/input';
import { lampligaSalar, type SchemaSalregister } from '@/lib/schema-salregister.ts';
import { saltabellRader } from '@/lib/schema-saltabell.ts';
import { schemaDateradAktivitetsvecka, type SchemaDateradAktivitet } from '@/lib/schema-daterad-aktivitet.ts';
import { schemaDatumTermTillaten, type SchemaDatumAndring, type SchemaDatumNyckel } from '@/lib/schema-datum.ts';
import type { SchemaForslag, SchemaVillkor } from '@/lib/schema-contract.ts';
import { schemaDayHeading } from '@/lib/schema-vecka.ts';
import { clock } from './delat.ts';

type Props = {
  source: SchemaForslag; register: SchemaSalregister; rules: SchemaVillkor; schedule: SchemaForslag | null;
  dates: SchemaDatumAndring[]; activities: SchemaDateradAktivitet[]; exams: Set<string>; examsReady: boolean; disabled: boolean;
  onNeed?: (ref: string) => void;
  onOpen: (key: SchemaDatumNyckel) => void;
};

export function SalAnvandning(props: Props) {
  const [open, setOpen] = useState(false);
  return <details className="min-w-0 rounded-lg border border-border bg-card p-4" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer font-semibold"><DoorOpenIcon className="mr-2 inline size-5" aria-hidden="true"/>Var kan salen användas?</summary>
    {open && <SalensPass {...props}/>}
  </details>;
}

function SalensPass({ source, register, rules, schedule, dates, activities, exams, examsReady, disabled, onNeed, onOpen }: Props) {
  const searchId = useId();
  const [chosen, setChosen] = useState(''), [filter, setFilter] = useState(''), [selectedDate, setSelectedDate] = useState('');
  const room = register.salar.find(s => s.id === chosen) ?? register.salar.at(-1)!;
  const rows = useMemo(() => saltabellRader(source, rules).map(row => {
    const fit = row.behov && lampligaSalar(register, row.behov, row.elever).rader.find(r => r.sal.id === room.id);
    const reason = !row.behov ? 'Salbehov saknas.' : !fit ? 'Behöver ingen sal.' : !fit.lamplig ? fit.skal.join(' ')
      : fit.kapacitet === 'okand' ? 'Kontrollera antalet platser och elever.' : null;
    return { ...row, reason };
  }), [source, register, rules, room.id]);
  const days = schedule?.time.calendar?.days.filter(d => d.schoolDay && schemaDatumTermTillaten(schedule.period, d.term)) ?? [];
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' });
  const date = days.find(d => d.date === selectedDate)?.date ?? days.find(d => d.date >= today)?.date ?? days[0]?.date;
  const slots = schedule && date ? schemaDateradAktivitetsvecka(schedule, { mode: 'intervall', from: date, to: date, monday: '' }, dates, activities) : [];
  const inRoom = slots.filter(o => o.lesson.roomId === room.id);
  const filtered = rows.filter(row => (row.title + ' ' + row.grupp).toLocaleLowerCase('sv').includes(filter.trim().toLocaleLowerCase('sv')));
  const suitable = filtered.filter(row => !row.reason);
  const excluded = filtered.filter(row => row.reason);
  return <div className="grid min-w-0 gap-3 pt-3">
    <div className="flex flex-wrap items-end gap-3 text-sm">
      <label className="grid gap-1">Sal att undersöka
        <NativeSelect className="min-h-11" value={room.id} onChange={e => setChosen(e.target.value)}>
          {register.salar.map(s => <option key={s.id} value={s.id}>{s.name} · {s.platser ? s.platser + ' platser' : 'antal platser saknas'}</option>)}
        </NativeSelect>
      </label>
      {!!days.length && <label className="grid gap-1">Undervisningsdag
        <NativeSelect className="min-h-11" value={date} onChange={e => setSelectedDate(e.target.value)}>
          {days.map(d => <option key={d.date} value={d.date}>{schemaDayHeading(d.date)} {d.date.slice(0, 4)}</option>)}
        </NativeSelect>
      </label>}
      <label className="grid min-w-0 flex-1 gap-1" htmlFor={searchId}>Sök undervisning<Input id={searchId} type="search" value={filter} onChange={e => setFilter(e.target.value)} placeholder="Ämne eller klass"/></label>
    </div>
    <p className="text-sm">{[room.typ || 'Saltyp saknas', ...room.utrustning].join(' · ')}. {date ? !examsReady ? 'Läs in provplanen under Förbered innan du prövar ett salbyte.' : 'Öppna ett pass och välj Pröva salbyte för att kontrollera tiden och övriga villkor.' : 'Kontrollera aktuellt schema under Granska för att se enskilda dagar.'}</p>
    {date && <p className="rounded-lg bg-muted p-3 text-sm"><strong>{room.name} · {schemaDayHeading(date)}</strong> · {inRoom.length ? inRoom.map(o =>
      clock(o.lesson.startMin!) + '–' + clock(o.lesson.startMin! + o.length) + ' ' + o.lesson.title).join(', ') : 'Inga lektionspass i salen i utkastet.'}
      {exams.has(date) && ' Det finns prov den här dagen. Kontrollera provbokningarna separat.'}
      {activities.some(a => a.date === date) && ' Kontrollera även dagens aktiviteter.'}</p>}
    <div className="grid min-w-0 gap-4 text-sm lg:grid-cols-2">
      {[suitable, excluded].map((group, i) => <div key={i} className="min-w-0">
        <h4 className="font-semibold">{i ? 'Hinder och uppgifter att kontrollera' : 'Uppfyller salbehovet'} · {group.length}</h4>
        <ul className="max-h-72 divide-y divide-border overflow-y-auto">
          {group.map(row => <li key={row.ref} className="grid gap-1 py-2">
            <p className="wrap-anywhere">{[row.title, row.grupp, row.elever !== null && row.elever + ' elever'].filter(Boolean).join(' · ')}</p>
            {row.reason ? <div className="space-y-1"><p className="text-muted-foreground">{row.reason}</p>
              {onNeed && <Button type="button" variant="outline" disabled={disabled} onClick={() => onNeed(row.ref)}>Öppna salbehovet<span className="sr-only"> för {row.title} {row.grupp}</span></Button>}</div> : <div className="flex flex-wrap gap-2">
              {slots.filter(o => o.lesson.sal?.undervisning === row.ref && o.lesson.roomId !== room.id).map(o =>
                <Button key={o.key} type="button" variant="outline" disabled={disabled} onClick={() => onOpen({ lesson: o.lesson.id, originalDate: o.originalDate })}>
                  Visa pass {clock(o.lesson.startMin!)} · {date && schemaDayHeading(date)}<span className="sr-only"> · {row.title} {row.grupp}</span>
                </Button>)}
            </div>}
          </li>)}
        </ul>
      </div>)}
    </div>
  </div>;
}
