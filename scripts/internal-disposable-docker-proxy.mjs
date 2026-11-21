import { chmodSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { sanitizeProvisioningFailure } from './internal-disposable-provisioning-contract.mjs';

const maxDockerHeaderBytes = 16 * 1024;
const maxDockerBodyBytes = 1024 * 1024;
const maxDockerHijackBodyBytes = 1024;

function readBoundedDockerBody(incoming, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let byteCount = 0;
    let settled = false;
    incoming.on('data', (chunk) => {
      byteCount += chunk.length;
      if (byteCount > maxBytes) {
        settled = true;
        incoming.pause();
        resolve(null);
        return;
      }
      chunks.push(chunk);
    });
    incoming.on('end', () => {
      if (!settled) resolve(Buffer.concat(chunks, byteCount));
    });
    incoming.on('error', reject);
  });
}

function readBoundedHijackBody(socket, contentLength, head) {
  return new Promise((resolve, reject) => {
    if (head.length > contentLength) {
      reject(new Error('Docker hijack body exceeds its declared length.'));
      return;
    }
    const chunks = head.length ? [head] : [];
    let byteCount = head.length;
    if (byteCount === contentLength) {
      resolve(Buffer.concat(chunks, byteCount));
      return;
    }
    const timer = setTimeout(() => finish(new Error('Docker hijack body was truncated.')), 5000);
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('end', onEnd);
      socket.off('error', onError);
      socket.off('close', onClose);
    };
    const finish = (error, body) => {
      cleanup();
      if (error) reject(error);
      else {
        socket.pause();
        resolve(body);
      }
    };
    const onData = (chunk) => {
      byteCount += chunk.length;
      if (byteCount > contentLength) {
        finish(new Error('Docker hijack body exceeds its declared length.'));
        return;
      }
      chunks.push(chunk);
      if (byteCount === contentLength) finish(undefined, Buffer.concat(chunks, byteCount));
    };
    const onEnd = () => finish(new Error('Docker hijack body was truncated.'));
    const onError = (error) => finish(error);
    const onClose = () => finish(new Error('Docker hijack closed before its body completed.'));
    socket.on('data', onData);
    socket.once('end', onEnd);
    socket.once('error', onError);
    socket.once('close', onClose);
    socket.resume();
  });
}

function validateExecStartBody(body) {
  if (body.length === 0) return;
  const bodyText = body.toString('utf8');
  const validShape =
    /^\s*\{\s*"Detach"\s*:\s*(?:true|false)\s*,\s*"Tty"\s*:\s*(?:true|false)\s*\}\s*$/u.test(
      bodyText,
    ) ||
    /^\s*\{\s*"Tty"\s*:\s*(?:true|false)\s*,\s*"Detach"\s*:\s*(?:true|false)\s*\}\s*$/u.test(
      bodyText,
    );
  if (!validShape)
    throw new Error('Docker exec-start body must contain only boolean Detach and Tty fields.');
}

function canonicalDockerPathname(requestTarget) {
  if (typeof requestTarget !== 'string') return null;
  const queryIndex = requestTarget.indexOf('?');
  const rawPathname = queryIndex < 0 ? requestTarget : requestTarget.slice(0, queryIndex);
  if (!rawPathname.startsWith('/') || rawPathname.startsWith('//')) return null;
  try {
    return new URL(requestTarget, 'http://docker.local').pathname === rawPathname
      ? rawPathname
      : null;
  } catch {
    return null;
  }
}

export function redactDockerRequestPath(requestTarget) {
  if (typeof requestTarget !== 'string') return '[invalid path]';
  const pathname = requestTarget.split('?', 1)[0];
  return pathname.replace(/[a-f0-9]{64}/gu, '[id]');
}

function parseNetworkAttachment(body) {
  const source = body.toString('utf8');
  let attachment;
  try {
    attachment = JSON.parse(source);
  } catch {
    throw new Error('Refusing malformed Docker network attachment request.');
  }
  if (!attachment || Array.isArray(attachment) || typeof attachment !== 'object')
    throw new Error('Refusing malformed Docker network attachment request.');

  const scopes = [];
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === '"') {
      let end = index + 1;
      let escaped = false;
      for (; end < source.length; end += 1) {
        if (escaped) escaped = false;
        else if (source[end] === '\\') escaped = true;
        else if (source[end] === '"') break;
      }
      const scope = scopes.at(-1);
      if (scope?.type === 'object' && scope.expectingKey) {
        const key = JSON.parse(source.slice(index, end + 1));
        const foldedKey = key.toLowerCase();
        if (scope.keys.has(foldedKey))
          throw new Error('Refusing ambiguous Docker network attachment fields.');
        if (scopes.length === 1 && !['Container', 'EndpointConfig'].includes(key))
          throw new Error('Refusing unknown Docker network attachment field.');
        scope.keys.add(foldedKey);
        scope.expectingKey = false;
      }
      index = end;
    } else if (character === '{') {
      scopes.push({ type: 'object', expectingKey: true, keys: new Set() });
    } else if (character === '[') scopes.push({ type: 'array' });
    else if (character === '}' || character === ']') scopes.pop();
    else if (character === ',' && scopes.at(-1)?.type === 'object')
      scopes.at(-1).expectingKey = true;
  }
  if (
    typeof attachment.Container !== 'string' ||
    Object.keys(attachment).some((key) => !['Container', 'EndpointConfig'].includes(key))
  )
    throw new Error('Refusing malformed Docker network attachment request.');
  return Buffer.from(JSON.stringify(attachment));
}

