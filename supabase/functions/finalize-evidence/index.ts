import { createClient } from 'npm:@supabase/supabase-js@2.117.0';
import { supabaseApiKeys } from '../_shared/supabase-api-keys.mjs';

const MAX_BYTES = 8 * 1024 * 1024;
const FINALIZER_VERSION = 'evidence-finalizer-v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const CRC32_TABLE = new Uint32Array(256);
for (let value = 0; value < CRC32_TABLE.length; value += 1) {
  let crc = value;
  for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  CRC32_TABLE[value] = crc >>> 0;
}
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

type FinalizationContext = {
  status: string;
  bucket_id: string;
  object_path: string;
  object_present: boolean;
  object_id: string | null;
  object_owner: string | null;
  object_owner_id: string | null;
  object_version: string | null;
  object_etag: string | null;
  object_size: number | null;
  declared_content_type: string | null;
};

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function crc32(bytes: Uint8Array, start: number, end: number) {
  let crc = 0xffffffff;
  for (let index = start; index < end; index += 1) {
    crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ bytes[index]) & 0xff];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function validPng(bytes: Uint8Array) {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 45 || signature.some((value, index) => bytes[index] !== value)) return false;
  let offset = 8;
  let sawHeader = false;
  let sawData = false;
  let sawEnd = false;
  while (offset + 12 <= bytes.length) {
    const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, false);
    if (length > bytes.length - offset - 12) return false;
    const typeStart = offset + 4;
    const dataStart = offset + 8;
    const crcOffset = dataStart + length;
    const expectedCrc = new DataView(bytes.buffer, bytes.byteOffset + crcOffset, 4).getUint32(
      0,
      false,
    );
    if (crc32(bytes, typeStart, crcOffset) !== expectedCrc) return false;
    const type = String.fromCharCode(...bytes.subarray(typeStart, typeStart + 4));
    if (!sawHeader) {
      if (type !== 'IHDR' || length !== 13) return false;
      const header = new DataView(bytes.buffer, bytes.byteOffset + dataStart, 13);
      if (header.getUint32(0, false) < 1 || header.getUint32(4, false) < 1) return false;
      sawHeader = true;
    } else if (type === 'IHDR') {
      return false;
    }
    if (type === 'IDAT') sawData = true;
    if (type === 'IEND') {
      if (length !== 0 || !sawData) return false;
      sawEnd = true;
      offset = crcOffset + 4;
      break;
    }
    offset = crcOffset + 4;
  }
  return sawHeader && sawData && sawEnd && offset === bytes.length;
}

function validJpeg(bytes: Uint8Array) {
  if (bytes.length < 16 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  let offset = 2;
  let sawFrame = false;
  while (offset < bytes.length - 2) {
    if (bytes[offset] !== 0xff) return false;
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    const marker = bytes[offset++];
    if (marker === 0xd9) return false;
    if (marker === 0xd8 || marker === 0x00) return false;
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;
    if (offset + 2 > bytes.length) return false;
    const segmentLength = (bytes[offset] << 8) | bytes[offset + 1];
    if (segmentLength < 2 || offset + segmentLength > bytes.length) return false;
    const frame = [
      0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
    ].includes(marker);
    if (frame) {
      if (segmentLength < 8) return false;
      const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
      const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
      if (width < 1 || height < 1) return false;
      sawFrame = true;
    }
    offset += segmentLength;
    if (marker === 0xda) {
      if (!sawFrame) return false;
      for (let index = offset; index + 1 < bytes.length; index += 1) {
        if (bytes[index] === 0xff && bytes[index + 1] === 0xd9) {
          return index + 2 === bytes.length;
        }
      }
      return false;
    }
  }
  return false;
}

function validPdf(bytes: Uint8Array) {
  if (bytes.length < 16) return false;
  const text = new TextDecoder('latin1').decode(bytes);
  if (!/^%PDF-[12]\.[0-9]/u.test(text.slice(0, 16))) return false;
  const trimmed = text.trimEnd();
  const startXref = trimmed.match(/(?:^|\r?\n)startxref\s+(\d+)\s+%%EOF$/su);
  if (!startXref) return false;
  const offset = Number(startXref[1]);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= bytes.length) return false;
  const xref = text.slice(offset).trimStart();
  if (xref.startsWith('xref')) return /\btrailer\b/u.test(xref);
  return (
    /^\d+\s+\d+\s+obj\b/u.test(xref) &&
    /\/Type\s*\/XRef\b/u.test(xref) &&
    /\bstream\b[\s\S]*?\bendstream\b/u.test(xref)
  );
}

