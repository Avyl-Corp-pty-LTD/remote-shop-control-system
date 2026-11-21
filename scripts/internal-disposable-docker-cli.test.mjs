import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDisposableDockerProxy } from './internal-disposable-docker-proxy.mjs';

const dockerVersion = spawnSync('docker', ['--version'], {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'ignore'],
});
const dockerVersionMatch = dockerVersion.stdout.match(/Docker version (\d+\.\d+\.\d+)/u);
const dockerAvailable = dockerVersion.status === 0 && dockerVersionMatch !== null;

const projectId = 'rcss-s14-internal-cli-harness';
const workdir = '/private/tmp/rcss-s14-internal/cli-harness';
const image = 'public.ecr.aws/supabase/gotrue:v2.195.0';
const helperName = `supabase_auth_migrate_${projectId}`;
const networkName = `${projectId}-net`;
const containerId = 'a'.repeat(64);
const expected = {
  projectId,
  workdir,
  networkId: 'fake-network-id',
  networkName,
  cliDatabaseImage: 'public.ecr.aws/supabase/postgres:17.6.1.158',
  databaseImage: 'public.ecr.aws/supabase/postgres:17.11.0.003',
  databaseContainer: `supabase_db_${projectId}`,
  images: new Map([[helperName, image]]),
  helpers: new Map([[helperName, { image, command: ['gotrue', 'migrate'] }]]),
  serviceNames: new Map(),
  services: new Map(),
  servicePolicies: new Map([
    [helperName, { memoryBytes: 384 * 1024 * 1024, nanoCpus: 250_000_000, pidsLimit: 128 }],
  ]),
  allowedImages: new Set([image]),
};

function spawnDocker(args, endpoint, configDir, timeoutMs = 5_000) {
  const env = {
    ...process.env,
    DOCKER_HOST: endpoint,
    DOCKER_CONFIG: configDir,
    DOCKER_API_VERSION: '1.55',
  };
  delete env.DOCKER_CONTEXT;
  delete env.DOCKER_TLS_VERIFY;
  delete env.DOCKER_CERT_PATH;
  const child = spawn('docker', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const stdout = [];
  const stderr = [];
  child.stdout.on('data', (chunk) => stdout.push(chunk));
  child.stderr.on('data', (chunk) => stderr.push(chunk));
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill('SIGKILL');
  }, timeoutMs);
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolve({
        code,
        signal,
        timedOut,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      });
    });
  });
}

