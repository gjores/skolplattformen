-- Daterad GroupMembership på samma skolplacering. Den ordinarie läsrutinen
-- kontrollerar mandat och skyddad identitet innan den här källan används.
create function public.individual_study_plan_intake_swedish_groups(pl public.pupil_placements, on_date date)
returns table(group_id uuid, group_name text, membership_id uuid, subject text, school_year integer, starts_on date, ends_on date)
language sql stable security invoker set search_path=pg_catalog,public as $$
  select g.id,g.name,m.id,g.subject_code,g.school_year,m.starts_on,m.ends_on
  from public.study_group_memberships m join public.study_groups g on g.id=m.group_id and g.unit_id=m.unit_id
  where m.pupil_id=pl.pupil_id and m.unit_id=pl.unit_id and g.organizer_id=pl.organizer_id and m.cancelled_at is null
    and g.active and g.subject_code in ('SVEN','SVEA') and g.subject_version is not null
    and on_date between greatest(m.starts_on,g.starts_on) and least(m.ends_on,g.ends_on)
    and m.starts_on>=pl.starts_on and m.ends_on<=coalesce(pl.ends_on,'infinity'::date)
    and not exists (select 1 from public.pupil_placements competing where competing.id<>pl.id and competing.pupil_id=pl.pupil_id
      and competing.unit_id=pl.unit_id and daterange(competing.starts_on,competing.ends_on,'[]')&&daterange(m.starts_on,m.ends_on,'[]'));
$$;

create or replace function public.individual_study_plan_intake_row(pl public.pupil_placements, on_date date)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare pick public.individual_study_plan_swedish; latest public.individual_study_plan_revisions; approved public.individual_study_plan_revisions;
  subjects jsonb; status text; plan_subject text; subject_writable boolean;
begin
  select * into pick from public.individual_study_plan_swedish s where s.placement_id=pl.id order by s.revision desc limit 1;
  select r.* into latest from public.individual_study_plans p join public.individual_study_plan_revisions r on r.plan_id=p.id
    where p.placement_id=pl.id order by r.revision desc limit 1;
  subject_writable:=coalesce(pl.ends_on,'infinity'::date)>=public.app_today()
    and not exists(select 1 from public.individual_study_plan_revisions r where r.plan_id=latest.plan_id and r.state='current');
  if pick.revision is null and latest.plan_id is not null then
    approved:=public.individual_study_plan_on(latest.plan_id,on_date);
    select min(l->>'subjectCode') into plan_subject
    from jsonb_array_elements(approved.content->'choices') c cross join lateral jsonb_array_elements(approved.content->'levels') l
    where c->>'id'='svenska' and c->>'state'='confirmed' and (c->'levelIds')?(l->>'id') and l->>'subjectCode' in ('SVEN','SVEA')
    having count(distinct l->>'subjectCode')=1;
  end if;
  status:=case when latest.plan_id is null then 'none' when latest.state='current' then 'current'
    when pick.revision is not null and (pick.subject is null or pick.assessment='pending'
      or latest.content#>'{source,swedishSubject}' is distinct from public.individual_study_plan_swedish_json(pick)) then 'needs_completion'
    when public.individual_study_plan_issues(latest.content)<>'[]'::jsonb then 'needs_completion' else 'ready' end;
  select coalesce(jsonb_agg(distinct g.subject order by g.subject),'[]'::jsonb) into subjects
  from public.individual_study_plan_intake_swedish_groups(pl,on_date) g;
  return jsonb_build_object('pupilId',pl.pupil_id,'placementId',pl.id,'swedish',public.individual_study_plan_swedish_json(pick),
    'groupSubjects',subjects,'canSaveSwedish',subject_writable,'currentPlanSubject',plan_subject,
    'plan',jsonb_build_object('planId',latest.plan_id,'revision',coalesce(latest.revision,0),'status',status));
end $$;

-- Detaljer begärs endast av klienter som känner till tillägget. Den
-- ursprungliga rutinen och dess ordinarie svar kan fortsätta användas.
create function public.individual_study_plan_intake_read_with_groups(input jsonb)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public as $$
declare result jsonb; picked_on date; enriched jsonb;
begin
  if input->>'action' is distinct from 'read' then perform public.individual_study_plan_invalid(); end if;
  result:=public.individual_study_plan_intake(input);
  picked_on:=(input->>'on')::date;
  select coalesce(jsonb_agg(r.value||jsonb_build_object('groupMemberships',details.groups) order by r.ordinality),'[]'::jsonb)
  into enriched
  from jsonb_array_elements(result->'rows') with ordinality r
  join public.pupil_placements pl on pl.id=(r.value->>'placementId')::uuid
    and pl.pupil_id=(r.value->>'pupilId')::uuid and pl.unit_id=(input->>'unitId')::uuid
  cross join lateral (
    select coalesce(jsonb_agg(jsonb_build_object('groupId',m.group_id,'groupName',m.group_name,
      'membershipId',m.membership_id,'subject',m.subject,'schoolYear',m.school_year,
      'startsOn',m.starts_on,'endsOn',m.ends_on) order by m.subject,m.group_name,m.group_id,m.membership_id),'[]'::jsonb) groups
    from (
      -- Visa åtminstone den första gruppen för vart och ett av ämnena även
      -- om äldre data har fler parallella medlemskap än svaret kan ta med.
      select g.* from public.individual_study_plan_intake_swedish_groups(
        pl,greatest(pl.starts_on,least(picked_on,coalesce(pl.ends_on,'infinity'::date)))
      ) g order by row_number() over (partition by g.subject order by g.group_name,g.group_id,g.membership_id),g.subject limit 100
    ) m
  ) details;
  return jsonb_set(result,'{rows}',enriched);
end $$;

revoke all on function public.individual_study_plan_intake_swedish_groups(public.pupil_placements,date),
  public.individual_study_plan_intake_read_with_groups(jsonb) from public,anon,authenticated,service_role,skolplattform_worker;
grant execute on function public.individual_study_plan_intake_read_with_groups(jsonb) to skolplattform_worker;