function detectFormat(bytes: Uint8Array) {
  if (validJpeg(bytes)) return 'image/jpeg';
  if (validPng(bytes)) return 'image/png';
  if (validPdf(bytes)) return 'application/pdf';
  return 'invalid';
}

async function sha256(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((value) => value.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  const authorization = request.headers.get('authorization');
  const bearer = authorization?.match(/^Bearer\s+(.+)$/iu)?.[1];
  if (!bearer) return json(401, { error: 'unauthorized' });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(400, { error: 'invalid_request' });
  }
  if (
    !isPlainRecord(body) ||
    Object.keys(body).length !== 1 ||
    typeof body.evidence_id !== 'string' ||
    !UUID.test(body.evidence_id)
  ) {
    return json(400, { error: 'invalid_request' });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const { publishableKey: anonKey, secretKey: serviceRoleKey } = supabaseApiKeys((name) =>
    Deno.env.get(name),
  );
  if (!supabaseUrl || !anonKey || !serviceRoleKey)
    return json(503, { error: 'finalizer_unavailable' });

  const authClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await authClient.auth.getUser(bearer);
  if (authError || !authData.user) return json(401, { error: 'unauthorized' });

  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: contextRows, error: contextError } = await serviceClient.rpc(
    'evidence_finalize_context',
    {
      p_evidence_id: body.evidence_id,
      p_verified_user_id: authData.user.id,
    },
  );
  if (contextError) {
    console.error('evidence_finalizer_context_failed', contextError.code ?? 'unknown');
    return json(contextError.code === '42501' ? 403 : 409, {
      error: 'finalization_context_unavailable',
    });
  }
  const context = (Array.isArray(contextRows) ? contextRows[0] : contextRows) as
    | FinalizationContext
    | undefined;
  if (
    !context ||
    context.bucket_id !== 'shop-evidence' ||
    typeof context.object_path !== 'string'
  ) {
    return json(404, { error: 'evidence_not_found' });
  }
  if (
    context.status === 'EXPIRED' ||
    context.status === 'INVALID' ||
    context.status === 'REVOKED'
  ) {
    return json(410, { evidence_id: body.evidence_id, status: context.status });
  }
  if (!context.object_present)
    return json(404, { evidence_id: body.evidence_id, status: 'MISSING_OBJECT' });
  if (
    !context.object_id ||
    !context.object_owner ||
    !context.object_owner_id ||
    !context.object_version ||
    !context.object_etag ||
    context.object_size === null ||
    !context.declared_content_type
  ) {
    return json(409, { evidence_id: body.evidence_id, status: 'INTEGRITY_FAILURE' });
  }

  const { data: blob, error: downloadError } = await serviceClient.storage
    .from(context.bucket_id)
    .download(context.object_path);
  if (downloadError || !blob) {
    console.error('evidence_finalizer_object_read_failed', downloadError?.statusCode ?? 'unknown');
    return json(503, { evidence_id: body.evidence_id, status: 'MISSING_OBJECT' });
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const detected = bytes.byteLength <= MAX_BYTES ? detectFormat(bytes) : 'invalid';
  const digest = await sha256(bytes);
  const { data: finalization, error: finalizeError } = await serviceClient.rpc(
    'finalize_evidence',
    {
      p_evidence_id: body.evidence_id,
      p_verified_user_id: authData.user.id,
      p_storage_object_id: context.object_id,
      p_storage_owner: context.object_owner,
      p_storage_owner_id: context.object_owner_id,
      p_storage_version: context.object_version,
      p_storage_etag: context.object_etag,
      p_size: bytes.byteLength,
      p_declared_content_type: context.declared_content_type,
      p_detected_content_type: detected,
      p_sha256: `\\x${digest}`,
      p_finalizer_version: FINALIZER_VERSION,
    },
  );
  if (finalizeError) {
    console.error('evidence_finalizer_commit_failed', finalizeError.code ?? 'unknown');
    return json(409, { error: 'finalization_conflict' });
  }
  const result = finalization as {
    status?: string;
    reason_code?: string;
    committed_at?: string;
  } | null;
  if (result?.status === 'COMMITTED') {
    return json(200, {
      evidence_id: body.evidence_id,
      status: 'COMMITTED',
      finalized_at: result.committed_at ?? null,
    });
  }
  if (result?.status === 'INVALID') {
    return json(422, {
      evidence_id: body.evidence_id,
      status: 'INVALID',
      reason_code: result.reason_code ?? 'invalid_format',
    });
  }
  if (result?.status === 'EXPIRED')
    return json(410, { evidence_id: body.evidence_id, status: 'EXPIRED' });
  return json(409, {
    evidence_id: body.evidence_id,
    status: result?.status ?? 'INTEGRITY_FAILURE',
  });
});
