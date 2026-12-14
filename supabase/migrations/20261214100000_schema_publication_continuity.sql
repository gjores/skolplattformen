-- Schema 2.0. Jämför verkliga, ännu inte påbörjade ämnespass i varje termin.
-- CalendarEvent behåller sin identitet (pass och ursprungsdatum) vid en flytt.
-- Endast publiceringen har skrivansvar. Jämförelsen registrerar varken start eller närvaro.
create function public.schema_publication_continuity(
  actor public.access_assignments, school uuid, yr integer, period_key text, proposal jsonb, as_of timestamptz,
  proposal_draft uuid, proposal_revision integer)
returns jsonb language sql stable set search_path=pg_catalog,public set jit=off as $$
  with latest as materialized (
    select distinct on (t.term) t.term,p.id,p.period,p.draft_revision,p.draft_id
    from public.schema_publications p cross join (values('ht'),('vt')) t(term)
    where (p.customer_id,p.organizer_id,p.unit_id,p.school_year)=(actor.customer_id,actor.organizer_id,school,yr)
      and p.period in ('lasar',t.term) and period_key in ('lasar',t.term)
    order by t.term,p.sequence desc
  ), snapshots as materialized (
    select l.term,side.proposed,r.document
    from latest l cross join lateral (values(false,l.draft_id,l.draft_revision),(true,proposal_draft,proposal_revision))
      side(proposed,draft_id,revision)
    join public.schema_draft_revisions r on (r.draft_id,r.revision,r.customer_id,r.organizer_id)=
      (side.draft_id,side.revision,actor.customer_id,actor.organizer_id)
  ), rooms as materialized (
    select s.term,s.proposed,r->>'id' room_id,r->>'name' room
    from snapshots s cross join lateral jsonb_array_elements(s.document#>'{base,rooms}') r
  ), placements as materialized (
    select s.term,s.proposed,p->>'lesson' lesson_id,p->>'room' room_id
    from snapshots s cross join lateral jsonb_array_elements(s.document->'placements') p
  ), overrides as materialized (
    select s.term,s.proposed,o->>'lesson' lesson_id,(o->>'originalDate')::date original_on,o->>'room' room_id
    from snapshots s cross join lateral (
      select value from jsonb_array_elements(s.document->'datedOverrides')
      union all
      select m.value from jsonb_array_elements(s.document->'datedActivities') a
        cross join lateral jsonb_array_elements(a->'moves') m
    ) x(o)
  ), proposed as materialized (
    select t.* from jsonb_to_recordset(proposal) t(kind text,"targetId" uuid,"subjectCode" text,
      "subjectVersion" integer,"itemCode" text,"languageCode" text,term text,days date[],passes jsonb)
    join latest l using(term)
  ), events as materialized (
    select false as proposed,pt.kind,pt.target_id,pt.subject_code,pt.subject_version,pt.item_code,pt.language_code,
      pt.term,o.lesson_id,o.original_on,o.on_day,o.start_min
    from latest l
    join public.schema_publication_occurrences o on o.publication_id=l.id
    join public.schema_publication_study_pass_targets pt on pt.pass_id=o.id and pt.term=l.term
    union all
    select true,t.kind,t."targetId",t."subjectCode",t."subjectVersion",t."itemCode",t."languageCode",
      t.term,p."lessonId",p."originalOn",p."on",p."startMin"
    from proposed t cross join lateral jsonb_to_recordset(t.passes) p("lessonId" text,"originalOn" date,"on" date,"startMin" integer)
    union all
    -- En aktivitet med ämnestid kan ha ett datum utan ordinarie lektionspass.
    -- Den får varken bli ett påhittat pass eller ge ett säkert besked om total förlust.
    select true,t.kind,t."targetId",t."subjectCode",t."subjectVersion",t."itemCode",t."languageCode",
      t.term,null,null,d.day,null
    from proposed t cross join lateral unnest(t.days) d(day)
    where not exists (select 1 from jsonb_array_elements(t.passes) p where (p->>'on')::date=d.day)
  ), days_by_target as materialized (
    select kind,target_id,array_agg(distinct on_day) days from events
    where on_day >= (as_of at time zone 'Europe/Stockholm')::date group by kind,target_id
  ), roster as materialized (
    select pl as placement,pl.id placement_id,pl.pupil_id,p.display_name,s.id plan_id
    from public.pupil_placements pl
    join public.pupils p on (p.id,p.customer_id,p.organizer_id)=(pl.pupil_id,pl.customer_id,pl.organizer_id)
    join public.individual_study_plans s on (s.placement_id,s.pupil_id,s.unit_id,s.customer_id)
      =(pl.id,pl.pupil_id,pl.unit_id,pl.customer_id)
    where (pl.customer_id,pl.organizer_id,pl.unit_id)=(actor.customer_id,actor.organizer_id,school)
      and pl.starts_on<=make_date(yr+1,6,30) and coalesce(pl.ends_on,'infinity'::date)>=greatest(
        make_date(yr,7,1),(as_of at time zone 'Europe/Stockholm')::date)
      and public.phase4_scope(actor.id,p.id,school)
      and (not p.protected_identity or public.phase4_can_read_protected(p.id,school))
      and exists (select 1 from latest)
  ), membership_days as materialized (
    select r.plan_id,d.kind,d.target_id,day.on_day
    from roster r cross join lateral public.schema_study_coverage_targets(r.placement) t
    join days_by_target d using(kind,target_id)
    cross join lateral public.schema_study_track_days(r.placement,yr,d.kind,d.target_id,d.days) day(on_day)
  ), versions as (
    -- Senaste gällande version på passets dag. Ett utkast kan bara ge uppföljning.
    select r.*,lead(r.valid_from) over (partition by r.plan_id order by r.valid_from) valid_until
    from (
      select distinct on (s.plan_id,s.effective_on) s.plan_id,s.revision,s.state,s.content,
        coalesce(s.effective_on,'-infinity'::date) valid_from
      from public.individual_study_plan_revisions s join roster using(plan_id)
      order by s.plan_id,s.effective_on,s.revision desc
    ) r
  ), levels as materialized (
    select v.plan_id,v.revision,v.valid_from,v.valid_until,l->>'id' level_id,l->>'label' label,
      l->>'subjectCode' subject_code,(l->>'subjectVersion')::integer subject_version,
      l->>'itemCode' item_code,l->>'languageCode' language_code,a->>'id' attempt_id,
      a->'plannedStart' planned_start,a->'plannedEnd' planned_end,
      (a#>>'{actual,end,on}')::date ended,v.content->'decisions' decisions,
      (v.state='current' and jsonb_array_length(l->'attempts')=1
        and a#>>'{actual,certainty}'='recorded' and a#>>'{actual,end,on}' is null
        and a#>>'{plannedStart,kind}' in ('term','day') and a#>>'{plannedEnd,kind}' in ('term','day')) certain
    from versions v cross join lateral jsonb_array_elements(v.content->'levels') l
    cross join lateral jsonb_array_elements(l->'attempts') a
    where v.content#>>'{path,regime}'='national_gy25' and l->>'kind'='gy25_level'
  ), eligible as (
    select e.*,l.plan_id,l.revision,l.level_id,l.attempt_id,l.label,
      l.certain is true and not exists (
        select 1 from jsonb_array_elements(l.decisions) decision
        where (decision->'levelIds' ? l.level_id or jsonb_array_length(decision->'levelIds')=0)
          and e.on_day between (decision->>'effectiveOn')::date and coalesce((decision->>'endsOn')::date,'infinity'::date)
          and (decision->>'kind'<>'extended' or jsonb_array_length(decision->'levelIds')=0)
      ) as certain
    from events e join membership_days a using(kind,target_id,on_day)
    join levels l on l.plan_id=a.plan_id and (l.subject_code,l.subject_version,l.item_code)=(e.subject_code,e.subject_version,e.item_code)
      and l.language_code is not distinct from e.language_code
    where e.on_day>=l.valid_from and (l.valid_until is null or e.on_day<l.valid_until)
      and (l.ended is null or e.on_day<l.ended)
      and case l.planned_start->>'kind'
        when 'day' then e.on_day>=(l.planned_start->>'date')::date
        when 'term' then yr*2+(e.term='vt')::integer >=
          (l.planned_start->>'schoolYear')::integer*2+(l.planned_start->>'term'='VT')::integer
        else true end
      and case l.planned_end->>'kind'
        when 'day' then e.on_day<=(l.planned_end->>'date')::date
        when 'term' then yr*2+(e.term='vt')::integer <=
          (l.planned_end->>'schoolYear')::integer*2+(l.planned_end->>'term'='VT')::integer
        else true end
      and not exists (
        select 1 from jsonb_array_elements(l.decisions) decision
        where decision->'levelIds' ? l.level_id
          and (decision->>'kind' in ('reduced','eligibility_opt_out','replaced')
            or (decision->>'kind'='adapted' and jsonb_array_length(decision->'replacementLevelIds')>0))
          and e.on_day between (decision->>'effectiveOn')::date and coalesce((decision->>'endsOn')::date,'infinity'::date)
      )
  ), matched as materialized (
    -- Eleven kan delta både genom klass och grupp i en samläsning.
    select plan_id,revision,level_id,attempt_id,label,term,proposed,lesson_id,original_on,on_day,start_min,
      min(target_id::text) filter(where kind='group') group_id,
      bool_and(certain) and lesson_id is not null as certain,
      (on_day+make_interval(mins=>start_min)) at time zone 'Europe/Stockholm' as starts_at
    from eligible
    group by plan_id,revision,level_id,attempt_id,label,term,proposed,lesson_id,original_on,on_day,start_min
  ), remaining as (
    select *,count(*) over(partition by plan_id,revision,level_id,attempt_id,term,proposed,starts_at) simultaneous,
      jsonb_build_object('lessonId',lesson_id,'originalOn',original_on,'on',on_day,'startMin',start_min) pass
    from matched where starts_at>as_of or starts_at is null
  ), losses as (
    select plan_id,revision,level_id,attempt_id,label,term,
      min(group_id) filter (where not proposed) group_id,
      case when not bool_and(certain and simultaneous=1) then 'review'
        when count(*) filter(where proposed)=0 then 'lost' else 'partial' end as reason,
      jsonb_agg(pass order by starts_at,lesson_id,original_on) filter(where not proposed) as old_passes,
      coalesce(jsonb_agg(pass order by starts_at,lesson_id,original_on) filter(where proposed and lesson_id is not null),'[]'::jsonb) as new_passes
    from remaining
    group by plan_id,revision,level_id,attempt_id,label,term
    having count(*) filter(where not proposed)>count(*) filter(where proposed and lesson_id is not null)
  ), differences as (
    select x.*,(
      select min((o->>'on')::date) from jsonb_array_elements(x.old_passes) o
      where not exists(select 1 from jsonb_array_elements(x.new_passes) n
        where (o->>'on',o->>'startMin')=(n->>'on',n->>'startMin'))
    ) first_day
    from losses x
  ), pupil_passes as materialized (
    -- Salnamnet hämtas ur respektive revisions salregister. Ett daterat
    -- undantag med tom sal ska aldrig få grundschemats sal i efterhand.
    select distinct m.plan_id,m.level_id,m.on_day,m.starts_at,m.start_min,m.proposed,m.label,m.lesson_id,m.original_on,r.room
    from matched m
    left join placements p using(term,proposed,lesson_id)
    left join overrides o using(term,proposed,lesson_id,original_on)
    left join rooms r on (r.term,r.proposed,r.room_id)=(m.term,m.proposed,
      case when o.original_on is not null then o.room_id else p.room_id end)
    where m.lesson_id is not null
  ), changed as (
    select plan_id,on_day,start_min,level_id,room from pupil_passes where starts_at>as_of
    group by plan_id,on_day,start_min,level_id,room
    having count(*) filter(where proposed)<>count(*) filter(where not proposed)
  ), example as materialized (
    select plan_id,on_day from changed order by on_day,start_min,plan_id limit 1
  ), day_views as (
    select m.plan_id,m.on_day,jsonb_agg(jsonb_build_object('label',m.label,'proposed',m.proposed,
      'startMin',m.start_min,'lessonId',m.lesson_id,'originalOn',m.original_on,'room',m.room)
      order by m.proposed,m.start_min,m.lesson_id,m.original_on,m.label) items
    from pupil_passes m join (select plan_id,first_day as on_day from differences
      union select plan_id,on_day from example) d using(plan_id,on_day)
    group by m.plan_id,m.on_day
  )
  select jsonb_build_object(
    'asOf',(as_of at time zone 'Europe/Stockholm')::date,
    'example',(select jsonb_build_object('name',r.display_name,'on',x.on_day,'day',d.items)
      from example x join roster r using(plan_id) join day_views d using(plan_id,on_day)),
    'compared',coalesce((select jsonb_agg(jsonb_build_object('term',term,'period',period,
      'publicationId',id,'revision',draft_revision) order by term) from latest),'[]'::jsonb),
    'losses',coalesce((select jsonb_agg(jsonb_build_object(
      'pupilId',r.pupil_id,'placementId',r.placement_id,'name',r.display_name,'classLabel',cl.name,
      'groupId',g.id,'groupLabel',g.name,'levelId',x.level_id,'attemptId',x.attempt_id,'label',x.label,'term',x.term,
      'before',x.old_passes,'after',x.new_passes,'reason',x.reason,'firstOn',coalesce(x.first_day,(x.old_passes->0->>'on')::date),
      'day',coalesce(d.items,'[]'::jsonb)
    ) order by x.reason,x.term,x.label,r.display_name,r.placement_id,x.level_id,x.attempt_id,x.revision)
    from differences x join roster r using(plan_id)
    left join day_views d on d.plan_id=x.plan_id and d.on_day=x.first_day
    left join public.study_groups g on g.id=x.group_id::uuid and g.unit_id=school and g.organizer_id=actor.organizer_id
    left join lateral (
      select c.name from public.pupil_class_memberships cm join public.school_classes c on c.id=cm.class_id
      where (cm.placement_id,cm.pupil_id,cm.unit_id)=(r.placement_id,r.pupil_id,school)
        and coalesce(x.first_day,(x.old_passes->0->>'on')::date) between cm.starts_on and coalesce(cm.ends_on,'infinity'::date)
      order by cm.starts_on desc,cm.id limit 1
    ) cl on true),'[]'::jsonb)
  )
$$;

create function public.schema_publication_coverage_preview(input jsonb)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public as $$
declare report jsonb; actor public.access_assignments; school uuid; yr integer;
begin
  if not (input?'tracks') then perform public.schema_publication_invalid(); end if;
  -- Ordinarie kontroll kräver rätt skoluppdrag, MFA, rektor och aktuellt utkast.
  report:=public.schema_publication_coverage(input)-'digest';
  school:=public.tjanst_uuid(input->'unitId');
  yr:=(input->>'schoolYear')::integer;
  actor:=public.schema_draft_actor(school);
  report:=report||jsonb_build_object('continuity',public.schema_publication_continuity(
    actor,school,yr,input->>'period',input->'tracks',statement_timestamp(),
    (input->>'draftId')::uuid,(input->>'revision')::integer));
  if octet_length(report::text)>8388608 then
    raise exception 'Study coverage report too large' using errcode='54000',hint='schema_publication_coverage_too_large';
  end if;
  return report||jsonb_build_object('digest','sha256:'||encode(extensions.digest(convert_to(report::text,'UTF8'),'sha256'),'hex'));
end $$;

-- Alla perioder för samma skola och läsår delar lås vid publicering eftersom ett
-- helår ersätter båda terminer. Redan utförda kommandon har kvar samma kvitto.
alter function public.schema_publication(jsonb) rename to schema_publication_before_continuity;
create function public.schema_publication(input jsonb)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public as $$
declare actor public.access_assignments; school uuid; report jsonb;
begin
  if input->>'action' is distinct from 'publish' then
    return public.schema_publication_before_continuity(input);
  end if;
  school:=public.tjanst_uuid(input->'unitId');
  actor:=public.schema_draft_actor(school);
  if actor.scope_kind is distinct from 'school' or actor.function<>'rektor' then
    raise exception 'Schema publication denied' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(school::text||':'||(input->>'schoolYear'),6121));
  if not exists (select 1 from public.schema_publications p where p.command_id=public.tjanst_uuid(input->'commandId')) then
    report:=public.schema_publication_coverage_preview(jsonb_build_object(
      'unitId',school,'schoolYear',input->'schoolYear','period',input->'period','draftId',input->'draftId',
      'revision',input->'revision','tracks',input->'tracks'));
    if exists (select 1 from jsonb_array_elements(report#>'{continuity,losses}') item where item->>'reason'='lost') then
      raise exception 'Schema would remove remaining lessons' using errcode='40001',hint='schema_publication_continuity_blocked';
    end if;
    if input->>'coverageDigest' is distinct from report->>'digest' then
      raise exception 'Study coverage has changed' using errcode='40001',hint='schema_publication_coverage_changed';
    end if;
  end if;
  return public.schema_publication_before_continuity(input-'coverageDigest');
end $$;

revoke all on function public.schema_publication_continuity(public.access_assignments,uuid,integer,text,jsonb,timestamptz,uuid,integer),
  public.schema_publication_before_continuity(jsonb),public.schema_publication_coverage_preview(jsonb),
  public.schema_publication(jsonb) from public,anon,authenticated,service_role,skolplattform_worker;
grant execute on function public.schema_publication_coverage_preview(jsonb),public.schema_publication(jsonb) to skolplattform_worker;
