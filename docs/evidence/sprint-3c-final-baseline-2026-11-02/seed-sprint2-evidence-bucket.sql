insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('shop-evidence','shop-evidence',false,8388608,array['image/jpeg','image/png','application/pdf']);
select private.assert_evidence_capabilities();
