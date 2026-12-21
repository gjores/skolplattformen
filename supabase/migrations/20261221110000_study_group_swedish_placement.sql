-- Matcha bara redan organiserade grupper. Källans revisioner och placeringen
-- ingår i granskningsunderlaget på servern, aldrig i elevlistan till klienten.
create function public.study_group_swedish_placement_rows(
  actor public.access_assignments, unit uuid, yr integer, lvl integer, classes uuid[], earliest date
) returns table(placement_id uuid, row_data jsonb, pins jsonb)
language sql stable security invoker set search_path=pg_catalog,public as $$
  with calendar as materialized (
    select array[coalesce(c.ht_start,make_date(yr,7,1)),coalesce(c.ht_end,make_date(yr,12,31))] as ht,
      array[coalesce(c.vt_start,make_date(yr+1,1,1)),coalesce(c.vt_end,make_date(yr+1,6,30))] as vt
    from public.lasar_current(unit,yr) c
  ), eligible as materialized (
    select pl.id,pl.pupil_id,pl.offering_id,cm.id as class_membership,cm.class_id,
      public.elevmottagande_offering(o,yr) as national_gy25,
      greatest(earliest,cm.starts_on,pl.starts_on) as first_day,
      least(make_date(yr+1,6,30),cm.ends_on,pl.ends_on) as last_day,
      count(*) over (partition by pl.pupil_id) as periods,
      row_number() over (partition by pl.pupil_id order by cm.starts_on,cm.id) as seq
    from public.pupil_class_memberships cm
    join public.pupil_placements pl on (pl.id,pl.pupil_id,pl.unit_id)=(cm.placement_id,cm.pupil_id,cm.unit_id)
    join public.offerings o on (o.id,o.organizer_id,o.unit_id)=(pl.offering_id,pl.organizer_id,pl.unit_id)
    join public.pupils p on (p.id,p.customer_id,p.organizer_id)=(pl.pupil_id,pl.customer_id,pl.organizer_id)
    where (pl.customer_id,pl.organizer_id,pl.unit_id)=(actor.customer_id,actor.organizer_id,unit)
      and cm.class_id=any(classes)
      and greatest(earliest,cm.starts_on,pl.starts_on)<=least(make_date(yr+1,6,30),cm.ends_on,pl.ends_on)
      and public.phase4_scope(actor.id,p.id,unit)
      and (not p.protected_identity or public.phase4_can_read_protected(p.id,unit))
  ), sources as materialized (
    select e.*,c.ht,c.vt,s.revision as pick_revision,s.subject as pick,
      coalesce(s.assessment,r.content#>>'{source,swedishSubject,assessment}') as assessment,
      coalesce(s.effective_on,(r.content#>>'{source,swedishSubject,effectiveOn}')::date) as effective_on,
      p.id as plan_id,p.offering_id as plan_offering,r.revision,r.content,
      exists(select 1 from public.individual_study_plan_revisions future
        where future.plan_id=p.id and future.state='current'
        and future.effective_on>e.first_day and future.effective_on<=e.last_day) as changes
    from eligible e cross join calendar c
    left join lateral (select * from public.individual_study_plan_swedish sw
      where sw.placement_id=e.id order by sw.revision desc limit 1) s on true
    left join public.individual_study_plans p on p.placement_id=e.id
    left join lateral public.individual_study_plan_on(p.id,e.first_day) r on true
    where e.seq=1
  ), levels as (
    select s.*,l.item,l.item#>'{attempts,0}' as attempt,
      case when s.revision is not null then l.item->>'subjectCode' else s.pick end as subject
    from sources s
    left join lateral (
      select jsonb_agg(x)->0 as item from jsonb_array_elements(s.content->'levels') x
      where x->>'subjectCode' in ('SVEN','SVEA') and x->>'itemCode'=(x->>'subjectCode')||lvl||'000X'
      having count(*)=1
    ) l on true
  ), scoped as (
    select l.*,
      public.schema_study_planned_bound(attempt->'plannedStart',false,yr,ht,vt) as planned_start,
      public.schema_study_planned_bound(attempt->'plannedEnd',true,yr,ht,vt) as planned_end,
      exists(select 1 from jsonb_array_elements(content->'choices') choice
        where choice->>'id'='svenska' and choice->>'state'='confirmed'
          and (choice->'levelIds')?(item->>'id')) as confirmed,
      exists(select 1 from jsonb_array_elements(content->'decisions') decision
        where (decision->'levelIds')?(item->>'id') and (decision->>'kind' in ('reduced','eligibility_opt_out','replaced')
          or (decision->>'kind'='adapted' and jsonb_array_length(decision->'replacementLevelIds')>0))
          and (decision->>'effectiveOn')::date<=last_day and coalesce((decision->>'endsOn')::date,'infinity'::date)>=first_day
      ) as excluded
    from levels l
  ), targets as materialized (
    -- Tjänstefördelningens kontroll gäller även övriga klasser i en gemensam grupp.
    select g.*,link.class_id,(need->>'stale')::boolean as stale
    from jsonb_array_elements(public.tjanst_group_needs(unit,yr)) need
    join public.study_groups g on g.id=(need->>'groupId')::uuid and g.unit_id=unit and g.school_year=yr
    join public.study_group_swedish_sources link on link.group_id=g.id
    where need->>'sourceKind'='study_group' and g.active and g.swedish_planning and link.class_id=any(classes)
      and g.item_code=g.subject_code||lvl||'000X'
  ), bounds as (
    select s.*,g.id as target,g.revision as group_revision,g.stale,g.matches,g.subject_version,g.points,
      greatest(s.first_day,s.effective_on,s.planned_start,g.starts_on,
        case when g.minutes_ht>0 then s.ht[1] else s.vt[1] end) as starts,
      least(s.last_day,s.planned_end,(s.attempt#>>'{actual,end,on}')::date,g.ends_on,
        case when g.minutes_vt>0 then s.vt[2] else s.ht[2] end) as ends
    from scoped s
    left join lateral (
      select t.*,count(*) over () as matches from targets t
      where t.class_id=s.class_id and t.subject_code=s.subject
      -- Ett redan giltigt medlemskap avgör gruppen om flera finns.
      order by exists(select 1 from public.study_group_memberships m
        where m.group_id=t.id and m.pupil_id=s.pupil_id and m.cancelled_at is null
          and m.starts_on<=s.last_day and m.ends_on>=s.first_day) desc,t.id limit 1
    ) g on true
  ), classified as (
    select b.*,case
      when periods<>1 or national_gy25 is distinct from true then 'conflict'
      when changes then 'plan_unclear'
      when revision is not null and (plan_offering<>offering_id or not confirmed or excluded or item->>'kind' is distinct from 'gy25_level'
        or jsonb_array_length(item->'attempts')<>1 or planned_start is null or planned_end is null
        or content#>>'{path,regime}' is distinct from 'national_gy25') then 'plan_unclear'
      when revision is not null and pick_revision is not null and pick is distinct from subject then 'conflict'
      when subject is null then 'choice_missing'
      -- En bekräftad valrad i planen intygar inte i sig rektors målgruppsbedömning.
      when subject='SVEA' and (assessment is distinct from 'confirmed' or effective_on is null
        or coalesce(pick,content#>>'{source,swedishSubject,subject}') is distinct from 'SVEA') then 'assessment_pending'
      when existing.total>0 and (existing.total<>1 or not existing.covered) then 'conflict'
      when target is null then 'group_missing'
      when matches>1 and existing.total=0 then 'group_ambiguous'
      when stale is distinct from false or starts>ends then 'conflict'
      when revision is not null and (subject_version,points) is distinct from
        ((item->>'subjectVersion')::int,(item->>'points')::int) then 'plan_unclear'
      when existing.total=1 then 'placed'
      else 'suggested' end as status
    from bounds b
    cross join lateral (
      select count(*) as total,bool_and(m.group_id=b.target and m.starts_on<=b.starts and m.ends_on>=b.ends) as covered
      from public.study_group_memberships m join public.study_groups other on other.id=m.group_id
      where m.unit_id=unit and m.pupil_id=b.pupil_id and m.cancelled_at is null and other.active
        and other.subject_code in ('SVEN','SVEA') and other.item_code=other.subject_code||lvl||'000X'
        and m.starts_on<=b.last_day and m.ends_on>=b.first_day
    ) existing
  )
  select id,jsonb_build_object('pupilId',pupil_id,'classId',class_id,'subject',subject,
    'source',case when revision is not null then 'plan' when pick_revision is not null then 'choice' end,
    'groupId',case when status in ('suggested','placed') then target end,
    'startsOn',case when target is not null and starts<=ends then starts else first_day end,
    'endsOn',case when target is not null and starts<=ends then ends else last_day end,'status',status),
    jsonb_build_array(id,offering_id,class_membership,pick_revision,plan_id,revision,target,group_revision)
  from classified
$$;

create function public.study_group_swedish_placement(input jsonb) returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,public as $$
declare
  action_name text:=input->>'action';
  required text[]:=array['action','unitId','schoolYear','level','classIds','on'];
  actor public.access_assignments; unit uuid; yr integer; lvl integer; earliest date;
  classes uuid[]; selected uuid[]; visible integer; cid uuid; request_hash text; prior public.study_group_commands;
  reviewed jsonb; signature text; envelope jsonb; document jsonb; pl public.pupil_placements; g public.study_groups;
begin
  if action_name='save' then required:=required||array['commandId','previewToken','pupilIds']; end if;
  if action_name is null or action_name not in ('preview','save')
    or not coalesce(public.phase5_programplan_shape(input,required),false)
    or not public.phase5_programplan_integer(input->'schoolYear',2000,2100)
    or not public.phase5_programplan_integer(input->'level',1,3)
    or not public.phase5_programplan_array(input->'classIds',500)
    or octet_length(input::text)>512000 then perform public.study_group_invalid(); end if;
  unit:=public.tjanst_uuid(input->'unitId');
  yr:=(input->>'schoolYear')::int;
  lvl:=(input->>'level')::int;
  earliest:=public.study_group_date(input->'on');
  select array_agg(distinct public.tjanst_uuid(x)) into classes from jsonb_array_elements(input->'classIds') x;
  if classes is null or cardinality(classes)<>jsonb_array_length(input->'classIds')
    or earliest not between make_date(yr,7,1) and make_date(yr+1,6,30) then perform public.study_group_invalid(); end if;
  actor:=public.elective_staff_scope(unit);
  if actor.scope_kind is distinct from 'school' then raise exception 'Placement denied' using errcode='42501'; end if;

  if action_name='save' then
    cid:=public.tjanst_uuid(input->'commandId');
    if not public.phase5_programplan_array(input->'pupilIds',500)
      or coalesce(input->>'previewToken','')!~'^sha256:[0-9a-f]{64}$' then perform public.study_group_invalid(); end if;
    select array_agg(distinct public.tjanst_uuid(x)) into selected from jsonb_array_elements(input->'pupilIds') x;
    if selected is null or cardinality(selected)<>jsonb_array_length(input->'pupilIds') then perform public.study_group_invalid(); end if;

    -- Samma låsordning som gruppkommandot. Studieplan och svenskval tar
    -- delat lås på skolplaceringen, så inget av dem kan ändras under införandet.
    perform pg_advisory_xact_lock(hashtextextended(cid::text,5571));
    perform pg_advisory_xact_lock(hashtextextended(unit::text||':'||yr::text,5572));
    perform pg_advisory_xact_lock(hashtextextended(unit::text,5520));
    perform 1 from public.pupils p where p.id=any(selected) and p.customer_id=actor.customer_id
      and p.organizer_id=actor.organizer_id and public.phase4_scope(actor.id,p.id,unit)
      and (not p.protected_identity or public.phase4_can_read_protected(p.id,unit)) order by p.id for share;
    get diagnostics visible=row_count;
    if visible<>cardinality(selected) then
      raise exception 'Placement denied' using errcode='42501';
    end if;
    perform 1 from public.pupil_placements pp where pp.unit_id=unit and pp.pupil_id=any(selected) order by pp.id for update;
    perform 1 from public.pupil_class_memberships cm where cm.unit_id=unit and cm.pupil_id=any(selected) order by cm.id for share;
    actor:=public.elective_staff_scope(unit);
    request_hash:=substr(public.tjanst_hash(input),8);
    select * into prior from public.study_group_commands where command_id=cid;
    if found then
      if prior.unit_id<>unit or prior.school_year<>yr or prior.action<>'swedish_placement' or prior.payload_hash<>request_hash
        or prior.actor_identity_id<>public.current_identity_id() or prior.assignment_id<>actor.id then
        raise exception 'Placement command collision' using errcode='40001',hint='study_group_command_conflict';
      end if;
      return jsonb_set(prior.envelope,'{result,replayed}','true');
    end if;
  end if;

  if exists(select 1 from unnest(classes) target(id) where not exists(
    select 1 from public.school_classes c where c.id=target.id and c.unit_id=unit)) then
    raise exception 'Placement denied' using errcode='42501';
  end if;
  if (select count(distinct s.class_id) from public.study_group_swedish_sources(unit,yr) s
      where s.level_no=lvl and s.class_id=any(classes))<>cardinality(classes) then
    raise exception 'Source changed' using errcode='40001';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('row',r.row_data,'pins',r.pins,'placementId',r.placement_id)
    order by r.row_data->>'pupilId'),'[]') into reviewed
  from public.study_group_swedish_placement_rows(actor,unit,yr,lvl,classes,earliest) r;
  signature:=public.tjanst_hash(jsonb_build_array('swedish_placement_v1',public.current_identity_id(),actor.id,
    unit,yr,lvl,classes,earliest,reviewed));
  envelope:=jsonb_build_object('contractVersion','study_group_sql_v1',
    'actor',jsonb_build_object('identityId',public.current_identity_id(),'assignmentId',actor.id));
  if action_name='preview' then
    for pl in select pp.* from jsonb_array_elements(reviewed) r join public.pupil_placements pp on pp.id=(r->>'placementId')::uuid loop
      perform public.individual_study_plan_audit(actor,pl,'study_group_swedish_preview');
    end loop;
    return envelope||jsonb_build_object('result',jsonb_build_object('previewToken',signature,
      'rows',(select coalesce(jsonb_agg(r->'row' order by n),'[]') from jsonb_array_elements(reviewed) with ordinality t(r,n))));
  end if;

  if signature is distinct from input->>'previewToken' or
    (select count(*) from jsonb_array_elements(reviewed) r where r#>>'{row,status}'='suggested'
      and (r#>>'{row,pupilId}')::uuid=any(selected))<>cardinality(selected) then
    raise exception 'Reviewed placement changed' using errcode='40001';
  end if;
  for document in select r->'row' from jsonb_array_elements(reviewed) r where (r#>>'{row,pupilId}')::uuid=any(selected) loop
    select * into strict g from public.study_groups where id=(document->>'groupId')::uuid and unit_id=unit and school_year=yr for update;
    perform public.study_group_add_member(actor,g,cid,jsonb_build_object('pupilId',document->'pupilId',
      'startsOn',document->'startsOn','endsOn',document->'endsOn','source','manual','sourceRef',null));
  end loop;
  envelope:=envelope||jsonb_build_object('result',jsonb_build_object('commandId',cid,'pupilIds',selected,'replayed',false));
  insert into public.study_group_commands(command_id,unit_id,school_year,action,payload_hash,actor_identity_id,assignment_id,envelope)
    values(cid,unit,yr,'swedish_placement',request_hash,public.current_identity_id(),actor.id,envelope);
  return envelope;
end $$;

revoke all on function public.study_group_swedish_placement_rows(public.access_assignments,uuid,integer,integer,uuid[],date),
  public.study_group_swedish_placement(jsonb) from public,anon,authenticated,service_role,skolplattform_worker;
grant execute on function public.study_group_swedish_placement(jsonb) to skolplattform_worker;
