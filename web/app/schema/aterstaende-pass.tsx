'use client';

import { useId, useMemo, useState } from 'react';
import { Button, buttonVariants } from '@/components/ui/button';
import type { SchemaPublicationBaseline, SchemaPublicationContinuity, SchemaPublicationLoss, SchemaPublicationPass, SchemaPublicationScope, SchemaPupilDay } from '@/lib/schema-publication-contract.ts';
import { schemaDayHeading, schemaDateText } from '@/lib/schema-vecka.ts';

export type PreviewPrevious = (passes: SchemaPublicationPass[], published: SchemaPublicationBaseline) => void;

const time = (minute: number) => [Math.floor(minute / 60), minute % 60].map(n => String(n).padStart(2, '0')).join(':');
const monthName = new Intl.DateTimeFormat('sv-SE', { month: 'short', timeZone: 'UTC' });
const termLabel = (t: 'vt' | 'ht', year: number) => t === 'ht' ? 'HT ' + year : 'VT ' + (year + 1);
const lossLabels = { lost: 'Alla återstående pass försvinner', partial: 'Färre pass i utkastet', review: 'Jämförelsen behöver kontrolleras' };

function groupedLosses(losses: SchemaPublicationLoss[]) {
  const groups = new Map<string, SchemaPublicationLoss[]>();
  for (const loss of losses) {
    // Gruppera bara samma tillfällen i båda versionerna. Sena elever kan ha färre kvar.
    const key = JSON.stringify([loss.reason, loss.term, loss.groupId, loss.label, loss.before, loss.after]);
    const prior = groups.get(key);
    if (prior) prior.push(loss);
    else groups.set(key, [loss]);
  }
  return [...groups.values()];
}

function MonthCounts({ loss, published, revision }: { loss: SchemaPublicationLoss; published: number; revision: number }) {
  const months = [...new Set([...loss.before, ...loss.after].map(p => p.on.slice(0, 7)))].sort();
  return <div className="min-w-0 overflow-x-auto">
    <table className="w-full text-center text-sm tabular-nums" aria-label="Återstående ämnespass per månad">
      <thead><tr><th scope="col" className="text-left font-medium">Version</th>
        {months.map(m => <th scope="col" key={m} className="px-2 py-1 font-normal text-muted-foreground capitalize">
          {monthName.format(new Date(m + '-01T00:00:00Z'))}
        </th>)}
        <th scope="col" className="pl-2 text-right font-medium">Totalt</th>
      </tr></thead>
      <tbody>{[loss.before, loss.after].map((passes, i) =>
        <tr key={i}>
          <th scope="row" className="py-2 pr-2 text-left font-medium">{i ? 'Utkast ' + revision : 'Publicerat ' + published}</th>
          {months.map(m => {
            const count = passes.filter(p => p.on.startsWith(m)).length;
            const classes = !i ? 'bg-(--success-surface) text-(--success-foreground)' :
              loss.reason === 'lost' ? 'border border-dashed border-destructive bg-(--destructive-surface) text-destructive' : 'bg-muted';
            return <td key={m} className="p-1"><span className={'block rounded-md px-2 py-1.5 ' + classes}>{count}</span></td>;
          })}
          <td className="whitespace-nowrap pl-2 text-right font-semibold">{passes.length} pass</td>
        </tr>)}</tbody>
    </table>
  </div>;
}

function PupilDay({ day, on, example }: { day: SchemaPupilDay; on: string; example?: string }) {
  return <details className={example ? 'rounded-lg border border-border p-3 text-sm' : 'min-w-0'}>
    <summary className="cursor-pointer py-3 text-primary">{example
      ? 'Förhandsvisa första ändrade elevdagen · ' + example + ' · ' + schemaDayHeading(on)
      : 'Visa elevens ämnespass den ' + schemaDateText(on)}</summary>
    <div className="grid gap-3 sm:grid-cols-2">
      {[false, true].map(proposed => {
        const items = day.filter(p => p.proposed === proposed).sort((a, b) => a.startMin - b.startMin);
        return <div key={String(proposed)} className="grid min-w-0 content-start gap-1 wrap-anywhere">
          <p className="font-semibold">{proposed ? 'Utkast' : 'Publicerat'}</p>
          {items.length ? items.map((p, index) => {
            const changed = !day.some(other => other.proposed !== p.proposed && other.label === p.label && other.startMin === p.startMin && other.room === p.room);
            return <p key={index} className={changed ? 'rounded-md bg-accent px-2 py-1 font-medium text-accent-foreground' : 'px-2 py-1'}>
              <span className="tabular-nums">{time(p.startMin)}</span> · {p.label}{p.room && <> · {p.room}</>}
              {changed && <span className="sr-only"> · Ändrat pass</span>}
            </p>;
          }) :
            <p>Inga matchade ämnespass.</p>}
        </div>;
      })}
    </div>
    <p className="mt-2 text-xs text-muted-foreground">Visar ämnespass som kan knytas till studieplanen. Prov och andra aktiviteter kan tillkomma.</p>
  </details>;
}

