import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const required = [
  'projectId',
  'workdir',
  'networkName',
  'networkId',
  'database',
  'systemIdentifier',
  'serverVersionNum',
  'migrationCount',
  'latestMigration',
  'dbContainer',
  'dbHostname',
  'databaseVolume',
  'containers',
];

function fail(reason) {
  throw new Error(`Refusing internal RCSS target: ${reason}.`);
}

function docker(args, run = execFileSync) {
  return run('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function inspectContainer(name, run) {
  try {
    return JSON.parse(docker(['inspect', name], run))[0];
  } catch (cause) {
    fail(`unable to inspect expected container ${name} (${cause.message})`);
  }
}

function inspectNetwork(name, run) {
  try {
    return JSON.parse(docker(['network', 'inspect', name], run))[0];
  } catch (cause) {
    fail(`unable to inspect expected network ${name} (${cause.message})`);
  }
}

export function migrationVersionsSha256(versions) {
  return createHash('sha256').update(versions.join('\n')).digest('hex');
}

export function validateInternalProfile(profile, expectedWorkdir = profile?.workdir) {
  const missing = required.filter((key) => profile?.[key] === undefined || profile[key] === '');
  if (missing.length) fail(`explicit profile values missing: ${missing.join(', ')}`);
  if (!/^rcss-s14-internal-[a-z0-9-]{8,}$/u.test(profile.projectId))
    fail('project ID is not a uniquely named RCSS internal disposable project');
  if (profile.networkInternal !== undefined && typeof profile.networkInternal !== 'boolean')
    fail('network isolation mode must be an explicit boolean');
  if (
    profile.requireLoopbackBindings !== undefined &&
    typeof profile.requireLoopbackBindings !== 'boolean'
  )
    fail('loopback host-binding requirement must be an explicit boolean');
  if (
    profile.requireHostLoopbackBindings !== undefined &&
    typeof profile.requireHostLoopbackBindings !== 'boolean'
  )
    fail('host loopback-binding requirement must be an explicit boolean');
  if (profile.requireLoopbackBindings) {
    if (profile.networkInternal !== false)
      fail('loopback-published Supabase targets require an explicitly identified bridge network');
    if (
      profile.networkOptions?.['com.docker.network.bridge.host_binding_ipv4'] !== '127.0.0.1' ||
      profile.networkOptions?.['com.docker.network.enable_ipv4'] !== 'true' ||
      profile.networkOptions?.['com.docker.network.enable_ipv6'] !== 'false'
    )
      fail('network does not explicitly pin IPv4 loopback and disable IPv6');
    if (
      !profile.resourceLimits ||
      !Number.isInteger(profile.resourceLimits.memoryBytes) ||
      !Number.isInteger(profile.resourceLimits.nanoCpus) ||
      profile.resourceLimits.memoryBytes <= 0 ||
      profile.resourceLimits.nanoCpus <= 0
    )
      fail('loopback Supabase target requires explicit positive per-container resource limits');
  }
  if (
    profile.allowDockerDesktopAllInterfaceBindings !== undefined &&
    typeof profile.allowDockerDesktopAllInterfaceBindings !== 'boolean'
  )
    fail('all-interface binding allowance must be an explicit boolean');
  // Docker Desktop publishes every port on all host interfaces and records the host IP as ''. A profile may
  // acknowledge exactly that, and only for the separately identified Supabase platform profile. Any other host
  // IP (including '::' and '0.0.0.0') stays refused, and the identity checks below are unchanged.
  if (
    profile.allowDockerDesktopAllInterfaceBindings === true &&
    (profile.platformLabelMode !== 'supabase' ||
      profile.requireHostLoopbackBindings !== true ||
      profile.requireLoopbackBindings === true)
  )
    fail(
      'all-interface binding allowance requires the separately identified Supabase platform profile',
    );
  if (
    profile.platformLabelMode !== undefined &&
    !['internal', 'supabase'].includes(profile.platformLabelMode)
  )
    fail('container label mode is not recognized');
  if (profile.platformLabelMode === 'supabase') {
    if (
      profile.serverVersionNum !== 170011 ||
      profile.containers?.find((entry) => entry.name === profile.dbContainer)?.image !==
        'public.ecr.aws/supabase/postgres:17.11.0.003' ||
      profile.containers?.find((entry) => entry.name === profile.dbContainer)?.imageId !==
        'sha256:7374d196da7e301512cc5329e18040e0f7bb856287b323777cdadecccbc6c7e4'
    )
      fail('Supabase disposable requires the approved PostgreSQL 17.11 image and server version');
    if (
      !Array.isArray(profile.migrationVersions) ||
      profile.migrationVersions.length !== profile.migrationCount ||
      profile.migrationVersions.some(
        (version, index) =>
          !/^\d{14}$/u.test(version) ||
          (index > 0 && profile.migrationVersions[index - 1] >= version),
      ) ||
      (profile.migrationCount === 0
        ? profile.latestMigration !== 'none'
        : profile.migrationVersions.at(-1) !== profile.latestMigration) ||
      profile.migrationVersionsSha256 !== migrationVersionsSha256(profile.migrationVersions)
    )
      fail('Supabase disposable profile requires the exact ordered source migration manifest');
  }
  if (profile.networkInternal === false) {
    if (
      profile.platformLabelMode !== 'supabase' ||
      !profile.apiContainer ||
      profile.requireHostLoopbackBindings !== true
    )
      fail('non-internal networks require the separately identified Supabase platform profile');
    const exposed = profile.containers.filter((entry) => (entry.publishedPorts ?? []).length > 0);
    if (
      exposed.some(
        (entry) =>
          ![
            profile.dbContainer,
            profile.apiContainer,
            `supabase_studio_${profile.projectId}`,
            `supabase_inbucket_${profile.projectId}`,
          ].includes(entry.name),
      ) ||
      !exposed.some((entry) => entry.name === profile.dbContainer) ||
      !exposed.some((entry) => entry.name === profile.apiContainer)
    )
      fail('Supabase platform profile has an unexpected or missing published service');
  }
  if (resolve(profile.workdir) !== resolve(expectedWorkdir))
    fail('workdir differs from the operator-supplied expected workdir');
  if (!/^\d{10,20}$/u.test(String(profile.systemIdentifier)))
    fail('PostgreSQL system identifier is missing or malformed');
  if (
    !Number.isInteger(profile.serverVersionNum) ||
    profile.serverVersionNum < 170000 ||
    profile.serverVersionNum >= 180000
  )
    fail('expected database version must explicitly pin PostgreSQL 17');
  if (!Number.isInteger(profile.migrationCount) || profile.migrationCount < 0)
    fail('migration baseline count is invalid');
  if (
    profile.migrationCount === 0
      ? profile.latestMigration !== 'none'
      : !/^\d{14}$/u.test(profile.latestMigration)
  )
    fail('latest migration does not match the explicit migration baseline');
  if (!Array.isArray(profile.containers) || profile.containers.length < 1)
    fail('expected container identities are required');
  const names = new Set();
  const ids = new Set();
  for (const container of profile.containers) {
    if (
      !container?.name ||
      !/^[a-f0-9]{64}$/u.test(container.id ?? '') ||
      !container.image ||
      !/^sha256:[a-f0-9]{64}$/u.test(container.imageId ?? '')
    )
      fail('each expected container requires an exact name, full ID, image tag, and image digest');
    if (names.has(container.name) || ids.has(container.id))
      fail('container identities are not unique');
    names.add(container.name);
    ids.add(container.id);
    if (
      profile.requireLoopbackBindings &&
      (!Number.isInteger(container.memoryBytes) ||
        container.memoryBytes <= 0 ||
        !Number.isInteger(container.nanoCpus) ||
        container.nanoCpus <= 0)
    )
      fail(`container ${container.name} has no explicit resource limits`);
  }
  if (
    profile.requireLoopbackBindings &&
    (profile.containers.reduce((sum, entry) => sum + entry.memoryBytes, 0) >
      profile.resourceLimits.memoryBytes ||
      profile.containers.reduce((sum, entry) => sum + entry.nanoCpus, 0) >
        profile.resourceLimits.nanoCpus)
  )
    fail('combined per-container resource limits exceed the approved stack budget');
  if (!profile.containers.some((entry) => entry.name === profile.dbContainer))
    fail('database container is not included in the explicit container inventory');
  if (
    profile.readerSignature !== undefined &&
    profile.readerSignature !== 'public.owner_financial_position_v1(uuid,date)'
  )
    fail('financial position reader signature is not the accepted Sprint 4C reader');
  return profile;
}

export function verifyInternalTarget(profile, { run = execFileSync, expectedWorkdir } = {}) {
  if (!expectedWorkdir)
    fail('operator-supplied expected workdir is required for every verification');
  validateInternalProfile(profile, expectedWorkdir);
  const projectConfig = readFileSync(resolve(profile.workdir, 'supabase/config.toml'), 'utf8');
  const projectMatch = projectConfig.match(/^project_id\s*=\s*"([^"]+)"/mu);
  if (projectMatch?.[1] !== profile.projectId) fail('workdir Supabase project_id does not match');

  const network = inspectNetwork(profile.networkName, run);
  if (network.Id !== profile.networkId)
    fail('Docker network ID does not match the explicit profile');
  const expectedInternal = profile.networkInternal !== false;
  if (network.Driver !== 'bridge' || network.Internal !== expectedInternal)
    fail('Docker network driver/isolation mode differs from the explicit target profile');
  if (profile.requireLoopbackBindings) {
    const actualOptions = network.Options ?? {};
    const expectedOptions = profile.networkOptions;
    if (
      JSON.stringify(Object.entries(actualOptions).sort(([a], [b]) => a.localeCompare(b))) !==
      JSON.stringify(Object.entries(expectedOptions).sort(([a], [b]) => a.localeCompare(b)))
    )
      fail('Docker network loopback/IPv6 options differ from the explicit target profile');
  }
  if (network.Labels?.['rcss.internal.project'] !== profile.projectId)
    fail('Docker network project label does not match');
  if (network.Labels?.['rcss.internal.workdir'] !== resolve(profile.workdir))
    fail('Docker network workdir label does not match');

  const expectedIds = new Set(profile.containers.map((entry) => entry.id));
  const actualNetworkIds = new Set(Object.keys(network.Containers ?? {}));
  if (
    actualNetworkIds.size !== expectedIds.size ||
    [...expectedIds].some((id) => !actualNetworkIds.has(id))
  )
    fail('internal network container membership differs from the explicit inventory');

  const inspected = new Map();
  for (const expected of profile.containers) {
    const container = inspectContainer(expected.id, run);
    if (container.Id !== expected.id || container.Name !== `/${expected.name}`)
      fail(`container identity mismatch for ${expected.name}`);
    if (container.Config?.Image !== expected.image)
      fail(`container image mismatch for ${expected.name}`);
    if (container.Image !== expected.imageId)
      fail(`container image digest mismatch for ${expected.name}`);
    const labels = container.Config?.Labels ?? {};
    const expectedLabels =
      profile.platformLabelMode === 'supabase'
        ? labels['com.supabase.cli.project'] === profile.projectId &&
          resolve(labels['com.supabase.cli.workdir'] ?? '') === resolve(profile.workdir)
        : labels['rcss.internal.project'] === profile.projectId &&
          resolve(labels['rcss.internal.workdir'] ?? '') === resolve(profile.workdir) &&
          labels['com.supabase.cli.project'] === profile.projectId &&
          resolve(labels['com.supabase.cli.workdir'] ?? '') === resolve(profile.workdir);
    if (!expectedLabels) fail(`Docker project/workdir labels mismatch for ${expected.name}`);
    if (container.State?.Status !== 'running')
      fail(`expected container ${expected.name} is not running`);
    const actualBindings = Object.entries(container.HostConfig?.PortBindings ?? {})
      .flatMap(([containerPort, bindings]) =>
        (bindings ?? []).map((binding) => ({
          containerPort,
          hostIp: binding.HostIp ?? '',
          hostPort: binding.HostPort,
        })),
      )
      .sort((a, b) => a.containerPort.localeCompare(b.containerPort));
    const expectedBindings = [...(expected.publishedPorts ?? [])].sort((a, b) =>
      a.containerPort.localeCompare(b.containerPort),
    );
    if (
      (profile.requireLoopbackBindings || profile.requireHostLoopbackBindings) &&
      [...actualBindings, ...expectedBindings].some(
        (binding) =>
          binding.hostIp !== '127.0.0.1' &&
          !(profile.allowDockerDesktopAllInterfaceBindings === true && binding.hostIp === ''),
      )
    )
      fail(`public or non-loopback port binding detected for ${expected.name}`);
    if (JSON.stringify(actualBindings) !== JSON.stringify(expectedBindings))
      fail(`published port bindings differ from the explicit profile for ${expected.name}`);
    if (
      profile.requireLoopbackBindings &&
      (container.HostConfig?.Memory !== expected.memoryBytes ||
        container.HostConfig?.NanoCpus !== expected.nanoCpus)
    )
      fail(`container resource limits differ from the explicit profile for ${expected.name}`);
    const connectedNetworks = Object.keys(container.NetworkSettings?.Networks ?? {});
    if (connectedNetworks.length !== 1 || connectedNetworks[0] !== profile.networkName)
      fail(`container ${expected.name} is attached to an unexpected Docker network`);
    if (
      expected.name === profile.dbContainer &&
      !(container.NetworkSettings?.Networks?.[profile.networkName]?.Aliases ?? []).includes(
        profile.dbHostname,
      )
    )
      fail('database hostname is not an explicit alias on the verified network');
    inspected.set(expected.name, container);
  }

  const databaseContainer = inspected.get(profile.dbContainer);
  const databaseMounts = (databaseContainer.Mounts ?? []).filter(
    (mount) => mount.Destination === '/var/lib/postgresql/data',
  );
  if (
    databaseMounts.length !== 1 ||
    databaseMounts[0].Type !== 'volume' ||
    databaseMounts[0].Name !== profile.databaseVolume
  )
    fail('database storage volume does not match the explicitly owned volume');
  let databaseVolume;
  try {
    databaseVolume = JSON.parse(docker(['volume', 'inspect', profile.databaseVolume], run))[0];
  } catch (cause) {
    fail(`unable to inspect database volume (${cause.message})`);
  }
  if (
    databaseVolume.Name !== profile.databaseVolume ||
    databaseVolume.Labels?.['com.docker.compose.project'] !== profile.projectId ||
    databaseVolume.Labels?.['com.supabase.cli.project'] !== profile.projectId
  )
    fail('database storage volume ownership labels do not match the explicit project');
  const prefixQuery =
    "select current_database() || '|' || (select system_identifier::text from pg_control_system()) || '|' || current_setting('server_version_num')";
  const execPsql = (query) =>
    docker(
      [
        'exec',
        databaseContainer.Id,
        'psql',
        '-X',
        '-U',
        'postgres',
        '-d',
        profile.database,
        '-At',
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        query,
      ],
      run,
    );
  const base = execPsql(prefixQuery);
  let actual = base;
  if (profile.migrationCount === 0) {
    const migrationTableExists = execPsql(
      "select to_regclass('supabase_migrations.schema_migrations') is not null",
    );
    if (migrationTableExists !== 'f')
      fail('empty-database profile requires no migration ledger table');
    actual += '|0|none';
  } else if (profile.platformLabelMode === 'supabase') {
    const ledger = execPsql(
      'select version::text from supabase_migrations.schema_migrations order by version',
    ).split(/\r?\n/u);
    if (
      ledger.length !== profile.migrationVersions.length ||
      ledger.some((version, index) => version !== profile.migrationVersions[index])
    )
      fail('live ordered migration ledger differs from the approved source manifest');
    actual += `|${ledger.length}|${ledger.at(-1) ?? 'none'}`;
  } else {
    actual += `|${execPsql("select count(*)::text || '|' || coalesce(max(version)::text, 'none') from supabase_migrations.schema_migrations")}`;
  }
  const wanted = `${profile.database}|${profile.systemIdentifier}|${profile.serverVersionNum}|${profile.migrationCount}|${profile.latestMigration}`;
  if (actual !== wanted)
    fail(`database identity/version/migration state mismatch (expected ${wanted}, got ${actual})`);
  let readerInstalled = false;
  if (profile.readerSignature) {
    readerInstalled =
      execPsql(`select to_regprocedure('${profile.readerSignature}') is not null`) === 't';
    if (!readerInstalled) fail('accepted Sprint 4C financial position reader is not installed');
  }
  return {
    projectId: profile.projectId,
    networkId: network.Id,
    databaseIdentity: wanted,
    ...(profile.readerSignature ? { readerInstalled } : {}),
    containers: [...inspected.values()].map((entry) => entry.Id),
  };
}

export function loadInternalProfile(profilePath, expectedWorkdir) {
  if (!profilePath || !expectedWorkdir)
    fail('profile path and operator-supplied expected workdir are required');
  const profile = JSON.parse(readFileSync(profilePath, 'utf8'));
  validateInternalProfile(profile, expectedWorkdir);
  return profile;
}
