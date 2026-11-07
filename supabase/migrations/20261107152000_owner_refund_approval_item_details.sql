begin;

-- Give the Owner exception queue readable item names from the canonical sale
-- snapshot while retaining the original request payload for exact resubmission.
do $owner_refund_approval_items$
declare source text; anchor text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_refund_approval_queue_v1(uuid)'::regprocedure);
  anchor:=$anchor$'payload',r.request_payload,'cashAmountCents',r.requested_cash_cents::text,$anchor$;
  replacement:=$replacement$'payload',r.request_payload,
    'items',(select coalesce(jsonb_agg(jsonb_build_object(
      'productName',line.product_name,'unitCode',line.unit_code,
      'quantityThousandths',requested.value->>'reverseQuantityThousandths',
      'returnDisposition',requested.value->>'returnDisposition') order by line.line_id),'[]'::jsonb)
      from jsonb_array_elements(r.request_payload->'lines') requested(value)
      join lateral private.effective_sale_lines(r.shop_id,r.sale_id) line
        on line.line_id::text=requested.value->>'sourceLineId'),
    'cashAmountCents',r.requested_cash_cents::text,$replacement$;
  if pg_catalog.strpos(source,anchor)=0 then raise exception 'owner_refund_approval_items_anchor_missing'; end if;
  execute pg_catalog.replace(source,anchor,replacement);
end
$owner_refund_approval_items$;

commit;
