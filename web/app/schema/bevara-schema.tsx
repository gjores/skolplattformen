'use client';

import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { Button } from '@/components/ui/button';
import { parseSchemaDraftRefreshPreviewReply, verifySchemaDraftRefreshReply, type SchemaDraftRefreshRequest, type SchemaRepairReview, type SchemaDraftScope } from '@/lib/schema-draft-contract.ts';
import { api, ApiError } from '@/lib/server-client.ts';
import { schemaDateText } from '@/lib/schema-vecka.ts';
import { useUnsavedChanges } from '@/lib/unsaved-changes.tsx';
import MfaStepUpNotice from '../mfa-step-up';

type Target = Pick<SchemaDraftRefreshRequest, 'draftId' | 'expectedRevision' | 'contentHash' | 'repair'>;
type Review = { input: SchemaDraftRefreshRequest; repair?: SchemaRepairReview };
type Action = (id: string, date: string | null) => ReactNode;
export type BevaraSchemaHandle = { preview: () => void; clearReview: () => void };
type Failure = { message: string; conflicts?: ApiError['schemaDraftRefreshConflicts']; readAgain?: boolean; mfa?: boolean };

function besked(error: unknown, action: SchemaDraftRefreshRequest['action']): Failure {
  if (error instanceof ApiError) {
    if (error.code === 'mfa_required') return { mfa: true, message: 'Verifiera med engångskod för att kontrollera och spara schemat.' };
    if (error.status === 403) return { message: 'Ditt aktuella uppdrag tillåter inte den här ändringen.' };
    switch (error.reason) {
      case 'schema_draft_refresh_conflicts':
        return { message: 'Det sparade schemat behöver följas upp innan det kan kopplas till det aktuella underlaget.', conflicts: error.schemaDraftRefreshConflicts };
      case 'schema_draft_refresh_not_applicable':
        return { message: 'Planeringsunderlaget har ändrats. Granska vad som påverkas innan du tar fram ett nytt förslag.', readAgain: true };
      case 'schema_draft_source_changed':
      case 'schema_preview_outdated':
      case 'schema_draft_revision_changed':
      case 'schema_draft_conflict':
      case 'schema_draft_command_conflict':
        return { message: 'Schemat eller underlaget har ändrats sedan kontrollen. Läs utkastet igen.', readAgain: true };
    }
  }
  return { message: action === 'preview' ? 'Schemat kunde inte kontrolleras. Försök igen.' : 'Sparandet kunde inte bekräftas. Kontrollera samma sparande igen.' };
}

function Anpassning({ repair, action }: { repair: SchemaRepairReview; action: Action }) {
  const { unchanged, moves, locks, exams, changes, blockers, reviewHash } = repair;
  const stopped = blockers.length > 0 || !reviewHash && !repair.current;
  return <>
    <div className="flex flex-wrap items-center gap-2">
      <span className={`status-badge ${stopped ? 'warning' : 'success'}`}>{stopped ? 'Kan inte sparas' : repair.current ? 'Inga hinder' : 'Klar att spara'}</span>
      <p>{repair.current ? 'Alla pass kan ligga kvar. Du behöver inte spara någon ny version.'
        : stopped ? 'Inget har sparats. Kontrollera schemat igen efter att du har åtgärdat hindren.'
        : changes.length ? 'Granska ändringarna innan du sparar. Övriga pass ligger kvar.' : 'Inga pass behöver ändras. Spara för att använda det aktuella underlaget.'}</p>
    </div>
    <dl className="grid grid-cols-2 gap-3 rounded-lg bg-muted p-3 sm:grid-cols-4">
      {([[stopped ? 'Pass utan ändringsförslag' : 'Oförändrade pass', unchanged], ['Tidigare datumändringar', moves], ['Låsta pass', locks], ['Provbokningar', exams]] as const).map(([label, count]) =>
        <div key={label} className="min-w-0"><dt className="text-sm text-muted-foreground">{label}</dt><dd className="font-semibold tabular-nums">{count}</dd></div>)}
    </dl>
    {!stopped && !repair.current && moves > 0 && <p className="text-sm text-muted-foreground">Dina tidigare datumändringar följer med.</p>}
    {blockers.length > 0 ? <div className="space-y-2">
      <h3 className="font-semibold">Åtgärda först · {blockers.length} hinder</h3>
      <ul className="divide-y divide-border">{blockers.map(({ title, date, reason, action: next, lessonIds }, index) =>
        <li key={index} className="grid min-w-0 gap-1 py-3 wrap-anywhere">
          <p className="font-medium">{date && <time dateTime={date}>{schemaDateText(date)} · </time>}{title}</p>
          <p>{reason}</p>
          <p className="text-sm text-muted-foreground">{next}</p>
          <div className="flex flex-wrap gap-2 pt-1 empty:hidden">{lessonIds.map(id => action(id, date))}</div>
        </li>)}
      </ul>
    </div> : !reviewHash && !repair.current && <p role="alert">Kontrollen är ofullständig. Gör en ny kontroll innan du sparar.</p>}
    {changes.length > 0 && <div className="min-w-0 space-y-2">
      <h3 className="font-semibold">Föreslagna ändringar · {changes.length}</h3>
      <ul className="divide-y divide-border">{changes.map(({ lesson, title, before, after, reason }, index) =>
        <li key={`${lesson}/${index}`} className="grid min-w-0 gap-3 py-3 wrap-anywhere lg:grid-cols-3">
          <div><p className="font-medium">{title}</p><p className="text-sm text-muted-foreground">{reason}</p></div>
          <dl className="grid min-w-0 grid-cols-2 gap-3 lg:col-span-2">
            <div><dt className="text-sm text-muted-foreground">Före</dt><dd>{before}</dd></div>
            <div><dt className="text-sm text-muted-foreground">Efter</dt><dd className="font-medium">{after}</dd></div>
          </dl>
        </li>)}
      </ul>
    </div>}
  </>;
}

