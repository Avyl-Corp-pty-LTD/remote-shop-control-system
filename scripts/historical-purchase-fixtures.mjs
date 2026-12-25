// Seed only historical pre-retirement Procurement facts in guarded disposable
// databases. Application APIs remain retired and are tested as such.
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;

export function seedHistoricalSupplier(sql, { shopId, supplierId, name, actorId }) {
  sql(`begin;
    set local session_replication_role=replica;
    insert into public.suppliers(id,shop_id,name,created_by,updated_by)
    values(${quote(supplierId)}::uuid,${quote(shopId)}::uuid,${quote(name)},
      ${quote(actorId)}::uuid,${quote(actorId)}::uuid);
    commit;`);
  return supplierId;
}

export function seedHistoricalPurchase(
  sql,
  {
    shopId,
    supplierId,
    supplierName,
    actor,
    sessionId,
    operation,
    purchaseId,
    purchaseDate,
    lines,
  },
) {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new TypeError('A historical purchase fixture needs at least one line.');
  }
  const operationId = operation.operationId;
  const operationJson = quote(JSON.stringify(operation));
  const metadata = `jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','purchase','id',${quote(purchaseId)}::uuid)))`;
  const lineSql = lines
    .map(
      ({ lineId, productId, quantityThousandths, lineCostCents }) => `
    insert into public.purchase_lines(id,shop_id,purchase_id,product_id,unit_code,product_name,quantity)
    select ${quote(lineId)}::uuid,${quote(shopId)}::uuid,${quote(purchaseId)}::uuid,p.id,p.unit_code,p.name,
      ${quote(quantityThousandths)}::numeric/1000
    from public.products p where p.shop_id=${quote(shopId)}::uuid and p.id=${quote(productId)}::uuid;
    insert into public.purchase_line_costs(shop_id,purchase_line_id,line_cost_cents)
    values(${quote(shopId)}::uuid,${quote(lineId)}::uuid,${quote(lineCostCents)}::bigint);`,
    )
    .join('\n');

  sql(`begin;
    set local session_replication_role=replica;
    insert into public.devices(shop_id,id,first_seen_by)
    values(${quote(shopId)}::uuid,${quote(operation.deviceId)}::uuid,${quote(actor.id)}::uuid)
    on conflict (shop_id,id) do nothing;
    insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,
      semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,
      client_created_at,timezone,state,result_code,result_metadata,processed_at)
    values(${quote(shopId)}::uuid,${quote(operationId)}::uuid,'purchase.record',${operation.payloadVersion},1,
      private.operation_semantic_hash(private.parse_operation_envelope(${operationJson}::jsonb)),1,
      ${quote(actor.id)}::uuid,'owner',${quote(operation.deviceId)}::uuid,${operation.localSequence},
      ${quote(sessionId)}::uuid,${quote(operation.clientCreatedAt)}::timestamptz,'Africa/Johannesburg',
      'accepted','purchase_recorded',${metadata},clock_timestamp());
    insert into public.operation_payloads(shop_id,operation_id,payload)
    values(${quote(shopId)}::uuid,${quote(operationId)}::uuid,
      ${quote(JSON.stringify(operation.payload))}::jsonb);
    insert into public.purchases(id,shop_id,operation_id,shop_session_id,actor_user_id,origin,supplier_id,
      supplier_name,purchase_date)
    values(${quote(purchaseId)}::uuid,${quote(shopId)}::uuid,${quote(operationId)}::uuid,
      ${quote(sessionId)}::uuid,${quote(actor.id)}::uuid,'owner_procurement',${quote(supplierId)}::uuid,
      ${quote(supplierName)},${quote(purchaseDate)}::date);
    ${lineSql}
    commit;`);
  return { purchaseId, operationId, lineIds: lines.map((line) => line.lineId), operation };
}
