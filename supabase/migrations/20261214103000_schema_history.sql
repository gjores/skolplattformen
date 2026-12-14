-- SM2-4. Bara läsning av den aktiva skolans versioner. 0 jämför med senaste
-- publicering per termin. Övriga revisionsnummer gäller enbart samma utkast.
create function public.schema_history(input jsonb) returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,public as $$
declare
 q jsonb; a public.access_assignments; s public.app_sessions;
 d public.schema_drafts; prior public.schema_drafts; p public.schema_publications;
 chosen integer; versions jsonb; refs jsonb:='[]'::jsonb; terms text[]; t text;
begin
 q:=public.schema_draft_scope(input,array['draftId','expectedRevision','compareRevision']);
 if jsonb_typeof(input->'draftId') is distinct from 'string'
   or not coalesce(public.phase5_programplan_integer(input->'expectedRevision',1,2147483647),false)
   or not coalesce(public.phase5_programplan_integer(input->'compareRevision',0,2147483647),false) then
   raise exception 'Invalid history request' using errcode='22023',hint='schema_draft_invalid';
 end if;
 a:=public.schema_draft_actor((q->>'unitId')::uuid);
 s:=public.phase5_programplan_session_check();
 select * into d from public.schema_drafts x where x.unit_id=(q->>'unitId')::uuid and x.school_year=(q->>'schoolYear')::integer
   and x.period=q->>'period' and x.customer_id=a.customer_id and x.organizer_id=a.organizer_id;
 if not found or d.id::text<>input->>'draftId' or d.revision<>(input->>'expectedRevision')::integer then
   raise exception 'Draft changed' using errcode='40001',hint='schema_draft_conflict';
 end if;
 chosen:=(input->>'compareRevision')::integer;
 if chosen>=d.revision then raise exception 'Invalid revision' using errcode='22023',hint='schema_draft_invalid';end if;
 select jsonb_agg(jsonb_build_object('revision',r.revision,'savedAt',r.saved_at,'publishedAt',h.published_at) order by r.revision desc)
   into versions from public.schema_draft_revisions r
   left join public.schema_publications h on h.draft_id=r.draft_id and h.draft_revision=r.revision
   where r.draft_id=d.id and r.revision<=d.revision;
 terms:=case when d.period='lasar' then array['ht','vt'] else array[d.period] end;
 if chosen>0 then
   prior:=d; prior.revision:=chosen;
   refs:=jsonb_build_array(jsonb_build_object('terms',terms,'period',d.period,'publicationId',null,'draft',public.schema_draft_json(prior)));
 else
   foreach t in array terms loop
     select * into p from public.schema_publications x where x.unit_id=d.unit_id and x.school_year=d.school_year
       and x.organizer_id=d.organizer_id and x.customer_id=d.customer_id and x.period in ('lasar',t)
       order by x.sequence desc limit 1;
     if not found then continue; end if;
     if refs->0->>'publicationId'=p.id::text then
       refs:=jsonb_set(refs,'{0,terms}',to_jsonb(terms));
       continue;
     end if;
     select * into strict prior from public.schema_drafts x where x.id=p.draft_id and x.customer_id=d.customer_id
       and x.organizer_id=d.organizer_id and x.unit_id=d.unit_id and x.school_year=d.school_year and x.period=p.period;
     prior.revision:=p.draft_revision;
     refs:=refs||jsonb_build_array(jsonb_build_object('terms',array[t],'period',p.period,'publicationId',p.id,
       'draft',public.schema_draft_json(prior)));
   end loop;
 end if;
 perform public.schema_draft_audit('schema_draft_read',d.id,jsonb_build_object('unitId',d.unit_id,'schoolYear',d.school_year));
 return jsonb_build_object('contractVersion','schema_draft_sql_v1','actor',jsonb_build_object('identityId',s.identity_id,'assignmentId',a.id),
   'result',jsonb_build_object('versions',versions,'current',public.schema_draft_json(d),'references',refs));
end $$;
revoke all on function public.schema_history(jsonb) from public,anon,authenticated,service_role,skolplattform_worker;
grant execute on function public.schema_history(jsonb) to skolplattform_worker;
