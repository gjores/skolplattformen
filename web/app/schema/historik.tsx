'use client';
import { useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { ArrowRightIcon, HistoryIcon, RefreshCwIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { api, ApiError } from '@/lib/server-client.ts';
import { clock } from './delat.ts';
import { schemaDayHeading } from '@/lib/schema-vecka.ts';
import { previousTimes, type HistoryReport, type HistoryRequest, type HistoryRow, type HistorySlot, type PriorPasses } from '@/lib/schema-historik.ts';
import type { SchemaDatumAndring, SchemaDatumNyckel } from '@/lib/schema-datum.ts';

const period = { ht: 'HT', vt: 'VT', lasar: 'Helår' };
const labels = { moved: 'Ändrad tid', room: 'Salbyte', removed: 'Borttagna', new: 'Tillkomna', other: 'Övriga ändringar' };
const stamp = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Stockholm' });
const describe = (slot: HistorySlot) => [slot.title, ...slot.classes, ...slot.teachers, slot.roomName, slot.on].join(' ').toLocaleLowerCase('sv');
const title = (slot: HistorySlot) => [slot.title, ...slot.classes].join(' · ');
const perPage = 10;
type Change = { from: HistorySlot; to: SchemaDatumAndring };
type Preview = { changes: Change[]; overrides: SchemaDatumAndring[]; selection: PriorPasses; commandId: string };
export type HistoryPanel = { preview: (selection: PriorPasses) => void; refresh: () => void };
type Props = {
  ref: Ref<HistoryPanel>; request: Omit<HistoryRequest, 'compareRevision'>; overrides: SchemaDatumAndring[];
  disabled: boolean; editable: boolean; onOpen: (key: SchemaDatumNyckel) => void;
  onCheck: (changes: Change[], overrides: SchemaDatumAndring[], commandId?: string) => Promise<void>;
  onSessionLost: () => void; onReload: () => void;
};

function Time({ slot }: { slot: HistorySlot | null }) {
  if (!slot) return <span className="text-muted-foreground">Inget pass</span>;
  return <div className="min-w-0">
    <p>{schemaDayHeading(slot.on)} · {clock(slot.startMin)}–{clock(slot.startMin + slot.duration)}</p>
    <p className="text-muted-foreground wrap-anywhere">{[slot.roomName ?? 'Utan sal', ...slot.teachers, ...(slot.locked ? ['Låst'] : [])].join(' · ')}</p>
  </div>;
}

function Comparison({ report, disabled, onOpen, onTry }: {
  report: HistoryReport; disabled: boolean; onOpen: Props['onOpen']; onTry: (selection: PriorPasses) => void;
}) {
  const [filter, setFilter] = useState(''), [search, setSearch] = useState(''), [page, setPage] = useState(0);
  const [day, setDay] = useState('');
  const searchId = useId(), dayHeading = useRef<HTMLHeadingElement>(null);
  const query = search.trim().toLocaleLowerCase('sv');
  const changes = useMemo(() => report.rows.filter(row => row.kind !== 'same'), [report]);
  const counts = useMemo(() => {
    const totals = { moved: 0, room: 0, removed: 0, new: 0, other: 0 };
    for (const row of changes) if (row.kind !== 'same') totals[row.kind]++;
    return totals;
  }, [changes]);
  const matches = (slot: HistorySlot | null) => !!slot && (!query || describe(slot).includes(query));
  const rows = changes.filter(r => (!filter || r.kind === filter) && (matches(r.before) || matches(r.after)));
  const start = page * perPage;
  const previous = report.compareRevision ? 'Version ' + report.compareRevision : 'Publicerat';
  const after = 'Utkast ' + report.expectedRevision;
  const uncovered = (report.period === 'lasar' ? ['ht', 'vt'] as const : [report.period]).filter(t => !report.references.some(r => r.terms.includes(t)));
  function dayList(side: 'before' | 'after') {
    const slots = report.rows.map(r => r[side]).filter((s): s is HistorySlot => !!s && s.on === day && matches(s)).sort((a, b) => a.startMin - b.startMin);
    return <div className="min-w-0">
      <h5 className="font-medium">{side === 'before' ? previous : after} · {slots.length} pass</h5>
      <ul className="divide-y divide-border">{slots.map(s => <li key={s.lessonId + s.originalOn} className="py-2">
        <p className="font-medium wrap-anywhere">{title(s)}</p><Time slot={s} />
      </li>)}</ul>
    </div>;
  }
  function changeRow(row: HistoryRow, i: number) {
    const { before, after: slot, kind } = row;
    if (kind === 'same') return null;
    const source = before && report.references.find(r => r.terms.includes(before.term));
    const subject = title(slot ?? before!);
    const lengthChange = !!before && !!slot && before.duration !== slot.duration;
    const canTryTime = kind === 'moved' && !lengthChange && !report.activities && !!before && !!slot?.editable
      && slot.originalOn === before.originalOn && JSON.stringify(slot.classes) === JSON.stringify(before.classes);
    return <li key={i} className="grid gap-2 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="status-badge">{labels[kind]}</span><span className="font-medium wrap-anywhere">{subject}</span>
        {before && slot && title(before) !== subject && <span>Tidigare {title(before)}</span>}
      </div>
      <div className="grid gap-2 md:grid-cols-[1fr_auto_1fr] md:items-center">
        <div><p className="text-muted-foreground">{previous}</p><Time slot={before}/></div>
        <ArrowRightIcon className="hidden size-4 md:block" aria-hidden="true"/>
        <div><p className="text-muted-foreground">{after}</p><Time slot={slot}/></div>
      </div>
      {lengthChange && <p className="text-muted-foreground">Passlängden har ändrats från {before!.duration} till {slot!.duration} minuter. Kontrollera undervisningstiden för terminen.</p>}
      <div className="flex flex-wrap gap-2">
        {slot && <Button type="button" variant="outline" disabled={disabled} onClick={() => onOpen({ lesson: slot.lessonId, originalDate: slot.originalOn })}>Visa i utkastet</Button>}
        {canTryTime && before && source?.publicationId && <Button type="button" variant="outline" disabled={disabled || report.stale}
          onClick={() => onTry({ passes: [before], published: { ...source, publicationId: source.publicationId! } })}>Pröva tidigare tid</Button>}
        {[...new Set([before?.on, slot?.on])].map(date => date && <Button key={date} type="button" variant="ghost" onClick={() => { setDay(date); requestAnimationFrame(() => dayHeading.current?.focus()); }}>Jämför dagen {date}</Button>)}
      </div>
    </li>;
  }
  return <div className="grid min-w-0 gap-3 text-sm">
    <div className="flex flex-wrap gap-2">
      {report.references.map(r => <span className="status-badge" key={r.terms.join()}>{r.terms.map(t => period[t]).join(' + ')} · {r.publicationId ? 'Publicerat' : 'Sparat'} {r.revision} ({period[r.period]})</span>)}
      {uncovered.map(term => <span className="status-badge" key={term}>{period[term]} · Ingen publicering</span>)}
    </div>
    {report.stale && <p className="validation-warning">Underlaget har ändrats. Jämförelsen gäller senast sparade versioner. Kontrollera underlaget innan du ändrar pass.</p>}
    {report.conditionsChanged && <p>Schemavillkoren skiljer sig mellan versionerna.</p>}
    {report.activities && <p>Daterade aktiviteter finns. Listan visar deras påverkan på passens placeringar. Granska själva aktiviteterna under Förbered.</p>}
    {report.unavailable ? <p className="validation-warning">Kalendern saknas i en av versionerna. Det går inte att jämföra datum.</p> : <>
      <p>Jämförelsen gäller sparade lektionspass. Kontrollera provbokningar och elevernas deltagande separat under Granska.</p>
      {!changes.length ? <p className="font-medium">Inga ändrade lektionspass.</p> : <>
        <div className="flex flex-wrap gap-1">
          {[['', 'Alla ändringar', changes.length], ...Object.entries(labels).map(([k, label]) => [k, label, counts[k as keyof typeof counts]])].map(([key, label, count]) =>
            Number(count) > 0 && <Button type="button" key={key} variant={filter === key ? 'secondary' : 'outline'} aria-pressed={filter === key}
              onClick={() => { setFilter(String(key)); setPage(0); }}>{label} {count}</Button>)}
        </div>
        <label className="grid gap-1" htmlFor={searchId}>Sök i passen
          <Input id={searchId} type="search" value={search} placeholder="Ämne, klass, lärare, sal eller datum" onChange={event => { setSearch(event.target.value); setPage(0); }}/>
        </label>
        {day && <section className="grid gap-3 rounded-lg border border-border bg-muted/30 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="section-heading scroll-mt-32" tabIndex={-1} ref={dayHeading}>{schemaDayHeading(day)}{query && ' · sökningen gäller även här'}</h4>
            <Button type="button" variant="outline" onClick={() => setDay('')}>Stäng dagen</Button></div>
          <div className="grid gap-4 md:grid-cols-2">{dayList('before')}{dayList('after')}</div>
        </section>}
        {rows.length ? <ul className="divide-y divide-border rounded-lg border border-border">{rows.slice(start, start + perPage).map(changeRow)}</ul> : <p>Inga ändringar matchar sökningen.</p>}
        {rows.length > perPage && <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>Föregående</Button>
          <output>{start + 1}–{Math.min(start + perPage, rows.length)} av {rows.length}</output>
          <Button type="button" variant="outline" disabled={start + perPage >= rows.length} onClick={() => setPage(page + 1)}>Nästa</Button>
        </div>}
      </>}
    </>}
  </div>;
}

export function SchemaHistorik({ ref, request, overrides, disabled, editable, onOpen, onCheck, onSessionLost, onReload }: Props) {
  const [report, setReport] = useState<HistoryReport | null>(null), [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [open, setOpen] = useState(false);
  const pending = useRef<AbortController | null>(null), heading = useRef<HTMLHeadingElement>(null);
  const loading = busy || disabled;
  useEffect(() => () => pending.current?.abort(), []);
  async function load(compareRevision: number, selection?: PriorPasses, save?: Preview) {
    pending.current?.abort();
    const control = new AbortController();
    pending.current = control;
    setOpen(true); setBusy(true); setError(''); setPreview(null); setReport(null);
    if (selection) heading.current?.focus();
    try {
      const input = { ...request, compareRevision };
      const result = await api.post<HistoryReport>('/api/schema/utkast/historik', input, control.signal);
      if (control.signal.aborted) return;
      if (!result || Object.entries(input).some(([k, v]) => result[k as keyof HistoryRequest] !== v)
        || !Array.isArray(result.rows) || !Array.isArray(result.references) || !Array.isArray(result.versions)) throw new Error();
      setReport(result);
      if (selection) {
        const next = previousTimes(result, selection, overrides);
        if (!next.changes) { setError(next.error); return; }
        if (save && JSON.stringify(next.changes) !== JSON.stringify(save.changes)) { setError('Förslaget har ändrats. Pröva tiderna igen.'); return; }
        try { await onCheck(next.changes, next.overrides, save?.commandId); }
        catch (caught) {
          if (caught instanceof ApiError) throw caught;
          setError(caught instanceof Error ? caught.message : 'Tiderna kunde inte kontrolleras.'); return;
        }
        if (!save && !control.signal.aborted) setPreview({ ...next, selection, commandId: crypto.randomUUID() });
      }
    } catch (caught) {
      if (control.signal.aborted) return;
      if (caught instanceof ApiError && caught.status === 401) { onSessionLost(); return; }
      setError(caught instanceof ApiError && caught.status === 409 ? 'En nyare version finns. Läs in schemat och jämför igen.'
        : 'Det gick inte att kontrollera versionerna. Läs in schemat och försök igen.');
    } finally { if (!control.signal.aborted) setBusy(false); }
  }
  useImperativeHandle(ref, () => ({ preview: selection => void load(0, selection), refresh: () => { if (open) void load(0); } }));
  return <section className="grid min-w-0 gap-3 rounded-lg border border-border bg-card p-4" aria-label="Versionshistorik">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="section-heading flex scroll-mt-32 items-center gap-2" tabIndex={-1} ref={heading}><HistoryIcon className="size-5" aria-hidden="true"/>Utkast {request.expectedRevision} · Versionshistorik</h2>
      <Button type="button" variant="outline" disabled={loading} aria-expanded={open} onClick={() => open ? setOpen(false) : void load(0)}>{open ? 'Stäng jämförelsen' : 'Jämför versioner'}</Button>
    </div>
    {open && <>
      {busy && <output>Kontrollerar versioner och berörda tillfällen…</output>}
      {error && <div className="validation-warning flex flex-wrap items-center justify-between gap-2"><p role="alert">{error}</p>
        <Button type="button" variant="outline" disabled={loading} onClick={onReload}>Läs in schemat igen</Button></div>}
      {preview && <section className="grid gap-3 rounded-lg border border-border bg-muted/30 p-3">
        <h3 className="section-heading">Tidigare tid fungerar för {preview.changes.length} {preview.changes.length === 1 ? 'tillfälle' : 'tillfällen'}</h3>
        <p>Samma sal, lärare och längd som i utkastet. Elevens deltagande kontrolleras igen före publicering.</p>
        <ul className="max-h-64 divide-y divide-border overflow-y-auto text-sm">{preview.changes.map(({ from, to }) => <li className="py-2" key={from.lessonId + from.originalOn}>
          {title(from)} · {from.on} {clock(from.startMin)} → {to.date} {clock(to.startMin)} · {from.roomName ?? 'Utan sal'}
        </li>)}</ul>
        <div className="flex flex-wrap gap-2"><Button type="button" disabled={loading || !editable} onClick={() => void load(0, preview.selection, preview)}>Spara {preview.changes.length} {preview.changes.length === 1 ? 'tillfälle' : 'tillfällen'} i utkastet</Button>
          <Button type="button" variant="outline" disabled={loading} onClick={() => setPreview(null)}>Behåll utkastet</Button></div>
      </section>}
      {report && !preview && <>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid min-w-0 gap-1 text-sm">Jämför med
            <NativeSelect className="min-h-11" value={report.compareRevision} disabled={loading} onChange={e => void load(Number(e.target.value))}>
              <option value="0">Gällande publicering per termin</option>
              {report.versions.slice(1).map(v => <option key={v.revision} value={v.revision}>Version {v.revision} · {stamp.format(new Date(v.savedAt))}{v.publishedAt ? ' · Publicerad' : ''}</option>)}
            </NativeSelect>
          </label>
          <Button type="button" variant="ghost" disabled={loading} onClick={() => void load(report.compareRevision)}><RefreshCwIcon aria-hidden="true"/>Uppdatera</Button>
        </div>
        <Comparison report={report} disabled={loading || !editable} onOpen={onOpen} onTry={selection => void load(0, selection)}/>
      </>}
    </>}
  </section>;
}
