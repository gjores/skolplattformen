-- Lokala planeringsuppgifter för undervisningsgrupper i svenska och SvA.
-- Ingen elev skapas av en platsreserv. Samtidighet i schemat är oberoende av
-- parallel_set_id som används för att kontrollera överlappande medlemskap.
alter table public.study_groups
 add column swedish_reserved_seats integer,
 add column swedish_simultaneous_set_id uuid,
 add constraint study_groups_swedish_schedule_check check (
   (swedish_reserved_seats is null or swedish_planning and swedish_reserved_seats between 1 and 999)
   and (swedish_simultaneous_set_id is null or swedish_planning)
 );

-- Behåll forecast även när den är null. Äldre grupper och frysta tjänsteversioner
-- saknar de valfria fälten och får då precis samma dokument som tidigare.
create function public.study_group_swedish_planning(g public.study_groups) returns jsonb
language sql immutable security invoker set search_path=pg_catalog,public as $$
 select case when g.swedish_planning then jsonb_build_object('svenska',
   jsonb_build_object('forecast',g.swedish_forecast)
   ||jsonb_strip_nulls(jsonb_build_object('reservedSeats',g.swedish_reserved_seats,'simultaneousSetId',g.swedish_simultaneous_set_id)))
  else '{}'::jsonb end
$$;
revoke all on function public.study_group_swedish_planning(public.study_groups)
 from public,anon,authenticated,service_role,skolplattform_worker;

create or replace function public.study_group_document(g public.study_groups) returns jsonb
language sql stable security definer set search_path=pg_catalog,public as $$
 select jsonb_build_object('id',g.id,'unitId',g.unit_id,'schoolYear',g.school_year,'name',g.name,'startsOn',g.starts_on,'endsOn',g.ends_on,
  'course',case when g.subject_code is null then null else jsonb_build_object('subjectCode',g.subject_code,'subjectVersion',g.subject_version,'itemCode',g.item_code,'points',g.points,'languageCode',g.language_code) end,
  'minutesHt',g.minutes_ht,'minutesVt',g.minutes_vt,'parallelSetId',g.parallel_set_id,
  'classIds',(select coalesce(jsonb_agg(c.class_id order by c.class_id),'[]') from public.study_group_classes c where c.group_id=g.id),
  'origin',case g.origin_kind when 'valplan' then jsonb_build_object('kind','valplan','valplanId',g.valplan_id,'courseId',g.valplan_course_id) else jsonb_build_object('kind',g.origin_kind) end,
  'revision',g.revision,'active',g.active)
  ||public.study_group_swedish_planning(g)
$$;

create or replace function public.study_group_need(g public.study_groups) returns jsonb
language sql stable security definer set search_path=pg_catalog,public as $$
 select jsonb_build_object('sourceKind','study_group','sourceKey','study_group:'||g.id::text||':'||g.school_year::text,'rowKey','group:'||g.id::text,
  'groupId',g.id,'groupRevision',g.revision,'blockId',null,'optionId',null,'name',g.name,'label',g.name,'subjectCode',g.subject_code,'levelCode',g.item_code,'language',g.language_code,
  'classIds',(select coalesce(jsonb_agg(c.class_id order by c.class_id),'[]') from public.study_group_classes c where c.group_id=g.id),'sourceRefs','[]'::jsonb,
  'needHt',g.minutes_ht,'needVt',g.minutes_vt,'needBasis',coalesce((select min(s.need_basis) from public.study_group_swedish_sources s where s.group_id=g.id),'terms'),'stale',false)
  ||public.study_group_swedish_planning(g)
$$;

create or replace function public.study_group_organize_swedish(input jsonb) returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,public as $$
declare
 a public.access_assignments;
 prior public.study_group_commands;
 chosen public.study_groups;
 unit uuid;
 year integer;
 command uuid;
 request_hash text;
 doc jsonb;
 matched jsonb;
 class_ids jsonb;
 spec jsonb;
 source jsonb;
 group_plan jsonb;
 group_id uuid;
 group_classes uuid[];
 subject text;
 version integer;
 level_no integer;
 item text;
 points integer;
 ht integer;
 vt integer;
 forecast integer;
 reserved_seats integer;
 simultaneous_set uuid;
 envelope jsonb;
 keep_revision boolean;
 calendar public.school_years;