export function AterstaendePass({ scope, revision, report, onPreviewPrevious, disabled }: {
  scope: SchemaPublicationScope; revision: number; report: SchemaPublicationContinuity;
  onPreviewPrevious?: PreviewPrevious; disabled: boolean;
}) {
  const heading = useId();
  const [index, setIndex] = useState(0);
  const groups = useMemo(() => groupedLosses(report.losses), [report]);
  const rows = groups[index];
  const loss = rows?.[0];
  const published = report.compared.find(c => c.term === loss?.term);
  const blocked = new Set(report.losses.filter(l => l.reason === 'lost').map(l => l.pupilId)).size;
  if (!report.compared.length) return <p className="text-sm text-muted-foreground">Första publiceringen för perioden. Det finns inga tidigare pass att jämföra med.</p>;
  const planning = { planeringsskola: scope.unitId, planeringslasar: String(scope.schoolYear), fran: 'schemakontroll' };
  const headingText = report.compared.map(c => termLabel(c.term, scope.schoolYear) + ' · version ' + c.revision).join(' och ');
  return <section className="min-w-0 space-y-3" aria-labelledby={heading}>
    <h4 id={heading} className="font-semibold">Återstående ämnespass</h4>
    <p className="text-sm text-muted-foreground">Jämfört med {headingText}. Kontrollen gäller kommande pass med kända tider och elever som ditt uppdrag omfattar.</p>
    {!!blocked && <p role="alert" className="rounded-lg bg-(--destructive-surface) p-3 font-medium text-destructive">
      Publiceringen är stoppad. {blocked === 1 ? 'En elev förlorar' : blocked + ' elever förlorar'} alla återstående pass på minst en nivå.
    </p>}
    {loss && published ? <>
      {groups.length > 1 && <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" disabled={!index} onClick={() => setIndex(index - 1)}>Föregående jämförelse</Button>
        <output>{index + 1} av {groups.length}</output>
        <Button type="button" variant="outline" disabled={index === groups.length - 1} onClick={() => setIndex(index + 1)}>Nästa jämförelse</Button>
      </div>}
      <div key={index} className="grid min-w-0 gap-4 rounded-lg border border-border p-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-3">
          <p className="text-sm text-muted-foreground">{loss.groupLabel ?? [...new Set(rows.map(r => r.classLabel ?? 'Klass saknas'))].join(', ')} · {termLabel(loss.term, scope.schoolYear)}</p>
          <h5 className="text-lg font-semibold wrap-anywhere">{loss.label}</h5>
          <MonthCounts loss={loss} revision={revision} published={published.revision}/>
          <details className="text-sm">
            <summary className="cursor-pointer py-3 font-medium text-primary">Visa tillfällena i båda versionerna</summary>
            <div className="grid max-h-64 gap-4 overflow-auto sm:grid-cols-2">
              {[loss.before, loss.after].map((passes, i) => <div key={i}>
                <p className="font-semibold">{i ? 'Utkast ' + revision : 'Publicerat ' + published.revision}</p>
                {passes.length ? <ul>{passes.map(p => <li key={p.lessonId + p.originalOn} className="py-1 tabular-nums">
                  {schemaDayHeading(p.on)} · {time(p.startMin)}
                  {p.originalOn !== p.on && <small className="block text-muted-foreground">Flyttat från {schemaDateText(p.originalOn)}</small>}
                </li>)}</ul> : <p>Inga matchade ämnespass.</p>}
              </div>)}
            </div>
          </details>
          <ul className="divide-y divide-border border-t border-border text-sm" aria-label="Berörda elever">
            {rows.map((row, i) => <li className="pt-3" key={i}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium wrap-anywhere">{row.name} <span className="text-muted-foreground">· {row.classLabel ?? 'Klass saknas'}</span></p>
                <span className={row.reason === 'lost' ? 'font-medium text-destructive' : 'text-(--warning-foreground)'}>{row.before.length} → {row.after.length} pass</span>
              </div>
              <PupilDay on={row.firstOn} day={row.day}/>
            </li>)}
          </ul>
        </div>
        <div className="min-w-0 space-y-3 border-t border-border pt-4 text-sm xl:border-t-0 xl:border-l xl:pt-0 xl:pl-4">
          <p className={loss.reason === 'lost' ? 'font-medium text-destructive' : 'font-medium text-(--warning-foreground)'}>Från {schemaDateText(loss.firstOn)}</p>
          <h5 className="text-lg font-semibold">{lossLabels[loss.reason]}</h5>
          {loss.reason === 'lost' ? <p>Studieplanen anger fortsatt undervisning. Kontrollera uppdraget och lägg tillbaka passen i utkastet. Om planeringen har ändrats behöver elevens uppgifter stämmas av.</p>
            : loss.reason === 'partial' ? <p>Kontrollera att eleverna får den undervisning de behöver. Jämför tiderna och granska eventuella ersättningspass.</p>
            : <p>Kontrollera studieplanens giltighet, period och studieförsök. Uppgifter om beslut eller aktiviteter utan klockslag kan också behöva följas upp.</p>}
          <div className="flex flex-wrap gap-2">
            {loss.reason === 'lost' && onPreviewPrevious &&
              <Button type="button" disabled={disabled} onClick={() => onPreviewPrevious(loss.before, published)}>Pröva tidigare tid</Button>}
            {loss.groupId && <a className={buttonVariants({ variant: 'outline' })} target="_blank" rel="noopener"
              href={'/?' + new URLSearchParams({ vy: 'undervisningsgrupper', ...planning, grupp: loss.groupId, datum: loss.firstOn })}>Öppna gruppen</a>}
            <a className={buttonVariants({ variant: 'outline' })} target="_blank" rel="noopener"
              href={'/?' + new URLSearchParams({ vy: 'tjanst', ...planning })}>Öppna tjänstefördelningen</a>
            <a className={buttonVariants({ variant: 'outline' })} target="_blank" rel="noopener"
              href={'/?' + new URLSearchParams({ vy: 'elever', lasar: String(scope.schoolYear), skola: scope.unitId })}>Öppna elevregistret</a>
          </div>
          <p className="text-muted-foreground">Efter en rättelse i underlaget behöver du läsa in utkastet och kontrollera igen.</p>
        </div>
      </div>
    </> : <p className="text-sm">Ingen minskning hittades bland de jämförda ämnespassen.</p>}
    {report.example && <PupilDay on={report.example.on} day={report.example.day} example={report.example.name}/>}
  </section>;
}
