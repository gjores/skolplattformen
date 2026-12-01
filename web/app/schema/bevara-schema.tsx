'use client';

import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { Button } from '@/components/ui/button';
import { parseSchemaDraftRefreshPreviewReply, verifySchemaDraftRefreshReply, type SchemaDraftRefreshRequest, type SchemaDraftScope } from '@/lib/schema-draft-contract.ts';
import { api, ApiError } from '@/lib/server-client.ts';
import { schemaDateText } from '@/lib/schema-vecka.ts';
import { useUnsavedChanges } from '@/lib/unsaved-changes.tsx';
import MfaStepUpNotice from '../mfa-step-up';

type Target = Pick<SchemaDraftRefreshRequest, 'draftId' | 'expectedRevision' | 'contentHash'>;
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
      case 'schema_draft_revision_changed':
      case 'schema_draft_conflict':
      case 'schema_draft_command_conflict':
        return { message: 'Schemat eller underlaget har ändrats sedan kontrollen. Läs utkastet igen.', readAgain: true };
    }
  }
  return { message: action === 'preview' ? 'Schemat kunde inte kontrolleras. Försök igen.' : 'Sparandet kunde inte bekräftas. Kontrollera samma sparande igen.' };
}

export function BevaraSchema({ scope, target, savedRevision, visible, disabled, headingRef, lessonTitle, onBusy, onReadDraft, onSessionLost }: {
  scope: SchemaDraftScope; target: Target | null; savedRevision: number; visible: boolean; disabled: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  lessonTitle: (id: string) => string | undefined; onBusy: (busy: boolean) => void; onReadDraft: () => void; onSessionLost: () => void;
}) {
  const heading = useId();
  const [ready, setReady] = useState<SchemaDraftRefreshRequest | null>(null);
  const [pending, setPending] = useState<SchemaDraftRefreshRequest | null>(null);
  const [running, setRunning] = useState<SchemaDraftRefreshRequest['action'] | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [receiptRevision, setReceiptRevision] = useState<number | null>(null);
  const request = useRef<AbortController | null>(null);
  const start = useRef<HTMLButtonElement>(null);
  useUnsavedChanges(`navigation-block:schema-refresh:${heading}`, running === 'apply' || pending !== null);
  useEffect(() => () => {
    if (request.current) { request.current.abort(); request.current = null; onBusy(false); }
  }, [onBusy]);

  const reviewed = ready && target && ready.draftId === target.draftId && ready.expectedRevision === target.expectedRevision && ready.contentHash === target.contentHash ? ready : null;
  const done = receiptRevision !== null && receiptRevision === savedRevision;
  if (!visible || !target && !done && !pending) return null;

  async function send(input: SchemaDraftRefreshRequest) {
    if (request.current || disabled) return;
    const controller = new AbortController();
    request.current = controller;
    setRunning(input.action);
    onBusy(true);
    setFailure(null);
    if (input.action === 'apply') setPending(input);
    try {
      const reply = await api.post<unknown>('/api/schema/utkast/aktualisera', input, controller.signal);
      if (input.action === 'preview') {
        parseSchemaDraftRefreshPreviewReply(reply, input);
        if (controller.signal.aborted) return;
        setReady(input);
        requestAnimationFrame(() => headingRef.current?.focus());
      } else {
        const applied = await verifySchemaDraftRefreshReply(reply, input);
        if (controller.signal.aborted) return;
        setPending(null);
        setReady(null);
        setReceiptRevision(applied.draft.revision);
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

  return <section aria-labelledby={heading} className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-4">
    <h2 id={heading} ref={headingRef} tabIndex={-1} className="section-heading">{reviewed && !pending ? 'Behåll det befintliga schemat' : 'Tjänstefördelningen är publicerad'}</h2>
    {done && <output className="block">Schemat är kontrollerat mot den publicerade tjänstefördelningen.</output>}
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
      <p>Kontrollen är klar. Spara version {reviewed.expectedRevision} med det aktuella underlaget. Tider, salar, lås och datumändringar följer med.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={disabled || !!running} onClick={() => void send({ ...reviewed, action: 'apply' })}>Spara med aktuellt underlag</Button>
        <Button type="button" variant="outline" disabled={!!running} onClick={() => { setReady(null); requestAnimationFrame(() => start.current?.focus()); }}>Avbryt</Button>
      </div>
    </>}
    {!reviewed && target && !pending && !running && !failure?.mfa && <>
      {!failure && <p>Planeringsinnehållet är detsamma. Kontrollera det sparade schemat mot den publicerade versionen.</p>}
      {!failure?.readAgain && <Button ref={start} type="button" disabled={disabled}
        onClick={() => void send({ ...scope, ...target, action: 'preview', commandId: crypto.randomUUID() })}>Kontrollera befintligt schema</Button>}
    </>}
    {failure?.readAgain && <Button type="button" variant="outline" disabled={disabled} onClick={() => { setFailure(null); onReadDraft(); }}>Läs schemautkastet igen</Button>}
    {pending && !running && <Button type="button" variant="outline" disabled={disabled} onClick={() => void send(pending)}>Kontrollera sparandet</Button>}
  </section>;
}
