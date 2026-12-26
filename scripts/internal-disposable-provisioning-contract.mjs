export function assertProjectVolume(volume, projectId, workdir) {
  if (
    volume?.Labels?.['com.docker.compose.project'] !== projectId ||
    volume?.Labels?.['com.supabase.cli.project'] !== projectId ||
    volume?.Labels?.['com.supabase.cli.workdir'] !== workdir
  )
    throw new Error(
      'Refusing provisioning: database volume ownership labels do not match the project.',
    );
  return volume.Name;
}

export function setSectionPort(config, section, port) {
  const expression = new RegExp(
    `(^\\[${section.replaceAll('.', '\\.')}\\][^\\n]*\\n)([\\s\\S]*?)(?=^\\[|(?![\\s\\S]))`,
    'mu',
  );
  const match = config.match(expression);
  if (!match) throw new Error(`Supabase config is missing [${section}].`);
  const portLine = /^port\s*=\s*\d+\s*$/mu;
  if (!portLine.test(match[2]))
    throw new Error(`Supabase config [${section}] has no port setting.`);
  return config.replace(expression, `${match[1]}${match[2].replace(portLine, `port = ${port}`)}`);
}

export function setSectionBoolean(config, section, key, value) {
  const expression = new RegExp(
    `(^\\[${section.replaceAll('.', '\\.')}\\][^\\n]*\\n)([\\s\\S]*?)(?=^\\[|(?![\\s\\S]))`,
    'mu',
  );
  const match = config.match(expression);
  if (!match) throw new Error(`Supabase config is missing [${section}].`);
  const setting = new RegExp(`^${key}\\s*=\\s*(?:true|false)\\s*$`, 'mu');
  if (!setting.test(match[2]))
    throw new Error(`Supabase config [${section}] has no ${key} setting.`);
  return config.replace(expression, `${match[1]}${match[2].replace(setting, `${key} = ${value}`)}`);
}

// Supabase CLI 2.114.0's --exclude values are service image names, not the
// config.toml section names. In particular, Storage's persistent image is
// `storage-api`, while the enabled `[storage]` section is still needed by the
// CLI's one-shot schema migration job.
export const internalDisposableExcludedServices = Object.freeze([
  'realtime',
  'storage-api',
  'imgproxy',
  'mailpit',
  'postgres-meta',
  'studio',
  'edge-runtime',
  'logflare',
  'vector',
  'supavisor',
]);