export function rewriteDisposableCreateRequest(requestPath, body, expected) {
  const pathname = canonicalDockerPathname(requestPath);
  const requestUrl = new URL(requestPath, 'http://docker.local');
  if (!pathname || !/^(?:\/v\d+\.\d+)?\/containers\/create$/u.test(pathname))
    return { body, bindings: [], requestPath };
  let config;
  try {
    config = JSON.parse(body.toString('utf8'));
  } catch {
    throw new Error('Refusing malformed Docker create request.');
  }

  const dockerConfig = config.Config ?? config;
  const labels = dockerConfig.Labels ?? {};
  const requestedName = requestUrl.searchParams.get('name') ?? '';
  const composeService = labels['com.docker.compose.service'];
  const serviceName = expected.serviceNames?.get(composeService);
  const claimsOwnership =
    labels['com.docker.compose.project'] === expected.projectId ||
    labels['com.supabase.cli.project'] === expected.projectId;
  let name = requestedName;
  if (!name && claimsOwnership && serviceName) {
    name = serviceName;
    requestUrl.searchParams.set('name', name);
  }
  if (claimsOwnership && !name) {
    const command = [...(dockerConfig.Entrypoint ?? []), ...(dockerConfig.Cmd ?? [])];
    const helper = [...(expected.helpers ?? new Map())].find(
      ([, policy]) =>
        policy.image === dockerConfig.Image &&
        JSON.stringify(policy.command) === JSON.stringify(command),
    );
    if (helper) {
      name = helper[0];
      requestUrl.searchParams.set('name', name);
    }
  }
  if (claimsOwnership && !name) {
    const safeImage =
      typeof dockerConfig.Image === 'string' &&
      /^[A-Za-z0-9./:_-]{1,160}$/u.test(dockerConfig.Image)
        ? dockerConfig.Image
        : '[redacted]';
    const mountDestinations = (config.HostConfig?.Binds ?? [])
      .map((bind) => bind.split(':').slice(1).join(':'))
      .filter((destination) => /^\/[A-Za-z0-9_./-]+$/u.test(destination));
    const commandSummary = [...(dockerConfig.Entrypoint ?? []), ...(dockerConfig.Cmd ?? [])]
      .slice(0, 4)
      .map((part) =>
        typeof part === 'string' && /^[A-Za-z0-9_./-]{1,80}$/u.test(part) ? part : '[redacted]',
      )
      .join(' ');
    throw new Error(
      `Refusing disposable service without a recognized canonical service name (image=${safeImage}, network=${config.HostConfig?.NetworkMode ?? 'none'}, mountDestinations=${mountDestinations.join(',') || 'none'}, command=${commandSummary || 'none'}).`,
    );
  }
  if (composeService && !serviceName)
    throw new Error(
      `Refusing disposable service with unrecognized Compose service ${composeService}.`,
    );
  const servicePrefix = `supabase_`;
  const serviceSuffix = `_${expected.projectId}`;
  const ownedName = name.startsWith(servicePrefix) && name.endsWith(serviceSuffix);
  if (!ownedName) {
    if (claimsOwnership)
      throw new Error(
        `Refusing disposable service with unexpected project container name ${name}.`,
      );
    return { body, bindings: [] };
  }
  if (!claimsOwnership)
    throw new Error(
      `Refusing canonical disposable service ${name} without project ownership labels.`,
    );
  if (!expected.images.has(name))
    throw new Error(`Refusing unrecognized disposable service ${name}.`);
  if (serviceName && serviceName !== name)
    throw new Error(
      `Refusing disposable service ${name} with mismatched Compose service identity.`,
    );
  if (
    (labels['com.docker.compose.project'] &&
      labels['com.docker.compose.project'] !== expected.projectId) ||
    (labels['com.supabase.cli.project'] &&
      labels['com.supabase.cli.project'] !== expected.projectId) ||
    (labels['com.supabase.cli.workdir'] && labels['com.supabase.cli.workdir'] !== expected.workdir)
  )
    throw new Error(`Refusing disposable service ${name} with different ownership labels.`);

  const helper = expected.helpers?.get(name);
  if (
    helper &&
    (requestedName ||
      (dockerConfig.Volumes && Object.keys(dockerConfig.Volumes).length > 0) ||
      dockerConfig.Image !== helper.image ||
      JSON.stringify([...(dockerConfig.Entrypoint ?? []), ...(dockerConfig.Cmd ?? [])]) !==
        JSON.stringify(helper.command))
  )
    throw new Error(`Refusing modified or named one-off helper ${name}.`);

  dockerConfig.Labels = {
    ...labels,
    'com.docker.compose.project': expected.projectId,
    'com.supabase.cli.project': expected.projectId,
    'com.supabase.cli.workdir': expected.workdir,
  };

  const bindings = [];
  const hostConfig = config.HostConfig ?? {};
  const servicePolicy = expected.servicePolicies?.get(name) ?? {};
  const requestedBinds = [...(hostConfig.Binds ?? [])].sort();
  const allowedBinds = [...(servicePolicy.binds ?? [])].sort();
  if (
    hostConfig.Privileged === true ||
    (hostConfig.CapAdd ?? []).length ||
    (hostConfig.Devices ?? []).length ||
    (hostConfig.DeviceRequests ?? []).length ||
    (hostConfig.DeviceCgroupRules ?? []).length ||
    (hostConfig.SecurityOpt ?? []).length ||
    (hostConfig.Tmpfs && Object.keys(hostConfig.Tmpfs).length) ||
    (hostConfig.Sysctls && Object.keys(hostConfig.Sysctls).length) ||
    (hostConfig.VolumesFrom ?? []).length ||
    (hostConfig.Links ?? []).length ||
    (hostConfig.ExtraHosts ?? []).length ||
    (hostConfig.Dns ?? []).length ||
    (hostConfig.DnsOptions ?? []).length ||
    (hostConfig.DnsSearch ?? []).length ||
    hostConfig.PidMode ||
    (hostConfig.IpcMode && hostConfig.IpcMode !== 'private') ||
    (hostConfig.UsernsMode ?? '') !== '' ||
    (hostConfig.UTSMode ?? '') !== '' ||
    (hostConfig.GroupAdd ?? []).length ||
    (hostConfig.CgroupParent ?? '') !== '' ||
    (hostConfig.CgroupnsMode && hostConfig.CgroupnsMode !== 'private') ||
    (hostConfig.Runtime && hostConfig.Runtime !== 'runc') ||
    (hostConfig.ReadonlyRootfs ?? false) !== false ||
    hostConfig.OomKillDisable === true ||
    (hostConfig.OomScoreAdj ?? 0) !== 0 ||
    (hostConfig.KernelMemory ?? 0) !== 0 ||
    (hostConfig.KernelMemoryTCP ?? 0) !== 0 ||
    (hostConfig.ShmSize ?? 67_108_864) > 67_108_864 ||
    (hostConfig.LogConfig?.Type && hostConfig.LogConfig.Type !== 'json-file') ||
    (hostConfig.LogConfig?.Config && Object.keys(hostConfig.LogConfig.Config).length) ||
    (hostConfig.Mounts ?? []).length ||
    JSON.stringify(requestedBinds) !== JSON.stringify(allowedBinds)
  )
    throw new Error(`Refusing unsafe host settings for disposable service ${name}.`);
  if (hostConfig.NetworkMode !== expected.networkName)
    throw new Error(`Refusing unexpected Docker network for disposable service ${name}.`);
  const configuredNetworks = Object.keys(config.NetworkingConfig?.EndpointsConfig ?? {});
  if (configuredNetworks.some((network) => network !== expected.networkName))
    throw new Error(
      `Refusing additional Docker network attachment for disposable service ${name}.`,
    );
  if (
    !Number.isInteger(servicePolicy.memoryBytes) ||
    !Number.isInteger(servicePolicy.nanoCpus) ||
    !Number.isInteger(servicePolicy.pidsLimit) ||
    servicePolicy.memoryBytes <= 0 ||
    servicePolicy.nanoCpus <= 0 ||
    servicePolicy.pidsLimit <= 0 ||
    ((hostConfig.Memory ?? 0) !== 0 && hostConfig.Memory !== servicePolicy.memoryBytes) ||
    ((hostConfig.NanoCpus ?? 0) !== 0 && hostConfig.NanoCpus !== servicePolicy.nanoCpus) ||
    ((hostConfig.MemorySwap ?? 0) !== 0 && hostConfig.MemorySwap !== servicePolicy.memoryBytes) ||
    ((hostConfig.PidsLimit ?? 0) !== 0 && hostConfig.PidsLimit !== servicePolicy.pidsLimit)
  )
    throw new Error(`Refusing unexpected resource limits for disposable service ${name}.`);
  hostConfig.Memory = servicePolicy.memoryBytes;
  hostConfig.NanoCpus = servicePolicy.nanoCpus;
  hostConfig.MemorySwap = servicePolicy.memoryBytes;
  hostConfig.PidsLimit = servicePolicy.pidsLimit;
  config.HostConfig = hostConfig;
  if (config.HostConfig?.PublishAllPorts === true)
    throw new Error(`Refusing publish-all Docker request for ${name}.`);
  const requestedImage = dockerConfig.Image;
  const expectedCliImage = expected.images.get(name);
  const acceptedImage =
    requestedImage === expectedCliImage ||
    (name === expected.databaseContainer && requestedImage === expected.databaseImage);
  if (!acceptedImage) {
    const safeRequestedImage =
      typeof requestedImage === 'string' && /^[A-Za-z0-9./:_-]{1,160}$/u.test(requestedImage)
        ? requestedImage
        : '[redacted]';
    const allowedImages = [
      expectedCliImage,
      ...(name === expected.databaseContainer ? [expected.databaseImage] : []),
    ]
      .filter(Boolean)
      .join(' or ');
    throw new Error(
      `Refusing unexpected image for disposable service ${name} (received ${safeRequestedImage}; expected ${allowedImages}).`,
    );
  }
  const requestedBindings = Object.entries(config.HostConfig?.PortBindings ?? {}).flatMap(
    ([containerPort, entries]) => (entries ?? []).map((entry) => ({ containerPort, ...entry })),
  );
  const expectedService = expected.services.get(name);
  if (!expectedService) {
    if (requestedBindings.length)
      throw new Error(`Refusing unexpected published disposable service ${name}.`);
  } else {
    if (
      requestedBindings.length !== 1 ||
      requestedBindings[0].containerPort !== expectedService.containerPort ||
      String(requestedBindings[0].HostPort) !== expectedService.hostPort ||
      !['', '0.0.0.0', '127.0.0.1'].includes(requestedBindings[0].HostIp ?? '')
    )
      throw new Error(`Refusing unexpected host publication for ${name}.`);
    const [containerPort, entries] = Object.entries(config.HostConfig.PortBindings).find(
      ([, values]) => values?.length,
    );
    entries[0].HostIp = '127.0.0.1';
    bindings.push({
      name,
      containerPort,
      hostIp: '127.0.0.1',
      hostPort: expectedService.hostPort,
    });
  }

  if (name === expected.databaseContainer) {
    dockerConfig.Image = expected.databaseImage;
  }
  return {
    body: Buffer.from(JSON.stringify(config)),
    bindings,
    requestPath: `${requestUrl.pathname}${requestUrl.search}`,
    createdContainerName: name,
  };
}

