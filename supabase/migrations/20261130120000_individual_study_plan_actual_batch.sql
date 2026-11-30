create function public.individual_study_plan_actual_event(content jsonb, payload jsonb, replace_end boolean)
returns jsonb
language plpgsql stable set search_path=pg_catalog,public as $$
declare coordinates text[]; event jsonb:=payload->'event'; actual jsonb; event_date date;
begin
  perform public.phase4_keys(payload,array['levelId','attemptId','event']);
  perform public.phase4_keys(event,array['kind','on','source']);
  perform public.phase4_keys(event->'source',array['kind','id']);
  perform public.tjanst_uuid(event #> '{source,id}');
  if event #>> '{source,kind}' is null or event #>> '{source,kind}' not in ('school_record','previous_school') then
    perform public.individual_study_plan_invalid();
  end if;
  select array['levels',(l.nr-1)::text,'attempts',(a.nr-1)::text,'actual'] into coordinates
    from jsonb_array_elements(content->'levels') with ordinality l(value,nr)
    cross join lateral jsonb_array_elements(l.value->'attempts') with ordinality a(value,nr)
    where l.value->>'id'=payload->>'levelId' and a.value->>'id'=payload->>'attemptId';
  event_date:=public.study_group_date(event->'on');
  if coordinates is null or event_date>public.app_today() then perform public.individual_study_plan_invalid(); end if;
  actual:=content #> coordinates;
  case event->>'kind'
    when 'started' then
      -- In a pair, the recorded end will be replaced before the new revision.
      if replace_end then actual:=jsonb_set(actual,'{end}','null'::jsonb); end if;
      actual:=jsonb_set(actual,'{start}',event-'kind');
      actual:=jsonb_set(actual,'{certainty}','"recorded"'::jsonb);
    when 'completed','interrupted' then
      if actual->'start'='null'::jsonb and actual->>'certainty'='recorded' then perform public.individual_study_plan_invalid(); end if;
      actual:=jsonb_set(actual,'{end}',event);
    else perform public.individual_study_plan_invalid();
  end case;
  if actual #>> '{start,on}'>actual #>> '{end,on}' then perform public.individual_study_plan_invalid(); end if;
  return jsonb_set(content-'dialogue',coordinates,actual)||'{"dialogue":null}'::jsonb;
end $$;

-- Samma studiehändelse och källa kan sparas för flera försök i en revision.
-- Uppdrag, källtoken, revisionskontroll och kommando-ID ägs av befintligt kommando.
create or replace function public.individual_study_plan_actual(content jsonb, payload jsonb)
returns jsonb
language plpgsql stable set search_path=pg_catalog,public as $$
declare
  edit jsonb; event_kind text; attempt_id text;
  starts jsonb:='{}'; endings jsonb:='{}';
begin
  if not payload?'events' then
    return public.individual_study_plan_actual_event(content,payload,false);
  end if;

  perform public.phase4_keys(payload,array['events']);
  if not public.phase5_programplan_array(payload->'events',1500) or jsonb_array_length(payload->'events')=0 then
    perform public.individual_study_plan_invalid();
  end if;
  for edit in select value from jsonb_array_elements(payload->'events') loop
    perform public.phase4_keys(edit,array['levelId','attemptId','event']);
    perform public.phase4_keys(edit->'event',array['kind','on','source']);
    perform public.tjanst_uuid(edit->'levelId');
    attempt_id:=public.tjanst_uuid(edit->'attemptId')::text;
    event_kind:=edit#>>'{event,kind}';
    if event_kind='started' and not starts?attempt_id then
      starts:=starts||jsonb_build_object(attempt_id,edit);
    elsif event_kind in ('completed','interrupted') and not endings?attempt_id then
      endings:=endings||jsonb_build_object(attempt_id,edit);
    else
      perform public.individual_study_plan_invalid();
    end if;
  end loop;

  for attempt_id,edit in select key,value from jsonb_each(starts) loop
    content:=public.individual_study_plan_actual_event(content,edit,endings?attempt_id);
  end loop;
  for edit in select value from jsonb_each(endings) loop
    content:=public.individual_study_plan_actual_event(content,edit,false);
  end loop;
  return content;
end $$;

revoke all on function public.individual_study_plan_actual_event(jsonb,jsonb,boolean),
  public.individual_study_plan_actual(jsonb,jsonb) from public,anon,authenticated,service_role,skolplattform_worker;