begin
 if not coalesce(public.phase5_programplan_shape(input,array['contractVersion','commandId','action','unitId','schoolYear','payload']),false)
  or input->>'contractVersion' is distinct from 'study_group_v1'
  or input->>'action' is distinct from 'organize_swedish'
  or not public.phase5_programplan_integer(input->'schoolYear',2000,2100)
  or octet_length(public.tjanst_canonical(input))>512000 then perform public.study_group_invalid();end if;
 unit:=public.tjanst_uuid(input->'unitId');
 year:=(input->>'schoolYear')::integer;
 command:=public.tjanst_uuid(input->'commandId');
 doc:=input->'payload';
 a:=public.elective_staff_scope(unit);
 perform pg_advisory_xact_lock(hashtextextended(command::text,5571));
 perform pg_advisory_xact_lock(hashtextextended(unit::text||':'||year::text,5572));
 perform pg_advisory_xact_lock(hashtextextended(unit::text,5520));
 a:=public.elective_staff_scope(unit);
 request_hash:=substr(public.tjanst_hash(input),8);
 select * into prior from public.study_group_commands where command_id=command;
 if found then
  if prior.unit_id<>unit or prior.school_year<>year or prior.action<>'organize_swedish' or prior.payload_hash<>request_hash
   or prior.actor_identity_id::text<>current_setting('app.identity_id',true) or prior.assignment_id<>a.id then
   raise exception 'Study group command collision' using errcode='40001',hint='study_group_command_conflict';
  end if;
  -- Även äldre kvitton kan innehålla ett tidigare elevurval. Läs alltid om
  -- grupper och medlemskap med dagens mandat och skydd för elevuppgifter.
  return jsonb_set(jsonb_set(prior.envelope,'{result,receipt,replayed}','true'),
   '{result,read}',public.study_group_projection(a,unit,year));
 end if;

 if not coalesce(public.phase5_programplan_shape(doc,array['sources','groups']),false)
  or jsonb_typeof(doc->'sources') is distinct from 'array' or jsonb_array_length(doc->'sources') not between 1 and 500
  or jsonb_typeof(doc->'groups') is distinct from 'array' or jsonb_array_length(doc->'groups') not between 1 and 500 then
  perform public.study_group_invalid();
 end if;
 for spec in select value from jsonb_array_elements(doc->'sources') loop
  if not coalesce(public.phase5_programplan_shape(spec,array['classId','sourceKey']),false)
   or jsonb_typeof(spec->'sourceKey') is distinct from 'string' or char_length(spec->>'sourceKey')>240 then
   perform public.study_group_invalid();
  end if;
  perform public.tjanst_uuid(spec->'classId');
 end loop;
 select coalesce(jsonb_agg(to_jsonb(s)),'[]'),coalesce(jsonb_agg(s.class_id),'[]'),min(s.level_no)
 into matched,class_ids,level_no
 from public.study_group_swedish_sources(unit,year) s join jsonb_array_elements(doc->'sources') selected
  on s.class_id=public.tjanst_uuid(selected.value->'classId') and s.source_key=selected.value->>'sourceKey';
 if jsonb_array_length(matched)<>jsonb_array_length(doc->'sources')
  or (select count(distinct value) from jsonb_array_elements(class_ids))<>jsonb_array_length(class_ids)
  or exists(select 1 from jsonb_array_elements(matched) s where (s.value->>'level_no')::integer<>level_no) then
  perform public.study_group_invalid('study_group_swedish_sources');
 end if;

 for group_plan in select value from jsonb_array_elements(doc->'groups') loop
  if jsonb_typeof(group_plan)<>'object' then perform public.study_group_invalid();end if;
  if not coalesce(public.phase5_programplan_shape(group_plan - 'reservedSeats' - 'simultaneousSetId',
    array['groupId','expectedRevision','name','forecast','subjectCode','classIds']),false)
   or not public.phase5_programplan_integer(group_plan->'expectedRevision',0,2147483645)
   or jsonb_typeof(group_plan->'name') is distinct from 'string' or btrim(group_plan->>'name')='' or char_length(group_plan->>'name')>200
   or group_plan->>'subjectCode' is null or group_plan->>'subjectCode' not in ('SVEN','SVEA')
   or (group_plan->'forecast'<>'null'::jsonb and not public.phase5_programplan_integer(group_plan->'forecast',1,999))
   or (group_plan ? 'reservedSeats' and not public.phase5_programplan_integer(group_plan->'reservedSeats',1,999))
   or jsonb_typeof(group_plan->'classIds') is distinct from 'array' or jsonb_array_length(group_plan->'classIds') not between 1 and 500 then
   perform public.study_group_invalid();
  end if;
  perform public.tjanst_uuid(group_plan->'groupId');
  if group_plan ? 'simultaneousSetId' then perform public.tjanst_uuid(group_plan->'simultaneousSetId');end if;
  if (select count(distinct public.tjanst_uuid(x.value)) from jsonb_array_elements(group_plan->'classIds') x)<>jsonb_array_length(group_plan->'classIds')
   or exists(select 1 from jsonb_array_elements(group_plan->'classIds') x where not class_ids @> jsonb_build_array(public.tjanst_uuid(x.value))) then
   perform public.study_group_invalid('study_group_swedish_sources');
  end if;
 end loop;
 if (select count(distinct public.tjanst_uuid(g.value->'groupId')) from jsonb_array_elements(doc->'groups') g)<>jsonb_array_length(doc->'groups')
  or exists(select 1 from jsonb_array_elements(class_ids) c where not exists(select 1 from jsonb_array_elements(doc->'groups') g
    where exists(select 1 from jsonb_array_elements(g.value->'classIds') gc where public.tjanst_uuid(gc.value)=public.tjanst_uuid(c.value)))) then
  perform public.study_group_invalid('study_group_swedish_sources');
 end if;
 -- A save edits every already organised group attached to a selected class. It cannot lose another group's links as a side effect.
 if exists(select 1 from public.study_group_swedish_sources l join public.study_groups g on g.id=l.group_id
  where g.unit_id=unit and g.school_year=year and g.active and class_ids @> jsonb_build_array(l.class_id)
   and substring(g.item_code,5,1)=level_no::text
   and not exists(select 1 from jsonb_array_elements(doc->'groups') p where public.tjanst_uuid(p.value->'groupId')=g.id)) then
  perform public.study_group_invalid('study_group_swedish_complete');
 end if;

 -- En serie gäller enbart inom vald skola och läsår. Alla dess aktiva grupper
 -- måste ingå i samma versionskontrollerade sparande, även när serien delas.
 -- Källorna ovan och kurskontrollen nedan säkerställer en och samma nivå.
 if exists(
   with plans as (
    select (p.value->>'groupId')::uuid id,(p.value->>'simultaneousSetId')::uuid set_id
    from jsonb_array_elements(doc->'groups') p
   )
   select 1 from plans where set_id is not null group by set_id having count(*)<2
   union all
   select 1 from public.study_groups sibling
   where sibling.unit_id=unit and sibling.school_year=year and sibling.active
    and sibling.id not in (select id from plans)
    and sibling.swedish_simultaneous_set_id in (
     select set_id from plans
     union all
     select g.swedish_simultaneous_set_id from public.study_groups g join plans p on p.id=g.id
     where g.unit_id=unit and g.school_year=year and g.active
    )
 ) then
  perform public.study_group_invalid('study_group_swedish_complete');
 end if;

 calendar:=public.lasar_current(unit,year);
 for group_plan in select value from jsonb_array_elements(doc->'groups') loop
  group_id:=public.tjanst_uuid(group_plan->'groupId');
  subject:=group_plan->>'subjectCode';
  item:=subject||level_no::text||'000X';
  forecast:=(group_plan->>'forecast')::integer;
  reserved_seats:=(group_plan->>'reservedSeats')::integer;
  simultaneous_set:=(group_plan->>'simultaneousSetId')::uuid;
  select array_agg(public.tjanst_uuid(c.value) order by public.tjanst_uuid(c.value)) into group_classes from jsonb_array_elements(group_plan->'classIds') c;
  select s.value into source from jsonb_array_elements(matched) s where (s.value->>'class_id')::uuid=any(group_classes) limit 1;
  version:=(source->>(case subject when 'SVEN' then 'sv_version' else 'sva_version' end))::integer;
  ht:=(source->>'minutes_ht')::integer;
  vt:=(source->>'minutes_vt')::integer;
  points:=(source->>'points')::integer;
  if exists(select 1 from jsonb_array_elements(matched) s where (s.value->>'class_id')::uuid=any(group_classes)
   and (s.value->>'minutes_ht',s.value->>'minutes_vt',s.value->>'need_basis',s.value->>'points',
         s.value->>(case subject when 'SVEN' then 'sv_version' else 'sva_version' end))
       is distinct from (ht::text,vt::text,source->>'need_basis',points::text,version::text)) then
   perform public.study_group_invalid('study_group_swedish_time');
  end if;
  select * into chosen from public.study_groups where id=group_id for update;
  if chosen.id is not null and (chosen.unit_id<>unit or chosen.school_year<>year) then
   raise exception 'Study group denied' using errcode='42501';
  end if;
  if coalesce(chosen.revision,0)<>(group_plan->>'expectedRevision')::integer then
   raise exception 'Study group revision changed' using errcode='40001',hint='study_group_revision_conflict';
  end if;
  if chosen.id is not null and (not chosen.active or chosen.valplan_id is not null or
    (chosen.subject_code,chosen.subject_version,chosen.item_code,chosen.points,chosen.language_code)
    is distinct from (subject,version,item,points,null::text)) then
   perform public.study_group_invalid('study_group_swedish_course');
  end if;
  if chosen.id is not null and not public.study_group_swedish_covers(chosen.starts_on,chosen.ends_on,ht,vt,year,calendar) then
   perform public.study_group_invalid('study_group_swedish_period');
  end if;
  if exists(select 1 from public.study_group_swedish_sources l where l.group_id=chosen.id and not class_ids @> jsonb_build_array(l.class_id)) then
   perform public.study_group_invalid('study_group_swedish_complete');
  end if;

  if chosen.id is null then
   insert into public.study_groups(id,unit_id,organizer_id,school_year,name,starts_on,ends_on,subject_code,subject_version,item_code,points,
    minutes_ht,minutes_vt,parallel_set_id,origin_kind,revision,swedish_planning,swedish_forecast,swedish_reserved_seats,swedish_simultaneous_set_id)
   values(group_id,unit,a.organizer_id,year,btrim(group_plan->>'name'),make_date(year,7,1),make_date(year+1,6,30),subject,version,item,points,
    ht,vt,group_id,'classes',1,true,forecast,reserved_seats,simultaneous_set)
   returning * into chosen;
  else
   keep_revision:=chosen.swedish_planning and (chosen.name,chosen.minutes_ht,chosen.minutes_vt,chosen.swedish_forecast,
      chosen.swedish_reserved_seats,chosen.swedish_simultaneous_set_id)
      is not distinct from (btrim(group_plan->>'name'),ht,vt,forecast,reserved_seats,simultaneous_set)
    and group_classes=(select array_agg(c.class_id order by c.class_id) from public.study_group_classes c where c.group_id=chosen.id)
    and not exists(select 1 from jsonb_array_elements(matched) s where (s.value->>'class_id')::uuid=any(group_classes)
     and not exists(select 1 from public.study_group_swedish_sources l where l.group_id=chosen.id
      and (l.class_id,l.source_key,l.timplan_id,l.timplan_version,l.link_revision,l.need_basis)
        =((s.value->>'class_id')::uuid,s.value->>'source_key',(s.value->>'timplan_id')::uuid,
          (s.value->>'timplan_version')::integer,(s.value->>'link_revision')::integer,s.value->>'need_basis')));
   if not keep_revision then
    update public.study_groups set name=btrim(group_plan->>'name'),minutes_ht=ht,minutes_vt=vt,swedish_planning=true,swedish_forecast=forecast,
     swedish_reserved_seats=reserved_seats,swedish_simultaneous_set_id=simultaneous_set,
     revision=revision+1,updated_at=clock_timestamp() where id=chosen.id returning * into chosen;
   end if;
  end if;

  delete from public.study_group_classes c where c.group_id=chosen.id and not c.class_id=any(group_classes);
  insert into public.study_group_classes(group_id,class_id)
   select chosen.id,class_id from unnest(group_classes) as class_id on conflict do nothing;
  delete from public.study_group_swedish_sources l where l.group_id=chosen.id and not l.class_id=any(group_classes);
  insert into public.study_group_swedish_sources as l(group_id,class_id,source_key,timplan_id,timplan_version,link_revision,need_basis)
   select chosen.id,(s.value->>'class_id')::uuid,s.value->>'source_key',(s.value->>'timplan_id')::uuid,
    (s.value->>'timplan_version')::integer,(s.value->>'link_revision')::integer,s.value->>'need_basis'
   from jsonb_array_elements(matched) s where (s.value->>'class_id')::uuid=any(group_classes)
   on conflict on constraint study_group_swedish_sources_pkey do update set source_key=excluded.source_key,timplan_id=excluded.timplan_id,
    timplan_version=excluded.timplan_version,link_revision=excluded.link_revision,need_basis=excluded.need_basis;

  if exists(select 1 from public.study_group_memberships m where m.group_id=chosen.id and m.cancelled_at is null and m.ends_on>=public.app_today()
    and not public.study_group_swedish_member_in_classes(chosen.id,m.pupil_id,unit,greatest(m.starts_on,public.app_today()),m.ends_on)) then
   perform public.study_group_invalid('study_group_swedish_class_period');
  end if;
  if exists(select 1 from public.study_group_memberships m join public.study_group_memberships n on n.pupil_id=m.pupil_id join public.study_groups other on other.id=n.group_id
   where m.group_id=chosen.id and m.cancelled_at is null and n.cancelled_at is null and n.group_id<>chosen.id and m.ends_on>=public.app_today()
    and other.unit_id=unit and other.school_year=year and other.swedish_planning and other.active
    and substring(other.item_code,5,1)=level_no::text and daterange(m.starts_on,m.ends_on,'[]')&&daterange(n.starts_on,n.ends_on,'[]')) then
   raise exception 'Pupil already assigned to a Swedish subject group on this level' using errcode='40001',hint='study_group_member_overlap';
  end if;

  insert into public.study_group_history(group_id,command_id,action,detail,actor_identity_id,assignment_id)
   values(chosen.id,command,'organize_swedish',public.study_group_document(chosen),current_setting('app.identity_id',true)::uuid,a.id);
 end loop;

 -- Spara endast kvitto och aktör, utan elevuppgifter.
 envelope:=jsonb_build_object('contractVersion','study_group_sql_v1','actor',jsonb_build_object('identityId',current_setting('app.identity_id',true),'assignmentId',a.id),
  'result',jsonb_build_object('receipt',jsonb_build_object('commandId',command,'action','organize_swedish','replayed',false)));
 insert into public.study_group_commands(command_id,unit_id,school_year,action,payload_hash,actor_identity_id,assignment_id,envelope)
 values(command,unit,year,'organize_swedish',request_hash,current_setting('app.identity_id',true)::uuid,a.id,envelope);
 return jsonb_set(envelope,'{result,read}',public.study_group_projection(a,unit,year));
end $$;
