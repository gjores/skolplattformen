-- SP-13. Coverage is evaluated inside the existing school and pupil scopes.
-- The same dated placement, group and subject references are used for previews and saved publications.
create function public.schema_study_planned_bound(value jsonb, upper_bound boolean, target_year integer,
  autumn_days date[], spring_days date[])
returns date
language sql immutable set search_path=pg_catalog as $$
  select case value->>'kind'
    when 'day' then (value->>'date')::date
    when 'term' then coalesce(
      case when (value->>'schoolYear')::integer=target_year then
        case value->>'term' when 'HT' then autumn_days[case when upper_bound then cardinality(autumn_days) else 1 end]
          when 'VT' then spring_days[case when upper_bound then cardinality(spring_days) else 1 end] end
      end,
      case value->>'term'
        when 'HT' then make_date((value->>'schoolYear')::integer,
          case when upper_bound then 12 else 7 end,case when upper_bound then 31 else 1 end)
        when 'VT' then make_date((value->>'schoolYear')::integer+1,
          case when upper_bound then 6 else 1 end,case when upper_bound then 30 else 1 end)
      end)
    end
$$;

create function public.schema_publication_coverage_days(document jsonb, target_period text)
returns date[]
language sql immutable set search_path=pg_catalog as $$
  select coalesce(array_agg((d->>'date')::date order by d->>'date'),'{}'::date[])
  from jsonb_array_elements(document#>'{base,time,calendar,days}') d
  where d->>'schoolDay'='true' and (target_period='lasar' or d->>'term'=target_period)
$$;

create function public.schema_publication_coverage_tracks(target_publication uuid, target_period text)
returns jsonb
language sql stable set search_path=pg_catalog,public as $$
  select coalesce(jsonb_agg(jsonb_build_object('kind',t.kind,'targetId',t.target_id,'subjectCode',t.subject_code,
    'subjectVersion',t.subject_version,'itemCode',t.item_code,'languageCode',t.language_code,'term',t.term,'days',t.days)),'[]'::jsonb)
  from public.schema_publication_study_tracks t
  where t.publication_id=target_publication and (target_period='lasar' or t.term=target_period)
$$;

create function public.schema_study_coverage_targets(pl public.pupil_placements)
returns table(kind text,target_id uuid)
language sql stable set search_path=pg_catalog,public as $$
  select 'class',cm.class_id from public.pupil_class_memberships cm
  where (cm.placement_id,cm.pupil_id,cm.unit_id)=(pl.id,pl.pupil_id,pl.unit_id)
  union
  select 'group',gm.group_id from public.study_group_memberships gm
  where (gm.pupil_id,gm.unit_id)=(pl.pupil_id,pl.unit_id) and gm.cancelled_at is null
$$;

create function public.schema_study_coverage_tracks(pl public.pupil_placements, target_year integer, track_data jsonb)
returns table(subject_code text,subject_version integer,item_code text,language_code text,pass_day date)
language sql stable set search_path=pg_catalog,public as $$
  select t."subjectCode",t."subjectVersion",t."itemCode",t."languageCode",matched.day
  from jsonb_to_recordset(track_data) as t(kind text,"targetId" uuid,"subjectCode" text,"subjectVersion" integer,
    "itemCode" text,"languageCode" text,days date[])
  join public.schema_study_coverage_targets(pl) target on (target.kind,target.target_id)=(t.kind,t."targetId")
  cross join lateral public.schema_study_track_days(pl,target_year,t.kind,t."targetId",t.days) matched(day)
$$;

create function public.schema_study_coverage_level_issues(pl public.pupil_placements, content jsonb, target_year integer,
  calendar_days date[], autumn_days date[], spring_days date[], track_data jsonb, target_publication uuid,
  is_hypothetical boolean)
returns table(level_id uuid,attempt_id uuid,label text,reason text)
language sql stable set search_path=pg_catalog,public as $$
  with expected as materialized (
    select l as level,a as attempt,coverage.days
    from jsonb_array_elements(content->'levels') l
    cross join lateral jsonb_array_elements(l->'attempts') a
    cross join lateral (
      select public.schema_study_planned_bound(a->'plannedStart',false,target_year,autumn_days,spring_days) as explicit_start,
        public.schema_study_planned_bound(a->'plannedEnd',true,target_year,autumn_days,spring_days) as explicit_end
    ) planned
    cross join lateral (
      -- A lone exact date covers the rest of its term in that direction.
      select coalesce(planned.explicit_start,case
          when planned.explicit_end between autumn_days[1] and autumn_days[cardinality(autumn_days)] then autumn_days[1]
          when planned.explicit_end between spring_days[1] and spring_days[cardinality(spring_days)] then spring_days[1]
          else make_date(extract(year from planned.explicit_end)::integer,
            case when extract(month from planned.explicit_end)>=7 then 7 else 1 end,1) end) as planned_start,
        coalesce(planned.explicit_end,case
          when planned.explicit_start between autumn_days[1] and autumn_days[cardinality(autumn_days)] then autumn_days[cardinality(autumn_days)]
          when planned.explicit_start between spring_days[1] and spring_days[cardinality(spring_days)] then spring_days[cardinality(spring_days)]
          when extract(month from planned.explicit_start)>=7 then make_date(extract(year from planned.explicit_start)::integer,12,31)
          else make_date(extract(year from planned.explicit_start)::integer,6,30) end) as planned_end,
        (a#>>'{actual,end,on}')::date as actual_end
    ) bounds
    cross join lateral (
      select array_agg(d.day) as days
      from unnest(calendar_days) d(day)
      where d.day between greatest(bounds.planned_start,pl.starts_on)
        and least(bounds.planned_end,pl.ends_on,bounds.actual_end)
        and not exists (
          select 1 from jsonb_array_elements(content->'decisions') decision
          where decision->'levelIds' ? (l->>'id')
            and (decision->>'kind' in ('reduced','eligibility_opt_out','replaced')
              or (decision->>'kind'='adapted' and jsonb_array_length(decision->'replacementLevelIds')>0))
            and d.day between (decision->>'effectiveOn')::date and coalesce((decision->>'endsOn')::date,'infinity'::date)
        )
    ) coverage
    where bounds.planned_start is not null and coverage.days is not null
  ), matches as materialized (
    select * from public.schema_study_coverage_tracks(pl,target_year,track_data)
    where exists(select 1 from expected)
  ), candidates as materialized (
    select c.level_id,c.attempt_id
    from public.schema_study_start_candidates(pl,content,target_publication,
      case when is_hypothetical then (
        select coalesce(jsonb_agg(t.data),'[]'::jsonb)
        from jsonb_array_elements(track_data) t(data)
        join public.schema_study_coverage_targets(pl) target
          on (target.kind,target.target_id)=(t.data->>'kind',(t.data->>'targetId')::uuid)
      ) end,
      case when is_hypothetical then target_year end) c
    where exists(select 1 from matches)
  ), classified as (
    select (e.level->>'id')::uuid level_id,(e.attempt->>'id')::uuid attempt_id,e.level->>'label' label,
      case
        when e.level->>'kind'<>'gy25_level' then 'unsupported_level'
        when jsonb_array_length(e.level->'attempts')<>1 then 'ambiguous_attempt'
        when not exists (
          select 1 from matches m
          where (m.subject_code,m.subject_version,m.item_code)=(e.level->>'subjectCode',(e.level->>'subjectVersion')::integer,e.level->>'itemCode')
            and m.language_code is not distinct from e.level->>'languageCode' and m.pass_day=any(e.days)
        ) then 'no_published_lesson'
        when not exists (
          select 1 from candidates c
          where c.level_id=(e.level->>'id')::uuid and c.attempt_id=(e.attempt->>'id')::uuid
        ) then 'ambiguous_attempt'
      end reason
    from expected e
  )
  select * from classified where classified.reason is not null
$$;

create function public.schema_publication_coverage(input jsonb)
returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,public as $$
declare
  actor public.access_assignments;
  target_unit uuid;
  target_year integer;
  target_period text;
  target_publication uuid;
  document jsonb;
  calendar_days date[];
  autumn_days date[];
  spring_days date[];
  track_data jsonb;
  report jsonb;
begin
  if input?'tracks' then
    perform public.phase4_keys(input,array['unitId','schoolYear','period','draftId','revision','tracks']);
  elsif input?'latest' then
    perform public.phase4_keys(input,array['unitId','schoolYear','period','publicationId','latest']);
    if input->'latest' is distinct from 'true'::jsonb then perform public.schema_publication_invalid();end if;
  else
    perform public.phase4_keys(input,array['unitId','schoolYear','period','publicationId']);
  end if;
  if not coalesce(public.phase5_programplan_integer(input->'schoolYear',1900,2200),false)
    or not coalesce(input->>'period' in ('lasar','ht','vt'),false) then
    perform public.schema_publication_invalid();
  end if;
  target_unit:=public.tjanst_uuid(input->'unitId');
  target_year:=(input->>'schoolYear')::integer;
  target_period:=input->>'period';
  actor:=public.schema_draft_actor(target_unit);
  if actor.scope_kind is distinct from 'school' then
    raise exception 'Study coverage denied' using errcode='42501';
  end if;

  if input?'tracks' then
    if actor.function<>'rektor' then raise exception 'Study coverage denied' using errcode='42501';end if;
    if not coalesce(public.phase5_programplan_integer(input->'revision',1,2147483647),false)
      or jsonb_typeof(input->'tracks') is distinct from 'array'
      or jsonb_array_length(input->'tracks')>20000 or octet_length((input->'tracks')::text)>16777216 then
      perform public.schema_publication_invalid();
    end if;
    select r.document into document
    from public.schema_drafts d join public.schema_draft_revisions r on r.draft_id=d.id and r.revision=d.revision
    where d.id=public.tjanst_uuid(input->'draftId') and d.revision=(input->>'revision')::integer
      and (d.customer_id,d.organizer_id,d.unit_id,d.school_year,d.period)
        =(actor.customer_id,actor.organizer_id,target_unit,target_year,target_period);
    if not found then
      raise exception 'Schema draft changed' using errcode='40001',hint='schema_publication_draft_changed';
    end if;
    track_data:=input->'tracks';
  else
    target_publication:=public.tjanst_uuid(input->'publicationId');
    select r.document into document
    from public.schema_publications p
    join public.schema_draft_revisions r on (r.draft_id,r.revision)=(p.draft_id,p.draft_revision)
    where p.id=target_publication and (p.customer_id,p.organizer_id,p.unit_id,p.school_year,p.period)
      =(actor.customer_id,actor.organizer_id,target_unit,target_year,target_period);
    if not found then raise exception 'Study coverage denied' using errcode='42501';end if;
    track_data:=public.schema_publication_coverage_tracks(target_publication,target_period);
  end if;
  if input?'latest' then
    with newest as materialized (
      select distinct on (terms.term) terms.term,p.id,r.document
      from public.schema_publications p
      join public.schema_draft_revisions r on (r.draft_id,r.revision)=(p.draft_id,p.draft_revision)
      cross join (values('ht'),('vt')) terms(term)
      where (p.unit_id,p.organizer_id,p.customer_id,p.school_year)=(target_unit,actor.organizer_id,actor.customer_id,target_year)
        and p.period in ('lasar',terms.term) and target_period in ('lasar',terms.term)
      order by terms.term,p.sequence desc
    )
    select coalesce((select public.schema_publication_coverage_days(n.document,'ht') from newest n where n.term='ht'),'{}'::date[]),
      coalesce((select public.schema_publication_coverage_days(n.document,'vt') from newest n where n.term='vt'),'{}'::date[]),
      (select coalesce(jsonb_agg(t.track),'[]'::jsonb) from newest n
        cross join lateral jsonb_array_elements(public.schema_publication_coverage_tracks(n.id,n.term)) t(track))
    into autumn_days,spring_days,track_data;
    target_publication:=null;
    calendar_days:=autumn_days||spring_days;
  else
    calendar_days:=public.schema_publication_coverage_days(document,target_period);
    autumn_days:=public.schema_publication_coverage_days(document,'ht');
    spring_days:=public.schema_publication_coverage_days(document,'vt');
  end if;
  if cardinality(calendar_days)=0 then perform public.schema_publication_invalid();end if;

  with roster as materialized (
    select pl as placement,pl.id placement_id,pl.pupil_id,p.display_name name,cl.name class_label,s.id plan_id,
      least(pl.ends_on,calendar_days[cardinality(calendar_days)]) plan_day
    from public.pupil_placements pl
    join public.pupils p on (p.id,p.customer_id,p.organizer_id)=(pl.pupil_id,pl.customer_id,pl.organizer_id)
    join public.offerings o on (o.id,o.organizer_id,o.unit_id)=(pl.offering_id,pl.organizer_id,pl.unit_id)
    left join public.point_plans pp on pp.offering_id=o.id and pp.organizer_id=o.organizer_id and pp.status='faststalld'
    left join public.individual_study_plans s on (s.placement_id,s.pupil_id,s.unit_id,s.customer_id)
      =(pl.id,pl.pupil_id,pl.unit_id,pl.customer_id)
    left join lateral (
      select c.name
      from public.pupil_class_memberships cm join public.school_classes c on c.id=cm.class_id
      where (cm.placement_id,cm.pupil_id,cm.unit_id)=(pl.id,pl.pupil_id,pl.unit_id)
        and cm.starts_on<=calendar_days[cardinality(calendar_days)] and (cm.ends_on is null or cm.ends_on>=calendar_days[1])
      order by cm.starts_on desc,cm.id limit 1
    ) cl on true
    where (pl.customer_id,pl.organizer_id,pl.unit_id)=(actor.customer_id,actor.organizer_id,target_unit)
      and pl.starts_on<=calendar_days[cardinality(calendar_days)] and (pl.ends_on is null or pl.ends_on>=calendar_days[1])
      and o.kind='gymnasium'
      and o.program_code in ('EK25','ES25','HU25','NA25','SA25','TE25','BA25','BF25','EE25','FR25','FS25','FT25',
        'HT25','IN25','NB25','RL25','VF25','VO25')
      and coalesce(case when public.phase5_programplan_date(pp.basis_reference->'startedOn')
        then (pp.basis_reference->>'startedOn')::date end,make_date(o.start_year,7,1),pl.starts_on)>=date '2025-07-01'
      and public.phase4_scope(actor.id,p.id,target_unit)
      and (not p.protected_identity or public.phase4_can_read_protected(p.id,target_unit))
  ), plan_rows as materialized (
    select x.*,coalesce(current_plan.state,draft.state,'missing') plan_status,coalesce(current_plan.content,draft.content) content
    from roster x
    left join lateral public.individual_study_plan_on(x.plan_id,x.plan_day) current_plan on x.plan_id is not null
    left join lateral (
      select r.state,r.content from public.individual_study_plan_revisions r
      where r.plan_id=x.plan_id and r.state='draft'
      order by r.revision desc limit 1
    ) draft on current_plan.plan_id is null
  ), outcomes as materialized (
    select x.*,not exists(select 1 from public.schema_study_coverage_tracks(x.placement,target_year,track_data)
      where pass_day=any(calendar_days)) no_lessons,
      coalesce(issues.levels,'[]'::jsonb) levels,issues.missing_count,issues.unresolved_count
    from plan_rows x
    left join lateral (
      select jsonb_agg(jsonb_build_object('levelId',l.level_id,'attemptId',l.attempt_id,'label',l.label,'reason',l.reason)
        order by l.label collate "C",l.level_id,l.attempt_id) levels,
        count(*) filter (where l.reason='no_published_lesson') missing_count,
        count(*) filter (where l.reason<>'no_published_lesson') unresolved_count
      from public.schema_study_coverage_level_issues(x.placement,x.content,target_year,
        calendar_days,autumn_days,spring_days,track_data,target_publication,input?'tracks') l
    ) issues on true
  )
  select jsonb_build_object('pupilsChecked',count(*),
    'pupilsWithoutPublishedLessons',count(*) filter (where no_lessons),
    'pupilsWithoutStudyPlan',count(*) filter (where plan_status='missing'),
    'levelsWithoutPublishedLesson',coalesce(sum(missing_count),0),'unresolvedLevels',coalesce(sum(unresolved_count),0),
    'pupils',coalesce(jsonb_agg(jsonb_build_object('pupilId',pupil_id,'placementId',placement_id,'name',name,
      'classLabel',class_label,'noLessons',no_lessons,'planStatus',plan_status,'levels',levels)
      order by name collate "C",pupil_id,placement_id)
      filter (where no_lessons or plan_status='missing' or levels<>'[]'::jsonb),'[]'::jsonb))
  into report from outcomes;

  if jsonb_array_length(report->'pupils')>10000 or octet_length(report::text)>8388608 then
    raise exception 'Study coverage report too large' using errcode='54000',hint='schema_publication_coverage_too_large';
  end if;
  return report||jsonb_build_object('digest','sha256:'||encode(extensions.digest(convert_to(report::text,'UTF8'),'sha256'),'hex'));
end $$;

create function public.schema_study_uncovered(input jsonb)
returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,public as $$
declare
  actor public.access_assignments;
  placement public.pupil_placements;
  plan_content jsonb;
  on_day date;
  target_year integer;
begin
  perform public.phase4_keys(input,array['contractVersion','unitId','pupilId','placementId','planId','revision','on']);
  if not coalesce(public.phase5_programplan_integer(input->'revision',1,2147483647),false) then
    perform public.individual_study_plan_invalid();
  end if;
  actor:=public.elective_staff_scope(public.tjanst_uuid(input->'unitId'));
  placement:=public.individual_study_plan_scope(input,actor);
  on_day:=public.study_group_date(input->'on');
  select r.content into plan_content
  from public.individual_study_plans p
  join public.individual_study_plan_revisions r on r.plan_id=p.id and r.revision=(input->>'revision')::integer
  where p.id=public.tjanst_uuid(input->'planId')
    and (p.placement_id,p.pupil_id,p.unit_id,p.customer_id)=(placement.id,placement.pupil_id,placement.unit_id,placement.customer_id);
  if not found then raise exception 'Study coverage denied' using errcode='42501';end if;
  target_year:=extract(year from on_day)::integer-(extract(month from on_day)<7)::integer;
  return (
    with latest as (
      select distinct on (terms.term) terms.term,p.id,r.document
      from public.schema_publications p
      join public.schema_draft_revisions r on (r.draft_id,r.revision)=(p.draft_id,p.draft_revision)
      cross join (values('ht'),('vt')) terms(term)
      where (p.unit_id,p.organizer_id,p.customer_id,p.school_year)=(placement.unit_id,placement.organizer_id,placement.customer_id,target_year)
        and p.period in ('lasar',terms.term)
      order by terms.term,p.sequence desc
    ), missing as (
      select distinct on (l.level_id,l.attempt_id) l.level_id,l.attempt_id,l.reason
      from latest
      cross join lateral public.schema_study_coverage_level_issues(placement,plan_content,target_year,
        public.schema_publication_coverage_days(latest.document,latest.term),
        public.schema_publication_coverage_days(latest.document,'ht'),public.schema_publication_coverage_days(latest.document,'vt'),
        public.schema_publication_coverage_tracks(latest.id,latest.term),latest.id,false) l
      order by l.level_id,l.attempt_id,case l.reason when 'no_published_lesson' then 1 when 'ambiguous_attempt' then 2 else 3 end
    )
    select coalesce(jsonb_agg(jsonb_build_object('levelId',level_id,'attemptId',attempt_id,'reason',reason)
      order by level_id,attempt_id),'[]'::jsonb) from missing
  );
end $$;

revoke all on function public.schema_study_planned_bound(jsonb,boolean,integer,date[],date[]),public.schema_publication_coverage_days(jsonb,text),
  public.schema_publication_coverage_tracks(uuid,text),public.schema_study_coverage_targets(public.pupil_placements),
  public.schema_study_coverage_tracks(public.pupil_placements,integer,jsonb),
  public.schema_study_coverage_level_issues(public.pupil_placements,jsonb,integer,date[],date[],date[],jsonb,uuid,boolean),
  public.schema_publication_coverage(jsonb),public.schema_study_uncovered(jsonb)
  from public,anon,authenticated,service_role,skolplattform_worker;
grant execute on function public.schema_publication_coverage(jsonb),public.schema_study_uncovered(jsonb) to skolplattform_worker;
