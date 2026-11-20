#!/usr/bin/env node
// Go-live check: can the real application origin reach the public first-run function?
//
//   SUPABASE_URL=https://<project>.supabase.co SUPABASE_ANON_KEY=<anon> \
//     node scripts/check-owner-bootstrap-origin.mjs https://app.example.co.za
//
// It sends the same request the app sends (a CORS preflight, then the `status` action) from the given origin and
// requires a 200. It also confirms a foreign origin is refused. A deployment whose LUNA_ALLOWED_ORIGIN does not
// list the app's exact origin fails here, before any customer does.
const [origin] = process.argv.slice(2);
const base = process.env.SUPABASE_URL;
const anon = process.env.SUPABASE_ANON_KEY;
if (!origin || !base || !anon) {
  console.error(
    'Usage: SUPABASE_URL=… SUPABASE_ANON_KEY=… node scripts/check-owner-bootstrap-origin.mjs <app origin>',
  );
  process.exit(2);
}
const url = `${base.replace(/\/$/u, '')}/functions/v1/owner-bootstrap`;
const headers = (from) => ({
  apikey: anon,
  authorization: `Bearer ${anon}`,
  'content-type': 'application/json',
  origin: from,
});
let failed = false;
const check = (ok, text) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${text}`);
  if (!ok) failed = true;
};
const pre = await fetch(url, {
  method: 'OPTIONS',
  headers: {
    origin,
    'access-control-request-method': 'POST',
    'access-control-request-headers': 'authorization,apikey,content-type,x-client-info',
  },
});
check(
  pre.status < 300 && ['*', origin].includes(pre.headers.get('access-control-allow-origin')),
  `preflight from ${origin} is allowed`,
);
const real = await fetch(url, {
  method: 'POST',
  headers: headers(origin),
  body: JSON.stringify({ action: 'status' }),
});
const body = await real.json().catch(() => null);
check(
  real.status === 200 && ['available', 'initialized'].includes(body?.state),
  `status from ${origin} answers ${real.status} ${JSON.stringify(body)}`,
);
const foreign = await fetch(url, {
  method: 'POST',
  headers: headers('https://not-the-app.invalid'),
  body: JSON.stringify({ action: 'status' }),
});
check(foreign.status === 403, `a foreign origin is refused (${foreign.status})`);
process.exit(failed ? 1 : 0);