export function BevaraSchema({ ref, scope, target, saved, visible, disabled, headingRef, triggerRef, lessonTitle, action, onApproved, onBusy, onReadDraft, onSessionLost }: {
  scope: SchemaDraftScope; target: Target | null; saved: { revision: number; id: string; hash: string } | null; visible: boolean; disabled: boolean;
  ref?: Ref<BevaraSchemaHandle>; headingRef: RefObject<HTMLHeadingElement | null>; triggerRef: RefObject<HTMLButtonElement | null>; action: Action;
  lessonTitle: (id: string) => string | undefined; onApproved: () => void; onBusy: (busy: boolean) => void; onReadDraft: () => void; onSessionLost: () => void;
}) {
  const heading = useId();
  const [ready, setReady] = useState<Review | null>(null);
  const [pending, setPending] = useState<SchemaDraftRefreshRequest | null>(null);
  const [running, setRunning] = useState<SchemaDraftRefreshRequest['action'] | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [receipt, setReceipt] = useState<{ id: string; revision: number; hash: string; repair: boolean } | null>(null);
  const request = useRef<AbortController | null>(null);
  const start = useRef<HTMLButtonElement>(null);
  useUnsavedChanges(`navigation-block:schema-refresh:${heading}`, running === 'apply' || pending !== null);
  useEffect(() => () => {
    if (request.current) { request.current.abort(); request.current = null; onBusy(false); }
  }, [onBusy]);

  const reviewed = ready && target && ready.input.draftId === target.draftId && ready.input.expectedRevision === target.expectedRevision
    && ready.input.contentHash === target.contentHash && ready.input.repair === target.repair ? ready : null;
  const done = receipt && saved && receipt.revision === saved.revision && receipt.id === saved.id && receipt.hash === saved.hash ? receipt : null;
  const blocked = reviewed?.input.repair && (!reviewed.repair?.reviewHash || reviewed.repair.blockers.length > 0);
  const repair = !!(target?.repair || pending?.repair || done?.repair);
  const current = reviewed?.repair?.current;
  const compact = !!saved && repair;

  // Bara ett godkänt svar för samma utkast och revision ersätter förra beräkningens besked.
  useLayoutEffect(() => {
    if (reviewed && (current || !blocked)) onApproved();
  }, [reviewed, current, blocked, onApproved]);

  useEffect(() => {
    if (!visible || !reviewed && !done && !running && !failure) return;
    const title = headingRef.current;
    title?.focus({ preventScroll: true });
    title?.scrollIntoView({ block: 'start' });
  }, [visible, reviewed, done, running, failure, headingRef]);

  async function send(input: SchemaDraftRefreshRequest) {
    if (request.current || disabled) return;
    const controller = new AbortController();
    request.current = controller;
    setRunning(input.action);
    setReceipt(null);
    onBusy(true);
    setFailure(null);
    if (input.action === 'apply') setPending(input);
    try {
      const reply = await api.post<unknown>('/api/schema/utkast/aktualisera', input, controller.signal);
      if (input.action === 'preview') {
        const result = parseSchemaDraftRefreshPreviewReply(reply, input);
        if (input.repair && !result.repair) throw new Error('schema_draft_refresh_missing');
        if (controller.signal.aborted) return;
        setReady({ input, repair: result.repair });
      } else {
        const applied = await verifySchemaDraftRefreshReply(reply, input);
        if (controller.signal.aborted) return;
        setPending(null);
        setReady(null);
        setReceipt({ revision: applied.draft.revision, id: applied.draft.id, hash: applied.draft.contentHash, repair: !!input.repair });
        onReadDraft();
      }
    } catch (error) {
      if (controller.signal.aborted || error instanceof DOMException && error.name === 'AbortError') return;
      if (error instanceof ApiError && error.status === 401) { onSessionLost(); return; }
      if (input.action === 'preview' || error instanceof ApiError && error.status >= 400 && error.status < 500) setPending(null);
      setReady(null);
      setFailure(besked(error, input.action));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setRunning(null);
        onBusy(false);
      }
    }
  }

  function preview() {
    if (!target || pending || running || disabled || failure?.mfa || failure?.readAgain) return;
    setReady(null);
    void send({ ...scope, ...target, action: 'preview', commandId: crypto.randomUUID() });
  }
  useImperativeHandle(ref, () => ({ preview, clearReview() {
    if (!pending && !running) { setReady(null); setFailure(null); }
  } }));

  if (!visible || !target && !done && !pending || compact && !running && !reviewed && !failure && !pending && !done) return null;

  function close() {
    setReady(null);
    setReceipt(null);
    requestAnimationFrame(() => (start.current ?? triggerRef.current)?.focus());
  }

  function apply() {
    if (!reviewed || blocked) return;
    const reviewHash = reviewed.repair?.reviewHash;
    void send({ ...reviewed.input, action: 'apply', ...(reviewHash && { reviewHash }) });
  }

  const title = current ? 'Schemat är aktuellt' : repair ? done ? 'Schemat är uppdaterat' : reviewed ? blocked ? 'Schemat behöver åtgärdas' : 'Granska anpassningen' : 'Anpassa det sparade schemat'
    : reviewed && !pending ? 'Behåll det befintliga schemat' : 'Tjänstefördelningen är publicerad';
  return <section aria-labelledby={heading} className="grid min-w-0 gap-3 rounded-lg border border-border bg-card px-5 py-4">
    <h2 id={heading} ref={headingRef} tabIndex={-1} className="scroll-mt-24 text-lg font-semibold tracking-tight">{title}</h2>
    {done && <output className="block">{done.repair ? `Version ${done.revision} har sparats med aktuellt underlag. Du kan fortsätta redigera schemat.`
      : 'Schemat är kontrollerat mot den publicerade tjänstefördelningen.'}</output>}
    {done?.repair && <Button type="button" variant="outline" className="justify-self-start" onClick={close}>Stäng</Button>}
    {running && <output className="block">{running === 'preview' ? 'Kontrollerar befintligt schema…' : 'Sparar med aktuellt underlag…'}</output>}
    {failure && <div className="validation-warning space-y-2">
      <p role="alert">{failure.message}</p>
      {!!failure.conflicts?.length && <ul className="space-y-1">
        {failure.conflicts.map(({ date, lessonIds }) => {
          const names = [...new Set(lessonIds.flatMap(id => lessonTitle(id) ?? []))].join(', ');
          return <li key={`${date}:${lessonIds.join(',')}`}><strong><time dateTime={date}>{schemaDateText(date)}</time></strong>{names && ` · ${names}`}</li>;
        })}
      </ul>}
      {failure.mfa && <MfaStepUpNotice returnTo="/?vy=schema" message="Verifiera för att fortsätta i Granska."/>}
    </div>}
    {reviewed && !pending && <>
      {reviewed.repair ? <Anpassning repair={reviewed.repair} action={action}/>
        : <p>Kontrollen är klar. Spara version {reviewed.input.expectedRevision} med det aktuella underlaget. Tider, salar, lås och datumändringar följer med.</p>}
      <div className="flex flex-wrap gap-2">
        {!current && (blocked ? <Button type="button" disabled={disabled || !!running} onClick={preview}>Kontrollera anpassningen igen</Button>
          : <Button type="button" disabled={disabled || !!running} onClick={apply}>{reviewed.repair?.changes.length ? 'Spara anpassningen' : 'Spara med aktuellt underlag'}</Button>)}
        <Button type="button" variant="outline" disabled={!!running} onClick={close}>{current ? 'Stäng' : 'Avbryt'}</Button>
      </div>
    </>}
    {!compact && !reviewed && target && !pending && !running && !failure?.mfa && <>
      {!failure && <p>{repair ? 'Kontrollera version ' + target.expectedRevision + ' mot aktuellt underlag. Du får se förslag på nödvändiga ändringar innan du sparar.'
        : 'Planeringsinnehållet är detsamma. Kontrollera det sparade schemat mot den publicerade versionen.'}</p>}
      {!failure?.readAgain && <Button ref={start} type="button" className="justify-self-start" disabled={disabled}
        onClick={preview}>{repair ? 'Kontrollera och anpassa schemat' : 'Kontrollera befintligt schema'}</Button>}
    </>}
    {failure?.readAgain && <Button type="button" className="justify-self-start" variant="outline" disabled={disabled} onClick={() => { setFailure(null); onReadDraft(); }}>Läs schemautkastet igen</Button>}
    {pending && !running && <Button type="button" className="justify-self-start" variant="outline" disabled={disabled} onClick={() => void send(pending)}>Kontrollera sparandet</Button>}
  </section>;
}
