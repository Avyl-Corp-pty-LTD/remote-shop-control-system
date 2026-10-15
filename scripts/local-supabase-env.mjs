import { execFileSync } from 'node:child_process';

export function localSupabaseEnvironment() {
  let output;
  try {
    output = execFileSync('pnpm', ['exec', 'supabase', 'status', '-o', 'env'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    // Some restricted runners cannot start the pnpm shim as a child process;
    // use the same installed Supabase CLI directly when it is already on PATH.
    output = execFileSync('supabase', ['status', '-o', 'env'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  }
  const parsed = {};
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!match) continue;
    parsed[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
  return parsed;
}

export function requireLocalUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Local provisioning requires a valid local Supabase URL.');
  }
  const localHost = ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
  if (
    !localHost ||
    parsed.protocol !== 'http:' ||
    parsed.port !== '54331' ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(
      'Refusing provisioning: this project requires a plain local API URL on port 54331.',
    );
  }
  return parsed.origin;
}
