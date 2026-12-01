// Veckorutnätet med syntetiska lager (05.2-SM-YTA): fält, nedtoning och band ritas från fixturen, inte från villkor.
import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Provkonflikter } from '../../app/schema/provkonflikter';
import { Vecka, Teckenforklaring, type SchemaVeckoprov } from '../../app/schema/vecka';
import type { SchemaForslag } from '../../lib/schema-contract';
import type { SchemaNyttProvDatumkonflikt } from '../../lib/schema-nytt-prov';
import type { SchemaBand, SchemaDimmed, SchemaOverlay } from '../../lib/schema-utkast';
import type { SchemaVeckaVal } from '../../lib/schema-vecka';
import data from '../schema-fixture';
import '../../app/globals.css';
import '../../app/schema.css';

const forslag = data as unknown as SchemaForslag;
const klass = forslag.classes[0].id;
const lessons = forslag.lessons.filter(l => l.day !== null && l.classIds.includes(klass) && (l.term === null || l.term === 'ht'));
const overlays: SchemaOverlay[] = [
  { day: 0, startMin: 480, endMin: 720, kind: 'sparrad', label: 'Spärrad · Klass 1 · 08:00–12:00', sourceId: 'egna:0' },
  ...[0, 1, 2, 3, 4].map(day => ({ day, startMin: 660, endMin: 780, kind: 'lunch' as const, label: 'Lunch', sourceId: 'lunch' })),
];
const dimmed: SchemaDimmed[] = [{ day: 4, startMin: 900, endMin: 990 }];
const bands: SchemaBand[] = [
  { lesson: 'pass-19', side: 'fore', minutes: 10, label: 'Omklädning 10 min' },
  { lesson: 'pass-19', side: 'efter', minutes: 15, label: 'Dusch 15 min' },
  { lesson: 'pass-13', side: 'efter', minutes: 10, label: 'Restid 10 min', kind: 'restid' },
];
const flagged = new Set(['pass-7']);
const noop = () => {};
const prov: SchemaVeckoprov[] = [
  { id: 'prov-1', namn: 'Delprov A', datum: '2026-11-09', startMin: 450, slutMin: 540, detail: 'Klass 1 · Ateljén' },
  { id: 'prov-2', namn: 'Delprov B', datum: '2026-11-16', startMin: 420, slutMin: 600 },
];
const provkonflikt: SchemaNyttProvDatumkonflikt[] = [
  { datum: '2026-11-18', kod: 'room_clash', meddelande: 'Provsalen är upptagen i det nya förslaget.', bokningIds: [], pass: [] },
  { datum: '2026-11-16', kod: 'room_clash', meddelande: 'Provsal A är dubbelbokad.', bokningIds: ['prov-2'],
    pass: [{ id: 'pass-36', titel: lessons.find(l => l.id === 'pass-36')!.title, deltagarnamn: 'Klass 1',
      datum: '2026-11-16', startMin: 540, slutMin: 585, originalDatum: '2026-11-16', tillfallesId: 'pass-36@2026-11-16' }] },
];
function Preview() {
  const query = new URLSearchParams(location.search), mode = query.get('prov');
  const conflictHeading = useRef<HTMLHeadingElement>(null);
  const [booking, setBooking] = useState('');
  const review = query.has('provhinder');
  const shown = query.get('lager') !== 'nej' ? { overlays, bands, dimmed } : {};
  const visning: SchemaVeckaVal | undefined = mode === 'vecka' || mode === 'intervall' || mode === 'grundschema'
    ? { mode, monday: '2026-11-09', from: '2026-11-09', to: '2026-11-09' } : undefined;
  return <section className="valplan-workspace schema-workspace">
    {review && <div>
      <button type="button" onClick={() => conflictHeading.current?.focus()}>Gå till provkrockar</button>
      <Provkonflikter conflicts={provkonflikt} headingRef={conflictHeading} bookingNames={new Map(prov.map(p => [p.id, p.namn]))} onOpenBooking={setBooking}/>
      {booking && <output>Öppnad provbokning {booking}</output>}
    </div>}
    <Vecka days={forslag.days} lessons={lessons} picked="pass-34" drop={null} flagged={flagged} disabled={false} length={l => l.durationMin} detail={() => 'Provlärare'} onGrab={noop} onPick={noop}
      kalender={forslag.time.calendar} visning={visning} prov={visning ? prov : undefined} {...shown}/>
    <Teckenforklaring lessons={lessons} picked="pass-34" flagged={flagged} {...shown}/>
  </section>;
}
createRoot(document.getElementById('root')!).render(<main style={{ padding: 16 }}><Preview/></main>);
