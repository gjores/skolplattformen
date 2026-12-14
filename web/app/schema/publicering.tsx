'use client';

import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { Button, buttonVariants } from '@/components/ui/button';
import { parseSchemaPublicationReply, type SchemaPublication, type SchemaPublicationCoverage, type SchemaPublicationRequest, type SchemaPublicationScope } from '@/lib/schema-publication-contract.ts';
import { api, ApiError } from '@/lib/server-client.ts';
import { useRequestConfirm } from '@/lib/unsaved-changes.tsx';
import MfaStepUpNotice from '../mfa-step-up';
import { AterstaendePass, type PreviewPrevious } from './aterstaende-pass';

type Saved = { draftId: string; revision: number; contentHash: string };
type Command = Extract<SchemaPublicationRequest, { action: 'publish' }>;
type Preview = Extract<SchemaPublicationRequest, { action: 'preview' }>;
type PublicationError = { message: string; openTeaching?: boolean };
const periodLabels = { lasar: 'hela läsåret', ht: 'höstterminen', vt: 'vårterminen' };
const gapLabels = { no_published_lesson: 'Saknar publicerat ämnespass', ambiguous_attempt: 'Studiestarten behöver kontrolleras',
  unsupported_level: 'Aktiviteten behöver kontrolleras i schemat' };
const conflictMessages: Record<string, string> = {
  schema_publication_not_ready: 'Schemat behöver vara komplett och kontrollerat med aktuellt underlag före publicering.',
  schema_publication_coverage_changed: 'Elevunderlaget har ändrats sedan kontrollen. Granska studiestarter igen före publicering.',
  schema_publication_continuity_blocked: 'Publiceringen är stoppad. Minst en elev förlorar alla återstående ämnespass. Granska schemat igen för att se vilka elever som berörs.',
  schema_publication_coverage_too_large: 'Uppföljningen är för stor för att visas i ett steg. Välj en termin och kontrollera den separat.',
};
const endpoint = '/api/schema/publicering';
const pupilsPerPage = 15;

function Coverage({ report }: { report: SchemaPublicationCoverage }) {
  const [page, setPage] = useState(0);
  const from = page * pupilsPerPage;
  const shown = report.pupils.slice(from, from + pupilsPerPage);
  if (!report.pupils.length) return report.continuity?.losses.length ? null : <p>{report.pupilsChecked ? `Inga luckor hittades bland ${report.pupilsChecked} granskade elever.` : 'Inga elever med nationell Gy25-studieväg hittades i perioden.'}</p>;
  return <div className="grid min-w-0 gap-3">
    <p className="font-medium text-warning-foreground">{report.pupils.length} av {report.pupilsChecked} granskade elever behöver följas upp.</p>
    <ul className="flex flex-wrap gap-2 text-sm" aria-label="Typ av uppföljning">
      {report.pupilsWithoutPublishedLessons > 0 && <li className="status-badge warning whitespace-normal">{report.pupilsWithoutPublishedLessons} elever saknar matchade ämnespass</li>}
      {report.pupilsWithoutStudyPlan > 0 && <li className="status-badge warning whitespace-normal">{report.pupilsWithoutStudyPlan} elever saknar studieplan</li>}
      {report.levelsWithoutPublishedLesson > 0 && <li className="status-badge warning whitespace-normal">{report.levelsWithoutPublishedLesson} planerade nivåer saknar pass</li>}
      {report.unresolvedLevels > 0 && <li className="status-badge warning whitespace-normal">{report.unresolvedLevels} planerade rader behöver kontrolleras</li>}
    </ul>
    <ul className="grid divide-y divide-border rounded-lg border border-border" aria-label="Elever att följa upp">
      {shown.map(pupil => <li key={pupil.placementId} className="grid min-w-0 gap-1 px-3 py-2">
        <p className="font-medium wrap-anywhere">{pupil.name} <span className="font-normal text-muted-foreground">· {pupil.classLabel ?? 'Klass saknas'}</span></p>
        {pupil.noLessons && <p className="text-sm">Eleven saknar matchade ämnespass i perioden. Kontrollera klass och undervisningsgrupper.</p>}
        {pupil.planStatus === 'missing' && <p className="text-sm">Studieplan saknas. Öppna Elevmottagande för att upprätta ett utkast.</p>}
        {pupil.levels.length > 0 && <ul className="list-disc space-y-1 pl-5 text-sm wrap-anywhere">
          {pupil.levels.map(level => <li key={`${level.levelId}/${level.attemptId}`}>{level.label} · {gapLabels[level.reason]}</li>)}
        </ul>}
      </li>)}
    </ul>
    {report.pupils.length > pupilsPerPage && <div className="flex flex-wrap items-center gap-2" aria-label="Sidor i uppföljningen">
      <Button type="button" variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>Föregående</Button>
      <output className="text-sm">{from + 1}–{from + shown.length} av {report.pupils.length} elever</output>
      <Button type="button" variant="outline" disabled={from + shown.length === report.pupils.length} onClick={() => setPage(page + 1)}>Nästa</Button>
    </div>}
  </div>;
}

