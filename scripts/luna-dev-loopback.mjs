import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { connect as netConnect } from 'node:net';
import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectId = 'rcss-s14-internal-luna-dev-persistent-20';
const workdir = '/Users/siyazingcaqithi/Documents/luna-pre-sprint6-dev-backend';
const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const networkId = `${projectId}-net`;
const expected = new Map([
  [`supabase_db_${projectId}`, { containerPort: '5432/tcp', hostPort: '57332' }],
  [`supabase_kong_${projectId}`, { containerPort: '8000/tcp', hostPort: '57331' }],
]);

export function pinLunaPortBindings(
  requestPath,
  body,
  services = expected,
  databasePassword,
  databaseIp = '10.245.0.2',
) {
  const requestUrl = new URL(requestPath, 'http://docker.local');
  if (!requestUrl.pathname.endsWith('/containers/create')) return { body, bindings: [] };
  let config;
  try {
    config = JSON.parse(body.toString('utf8'));
  } catch {
    throw new Error('Refusing malformed Docker create request.');
  }

  const dockerConfig = config.Config ?? config;
  const labels = dockerConfig.Labels ?? {};
  const name = requestUrl.searchParams.get('name') ?? '';
  const bindings = [];
  const published = Object.entries(config.HostConfig?.PortBindings ?? {}).filter(
    ([, entries]) => entries?.length,
  );
  const target = services.get(name);
  const projectNamedService = name.startsWith('supabase_') && name.endsWith(`_${projectId}`);
  if (
    (target || projectNamedService) &&
    labels['com.docker.compose.project'] &&
    labels['com.docker.compose.project'] !== projectId
  )
    throw new Error(`Refusing LUNA service ${name} with a different Compose project label.`);
  if (!labels['com.supabase.cli.project'] && (target || projectNamedService)) {
    // Supabase CLI's one-off `db start` uses Compose labels before adding
    // Supabase's usual ownership labels. Pin exact ownership while its own
    // process, with a temporary private Docker context, creates this service.
    dockerConfig.Labels = {
      ...labels,
      'com.docker.compose.project': projectId,
      'com.supabase.cli.project': projectId,
      'com.supabase.cli.workdir': workdir,
    };
  }
  if (dockerConfig.Labels?.['com.supabase.cli.project'] !== projectId) {
    if (
      name.startsWith(`supabase_db_${projectId}`) ||
      name.startsWith(`supabase_kong_${projectId}`)
    )
      throw new Error(`Refusing LUNA container ${name} without the expected project ownership.`);
    return { body, bindings };
  }
  if (resolve(dockerConfig.Labels['com.supabase.cli.workdir'] ?? '') !== resolve(workdir))
    throw new Error('Refusing LUNA service with a different Supabase workdir label.');
  if (databasePassword) {
    if (!/^[A-Za-z0-9_-]{30,}$/u.test(databasePassword))
      throw new Error('Refusing malformed private LUNA database password.');
    if (Array.isArray(dockerConfig.Env))
      dockerConfig.Env = dockerConfig.Env.map((entry) => {
        if (/^[A-Z0-9_]*PASSWORD=postgres$/u.test(entry))
          return `${entry.slice(0, entry.indexOf('=') + 1)}${databasePassword}`;
        if (entry.startsWith('DB_HOST=')) return `DB_HOST=${databaseIp}`;
        return entry
          .replace(/(postgres(?:ql)?:\/\/[^/:@]+:)postgres(?=@)/gu, `$1${databasePassword}`)
          .replace(
            new RegExp(`(@)(?:db|supabase_db_${projectId})(?=:\\d+)`, 'gu'),
            (_match, prefix) => `${prefix}${databaseIp}`,
          );
      });
  }
  if (name === `supabase_realtime_${projectId}`) {
    if (!Array.isArray(dockerConfig.Env))
      throw new Error('Refusing LUNA Realtime without an explicit runtime environment.');
    const flags = dockerConfig.Env.filter((entry) => entry.startsWith('ERL_AFLAGS='));
    if (flags.length !== 1)
      throw new Error('Refusing LUNA Realtime without one explicit Erlang runtime flag entry.');
    const currentFlags = flags[0].slice('ERL_AFLAGS='.length);
    const schedulerFlags = '+S 2:2 +SDcpu 1:1 +SDio 2';
    if (!currentFlags.includes(schedulerFlags)) {
      if (!currentFlags.includes('-proto_dist inet_tcp'))
        throw new Error('Refusing LUNA Realtime with an unexpected Erlang runtime configuration.');
      dockerConfig.Env = dockerConfig.Env.map((entry) =>
        entry.startsWith('ERL_AFLAGS=') ? `${entry} ${schedulerFlags}` : entry,
      );
    }
    const healthcheck = dockerConfig.Healthcheck;
    if (
      !healthcheck ||
      !Array.isArray(healthcheck.Test) ||
      !healthcheck.Test.join(' ').includes('/api/ping')
    )
      throw new Error('Refusing LUNA Realtime without its expected health check.');
    // Docker VM scheduling repeatedly exceeded the original 2-second probe
    // timeout. Keep a bounded probe and require an actual successful response.
    healthcheck.Timeout = Math.max(healthcheck.Timeout ?? 0, 5_000_000_000);
    // Measured endpoint startup reached 86 seconds under current host load. Give
    // the owned service 90 seconds to initialize; post-start health failures
    // remain visible and continue to gate backend verification.
    healthcheck.StartPeriod = Math.max(healthcheck.StartPeriod ?? 0, 90_000_000_000);
  }
  if (name === `supabase_db_${projectId}`) {
    // Keep the database endpoint stable across service restarts. Other owned
    // Supabase services receive this private network address in their DB URLs,
    // avoiding intermittent Docker embedded-DNS failures in GoTrue.
    const endpoints = config.NetworkingConfig?.EndpointsConfig;
    if (endpoints && typeof endpoints === 'object') {
      const endpoint = Object.entries(endpoints).find(([network]) =>
        [networkId, networkId.replaceAll('-', ''), `${projectId}-net`].includes(network),
      );
      if (endpoint) {
        endpoint[1].IPAMConfig = { ...(endpoint[1].IPAMConfig ?? {}), IPv4Address: databaseIp };
      }
    }
  }
  if (!target) {
    if (published.length) throw new Error(`Refusing unexpected published LUNA service ${name}.`);
    return { body: Buffer.from(JSON.stringify(config)), bindings };
  }
  if (
    published.length !== 1 ||
    published[0][0] !== target.containerPort ||
    published[0][1].length !== 1 ||
    String(published[0][1][0].HostPort) !== target.hostPort ||
    !['', '0.0.0.0', '127.0.0.1'].includes(published[0][1][0].HostIp ?? '')
  )
    throw new Error(`Refusing an unexpected host publication for ${name}.`);

  published[0][1][0].HostIp = '127.0.0.1';
  bindings.push({
    name,
    containerPort: target.containerPort,
    hostIp: '127.0.0.1',
    hostPort: target.hostPort,
  });
  return { body: Buffer.from(JSON.stringify(config)), bindings };
}

