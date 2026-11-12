begin;

-- This Owner RPC locks the active membership through private.require_catalogue_owner(...)
-- to keep revocation and reads serialized. PostgREST executes STABLE functions in a read-only
-- transaction, where SELECT FOR SHARE is rejected (SQLSTATE 25006, returned as HTTP 405), so
-- the Owner Stock -> Costing emergency cost attention reader failed for every Owner.
-- VOLATILE permits the authorization lock; this function still performs no writes and retains
-- its Owner-only grant. Same correction as list_excess_delivery_attention in 20261107130000.
alter function public.list_emergency_cost_attention(uuid) volatile;

commit;
