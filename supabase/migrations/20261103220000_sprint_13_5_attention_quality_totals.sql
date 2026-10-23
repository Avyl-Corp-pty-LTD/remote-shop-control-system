begin;
create function public.owner_attention_quality_totals(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='10s'
as $function$
declare page jsonb; first_page jsonb; cursor_value jsonb; item jsonb; quality text;
  assessed integer:=0; pages integer:=0; open_parents integer:=0; cap integer:=100;
  good integer:=0; incomplete integer:=0; needs_attention integer:=0; unknown integer:=0;
  response_as_of timestamptz:=statement_timestamp(); page_has_more boolean:=true;
begin
  perform private.require_owner_dashboard(p_shop_id);
  loop
    page:=public.owner_attention_page(p_shop_id,100,cursor_value);
    pages:=pages+1;
    if first_page is null then
      first_page:=page;
      open_parents:=coalesce((page->'totals'->>'openParents')::integer,0);
      response_as_of:=coalesce((page->>'asOf')::timestamptz,response_as_of);
    end if;
    for item in select value from jsonb_array_elements(coalesce(page->'items','[]'::jsonb)) loop
      assessed:=assessed+1;
      quality:=item->>'quality';
      if quality='GOOD' then good:=good+1;
      elsif quality='INCOMPLETE' then incomplete:=incomplete+1;
      elsif quality='NEEDS_ATTENTION' then needs_attention:=needs_attention+1;
      else unknown:=unknown+1; end if;
    end loop;
    page_has_more:=coalesce((page->>'hasMore')::boolean,false);
    exit when not page_has_more or pages>=cap;
    cursor_value:=page->'nextCursor';
    if cursor_value is null then page_has_more:=false; exit; end if;
  end loop;
  return jsonb_build_object('definitionVersion',1,'asOf',response_as_of,
    'status',case when page_has_more then 'PARTIAL' else 'AVAILABLE' end,
    'freshness','CURRENT','openParents',open_parents,'assessedCount',assessed,
    'couldNotBeFullyAssessed',greatest(open_parents-assessed,0),
    'qualityCounts',jsonb_build_object('GOOD',good,'INCOMPLETE',incomplete,
      'NEEDS_ATTENTION',needs_attention,'UNKNOWN',unknown),
    'severityCounts',jsonb_build_object('critical',first_page->'totals'->'critical',
      'actionRequired',first_page->'totals'->'actionRequired','warning',first_page->'totals'->'warning',
      'informational',first_page->'totals'->'informational','actionable',first_page->'totals'->'actionable'),
    'categoryCounts',first_page->'totals'->'categories',
    'allClear',not page_has_more and open_parents=0 and assessed=0,
    'itemsTruncated',page_has_more);
end
$function$;
revoke all on function public.owner_attention_quality_totals(uuid) from public,anon,service_role;
grant execute on function public.owner_attention_quality_totals(uuid) to authenticated;
commit;