export function redactPrivateOutput(value) {
  return String(value)
    .replace(
      /(["']?[A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|API_KEY|ANON_KEY|SERVICE_ROLE_KEY|JWT|DATABASE_URL|DB_URL|API_URL)[A-Z0-9_]*["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/giu,
      '$1[REDACTED]',
    )
    .replace(/(postgres(?:ql)?:\/\/)[^\s@/]+@[^\s/]+/giu, '$1[REDACTED]')
    .replace(/\bBearer\s+[^\s,;"']+/giu, 'Bearer [REDACTED]')
    .replace(
      /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/gu,
      '[REDACTED_JWT]',
    )
    .replace(/\b(?:sb_secret|sb_publishable)_[A-Za-z0-9_-]{12,}\b/gu, '[REDACTED_API_KEY]')
    .replace(/((?:password|secret|token|api[ _-]?key)\s*[:=]\s*)[^\s,;]+/giu, '$1[REDACTED]');
}

function docker(args, env = process.env) {
  const result = spawnSync('docker', args, {
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.status !== 0) throw new Error(`Docker command failed (${args[0] ?? 'command'}).`);
  return result.stdout.trim();
}

function activeDockerSocket() {
  const context = docker(['context', 'show']);
  if (context !== 'desktop-linux')
    throw new Error(
      `Refusing LUNA start: expected Docker context desktop-linux, found ${context}.`,
    );
  const host = docker(['context', 'inspect', context, '--format', '{{.Endpoints.docker.Host}}']);
  if (!host.startsWith('unix://'))
    throw new Error('Refusing LUNA start: Docker Desktop must use its local Unix socket.');
  return host.slice('unix://'.length);
}

function ownedDatabaseAddress() {
  const rows = JSON.parse(docker(['network', 'inspect', networkId]));
  const network = rows[0];
  if (
    !network ||
    network.Name !== networkId ||
    network.Labels?.['rcss.internal.project'] !== projectId ||
    resolve(network.Labels?.['rcss.internal.workdir'] ?? '') !== resolve(workdir)
  )
    throw new Error('Refusing LUNA start: dedicated database network ownership did not verify.');
  const subnet = network.IPAM?.Config?.[0]?.Subnet;
  const match =
    typeof subnet === 'string' ? /^(\d+)\.(\d+)\.(\d+)\.(\d+)\/(\d+)$/u.exec(subnet) : null;
  if (!match || Number(match[5]) > 29)
    throw new Error('Refusing LUNA start: dedicated database network has no usable IPv4 subnet.');
  const base = match.slice(1, 5).map(Number);
  const address = ((base[0] * 256 + base[1]) * 256 + base[2]) * 256 + base[3] + 2;
  const ip = [
    Math.floor(address / 16777216),
    Math.floor(address / 65536) % 256,
    Math.floor(address / 256) % 256,
    address % 256,
  ].join('.');
  return { ip, subnet };
}

async function createDockerProxy(socketPath, databasePassword, databaseIp) {
  const bindings = [];
  const requests = [];
  const server = createServer(async (incoming, outgoing) => {
    try {
      requests.push(`${incoming.method} ${incoming.url}`);
      let payload;
      if (incoming.method === 'POST' && /\/containers\/create(?:\?|$)/u.test(incoming.url ?? '')) {
        const chunks = [];
        for await (const chunk of incoming) chunks.push(chunk);
        const result = pinLunaPortBindings(
          incoming.url ?? '/',
          Buffer.concat(chunks),
          expected,
          databasePassword,
          databaseIp,
        );
        payload = result.body;
        bindings.push(...result.bindings);
      }
      const headers = { ...incoming.headers };
      if (payload) headers['content-length'] = String(payload.length);
      const { request } = await import('node:http');
      const upstream = request(
        { socketPath, method: incoming.method, path: incoming.url, headers },
        (response) => {
          outgoing.writeHead(response.statusCode ?? 502, response.headers);
          response.pipe(outgoing);
        },
      );
      upstream.on('error', () => outgoing.destroy());
      if (payload) upstream.end(payload);
      else incoming.pipe(upstream);
    } catch (error) {
      outgoing.writeHead(400, { 'content-type': 'text/plain' });
      outgoing.end(error instanceof Error ? error.message : 'Docker create rejected.');
    }
  });
  server.on('upgrade', (incoming, client, head) => {
    const daemon = netConnect(socketPath);
    daemon.on('connect', () => {
      const lines = [`${incoming.method} ${incoming.url} HTTP/${incoming.httpVersion}`];
      for (const [key, value] of Object.entries(incoming.headers))
        if (value !== undefined)
          lines.push(`${key}: ${Array.isArray(value) ? value.join(', ') : value}`);
      daemon.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head.length) daemon.write(head);
      client.pipe(daemon);
      daemon.pipe(client);
    });
    daemon.on('error', () => client.destroy());
  });
  await new Promise((accept, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', accept);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Local Docker proxy did not bind.');
  return { server, bindings, requests, endpoint: `tcp://127.0.0.1:${address.port}` };
}

function runChild(command, args, env, cwd = workdir) {
  return new Promise((accept, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.once('error', reject);
    child.once('exit', (code, signal) =>
      accept({
        code: code ?? (signal ? 1 : 0),
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
      }),
    );
  });
}

function writePrivateLog(name, result) {
  const logDirectory = join(workdir, 'logs');
  const path = join(logDirectory, name);
  const content = redactPrivateOutput(
    Buffer.concat([result.stdout, Buffer.from('\n--- stderr ---\n'), result.stderr]).toString(
      'utf8',
    ),
  );
  writeFileSync(path, content, { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
}

function removePrivateDockerConfig(path) {
  const root = realpathSync(tmpdir());
  const resolved = realpathSync(path);
  const stat = lstatSync(path);
  if (
    stat.isSymbolicLink() ||
    !stat.isDirectory() ||
    resolved === root ||
    !resolved.startsWith(`${root}${sep}`) ||
    !resolved.split(sep).at(-1)?.startsWith('luna-dev-docker-context-')
  )
    throw new Error('Refusing to remove an unverified temporary Docker config path.');
  rmSync(resolved, { recursive: true, force: true });
}

export async function runLunaSupabase(mode = 'start') {
  if (!['db-start', 'start'].includes(mode)) throw new Error('Mode must be db-start or start.');
  const socketPath = activeDockerSocket();
  const databaseNetwork = ownedDatabaseAddress();
  const credentialPath = join(workdir, '.env');
  const credentialStat = lstatSync(credentialPath);
  if (!credentialStat.isFile() || credentialStat.isSymbolicLink() || credentialStat.mode & 0o077)
    throw new Error(
      'Refusing LUNA start: private backend credentials must be a mode-0600 regular file.',
    );
  const credential = readFileSync(credentialPath, 'utf8').match(
    /^SUPABASE_DB_PASSWORD=([A-Za-z0-9_-]{30,})$/mu,
  );
  if (!credential)
    throw new Error('Refusing LUNA start: SUPABASE_DB_PASSWORD is missing or malformed.');
  const tempConfig = mkdtempSync(join(tmpdir(), 'luna-dev-docker-context-'));
  const proxy = await createDockerProxy(socketPath, credential[1], databaseNetwork.ip);
  const contextName = `luna-dev-loopback-${process.pid}`;
  const env = { ...process.env, DOCKER_CONFIG: tempConfig, DOCKER_CONTEXT: contextName };
  env.SUPABASE_DB_PASSWORD = credential[1];
  env.DOCKER_HOST = proxy.endpoint;
  delete env.DOCKER_TLS_VERIFY;
  delete env.DOCKER_CERT_PATH;
  try {
    docker(['context', 'create', contextName, '--docker', `host=${proxy.endpoint}`], env);
    const services = mode === 'db-start' ? new Map([[...expected][0]]) : expected;
    const commandArgs =
      mode === 'db-start'
        ? ['db', 'start', '--network-id', networkId, '--debug']
        : ['start', '--network-id', networkId, '--exclude', 'studio,mailpit', '--yes', '--debug'];
    const result = await runChild(join(sourceRoot, 'node_modules/.bin/supabase'), commandArgs, env);
    const logPath = writePrivateLog(mode === 'db-start' ? 'db-start.log' : 'start.log', result);
    const actual = new Map(proxy.bindings.map((entry) => [entry.name, entry.hostIp]));
    const allSeen =
      proxy.bindings.length === 0
        ? mode === 'start'
        : [...services.keys()].every((name) => actual.get(name) === '127.0.0.1');
    writeFileSync(join(workdir, 'logs', `${mode}-docker-requests.log`), proxy.requests.join('\n'), {
      mode: 0o600,
    });
    if (result.code !== 0 || !allSeen)
      throw new Error(
        `LUNA ${mode} exited ${result.code}; loopback bindings verified=${allSeen}; private log: ${logPath}`,
      );
    let verificationLogPath = null;
    if (mode === 'start') {
      const verification = await runChild(
        process.execPath,
        [join(sourceRoot, 'scripts/luna-dev-verify.mjs')],
        process.env,
        sourceRoot,
      );
      verificationLogPath = writePrivateLog('verify.log', verification);
      if (verification.code !== 0)
        throw new Error(
          `LUNA backend started but live identity verification failed; private log: ${verificationLogPath}`,
        );
    }
    return {
      logPath,
      verificationLogPath,
      bindings: proxy.bindings,
      databaseIp: databaseNetwork.ip,
    };
  } finally {
    proxy.server.close();
    removePrivateDockerConfig(tempConfig);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runLunaSupabase(process.argv[2] ?? 'start')
    .then(({ logPath, verificationLogPath, bindings, databaseIp }) => {
      process.stdout.write(`Verified LUNA startup and loopback bindings. Log: ${logPath}\n`);
      if (verificationLogPath)
        process.stdout.write(`Live backend verification log: ${verificationLogPath}\n`);
      process.stdout.write(`Dedicated database address: ${databaseIp}\n`);
      for (const binding of bindings)
        process.stdout.write(`${binding.name} ${binding.hostIp}:${binding.hostPort}\n`);
    })
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : 'LUNA start failed.'}\n`);
      process.exitCode = 1;
    });
}