export function assertDisposableRename(requestPath, expected, createdContainers) {
  const pathname = canonicalDockerPathname(requestPath);
  const url = new URL(requestPath, 'http://docker.local');
  const match = pathname?.match(/^(?:\/v\d+\.\d+)?\/containers\/([a-f0-9]{12,64})\/rename$/u);
  if (!match) return false;
  const expectedName = createdContainers.get(match[1]);
  if (!expectedName) return false;
  if (url.searchParams.get('name') !== expectedName)
    throw new Error('Refusing disposable container rename to an unexpected name.');
  const suffix = `_${expected.projectId}`;
  if (!expectedName.startsWith('supabase_') || !expectedName.endsWith(suffix))
    throw new Error('Refusing disposable container rename outside the project identity.');
  return true;
}

export function authorizeDockerMutation(requestMethod, requestPath, body, expected, state) {
  const url = new URL(requestPath, 'http://docker.local');
  const method = requestMethod.toUpperCase();
  if (method === 'GET' || method === 'HEAD') return { requestPath };
  const pathname = canonicalDockerPathname(requestPath);
  if (!pathname) throw new Error('Refusing noncanonical Docker API request path.');
  if (method === 'POST' && /^(?:\/v\d+\.\d+)?\/containers\/create$/u.test(pathname)) {
    const rewritten = rewriteDisposableCreateRequest(requestPath, body, expected);
    if (!rewritten.createdContainerName)
      throw new Error('Refusing Docker create request outside the disposable project.');
    return rewritten;
  }
  if (method === 'POST' && /^(?:\/v\d+\.\d+)?\/volumes\/create$/u.test(pathname)) {
    let volume;
    try {
      volume = JSON.parse(body.toString('utf8'));
    } catch {
      throw new Error('Refusing malformed Docker volume create request.');
    }
    const projectLabel = volume.Labels?.['com.docker.compose.project'];
    if (
      typeof volume.Name !== 'string' ||
      !volume.Name.includes(expected.projectId) ||
      projectLabel !== expected.projectId ||
      (volume.Driver && volume.Driver !== 'local') ||
      (volume.DriverOpts && Object.keys(volume.DriverOpts).length)
    )
      throw new Error('Refusing Docker volume outside the disposable project.');
    volume.Labels = {
      ...volume.Labels,
      'com.supabase.cli.project': expected.projectId,
      'com.supabase.cli.workdir': expected.workdir,
    };
    volume.Driver = 'local';
    volume.DriverOpts = {};
    return {
      body: Buffer.from(JSON.stringify(volume)),
      requestPath,
      createdVolumeName: volume.Name,
    };
  }
  const volumeMatch = pathname.match(/^(?:\/v\d+\.\d+)?\/volumes\/([^/]+)$/u);
  if (method === 'DELETE' && volumeMatch) {
    const volumeName = decodeURIComponent(volumeMatch[1]);
    if (volumeName !== volumeMatch[1] || !state.volumes.has(volumeName))
      throw new Error('Refusing Docker volume removal outside this invocation.');
    return { requestPath };
  }
  const containerMatch = pathname.match(/^(?:\/v\d+\.\d+)?\/containers\/([^/]+)(?:\/([^/]+))?$/u);
  if (containerMatch) {
    const [reference, action] = containerMatch.slice(1);
    const fullId = findTrackedContainerId(state.containers, reference);
    if (!fullId && method === 'POST' && action === 'restart') {
      const optionalSatelliteNames = new Set(
        ['storage', 'realtime', 'pooler'].map(
          (service) => `supabase_${service}_${expected.projectId}`,
        ),
      );
      if (optionalSatelliteNames.has(decodeURIComponent(reference)))
        return {
          dockerErrorResponse: {
            status: 404,
            body: Buffer.from(
              JSON.stringify({ message: `No such container: ${decodeURIComponent(reference)}` }),
            ),
          },
        };
    }
    if (!fullId)
      throw new Error('Refusing Docker mutation for a container outside this invocation.');
    if (method === 'DELETE' && !action) return { requestPath };
    if (method === 'POST' && action === 'rename') {
      assertDisposableRename(requestPath, expected, state.containers);
      return { requestPath };
    }
    if (method === 'POST' && action === 'exec')
      return { requestPath, createdExecForContainer: fullId };
    if (method === 'POST' && ['start', 'stop', 'kill', 'restart', 'wait'].includes(action))
      return { requestPath };
    if (method === 'PUT' && action === 'archive') return { requestPath };
    throw new Error('Refusing unapproved Docker container operation.');
  }

  const networkMatch = pathname.match(
    /^(?:\/v\d+\.\d+)?\/networks\/([^/]+)\/(connect|disconnect)$/u,
  );
  if (method === 'POST' && networkMatch) {
    if (![expected.networkId, expected.networkName].includes(decodeURIComponent(networkMatch[1])))
      throw new Error('Refusing Docker network mutation outside the disposable network.');
    const canonicalBody = parseNetworkAttachment(body);
    const attachment = JSON.parse(canonicalBody.toString('utf8'));
    if (!findTrackedContainerId(state.containers, String(attachment.Container ?? '')))
      throw new Error('Refusing Docker network mutation for a container outside this invocation.');
    return { body: canonicalBody, requestPath };
  }

  const execMatch = pathname.match(/^(?:\/v\d+\.\d+)?\/exec\/([a-f0-9]{12,64})\/(start|resize)$/u);
  if (method === 'POST' && execMatch && findTrackedId(state.execs, execMatch[1]))
    return { requestPath };

  if (method === 'POST' && /^(?:\/v\d+\.\d+)?\/images\/create$/u.test(pathname)) {
    const image = url.searchParams.get('fromImage') ?? '';
    const tag = url.searchParams.get('tag');
    const completeImage = tag ? `${image}:${tag}` : image;
    if (completeImage === expected.cliDatabaseImage) {
      const target = expected.databaseImage.match(/^(.+):([^:]+)$/u);
      if (!target) throw new Error('Refusing an invalid pinned PostgreSQL target image.');
      url.searchParams.set('fromImage', target[1]);
      url.searchParams.set('tag', target[2]);
      return { requestPath: `${url.pathname}${url.search}` };
    }
    if (
      [...(expected.helpers ?? new Map()).values()].some((helper) => helper.image === completeImage)
    )
      return { requestPath };
    if (!expected.allowedImages.has(completeImage))
      throw new Error('Refusing Docker image pull outside the disposable service allowlist.');
    return { requestPath };
  }
  throw new Error('Refusing unapproved Docker API mutation.');
}

