-- SP-13. Publicerade scheman får daterade undervisningstillfällen med stabil
-- källidentitet. Äldre publikationer har fortfarande sina dagspår.
create table public.schema_publication_occurrences (
  id uuid primary key default gen_random_uuid(),
  publication_id uuid not null references public.schema_publications(id),
  lesson_id text not null check (char_length(lesson_id) between 1 and 100),
  original_on date not null check (isfinite(original_on)),
  on_day date not null check (isfinite(on_day)),
  start_min smallint not null check (start_min between 0 and 1439),
  unique (publication_id,lesson_id,original_on)
);

create table public.schema_publication_study_pass_targets (
  pass_id uuid not null references public.schema_publication_occurrences(id),
  kind text not null check (kind in ('class','group')),
  target_id uuid not null,
  subject_code text not null,
  subject_version integer not null check (subject_version > 0),
  item_code text not null,
  language_code text,
  term text not null check (term in ('ht','vt')),
  unique nulls not distinct (pass_id,kind,target_id,subject_code,subject_version,item_code,language_code,term)
);
create index schema_publication_study_pass_target_idx on public.schema_publication_study_pass_targets
  (subject_code,subject_version,item_code,language_code,kind,target_id);

create table public.individual_study_plan_schedule_starts (
  plan_id uuid not null references public.individual_study_plans(id),
  level_id uuid not null,
  attempt_id uuid not null,
  pass_id uuid not null references public.schema_publication_occurrences(id),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (plan_id,attempt_id)
);