export function prepareInternalDisposableConfig(config, disabledOptionalSections) {
  let prepared = setSectionBoolean(config, 'db.migrations', 'enabled', false);
  prepared = setSectionBoolean(prepared, 'db.seed', 'enabled', false);
  prepared = setSectionBoolean(prepared, 'experimental.pgdelta', 'enabled', false);
  for (const section of disabledOptionalSections)
    prepared = setSectionBoolean(prepared, section, 'enabled', false);
  const storageSection = prepared.match(/^\[storage\][^\n]*\n([\s\S]*?)(?=^\[|(?![\s\S]))/mu)?.[1];
  if (!storageSection || !/^enabled\s*=\s*true\s*$/mu.test(storageSection))
    throw new Error(
      'Refusing internal disposable config without enabled Storage schema initialization.',
    );
  return prepared;
}

const requiredPlatformRoleTimeouts = new Set([
  "alter role authenticator set statement_timeout='8s';",
  "alter role authenticator set lock_timeout='8s';",
  "alter role authenticated set statement_timeout='8s';",
  "alter role service_role set statement_timeout='8s';",
]);

export function platformRoleTimeoutSql(baselineSql) {
  const statements = baselineSql
    .split(/\r?\n/u)
    .filter((line) =>
      /^alter role (authenticator|authenticated|service_role) set \w+_timeout='8s';$/u.test(line),
    );
  if (
    statements.length !== requiredPlatformRoleTimeouts.size ||
    new Set(statements).size !== statements.length ||
    statements.some((statement) => !requiredPlatformRoleTimeouts.has(statement))
  )
    throw new Error('The platform baseline does not hold exactly the four reviewed role timeouts.');
  return [
    '-- Internal disposable role timeouts copied from supabase/local/sprint-13-3-platform-baseline.sql.',
    ...statements,
    '',
  ].join('\n');
}

function ipv4Bounds(cidr) {
  const [address, prefixText] = cidr.split('/');
  const octets = address.split('.').map(Number);
  if (
    octets.length !== 4 ||
    octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  )
    return null;
  const prefix = Number(prefixText);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
  const value = octets.reduce((total, part) => total * 256 + part, 0);
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const first = (value & mask) >>> 0;
  return [first, (first + 2 ** (32 - prefix) - 1) >>> 0];
}

export function selectUnusedNetworkSubnet(networks) {
  const occupied = networks.flatMap((network) =>
    (network.IPAM?.Config ?? []).map((entry) => ipv4Bounds(entry.Subnet)).filter(Boolean),
  );
  for (const range of ['192.0.2', '203.0.113'])
    for (let base = 0; base < 256; base += 16) {
      const candidate = `${range}.${base}/28`;
      const bounds = ipv4Bounds(candidate);
      if (bounds && occupied.every(([start, end]) => end < bounds[0] || start > bounds[1]))
        return candidate;
    }
  throw new Error(
    'Refusing provisioning: no unused /28 remains in the reserved Docker test ranges.',
  );
}

export function selectMigrationVersions(canonicalVersions, prefixLength = null) {
  if (!Array.isArray(canonicalVersions) || canonicalVersions.length !== 246)
    throw new Error(
      'Refusing provisioning: the canonical 246-migration release chain is required.',
    );
  if (prefixLength === null) return canonicalVersions;
  if (prefixLength === 104 && canonicalVersions[103] !== '20261102150000')
    throw new Error(
      'Refusing provisioning: the requested 104-migration prefix is not the approved ledger boundary.',
    );
  if (prefixLength === 245 && canonicalVersions[244] !== '20261125100000')
    throw new Error(
      'Refusing provisioning: the requested 245-migration prefix is not the approved ledger boundary.',
    );
  if (prefixLength !== 104 && prefixLength !== 245)
    throw new Error(
      'Refusing provisioning: only approved 104- and 245-migration prefixes are valid.',
    );
  return canonicalVersions.slice(0, prefixLength);
}

export function redactProvisioningOutput(output) {
  return output
    .split(/\r?\n/u)
    .map((line) =>
      line
        .replace(
          /(^|[^A-Za-z0-9_])(["']?(?:ANON_KEY|SERVICE_ROLE_KEY|JWT_SECRET|POSTGRES_PASSWORD|PGPASSWORD|SUPABASE_DB_PASSWORD|[A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|API_KEY|ANON_KEY|SERVICE_ROLE_KEY|JWT|DB_URL|DATABASE_URL)[A-Z0-9_]*)["']?\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s,}]+)/giu,
          '$1$2[redacted]',
        )
        .replace(/postgres(?:ql)?:\/\/\S+/giu, '[redacted database URL]')
        .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu, '[redacted JWT]')
        .replace(
          /\b(anon(?:ymous)? key|service role key|jwt secret|db password)\s*[:=]\s*[^\s,]+/giu,
          '$1=[redacted]',
        )
        .replace(/\b(password|secret|token)\s*[:=]\s*[^\s,]+/giu, '$1=[redacted]'),
    )
    .join('\n');
}

export function sanitizeProvisioningFailure(output) {
  return redactProvisioningOutput(output).split('\n').filter(Boolean).slice(-12).join('\n');
}

export function projectOwnedVolumes(volumes, projectId, workdir) {
  return volumes.filter(
    (volume) =>
      volume.Name.includes(projectId) &&
      volume.Labels?.['com.docker.compose.project'] === projectId &&
      volume.Labels?.['com.supabase.cli.project'] === projectId &&
      volume.Labels?.['com.supabase.cli.workdir'] === workdir,
  );
}

export function containersCreatedForProject(containers, projectId, workdir, preexistingIds) {
  return containers.filter(
    (container) =>
      !preexistingIds.has(container.Id) &&
      container.Config?.Labels?.['com.supabase.cli.project'] === projectId &&
      container.Config?.Labels?.['com.supabase.cli.workdir'] === workdir,
  );
}

export function inspectStableDockerContainers(listIds, inspectById, maxPasses = 4) {
  if (typeof listIds !== 'function' || typeof inspectById !== 'function')
    throw new TypeError('Docker cleanup requires current-ID and inspect callbacks.');
  if (!Number.isInteger(maxPasses) || maxPasses < 1 || maxPasses > 8)
    throw new RangeError('Docker cleanup inspection passes must be bounded from 1 to 8.');

  const inspected = new Map();
  for (let pass = 0; pass < maxPasses; pass += 1) {
    const currentIds = [...new Set(listIds())];
    for (const id of currentIds) {
      if (inspected.has(id)) continue;
      try {
        inspected.set(id, inspectById(id));
      } catch (error) {
        // Supabase CLI removes one-shot helpers as soon as they exit. Only ignore an
        // inspection race after a fresh Docker listing proves that exact ID is gone.
        if (new Set(listIds()).has(id)) throw error;
      }
    }

    const afterPassIds = [...new Set(listIds())];
    const pending = afterPassIds.some((id) => !inspected.has(id));
    if (!pending)
      return afterPassIds.flatMap((id) => (inspected.has(id) ? [inspected.get(id)] : []));
  }
  throw new Error('Refusing cleanup: project containers did not reach a stable bounded snapshot.');
}

export function volumesCreatedForProject(volumes, projectId, workdir, preexistingNames) {
  return projectOwnedVolumes(volumes, projectId, workdir).filter(
    (volume) => !preexistingNames.has(volume.Name),
  );
}

export function assertPublishedEndpoint(container, expected) {
  const actual = Object.entries(container.HostConfig?.PortBindings ?? {}).flatMap(
    ([containerPort, bindings]) =>
      (bindings ?? []).map((binding) => ({
        containerPort,
        hostIp: binding.HostIp ?? '',
        hostPort: binding.HostPort,
      })),
  );
  if (
    actual.length !== 1 ||
    actual[0].containerPort !== expected.containerPort ||
    actual[0].hostIp !== '127.0.0.1' ||
    actual[0].hostPort !== String(expected.hostPort)
  )
    throw new Error(`Refusing provisioning: ${container.Name} has unexpected endpoint bindings.`);
}

export function assertExactMigrationLedger(sourceVersions, appliedVersions) {
  if (
    appliedVersions.length !== sourceVersions.length ||
    appliedVersions.some((version, index) => version !== sourceVersions[index])
  )
    throw new Error(
      'Refusing provisioning: installed migration ledger does not exactly match the source chain.',
    );
}

export function assertRequiredExtensions(installedExtensions, requiredExtensions) {
  const installed = new Set(installedExtensions);
  const missing = requiredExtensions.filter((extension) => !installed.has(extension));
  if (missing.length)
    throw new Error(
      `Refusing provisioning: required extensions are missing: ${missing.join(', ')}.`,
    );
}

export function assertStableProvisionedIdentity(initial, current, { recreatedContainerName } = {}) {
  const summarize = (containers, ignoreRecreatedContainerId = false) =>
    containers
      .map(({ name, id, image, imageId, memoryBytes, nanoCpus, memorySwapBytes, pidsLimit }) => ({
        name,
        id: ignoreRecreatedContainerId && name === recreatedContainerName ? '[recreated]' : id,
        image,
        imageId,
        memoryBytes,
        nanoCpus,
        memorySwapBytes,
        pidsLimit,
      }))
      .sort((left, right) => left.name.localeCompare(right.name));
  const recreatedContainerIds = recreatedContainerName
    ? [initial, current].map(
        (snapshot) =>
          snapshot.containers.find((container) => container.name === recreatedContainerName)?.id,
      )
    : [];
  if (
    (recreatedContainerName &&
      (!recreatedContainerIds.every(Boolean) ||
        recreatedContainerIds[0] === recreatedContainerIds[1])) ||
    (!recreatedContainerName && initial.systemIdentifier !== current.systemIdentifier) ||
    JSON.stringify(summarize(initial.containers, Boolean(recreatedContainerName))) !==
      JSON.stringify(summarize(current.containers, Boolean(recreatedContainerName)))
  )
    throw new Error(
      'Refusing provisioning: database or service container identity changed after initial target approval.',
    );
}