function findTrackedId(map, candidate) {
  if (map.has(candidate)) return candidate;
  const matches = [...map.keys()].filter((id) => id.startsWith(candidate));
  return matches.length === 1 ? matches[0] : null;
}

function findTrackedContainerId(map, candidate) {
  if (/^[a-f0-9]{12,64}$/u.test(candidate)) {
    const trackedId = findTrackedId(map, candidate);
    if (trackedId) return trackedId;
  }
  return [...map].find(([, name]) => name === candidate)?.[0] ?? null;
}

export function rejectDisposableUpgrade(socket) {
  socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  socket.destroy();
}

export function authorizeDisposableUpgrade(requestMethod, requestPath, state, expected) {
  const pathname = canonicalDockerPathname(requestPath);
  if (!pathname) throw new Error('Refusing Docker upgrade with a noncanonical request path.');
  const url = new URL(requestPath, 'http://docker.local');
  if (requestMethod.toUpperCase() !== 'POST')
    throw new Error(
      'Refusing Docker upgrade outside this invocation’s tracked exec or migration-helper attach.',
    );
  const execMatch = pathname.match(/^(?:\/v\d+\.\d+)?\/exec\/([a-f0-9]{12,64})\/start$/u);
  if (execMatch && findTrackedId(state.execs, execMatch[1]) && [...url.searchParams].length === 0)
    return 'exec';

  const attachMatch = pathname.match(/^(?:\/v\d+\.\d+)?\/containers\/([a-f0-9]{12,64})\/attach$/u);
  const containerId = attachMatch && findTrackedId(state.containers, attachMatch[1]);
  const containerName = containerId && state.containers.get(containerId);
  const allowedAttachOptions = new Map([
    ['stream', '1'],
    ['stdout', '1'],
    ['stderr', '1'],
  ]);
  const attachOptionsMatch =
    [...url.searchParams.entries()].length === allowedAttachOptions.size &&
    [...allowedAttachOptions].every(
      ([key, value]) =>
        url.searchParams.getAll(key).length === 1 && url.searchParams.get(key) === value,
    );
  if (attachMatch && containerName && expected.helpers?.has(containerName) && attachOptionsMatch)
    return 'helper-attach';
  throw new Error(
    'Refusing Docker upgrade outside this invocation’s tracked exec or migration-helper attach.',
  );
}

