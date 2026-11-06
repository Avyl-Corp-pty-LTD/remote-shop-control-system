import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { connect as netConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ID = 'rcss-s14-internal-luna-s4e-20261106';
const WORKDIR =
  '/Users/siyazingcaqithi/Documents/rcss-disposables/rcss-s14-internal-luna-s4e-20261106';
const EXPECTED = new Map([
  [`supabase_db_${PROJECT_ID}`, { containerPort: '5432/tcp', hostPort: '56542' }],
  [`supabase_kong_${PROJECT_ID}`, { containerPort: '8000/tcp', hostPort: '56541' }],
]);

export function pinS4ePortBindings(requestPath, body) {
  const requestUrl = new URL(requestPath, 'http://docker.local');
  if (!requestUrl.pathname.endsWith('/containers/create')) return { body, bindings: [] };
  let config;
  try {
    config = JSON.parse(body.toString('utf8'));
  } catch {
    throw new Error('Refusing malformed Docker create request.');
  }
  const labels = config.Config?.Labels ?? {};
  const name = requestUrl.searchParams.get('name') ?? '';
  const expected = EXPECTED.get(name);
  if (labels['com.supabase.cli.project'] && labels['com.supabase.cli.project'] !== PROJECT_ID)
    return { body, bindings: [] };
  if (!expected) {
    if (
      labels['com.supabase.cli.project'] === PROJECT_ID &&
      Object.values(config.HostConfig?.PortBindings ?? {}).some((entries) => entries?.length)
    )
      throw new Error(`Refusing an unexpected 4E host-published service for ${name}.`);
    return { body, bindings: [] };
  }
  if (
    labels['com.supabase.cli.workdir'] &&
    resolve(labels['com.supabase.cli.workdir']) !== resolve(WORKDIR)
  )
    throw new Error('Refusing 4E service with a different workdir label.');

  const bindings = [];
  for (const [containerPort, entries] of Object.entries(config.HostConfig?.PortBindings ?? {})) {
    if (!entries?.length) continue;
    if (!expected || containerPort !== expected.containerPort || entries.length !== 1)
      throw new Error(`Refusing an unexpected 4E host-published service for ${name}.`);
    if (String(entries[0].HostPort) !== expected.hostPort)
      throw new Error(`Refusing an unexpected 4E host port for ${name}.`);
    entries[0].HostIp = '127.0.0.1';
    bindings.push({ name, containerPort, hostIp: '127.0.0.1', hostPort: entries[0].HostPort });
  }
  if (expected && bindings.length !== 1)
    throw new Error(`Refusing 4E service ${name} without its exact host port.`);
  return { body: Buffer.from(JSON.stringify(config)), bindings };
}

function docker(args, env) {
  const result = spawnSync('docker', args, {
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (result.status !== 0) throw new Error('Unable to prepare the temporary Docker context.');
  return result.stdout.trim();
}

function activeDockerSocket() {
  const context = spawnSync('docker', ['context', 'show'], { encoding: 'utf8' });
  if (context.status !== 0) throw new Error('Unable to read the active Docker context.');
  const endpoint = spawnSync(
    'docker',
    ['context', 'inspect', context.stdout.trim(), '--format', '{{.Endpoints.docker.Host}}'],
    { encoding: 'utf8' },
  );
  const host = endpoint.stdout.trim();
  if (endpoint.status !== 0 || !host.startsWith('unix://'))
    throw new Error('The 4E launcher requires the active local Unix-socket Docker context.');
  return host.slice('unix://'.length);
}

async function createProxy(socketPath) {
  const bindings = [];
  const createRequests = [];
  const server = createServer(async (incoming, outgoing) => {
    try {
      let payload;
      if (incoming.method === 'POST' && /\/containers\/create(?:\?|$)/u.test(incoming.url ?? '')) {
        const chunks = [];
        for await (const chunk of incoming) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        const requestUrl = new URL(incoming.url ?? '/', 'http://docker.local');
        const summary = {
          name: requestUrl.searchParams.get('name') ?? '',
          projectMatched: false,
          workdirMatched: false,
          publishedContainerPorts: [],
          bodyKeys: [],
          configLabelKeys: [],
          topLabelKeys: [],
        };
        try {
          const config = JSON.parse(body.toString('utf8'));
          const labels = config.Config?.Labels ?? {};
          summary.bodyKeys = Object.keys(config);
          summary.configLabelKeys = Object.keys(labels);
          summary.topLabelKeys = Object.keys(config.Labels ?? {});
          summary.projectMatched = labels['com.supabase.cli.project'] === PROJECT_ID;
          summary.workdirMatched =
            resolve(labels['com.supabase.cli.workdir'] ?? '') === resolve(WORKDIR);
          summary.publishedContainerPorts = Object.entries(config.HostConfig?.PortBindings ?? {})
            .filter(([, entries]) => entries?.length)
            .map(([containerPort]) => containerPort);
        } catch {
          summary.malformed = true;
        }
        createRequests.push(summary);
        const rewritten = pinS4ePortBindings(incoming.url ?? '/', body);
        payload = rewritten.body;
        bindings.push(...rewritten.bindings);
      }
      const headers = { ...incoming.headers };
      if (payload) {
        headers['content-length'] = String(payload.length);
        delete headers['transfer-encoding'];
      }
      const forwarded = httpRequest(
        { socketPath, path: incoming.url, method: incoming.method, headers },
        (response) => {
          outgoing.writeHead(response.statusCode ?? 500, response.statusMessage, response.headers);
          response.pipe(outgoing);
        },
      );
      forwarded.on('error', () => outgoing.destroy());
      if (payload) forwarded.end(payload);
      else incoming.pipe(forwarded);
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
  if (!address || typeof address === 'string')
    throw new Error('The local Docker proxy did not bind.');
  return { server, bindings, createRequests, endpoint: `tcp://127.0.0.1:${address.port}` };
}

async function run(command, args, env) {
  const child = spawn(command, args, { env, stdio: 'ignore' });
  return new Promise((accept, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => accept(code ?? (signal ? 1 : 0)));
  });
}

async function main() {
  const dockerConfig = mkdtempSync(join(tmpdir(), 'rcss-s4e-docker-context-'));
  const dockerSocket = activeDockerSocket();
  const proxy = await createProxy(dockerSocket);
  const contextName = 'rcss-s4e-loopback';
  const env = { ...process.env, DOCKER_CONFIG: dockerConfig, DOCKER_CONTEXT: contextName };
  env.DOCKER_HOST = proxy.endpoint;
  delete env.DOCKER_TLS_VERIFY;
  delete env.DOCKER_CERT_PATH;
  try {
    docker(['context', 'create', contextName, '--docker', `host=${proxy.endpoint}`], env);
    const status = await run(
      'pnpm',
      [
        'exec',
        'supabase',
        '--workdir',
        WORKDIR,
        'start',
        '--network-id',
        `${PROJECT_ID}-net`,
        '--exclude',
        'studio,mailpit,edge-runtime',
      ],
      env,
    );
    const actual = new Map(
      proxy.bindings.map(({ name, hostPort, hostIp }) => [`${name}:${hostPort}`, hostIp]),
    );
    const allExpectedSeen = [...EXPECTED].every(
      ([name, target]) => actual.get(`${name}:${target.hostPort}`) === '127.0.0.1',
    );
    if (status !== 0 || !allExpectedSeen) {
      await run('pnpm', ['exec', 'supabase', '--workdir', WORKDIR, 'stop'], env);
      process.stderr.write(
        `${JSON.stringify({ dockerCreateRequests: proxy.createRequests, rewrittenBindings: proxy.bindings })}\n`,
      );
      throw new Error(
        '4E Supabase start failed or did not request every exact loopback binding; its containers were stopped.',
      );
    }
    process.stdout.write(
      '4E start completed with API and database pinned to loopback; Studio, Mailpit, and Edge Runtime excluded.\n',
    );
  } finally {
    proxy.server.close();
    rmSync(dockerConfig, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : '4E start failed.'}\n`);
    process.exitCode = 1;
  });