export function SchemaPublicering({ scope, saved, canPublish, disabled, onReadDraft, onSessionLost, onPublished, onPreviewPrevious }: {
  scope: SchemaPublicationScope; saved: Saved | null; canPublish: boolean; disabled: boolean;
  onReadDraft: () => void; onSessionLost: () => void;
  onPublished?: () => void; onPreviewPrevious?: PreviewPrevious;
}) {
  const heading = useId();
  const confirm = useRequestConfirm();
  const [publication, setPublication] = useState<SchemaPublication | null>(null);
  const [publishedCoverage, setPublishedCoverage] = useState<SchemaPublicationCoverage | null>(null);
  const [review, setReview] = useState<{ input: Preview; coverage: SchemaPublicationCoverage } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busyAction, setBusyAction] = useState<SchemaPublicationRequest['action'] | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<PublicationError | null>(null);
  const [mfa, setMfa] = useState(false);
  const [pending, setPending] = useState<Command | null>(null);
  const request = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const inProgress = useRef(false);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const publishTrigger = useRef<HTMLButtonElement>(null);
  const busy = busyAction !== null;

  async function send(input: SchemaPublicationRequest) {
    if (request.current || !mounted.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusyAction(input.action);
    setError(null);
    setMfa(false);
    try {
      const reply = parseSchemaPublicationReply(await api.post<unknown>(endpoint, input, controller.signal), input);
      if (controller.signal.aborted) return;
      if (input.action === 'preview') {
        if (!reply.coverage?.continuity) throw new Error('Missing coverage review');
        setReview({ input, coverage: reply.coverage });
        requestAnimationFrame(() => reviewHeading.current?.focus());
      } else {
        if (input.action === 'publish' && (!reply.publication || !reply.coverage)) throw new Error('Missing publication receipt');
        setPublication(reply.publication);
        setPublishedCoverage(reply.coverage ?? null);
        setLoaded(true);
        setReview(null);
        if (input.action === 'publish') onPublished?.();
      }
      setPending(null);
    } catch (caught) {
      if (controller.signal.aborted || caught instanceof DOMException && caught.name === 'AbortError') return;
      if (caught instanceof ApiError && caught.status === 401) { onSessionLost(); return; }
      if (caught instanceof ApiError && (caught.status === 403 || caught.code === 'context_changed')) {
        setPublication(null);
        setPublishedCoverage(null);
        setReview(null);
        setLoaded(false);
        setMfa(caught.code === 'mfa_required');
        setError(caught.code === 'mfa_required' ? null : { message: 'Ditt aktuella uppdrag tillåter inte den här publiceringen.' });
      } else if (input.action === 'status') {
        setError({ message: 'Publiceringsläget kunde inte läsas. Försök igen.' });
      } else if (caught instanceof ApiError && caught.status === 409) {
        setPending(null);
        setReview(null);
        if (caught.reason === 'schema_publication_tjanst_not_published') {
          setError({ openTeaching: true, message: caught.tjanstVersionNo
            ? `Schemat bygger på tjänstefördelning version ${caught.tjanstVersionNo}. Den behöver fastställas och publiceras av rektor innan schemat kan publiceras.`
            : 'Schemautkastet behöver en fastställd och publicerad tjänstefördelning.' });
        } else {
          setError({ message: conflictMessages[caught.reason ?? '']
            ?? 'Schemat eller publiceringen har ändrats. Läs aktuellt läge och välj den sparade version du vill publicera.' });
        }
      } else if (caught instanceof ApiError && caught.hasExplicitCode && caught.status >= 400 && caught.status < 500) {
        setPending(null);
        setError({ message: 'Publiceringen kunde inte godtas. Läs aktuellt läge och kontrollera det sparade utkastet.' });
      } else {
        if (input.action === 'preview') setReview(null);
        setError({ message: input.action === 'preview' ? 'Studiestarter kunde inte kontrolleras. Försök igen.'
          : 'Svaret från publiceringen kunde inte bekräftas. Kontrollera samma begäran.' });
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (!controller.signal.aborted) setBusyAction(null);
      }
    }
  }

  const initialRead = useEffectEvent(() => { void send({ action: 'status', ...scope }); });
  useEffect(() => {
    mounted.current = true;
    let active = true;
    queueMicrotask(() => { if (active) initialRead(); });
    return () => {
      active = false;
      mounted.current = false;
      request.current?.abort();
      request.current = null;
    };
  }, []);

  const publishedThisDraft = saved !== null && publication?.draftId === saved.draftId && publication.revision === saved.revision;
  const reviewedDraft = review && saved && review.input.draftId === saved.draftId && review.input.revision === saved.revision
    && review.input.contentHash === saved.contentHash ? review : null;
  const blocked = reviewedDraft?.coverage.continuity?.losses.some(loss => loss.reason === 'lost');
  const followUp = !!reviewedDraft?.coverage.pupils.length || !!reviewedDraft?.coverage.continuity?.losses.length;
  function preview() {
    if (!saved || busy || disabled || pending || publishedThisDraft) return;
    void send({ action: 'preview', ...scope, ...saved, commandId: crypto.randomUUID() });
  }
  async function publish() {
    if (!reviewedDraft || !reviewedDraft.coverage.continuity || blocked || busy || disabled || pending || inProgress.current || publishedThisDraft) return;
    const input: Command = { ...reviewedDraft.input, action: 'publish', coverageDigest: reviewedDraft.coverage.digest };
    inProgress.current = true;
    setConfirming(true);
    try {
      const accepted = await confirm({ title: 'Publicera schemat?',
        description: `Du publicerar den sparade versionen ${input.revision} för ${periodLabels[scope.period]}. ${reviewedDraft.coverage.continuity.losses.length ? 'Det finns elever som får färre matchade ämnespass. Kontrollera att ändringen är avsiktlig.' : reviewedDraft.coverage.pupils.length ? 'Eleverna som behöver följas upp visas även efter publiceringen.' : 'Matchande ämnespass kan sätta studiestarten på elevkortet.'}`,
        confirmLabel: 'Publicera schema', cancelLabel: 'Avbryt' });
      if (!accepted || !mounted.current) return;
      setPending(input);
      await send(input);
    } finally {
      inProgress.current = false;
      if (mounted.current) setConfirming(false);
    }
  }

  return <section className="grid min-w-0 gap-3 rounded-lg border border-border bg-card p-4" aria-labelledby={heading}>
    <h2 id={heading} className="section-heading">Publicering</h2>
    <output className="text-sm" aria-live="polite">
      {busy ? busyAction === 'publish' ? 'Publicerar schema…' : busyAction === 'preview' ? 'Kontrollerar studiestarter…' : 'Läser publiceringen…'
        : publication ? <><span className="status-badge success">Senaste publiceringen</span> Version {publication.revision} · {periodLabels[publication.period]}</>
          : loaded ? 'Inget schema har publicerats för den här perioden.' : null}
    </output>
    {error && <div className="validation-warning grid gap-2">
      <p role="alert">{error.message}</p>
      {error.openTeaching && <>
        <p>Läs utkastet igen när tjänstefördelningen har publicerats och kontrollera schemat mot det aktuella underlaget.</p>
        <div className="flex flex-wrap gap-2">
          <a className={buttonVariants({ variant: 'outline' })} target="_blank" rel="noopener"
            href={`/?${new URLSearchParams({ vy: 'tjanst', planeringsskola: scope.unitId, planeringslasar: String(scope.schoolYear), tjpanel: 'publicering' })}`}>
            Öppna tjänstefördelningen
          </a>
          <Button type="button" variant="outline" disabled={!saved || disabled || busy} onClick={() => { setError(null); onReadDraft(); }}>
            Läs schemautkastet igen
          </Button>
        </div>
      </>}
    </div>}
    {mfa && <MfaStepUpNotice returnTo="/?vy=schema" message="Verifiera med engångskod för att läsa eller publicera skolans schema." />}
    {!busy && !mfa && pending && <Button variant="outline" className="w-fit" onClick={() => void send(pending)}>Kontrollera publiceringen</Button>}
    {!busy && !mfa && !pending && error && !error.openTeaching && <div className="flex flex-wrap gap-2">
      {canPublish && saved && !publishedThisDraft && <Button variant="outline" disabled={disabled} onClick={preview}>Granska studiestarter igen</Button>}
      <Button variant="outline" onClick={() => void send({ action: 'status', ...scope })}>Läs publiceringen igen</Button>
    </div>}
    {canPublish && loaded && !publishedThisDraft && !pending && !mfa && !reviewedDraft && <>
      {!saved && <p className="text-sm text-muted-foreground">Spara ett komplett schemaförslag innan du publicerar.</p>}
      <Button ref={publishTrigger} variant="outline" className="w-fit" disabled={!saved || busy || confirming || disabled || !!error} onClick={preview}>
        Publicera schema…
      </Button>
    </>}
    {reviewedDraft && !mfa && !pending && <section className="grid min-w-0 gap-3 rounded-lg border border-border p-3" aria-labelledby={heading + '-review'}>
      <h3 ref={reviewHeading} id={heading + '-review'} tabIndex={-1} className="font-semibold">Kontrollera studiestarter före publicering</h3>
      <p className="text-sm text-muted-foreground">Version {reviewedDraft.input.revision} · {periodLabels[scope.period]} · Läsår {scope.schoolYear}/{String(scope.schoolYear + 1).slice(-2)}</p>
      {reviewedDraft.coverage.continuity && <AterstaendePass key={'passes-' + reviewedDraft.coverage.digest} report={reviewedDraft.coverage.continuity}
        revision={reviewedDraft.input.revision} scope={scope} onPreviewPrevious={onPreviewPrevious} disabled={disabled || busy || confirming}/>}
      <Coverage key={reviewedDraft.coverage.digest} report={reviewedDraft.coverage} />
      <div className="flex flex-wrap gap-2">
        {!blocked && <Button type="button" disabled={busy || confirming || disabled} onClick={() => void publish()}>{followUp ? 'Fortsätt trots uppföljningar' : 'Fortsätt till publicering'}</Button>}
        {followUp && <>
          <Button type="button" variant={blocked ? 'default' : 'outline'} disabled={busy || confirming || disabled} onClick={preview}>Kontrollera eleverna igen</Button>
          <Button type="button" variant="outline" disabled={busy || confirming} onClick={() => { setReview(null); onReadDraft(); }}>Läs schemautkastet igen</Button>
        </>}
        <Button type="button" variant="outline" disabled={busy || confirming} onClick={() => {
          setReview(null);
          requestAnimationFrame(() => publishTrigger.current?.focus());
        }}>Tillbaka</Button>
      </div>
    </section>}
    {publication && publishedCoverage && !reviewedDraft && !mfa && <section className="grid min-w-0 gap-3" aria-labelledby={heading + '-follow-up'}>
      <h3 id={heading + '-follow-up'} className="font-semibold">Uppföljning av publicerat schema</h3>
      <Coverage key={publishedCoverage.digest} report={publishedCoverage} />
      <Button type="button" variant="outline" className="w-fit" disabled={busy || !!pending || confirming}
        onClick={() => void send({ action: 'status', ...scope })}>Kontrollera uppföljningen igen</Button>
    </section>}
  </section>;
}