export async function createDisposableDockerProxy(proxySocketPath, upstreamSocketPath, expected) {
  const bindings = [];
  const errors = [];
  const state = { containers: new Map(), volumes: new Set(), execs: new Map() };
  const server = createServer(
    { maxHeaderSize: maxDockerHeaderBytes },
    async (incoming, outgoing) => {
      try {
        let payload;
        let upstreamPath = incoming.url;
        let expectedCreatedName;
        let createdVolumeName;
        let createdExecForContainer;
        let dockerErrorResponse;
        const immediatePath = canonicalDockerPathname(incoming.url ?? '/');
        const immediateStart = immediatePath?.match(
          /^(?:\/v\d+\.\d+)?\/containers\/([a-f0-9]{12,64})\/start$/u,
        );
        const immediateContainerId =
          immediateStart && findTrackedId(state.containers, immediateStart[1]);
        if (
          incoming.method === 'POST' &&
          immediateContainerId &&
          expected.helpers?.has(state.containers.get(immediateContainerId))
        )
          errors.push(
            `Docker helper start request observed for ${immediateContainerId.slice(0, 12)}.`,
          );
        if (!['GET', 'HEAD'].includes((incoming.method ?? 'GET').toUpperCase())) {
          const requestBody = await readBoundedDockerBody(incoming, maxDockerBodyBytes);
          if (!requestBody) {
            outgoing.writeHead(413, { connection: 'close' });
            outgoing.end();
            outgoing.once('finish', () => incoming.socket.destroy());
            return;
          }
          const authorized = authorizeDockerMutation(
            incoming.method ?? 'GET',
            incoming.url ?? '/',
            requestBody,
            expected,
            state,
          );
          payload = authorized.body ?? requestBody;
          upstreamPath = authorized.requestPath;
          expectedCreatedName = authorized.createdContainerName;
          createdVolumeName = authorized.createdVolumeName;
          createdExecForContainer = authorized.createdExecForContainer;
          dockerErrorResponse = authorized.dockerErrorResponse;
          bindings.push(...(authorized.bindings ?? []));
          const helperStartPath = new URL(upstreamPath, 'http://docker.local').pathname;
          const helperStart = helperStartPath.match(
            /^(?:\/v\d+\.\d+)?\/containers\/([a-f0-9]{12,64})\/start$/u,
          );
          const helperContainerId = helperStart && findTrackedId(state.containers, helperStart[1]);
          if (
            (incoming.method ?? '').toUpperCase() === 'POST' &&
            helperContainerId &&
            expected.helpers?.has(state.containers.get(helperContainerId))
          )
            errors.push(
              `Docker helper start request authorized for ${helperStart[1].slice(0, 12)}.`,
            );
        }
        if (dockerErrorResponse) {
          outgoing.writeHead(dockerErrorResponse.status, {
            'content-type': 'application/json',
            'content-length': String(dockerErrorResponse.body.length),
          });
          outgoing.end(dockerErrorResponse.body);
          return;
        }
        const headers = { ...incoming.headers };
        if (payload) {
          headers['content-length'] = String(payload.length);
          delete headers['transfer-encoding'];
        }
        const upstream = request(
          { socketPath: upstreamSocketPath, method: incoming.method, path: upstreamPath, headers },
          (response) => {
            const responsePathname = canonicalDockerPathname(incoming.url ?? '/');
            const isContainerWait =
              incoming.method === 'POST' &&
              /^(?:\/v\d+\.\d+)?\/containers\/[a-f0-9]{12,64}\/wait$/u.test(responsePathname ?? '');
            if (isContainerWait) {
              const waitHeaders = [
                'content-type',
                'content-length',
                'transfer-encoding',
                'connection',
              ]
                .filter((name) => response.headers[name])
                .map((name) => `${name}=${response.headers[name]}`)
                .join(',');
              errors.push(
                `Docker wait response headers status=${response.statusCode ?? 500} ${waitHeaders}.`,
              );
              outgoing.once('finish', () => errors.push('Docker wait response stream finished.'));
            }
            if (
              expectedCreatedName ||
              (incoming.url &&
                new URL(incoming.url, 'http://docker.local').pathname.endsWith('/start'))
            )
              errors.push(
                `Docker API response ${incoming.method} ${redactDockerRequestPath(incoming.url)}: ${response.statusCode ?? 500}.`,
              );
            const waitClientBytesBefore = isContainerWait
              ? (outgoing.socket?.bytesWritten ?? 0)
              : 0;
            outgoing.writeHead(
              response.statusCode ?? 500,
              response.statusMessage,
              response.headers,
            );
            if (isContainerWait) {
              // Docker's ContainerWait returns after response headers, then keeps its body
              // open until the container exits. Flush the headers before piping the body so
              // `docker run` can issue ContainerStart while the wait response is pending.
              outgoing.flushHeaders();
              setImmediate(() =>
                errors.push(
                  `Docker wait response forwarded headers=${outgoing.headersSent} client-bytes-written=${(outgoing.socket?.bytesWritten ?? 0) - waitClientBytesBefore}.`,
                ),
              );
            }
            if (
              (expectedCreatedName || createdVolumeName || createdExecForContainer) &&
              (response.statusCode ?? 500) < 300
            ) {
              const chunks = [];
              response.on('data', (chunk) => chunks.push(chunk));
              response.on('end', () => {
                try {
                  const created = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                  const id = typeof created.Id === 'string' ? created.Id : '';
                  if (expectedCreatedName && /^[a-f0-9]{64}$/u.test(id))
                    state.containers.set(id, expectedCreatedName);
                  if (createdVolumeName && created.Name === createdVolumeName)
                    state.volumes.add(createdVolumeName);
                  if (createdExecForContainer && /^[a-f0-9]{64}$/u.test(created.Id ?? ''))
                    state.execs.set(created.Id, createdExecForContainer);
                } catch {
                  // Docker's create response is forwarded below; malformed responses are checked later.
                }
                outgoing.end(Buffer.concat(chunks));
              });
            } else if ((response.statusCode ?? 500) >= 400) {
              const chunks = [];
              response.on('data', (chunk) => chunks.push(chunk));
              response.on('end', () => {
                const body = Buffer.concat(chunks);
                const safe = sanitizeProvisioningFailure(body.toString('utf8'));
                errors.push(
                  `${response.statusCode} ${incoming.method} ${redactDockerRequestPath(incoming.url)}: ${safe}`,
                );
                outgoing.end(body);
              });
            } else response.pipe(outgoing);
          },
        );
        upstream.on('error', () => outgoing.destroy());
        if (payload) upstream.end(payload);
        else incoming.pipe(upstream);
      } catch (cause) {
        errors.push(
          `Docker API request rejected method=${incoming.method ?? 'unknown'} path=${redactDockerRequestPath(incoming.url ?? '/')} reason=${sanitizeProvisioningFailure(cause instanceof Error ? cause.message : 'unknown rejection') || 'unknown rejection'}`,
        );
        outgoing.writeHead(400, { 'content-type': 'text/plain' });
        outgoing.end(cause instanceof Error ? cause.message : 'Docker create request rejected.');
      }
    },
  );
  server.on('upgrade', async (incoming, client, head) => {
    const safePath = redactDockerRequestPath(incoming.url ?? '/');
    try {
      const upgradeKind = authorizeDisposableUpgrade(
        incoming.method ?? '',
        incoming.url ?? '/',
        state,
        expected,
      );
      const headers = incoming.headers;
      const contentLength = Number(headers['content-length'] ?? 0);
      if (
        !String(headers.connection ?? '')
          .toLowerCase()
          .split(',')
          .map((value) => value.trim())
          .includes('upgrade') ||
        String(headers.upgrade ?? '').toLowerCase() !== 'tcp' ||
        headers['transfer-encoding'] !== undefined ||
        !Number.isInteger(contentLength) ||
        contentLength < 0 ||
        contentLength > maxDockerHijackBodyBytes ||
        (upgradeKind === 'helper-attach' &&
          (contentLength !== 0 ||
            (headers['content-type'] !== undefined && headers['content-type'] !== 'text/plain')))
      )
        throw new Error('Refusing malformed Docker hijack request.');
      errors.push(
        `Docker hijack authorized kind=${upgradeKind} method=${incoming.method} path=${safePath} content-type=${headers['content-type'] === 'text/plain' ? 'text/plain' : headers['content-type'] === 'application/json' ? 'application/json' : 'none'} content-length=${contentLength} head-bytes=${head.length}`,
      );
      if (upgradeKind === 'helper-attach' && head.length > maxDockerHijackBodyBytes)
        throw new Error('Docker attach initial stream exceeds its byte limit.');
      const requestBody = await readBoundedHijackBody(
        client,
        contentLength,
        upgradeKind === 'exec' ? head : Buffer.alloc(0),
      );
      const initialStreamData = upgradeKind === 'helper-attach' ? head : Buffer.alloc(0);
      if (upgradeKind === 'exec') validateExecStartBody(requestBody);
      const upstream = connect(upstreamSocketPath);
      upstream.once('connect', () => {
        errors.push(`Docker hijack connected to local daemon kind=${upgradeKind}.`);
        const requestHeaders = [
          `${incoming.method} ${incoming.url} HTTP/1.1`,
          'Host: docker',
          'Connection: Upgrade',
          'Upgrade: tcp',
        ];
        if (headers['content-type'] && ['exec', 'helper-attach'].includes(upgradeKind))
          requestHeaders.push(`Content-Type: ${headers['content-type']}`);
        requestHeaders.push(`Content-Length: ${requestBody.length}`, '', '');
        const clientBytesBeforeHandshake = client.bytesWritten;
        let responseHeaderBuffer = Buffer.alloc(0);
        let responseHeadersLogged = false;
        const logResponseHeaders = () => {
          if (responseHeadersLogged) return;
          responseHeadersLogged = true;
          clearTimeout(responseHeadersTimer);
          const responseText = responseHeaderBuffer.toString('latin1');
          const headerComplete = responseHeaderBuffer.includes('\r\n\r\n');
          const [headerBlock = ''] = responseText.split('\r\n\r\n', 1);
          const [firstLine, ...responseHeaderLines] = headerBlock.split('\r\n');
          const responseLine = /^HTTP\/1\.[01] [1-5]\d\d(?: [A-Za-z ]*)?$/u.test(firstLine)
            ? firstLine
            : '[non-http data]';
          const safeHeaders = responseHeaderLines
            .map((line) =>
              line.match(/^(content-type|connection|upgrade|content-length):\s*(.{0,100})$/iu),
            )
            .filter(Boolean)
            .map((match) => [match[1].toLowerCase(), match[2].trim()])
            .filter(
              ([name, value]) =>
                (name === 'content-type' &&
                  /^application\/vnd\.docker\.(?:raw|multiplexed)-stream(?:;\s*charset=[A-Za-z0-9._-]{1,40})?$/iu.test(
                    value,
                  )) ||
                (name === 'connection' && value.toLowerCase() === 'upgrade') ||
                (name === 'upgrade' && value.toLowerCase() === 'tcp') ||
                (name === 'content-length' && /^\d{1,10}$/u.test(value)),
            )
            .map(([name, value]) => `${name}=${value}`)
            .join(',');
          setImmediate(() => {
            errors.push(
              `Docker hijack daemon response: ${responseLine || '[empty]'} header-complete=${headerComplete} headers=[${safeHeaders}] header-bytes=${headerBlock.length} buffered-bytes=${responseHeaderBuffer.length} client-bytes-written=${client.bytesWritten - clientBytesBeforeHandshake}`,
            );
          });
        };
        const responseHeadersTimer = setTimeout(() => logResponseHeaders(), 1000);
        responseHeadersTimer.unref();
        upstream.on('data', (chunk) => {
          if (responseHeadersLogged) return;
          responseHeaderBuffer = Buffer.concat([
            responseHeaderBuffer,
            chunk.subarray(0, Math.max(0, 16 * 1024 - responseHeaderBuffer.length)),
          ]);
          if (responseHeaderBuffer.includes('\r\n\r\n')) logResponseHeaders();
        });
        upstream.write(requestHeaders.join('\r\n'));
        if (requestBody.length) upstream.write(requestBody);
        if (initialStreamData.length) upstream.write(initialStreamData);
        client.pipe(upstream);
        upstream.pipe(client);
      });
      upstream.once('error', (cause) => {
        errors.push(`Docker hijack daemon socket error: ${cause.code ?? 'unknown'}.`);
        rejectDisposableUpgrade(client);
      });
      client.once('error', () => upstream.destroy());
    } catch (cause) {
      const reason = sanitizeProvisioningFailure(
        cause instanceof Error ? cause.message : 'unknown rejection',
      );
      errors.push(
        `Docker upgrade rejected method=${incoming.method ?? 'unknown'} path=${safePath} reason=${reason || 'unknown rejection'}`,
      );
      rejectDisposableUpgrade(client);
    }
  });
  await new Promise((accept, reject) => {
    server.once('error', reject);
    server.listen(proxySocketPath, accept);
  });
  chmodSync(proxySocketPath, 0o600);
  return { server, bindings, errors, endpoint: `unix://${proxySocketPath}` };
}