do $$
declare table_name text;
begin
  foreach table_name in array array['schema_publication_occurrences','schema_publication_study_pass_targets','individual_study_plan_schedule_starts'] loop
    execute format('alter table public.%I enable row level security',table_name);
    execute format('alter table public.%I force row level security',table_name);
    execute format('revoke all on public.%I from public,anon,authenticated,service_role,skolplattform_worker',table_name);
    execute format('create trigger study_schedule_immutable before update or delete or truncate on public.%I
      for each statement execute function public.elective_time_immutable()',table_name);
  end loop;
end $$;

create function public.schema_store_study_passes(publication public.schema_publications,track jsonb,days date[],lesson_ids jsonb)
returns void language plpgsql volatile set search_path=pg_catalog,public as $$
declare pass jsonb; lesson_id_text text; original_day date; actual_day date; starts integer; stored public.schema_publication_occurrences;
begin
  if not public.phase5_programplan_array(track->'passes',10000) then perform public.schema_publication_invalid(); end if;
  for pass in select value from jsonb_array_elements(track->'passes') loop
    perform public.phase4_keys(pass,array['lessonId','originalOn','on','startMin']);
    if not coalesce(public.phase5_programplan_integer(pass->'startMin',0,1439),false)
      or jsonb_typeof(pass->'lessonId') is distinct from 'string'
      or char_length(pass->>'lessonId') not between 1 and 100
      or pass->>'lessonId' ~ '[[:cntrl:]]'
      or not coalesce(lesson_ids ? (pass->>'lessonId'),false) then
      perform public.schema_publication_invalid();
    end if;
    lesson_id_text:=pass->>'lessonId';
    original_day:=public.study_group_date(pass->'originalOn');
    actual_day:=public.study_group_date(pass->'on');
    starts:=(pass->>'startMin')::integer;
    if original_day not between make_date(publication.school_year,7,1) and make_date(publication.school_year+1,6,30)
      or not actual_day=any(days) then perform public.schema_publication_invalid(); end if;

    insert into public.schema_publication_occurrences(publication_id,lesson_id,original_on,on_day,start_min)
      values(publication.id,lesson_id_text,original_day,actual_day,starts)
      on conflict (publication_id,lesson_id,original_on) do nothing returning * into stored;
    if not found then
      select o.* into strict stored from public.schema_publication_occurrences o
      where (o.publication_id,o.lesson_id,o.original_on)=(publication.id,lesson_id_text,original_day);
      if (stored.on_day,stored.start_min) is distinct from (actual_day,starts) then perform public.schema_publication_invalid(); end if;
    end if;
    insert into public.schema_publication_study_pass_targets(pass_id,kind,target_id,subject_code,subject_version,item_code,language_code,term)
    values(stored.id,track->>'kind',(track->>'targetId')::uuid,track->>'subjectCode',(track->>'subjectVersion')::integer,
      track->>'itemCode',track->>'languageCode',track->>'term');
  end loop;
end $$;

create or replace function public.schema_publication(input jsonb) returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,public as $$
declare
  action text:=input->>'action';
  args text[]:=array['action','unitId','schoolYear','period'];
  request_unit uuid;
  request_year integer;
  request_period text;
  request_draft uuid;
  request_revision integer;
  request_hash text;
  request_command uuid;
  command_hash bytea;
  actor public.access_assignments;
  session public.app_sessions;
  identity public.identities;
  draft public.schema_drafts;
  revision public.schema_draft_revisions;
  publication public.schema_publications;
  track jsonb;
  track_kind text;
  track_target uuid;
  track_term text;
  track_days date[];
  sub_code text;
  sub_version integer;
  item text;
  lang text;
  effective_at timestamptz;
  lesson_ids jsonb;
  ht_days date[];
  vt_days date[];
begin
  if action in ('receipt','publish') then
    args:=args||array['draftId','revision','contentHash','commandId'];
  end if;
  if action='publish' then args:=args||array['sourceHash','tracks'];end if;
  perform public.phase4_keys(input,args);
  if action is null or action not in ('status','receipt','publish')
    or not coalesce(public.phase5_programplan_integer(input->'schoolYear',1900,2200),false)
    or input->>'period' is null or input->>'period' not in ('lasar','ht','vt') then
    perform public.schema_publication_invalid();
  end if;
  request_unit:=public.tjanst_uuid(input->'unitId');
  request_year:=(input->>'schoolYear')::integer;
  request_period:=input->>'period';
  actor:=public.schema_draft_actor(request_unit);
  if actor.scope_kind is distinct from 'school' or (action<>'status' and actor.function<>'rektor') then
    raise exception 'Schema publication denied' using errcode='42501';
  end if;

  if action='status' then
    select p.* into publication
    from public.schema_publications p
    where (p.customer_id,p.organizer_id,p.unit_id,p.school_year,p.period)
      =(actor.customer_id,actor.organizer_id,request_unit,request_year,request_period)
    order by p.sequence desc limit 1;
    return public.schema_publication_json(publication);
  end if;

  if not coalesce(public.phase5_programplan_integer(input->'revision',1,2147483647),false)
    or not coalesce(input->>'contentHash' ~ '^sha256:[0-9a-f]{64}$',false) then
    perform public.schema_publication_invalid();
  end if;
  request_draft:=public.tjanst_uuid(input->'draftId');
  request_revision:=(input->>'revision')::integer;
  request_hash:=input->>'contentHash';
  request_command:=public.tjanst_uuid(input->'commandId');
  session:=public.phase5_programplan_session_check();
  if action='publish' then
    if not coalesce(input->>'sourceHash' ~ '^sha256:[0-9a-f]{64}$',false)
      or jsonb_typeof(input->'tracks') is distinct from 'array'
      or jsonb_array_length(input->'tracks')>20000 or octet_length((input->'tracks')::text)>67108864 then
      perform public.schema_publication_invalid();
    end if;
    command_hash:=extensions.digest(convert_to(input::text,'UTF8'),'sha256');
    -- Samma låsordning som schema_command: kund, kommandots ID, utkastets omfång.
    perform pg_advisory_xact_lock(hashtextextended(request_command::text,6120));
  end if;
  select p.* into publication from public.schema_publications p where p.command_id=request_command;
  if found then
    if (publication.customer_id,publication.organizer_id,publication.unit_id,publication.school_year,
        publication.period,publication.actor_identity_id,publication.assignment_id,publication.draft_id,
        publication.draft_revision,publication.content_hash)
      is distinct from (actor.customer_id,actor.organizer_id,request_unit,request_year,request_period,
        session.identity_id,actor.id,request_draft,request_revision,request_hash)
      or (action='publish' and publication.command_hash is distinct from command_hash) then
      raise exception 'Schema publication command changed' using errcode='40001',hint='schema_publication_command_conflict';
    end if;
    return public.schema_publication_json(publication);
  end if;
  if action='receipt' then return public.schema_publication_json(null);end if;

  perform pg_advisory_xact_lock(hashtextextended(request_unit::text||':'||request_year::text||':'||request_period,6117));
  select d.* into draft from public.schema_drafts d
  where (d.customer_id,d.organizer_id,d.unit_id,d.school_year,d.period)
    =(actor.customer_id,actor.organizer_id,request_unit,request_year,request_period)
  for update;
  if draft.id is distinct from request_draft or draft.revision is distinct from request_revision then
    raise exception 'Schema draft changed' using errcode='40001',hint='schema_publication_draft_changed';
  end if;
  select r.* into revision from public.schema_draft_revisions r
  where r.draft_id=draft.id and r.revision=draft.revision;
  if revision.content_hash is distinct from request_hash or revision.source_hash is distinct from input->>'sourceHash' then
    raise exception 'Schema draft changed' using errcode='40001',hint='schema_publication_draft_changed';
  end if;
  if exists(select 1 from public.schema_publications p where p.draft_id=draft.id and p.draft_revision=draft.revision) then
    raise exception 'Schema revision already published' using errcode='40001',hint='schema_publication_already_published';
  end if;
  if revision.document->'requiresRecalculation' is distinct from 'false'::jsonb
    or revision.document->'intentional' is distinct from '[]'::jsonb
    or revision.document#>'{base,metrics,unplaced}' is distinct from '0'::jsonb
    or revision.document#>'{control,total}' is distinct from '0'::jsonb
    or not coalesce(public.phase5_programplan_integer(revision.document#>'{base,metrics,placed}',1,20000),false)
    or jsonb_typeof(revision.document#>'{base,time,calendar,days}') is distinct from 'array' then
    raise exception 'Schema publication requires a checked draft' using errcode='40001',hint='schema_publication_not_ready';
  end if;
  select array_agg((d->>'date')::date) filter (where d->>'term'='ht'),
    array_agg((d->>'date')::date) filter (where d->>'term'='vt')
    into ht_days,vt_days
  from jsonb_array_elements(revision.document#>'{base,time,calendar,days}') d
  where d->'schoolDay'='true'::jsonb;
  if (request_period in ('ht','lasar') and ht_days is null)
    or (request_period in ('vt','lasar') and vt_days is null) then
    raise exception 'Schema publication requires calendar days' using errcode='40001',hint='schema_publication_not_ready';
  end if;

  if exists (select 1 from jsonb_array_elements(input->'tracks') t where t?'passes') then
    select jsonb_object_agg(lesson->>'lesson',true) into lesson_ids
    from jsonb_array_elements(revision.document#>'{source,lessonSources}') lesson
    where lesson->>'lesson' is not null;
  end if;
  effective_at:=clock_timestamp();
  perform public.schema_reconcile_unit_study_starts(actor,request_unit,request_year,request_period,effective_at);

  insert into public.schema_publications(customer_id,organizer_id,unit_id,school_year,period,draft_id,draft_revision,
    content_hash,command_id,command_hash,actor_identity_id,assignment_id,published_at)
  values(actor.customer_id,actor.organizer_id,request_unit,request_year,request_period,draft.id,draft.revision,
    request_hash,request_command,command_hash,session.identity_id,actor.id,effective_at)
  returning * into publication;

  begin
    for track in select value from jsonb_array_elements(input->'tracks') loop
      perform public.phase4_keys(track,case when track?'passes'
        then array['kind','targetId','subjectCode','subjectVersion','itemCode','languageCode','term','days','passes']
        else array['kind','targetId','subjectCode','subjectVersion','itemCode','languageCode','term','days'] end);
      track_kind:=track->>'kind';
      track_term:=track->>'term';
      track_target:=public.tjanst_uuid(track->'targetId');
      if track_kind is null or track_kind not in ('class','group') or track_term is null or track_term not in ('ht','vt')
        or (request_period<>'lasar' and request_period<>track_term)
        or not coalesce(public.phase5_programplan_code(track->'subjectCode'),false)
        or not coalesce(public.phase5_programplan_code(track->'itemCode'),false)
        or not coalesce(public.phase5_programplan_integer(track->'subjectVersion',1,2147483647),false)
        or (track->'languageCode' is distinct from 'null'::jsonb and not coalesce(public.phase5_programplan_code(track->'languageCode'),false))
        or jsonb_typeof(track->'days') is distinct from 'array'
        or jsonb_array_length(track->'days') not between 1 and 366 then
        perform public.schema_publication_invalid();
      end if;
      sub_code:=track->>'subjectCode';sub_version:=(track->>'subjectVersion')::integer;
      item:=track->>'itemCode';lang:=track->>'languageCode';
      select array_agg(distinct day order by day) into track_days
        from (select public.study_group_date(value) as day from jsonb_array_elements(track->'days')) d;
      if cardinality(track_days)<>jsonb_array_length(track->'days')
        or not coalesce(track_days <@ case track_term when 'ht' then ht_days else vt_days end,false)
        or track_days[1]<make_date(request_year,7,1)
        or track_days[cardinality(track_days)]>make_date(request_year+1,6,30)
        or (track_kind='class' and not exists (
          select 1 from public.school_classes c
          where (c.id,c.customer_id,c.organizer_id,c.unit_id)=(track_target,actor.customer_id,actor.organizer_id,request_unit)))
        or (track_kind='group' and not exists (
          select 1 from public.study_groups g
          where (g.id,g.organizer_id,g.unit_id,g.school_year)=(track_target,actor.organizer_id,request_unit,request_year)
            and g.active and (g.subject_code,g.subject_version,g.item_code,g.language_code)
              is not distinct from (sub_code,sub_version,item,lang)
            and g.starts_on<=track_days[1] and g.ends_on>=track_days[cardinality(track_days)])) then
        perform public.schema_publication_invalid();
      end if;
      insert into public.schema_publication_study_tracks
        values(publication.id,track_kind,track_target,sub_code,sub_version,item,lang,track_term,track_days);
      if track?'passes' then
        perform public.schema_store_study_passes(publication,track,track_days,lesson_ids);
      end if;
    end loop;
  exception when unique_violation then
    perform public.schema_publication_invalid();
  end;

  select * into strict identity from public.identities i where i.id=session.identity_id;
  begin
    insert into public.security_events(correlation_id,source,actor_identity_id,actor_issuer,actor_subject,
      session_id,membership_id,assignment_id,customer_id,action,object_type,object_id,outcome,details)
    values(nullif(current_setting('app.correlation_id',true),'')::uuid,'db',identity.id,identity.issuer,identity.subject,
      session.id,actor.membership_id,actor.id,actor.customer_id,'schema_published','schema_publication',publication.id,'ok',
      jsonb_build_object('unitId',request_unit,'schoolYear',request_year,'period',request_period,'draftId',draft.id,'revision',draft.revision));
  exception when others then
    raise exception 'Schema publication audit unavailable' using errcode='55000';
  end;
  return public.schema_publication_json(publication);
end $$;

-- Daterade medlemskap måste gälla den faktiska, eventuellt flyttade, passdagen.
create function public.schema_study_track_days(
  pl public.pupil_placements, requested_year integer, track_kind text, track_target uuid, days date[])
returns setof date language sql stable set search_path=pg_catalog,public as $$
  select distinct d.day
  from unnest(days) d(day)
  where d.day between pl.starts_on and coalesce(pl.ends_on,'infinity'::date)
    and (track_kind='class' and exists (
      select 1 from public.pupil_class_memberships cm
      where (cm.class_id,cm.placement_id,cm.pupil_id,cm.unit_id)=(track_target,pl.id,pl.pupil_id,pl.unit_id)
        and d.day between cm.starts_on and coalesce(cm.ends_on,'infinity'::date)
    ) or track_kind='group' and exists (
      select 1 from public.study_groups g
      join public.study_group_memberships gm on gm.group_id=g.id and gm.unit_id=g.unit_id
      where (g.id,g.unit_id,g.organizer_id,g.school_year)=(track_target,pl.unit_id,pl.organizer_id,requested_year)
        and g.active and gm.pupil_id=pl.pupil_id and gm.cancelled_at is null
        and d.day between greatest(g.starts_on,gm.starts_on) and least(g.ends_on,gm.ends_on)
        and gm.starts_on>=pl.starts_on and gm.ends_on<=coalesce(pl.ends_on,'infinity'::date)
        and not exists (
          select 1 from public.pupil_placements competing where competing.pupil_id=pl.pupil_id
            and competing.unit_id=pl.unit_id and competing.id<>pl.id
            and daterange(competing.starts_on,competing.ends_on,'[]') && daterange(gm.starts_on,gm.ends_on,'[]'))
    ))
$$;

create function public.schema_study_start_candidates(
  pl public.pupil_placements, plan_content jsonb, publication_id uuid default null,
  preview_tracks jsonb default null, preview_school_year integer default null)
returns table(level_id uuid,attempt_id uuid,pass_id uuid,starts_at timestamptz,first_pass_on date)
language sql stable set search_path=pg_catalog,public as $$
  with publications as materialized (
    select distinct on (p.school_year,terms.term) p.id,p.school_year,terms.term
    from public.schema_publications p
    cross join (values('ht'),('vt')) terms(term)
    where preview_tracks is null
      and (p.customer_id,p.organizer_id,p.unit_id)=(pl.customer_id,pl.organizer_id,pl.unit_id)
      and (p.period='lasar' or p.period=terms.term)
      and make_date(p.school_year+1,6,30)>=pl.starts_on
      and make_date(p.school_year,7,1)<=coalesce(pl.ends_on,'infinity'::date)
      and (publication_id is null or p.id=publication_id)
    order by p.school_year,terms.term,p.sequence desc
  ),
  passes as (
    select o.id as pass_id,o.lesson_id,o.original_on,o.on_day,o.start_min,p.school_year,pt.term,
      pt.kind,pt.target_id,pt.subject_code,pt.subject_version,pt.item_code,pt.language_code
    from publications p
    join public.schema_publication_occurrences o on o.publication_id=p.id
    join public.schema_publication_study_pass_targets pt on pt.pass_id=o.id and pt.term=p.term
    union all
    select null::uuid,s->>'lessonId',(s->>'originalOn')::date,(s->>'on')::date,(s->>'startMin')::smallint,
      preview_school_year,t->>'term',t->>'kind',(t->>'targetId')::uuid,t->>'subjectCode',
      (t->>'subjectVersion')::integer,t->>'itemCode',t->>'languageCode'
    from jsonb_array_elements(preview_tracks) t
    cross join lateral jsonb_array_elements(t->'passes') s
    where publication_id is null
  ),
  levels as (
    select (l->>'id')::uuid as level_id,(l#>>'{attempts,0,id}')::uuid as attempt_id,
      l->>'subjectCode' as subject_code,(l->>'subjectVersion')::integer as subject_version,
      l->>'itemCode' as item_code,l->>'languageCode' as language_code,
      l#>'{attempts,0,plannedStart}' as planned_start,l#>'{attempts,0,plannedEnd}' as planned_end
    from jsonb_array_elements(plan_content->'levels') l
    where plan_content#>>'{path,regime}'='national_gy25'
      and l->>'kind'='gy25_level' and jsonb_array_length(l->'attempts')=1
  ),
  matched as (
    -- En samläsning kan ha flera mål men utgör samma undervisningstillfälle.
    select distinct l.level_id,l.attempt_id,p.pass_id,p.lesson_id,p.original_on,p.on_day,
      (p.on_day + make_interval(mins=>p.start_min)) at time zone 'Europe/Stockholm' as starts_at
    from levels l
    join passes p on (p.subject_code,p.subject_version,p.item_code)=(l.subject_code,l.subject_version,l.item_code)
      and p.language_code is not distinct from l.language_code
    where case l.planned_start->>'kind'
        when 'day' then p.on_day>=(l.planned_start->>'date')::date
        when 'term' then p.school_year*2+(p.term='vt')::integer >=
          (l.planned_start->>'schoolYear')::integer*2+(l.planned_start->>'term'='VT')::integer
        else true end
      and case l.planned_end->>'kind'
        when 'day' then p.on_day<=(l.planned_end->>'date')::date
        when 'term' then p.school_year*2+(p.term='vt')::integer <=
          (l.planned_end->>'schoolYear')::integer*2+(l.planned_end->>'term'='VT')::integer
        else true end
      and not exists (
        select 1 from jsonb_array_elements(plan_content->'decisions') d
        where (d->>'kind' in ('reduced','eligibility_opt_out','replaced')
          or (d->>'kind'='adapted' and jsonb_array_length(d->'replacementLevelIds')>0))
          and (d->'levelIds') ? l.level_id::text
          and (d->>'effectiveOn')::date<=p.on_day
          and p.on_day<=coalesce((d->>'endsOn')::date,'infinity'::date))
      and (p.kind<>'group' or exists (
        select 1 from public.study_groups g where g.id=p.target_id
          and (g.subject_code,g.subject_version,g.item_code,g.language_code)
            is not distinct from (p.subject_code,p.subject_version,p.item_code,p.language_code)))
      and exists (select 1 from public.schema_study_track_days(pl,p.school_year,p.kind,p.target_id,array[p.on_day]))
  ),
  ordered as (
    select m.*,dense_rank() over (partition by m.level_id,m.attempt_id order by m.starts_at) as position,
      count(*) over (partition by m.level_id,m.attempt_id,m.starts_at) as simultaneous
    from matched m
  )
  select m.level_id,m.attempt_id,m.pass_id,m.starts_at,m.on_day
  from ordered m where m.position=1 and m.simultaneous=1
$$;

-- Dagens gällande version och den senaste bearbetningsversionen behåller sina
-- respektive tillstånd och gällandedatum. Bara startfältet får ett nytt faktum.
create function public.schema_reconcile_study_plan_starts(
  a public.access_assignments, pl public.pupil_placements,
  as_of timestamptz, affected_year integer default null, affected_period text default null)
returns void language plpgsql volatile set search_path=pg_catalog,public as $$
declare
  plan public.individual_study_plans;
  effective_version public.individual_study_plan_revisions;
  latest public.individual_study_plan_revisions;
  stockholm_day date:=(as_of at time zone 'Europe/Stockholm')::date;
  next_effective jsonb; next_latest jsonb; revision_no integer; candidate record;
  effective_path text[]; latest_path text[]; newest_facts jsonb; fact jsonb;
begin
  if stockholm_day not between pl.starts_on and coalesce(pl.ends_on,'infinity'::date) then return; end if;
  select p.* into plan from public.individual_study_plans p
  where (p.placement_id,p.customer_id,p.pupil_id,p.unit_id,p.offering_id)
    =(pl.id,a.customer_id,pl.pupil_id,pl.unit_id,pl.offering_id) for update;
  if not found then return; end if;
  select r.* into latest from public.individual_study_plan_revisions r
  where r.plan_id=plan.id order by r.revision desc limit 1;
  if not found then return; end if;
  effective_version:=public.individual_study_plan_on(plan.id,stockholm_day);
  if effective_version.plan_id is null then
    if latest.state<>'draft' then return; end if;
    effective_version:=latest;
  end if;
  if not exists (
    select 1 from public.schema_publications p
    join public.schema_publication_occurrences o on o.publication_id=p.id
    where (p.customer_id,p.organizer_id,p.unit_id)=(pl.customer_id,pl.organizer_id,pl.unit_id)
      and o.on_day between pl.starts_on and stockholm_day
  ) then return; end if;
  next_effective:=effective_version.content;
  next_latest:=latest.content;
  revision_no:=latest.revision;

  for candidate in
    select c.*
    from public.schema_study_start_candidates(pl,effective_version.content) c
    join public.schema_publication_occurrences o on o.id=c.pass_id
    join public.schema_publications p on p.id=o.publication_id
    where c.starts_at<=as_of
      and (affected_year is null or p.school_year=affected_year)
      and (affected_period is null or affected_period='lasar' or exists (
        select 1 from public.schema_publication_study_pass_targets t
        where t.pass_id=c.pass_id and t.term=affected_period))
      and not exists (
        select 1 from public.individual_study_plan_schedule_starts old
        where (old.plan_id,old.attempt_id)=(plan.id,c.attempt_id))
  loop
    select array['levels',(l.nr-1)::text,'attempts',(s.nr-1)::text,'actual'] into effective_path
    from jsonb_array_elements(next_effective->'levels') with ordinality l(value,nr)
    cross join lateral jsonb_array_elements(l.value->'attempts') with ordinality s(value,nr)
    where l.value->>'id'=candidate.level_id::text and s.value->>'id'=candidate.attempt_id::text;
    if (next_effective#>effective_path) @> '{"certainty":"recorded","start":null,"end":null}'::jsonb is not true then
      continue;
    end if;
    select array['levels',(l.nr-1)::text,'attempts',(s.nr-1)::text,'actual'] into latest_path
    from jsonb_array_elements(next_latest->'levels') with ordinality l(value,nr)
    cross join lateral jsonb_array_elements(l.value->'attempts') with ordinality s(value,nr)
    where l.value->>'id'=candidate.level_id::text and s.value->>'id'=candidate.attempt_id::text;
    if latest_path is not null then
      newest_facts:=next_latest#>latest_path;
      if newest_facts @> '{"certainty":"recorded","start":null,"end":null}'::jsonb is not true then continue; end if;
    end if;

    insert into public.individual_study_plan_schedule_starts(plan_id,level_id,attempt_id,pass_id)
      values(plan.id,candidate.level_id,candidate.attempt_id,candidate.pass_id);
    fact:=jsonb_build_object('on',candidate.first_pass_on,'source',jsonb_build_object('kind','published_schedule','id',candidate.pass_id));
    next_effective:=jsonb_set(next_effective,effective_path||'start'::text,fact);
    if latest_path is not null then next_latest:=jsonb_set(next_latest,latest_path||'start'::text,fact);end if;
  end loop;

  if next_effective=effective_version.content then return; end if;
  insert into public.individual_study_plan_revisions(plan_id,revision,state,effective_on,catalog_id,source_token,content,actor_identity_id,assignment_id)
    values(plan.id,revision_no+1,effective_version.state,effective_version.effective_on,effective_version.catalog_id,
      effective_version.source_token,next_effective,public.current_identity_id(),a.id);
  if latest.revision<>effective_version.revision then
    insert into public.individual_study_plan_revisions(plan_id,revision,state,effective_on,catalog_id,source_token,content,actor_identity_id,assignment_id)
      values(plan.id,revision_no+2,latest.state,latest.effective_on,latest.catalog_id,
        latest.source_token,next_latest,public.current_identity_id(),a.id);
  end if;
  perform public.individual_study_plan_audit(a,pl,'individual_study_plan_schedule_started');
end $$;

create function public.schema_reconcile_unit_study_starts(
  a public.access_assignments, target_unit uuid, target_year integer, target_period text, as_of timestamptz)
returns void language plpgsql volatile set search_path=pg_catalog,public as $$
declare pl public.pupil_placements; stockholm_day date:=(as_of at time zone 'Europe/Stockholm')::date;
begin
  if not exists (
    select 1 from public.schema_publications p
    join public.schema_publication_occurrences o on o.publication_id=p.id
    where (p.customer_id,p.organizer_id,p.unit_id,p.school_year)=(a.customer_id,a.organizer_id,target_unit,target_year)
      and (target_period='lasar' or p.period in ('lasar',target_period))
      and o.on_day<=stockholm_day
  ) then return; end if;
  for pl in
    select p.* from public.pupil_placements p
    join public.individual_study_plans s on (s.placement_id,s.unit_id,s.pupil_id,s.customer_id)
      =(p.id,p.unit_id,p.pupil_id,p.customer_id)
    join public.pupils pupil on (pupil.id,pupil.customer_id,pupil.organizer_id)=(p.pupil_id,p.customer_id,p.organizer_id)
    where (p.customer_id,p.organizer_id,p.unit_id)=(a.customer_id,a.organizer_id,target_unit)
      and stockholm_day between p.starts_on and coalesce(p.ends_on,'infinity'::date)
      and make_date(target_year+1,6,30)>=p.starts_on
      and make_date(target_year,7,1)<=coalesce(p.ends_on,'infinity'::date)
      and public.phase4_scope(a.id,p.pupil_id,p.unit_id)
      and (not pupil.protected_identity or public.phase4_can_read_protected(p.pupil_id,p.unit_id))
    order by p.id
  loop
    perform public.schema_reconcile_study_plan_starts(a,pl,as_of,target_year,target_period);
  end loop;
end $$;

-- Inga klienter kan ange klocka, källpass eller vilken faktisk start som ska
-- räknas fram. Befintliga RPC-valideringar, historiska läsningar och kvitton består.
alter function public.individual_study_plan_read(jsonb) rename to individual_study_plan_read_before_schedule_start;
alter function public.individual_study_plan_command(jsonb) rename to individual_study_plan_command_before_schedule_start;

create function public.individual_study_plan_read(input jsonb)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public as $$
declare a public.access_assignments; pl public.pupil_placements;
begin
  if input->>'view'='current' then
    a:=public.elective_staff_scope(public.tjanst_uuid(input->'unitId'));
    pl:=public.individual_study_plan_scope(input,a);
    perform public.phase5_programplan_session_check();
    perform public.schema_reconcile_study_plan_starts(a,pl,clock_timestamp());
  end if;
  return public.individual_study_plan_read_before_schedule_start(input);
end $$;

create function public.individual_study_plan_command(input jsonb)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public as $$
declare a public.access_assignments; pl public.pupil_placements; cmd jsonb:=input->'command';
begin
  a:=public.elective_staff_scope(public.tjanst_uuid(cmd->'unitId'));
  pl:=public.individual_study_plan_scope(cmd,a);
  perform public.phase5_programplan_session_check();
  perform public.schema_reconcile_study_plan_starts(a,pl,clock_timestamp());
  return public.individual_study_plan_command_before_schedule_start(input);
end $$;

revoke all on function public.schema_store_study_passes(public.schema_publications,jsonb,date[],jsonb),
  public.schema_study_track_days(public.pupil_placements,integer,text,uuid,date[]),
  public.schema_study_start_candidates(public.pupil_placements,jsonb,uuid,jsonb,integer),
  public.schema_reconcile_study_plan_starts(public.access_assignments,public.pupil_placements,timestamptz,integer,text),
  public.schema_reconcile_unit_study_starts(public.access_assignments,uuid,integer,text,timestamptz),
  public.individual_study_plan_read_before_schedule_start(jsonb),public.individual_study_plan_command_before_schedule_start(jsonb),
  public.individual_study_plan_read(jsonb),public.individual_study_plan_command(jsonb)
  from public,anon,authenticated,service_role,skolplattform_worker;
grant execute on function public.individual_study_plan_read(jsonb),public.individual_study_plan_command(jsonb) to skolplattform_worker;