async function runFakeEngineScenario({ throughProxy, failAttach = false }) {
  const directory = mkdtempSync(join(tmpdir(), 'rcss-docker-cli-attach-test-'));
  const engineSocket = join(directory, 'engine.sock');
  const proxySocket = join(directory, 'proxy.sock');
  const sequence = [];
  const stdoutFrame = Buffer.from('migration-complete\n');
  const frame = Buffer.alloc(8 + stdoutFrame.length);
  frame[0] = 1;
  frame.writeUInt32BE(stdoutFrame.length, 4);
  stdoutFrame.copy(frame, 8);
  let pendingWait;
  let attachTunnel;
  let createdContainer;

  const engine = createServer((incoming, outgoing) => {
    const path = new URL(incoming.url ?? '/', 'http://docker').pathname;
    if (path.endsWith('/_ping')) {
      outgoing.writeHead(200, { 'api-version': '1.55', 'content-type': 'text/plain' });
      outgoing.end('OK');
      return;
    }
    if (path.endsWith('/version')) {
      outgoing.writeHead(200, { 'content-type': 'application/json' });
      outgoing.end(
        JSON.stringify({ ApiVersion: '1.55', MinAPIVersion: '1.24', Os: 'linux', Arch: 'arm64' }),
      );
      return;
    }
    if (path.includes('/images/') && path.endsWith('/json')) {
      outgoing.writeHead(200, { 'content-type': 'application/json' });
      outgoing.end(
        JSON.stringify({ Id: `sha256:${'b'.repeat(64)}`, RepoTags: [image], Config: {} }),
      );
      return;
    }
    if (incoming.method === 'POST' && path.endsWith('/containers/create')) {
      sequence.push('create');
      const chunks = [];
      incoming.on('data', (chunk) => chunks.push(chunk));
      incoming.on('end', () => {
        createdContainer = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        outgoing.writeHead(201, { 'content-type': 'application/json' });
        outgoing.end(JSON.stringify({ Id: containerId, Warnings: null }));
      });
      return;
    }
    if (incoming.method === 'POST' && path.endsWith(`/containers/${containerId}/wait`)) {
      sequence.push('wait-request');
      // Docker Engine acknowledges ContainerWait before the process exits, then holds the
      // chunked body open. Docker CLI must receive these headers before it can call start.
      outgoing.writeHead(200, { 'content-type': 'application/json' });
      outgoing.flushHeaders();
      pendingWait = outgoing;
      return;
    }
    if (incoming.method === 'POST' && path.endsWith(`/containers/${containerId}/start`)) {
      sequence.push('start');
      incoming.resume();
      incoming.on('end', () => {
        outgoing.writeHead(204);
        outgoing.end();
        setTimeout(() => {
          sequence.push('process-exit');
          pendingWait?.end(JSON.stringify({ StatusCode: 0, Error: null }));
          if (pendingWait) sequence.push('wait-complete');
          attachTunnel?.end(frame);
          sequence.push('attach-close');
          if (createdContainer?.HostConfig?.AutoRemove) sequence.push('auto-remove');
        }, 25);
      });
      return;
    }
    if (incoming.method === 'DELETE' && path.endsWith(`/containers/${containerId}`)) {
      sequence.push('remove');
      incoming.resume();
      incoming.on('end', () => {
        outgoing.writeHead(204);
        outgoing.end();
      });
      return;
    }
    outgoing.writeHead(404, { 'content-type': 'application/json' });
    outgoing.end(JSON.stringify({ message: `unhandled ${incoming.method} ${path}` }));
  });
  engine.on('upgrade', (_incoming, socket) => {
    sequence.push('attach');
    attachTunnel = socket;
    if (failAttach) {
      socket.end('HTTP/1.1 500 Attach Failed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      sequence.push('attach-failed');
      return;
    }
    socket.write(
      'HTTP/1.1 101 UPGRADED\r\nContent-Type: application/vnd.docker.multiplexed-stream\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n',
    );
    socket.on('data', (chunk) => sequence.push(`stdin:${chunk.length}`));
    socket.on('close', () => sequence.push('attach-socket-closed'));
  });
  await new Promise((resolve, reject) => {
    engine.once('error', reject);
    engine.listen(engineSocket, resolve);
  });
  let proxy;
  const configDir = mkdtempSync(join(directory, 'docker-config-'));
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    attachTunnel?.destroy();
    proxy?.server.closeAllConnections();
    if (proxy) await new Promise((resolve) => proxy.server.close(resolve));
    engine.closeAllConnections();
    await new Promise((resolve) => engine.close(resolve));
    rmSync(directory, { recursive: true, force: true });
  };
  try {
    let endpoint = `unix://${engineSocket}`;
    if (throughProxy) {
      proxy = await createDisposableDockerProxy(proxySocket, engineSocket, expected);
      endpoint = `unix://${proxySocket}`;
    }
    const result = await spawnDocker(
      [
        '--debug',
        'run',
        '--rm',
        '--network',
        networkName,
        '--label',
        `com.supabase.cli.project=${projectId}`,
        '--label',
        `com.docker.compose.project=${projectId}`,
        image,
        'gotrue',
        'migrate',
      ],
      endpoint,
      configDir,
    );
    return { result, sequence, proxyErrors: proxy?.errors ?? [], configDir, directory, close };
  } catch (cause) {
    await close();
    throw cause;
  }
}

test(
  'installed Docker CLI completes create, attach, wait, start and multiplexed stream through the proxy',
  {
    skip: !dockerAvailable,
  },
  async () => {
    const version = dockerVersionMatch[1];
    const direct = await runFakeEngineScenario({ throughProxy: false });
    const proxied = await runFakeEngineScenario({ throughProxy: true });
    try {
      for (const outcome of [direct, proxied]) {
        assert.equal(
          outcome.result.timedOut,
          false,
          `Docker CLI ${version} timed out: ${outcome.result.stderr}`,
        );
        assert.equal(outcome.result.code, 0, outcome.result.stderr);
        assert.equal(outcome.result.stdout, 'migration-complete\n');
        assert.deepEqual(outcome.sequence, [
          'create',
          'attach',
          'wait-request',
          'start',
          'process-exit',
          'wait-complete',
          'attach-close',
          'auto-remove',
          'attach-socket-closed',
        ]);
      }
      assert.ok(
        proxied.proxyErrors.some((line) =>
          /Docker wait response forwarded headers=true client-bytes-written=[1-9]\d*\./u.test(line),
        ),
        'the proxy flushes Docker Engine long-poll response headers before the wait body completes',
      );
    } finally {
      for (const outcome of [direct, proxied]) await outcome.close();
    }
  },
);

test(
  'failed helper attach exits and scoped container cleanup remains available through the proxy',
  {
    skip: !dockerAvailable,
  },
  async () => {
    const outcome = await runFakeEngineScenario({ throughProxy: true, failAttach: true });
    try {
      assert.equal(outcome.result.timedOut, false);
      assert.notEqual(outcome.result.code, 0);
      assert.deepEqual(outcome.sequence.slice(0, 3), ['create', 'attach', 'attach-failed']);
      assert.ok(!outcome.sequence.includes('start'));
      assert.ok(!outcome.sequence.includes('wait-request'));

      const cleanup = await spawnDocker(
        ['rm', '-f', containerId],
        `unix://${join(outcome.directory, 'proxy.sock')}`,
        outcome.configDir,
      );
      assert.equal(cleanup.code, 0, cleanup.stderr);
      assert.ok(outcome.sequence.includes('remove'));
    } finally {
      await outcome.close();
    }
  },
);
