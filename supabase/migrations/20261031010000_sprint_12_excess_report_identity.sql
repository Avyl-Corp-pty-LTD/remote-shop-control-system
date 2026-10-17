alter table public.receipt_excess_attention
  add column id uuid not null default gen_random_uuid();

create unique index receipt_excess_attention_id_uidx
  on public.receipt_excess_attention(id);
