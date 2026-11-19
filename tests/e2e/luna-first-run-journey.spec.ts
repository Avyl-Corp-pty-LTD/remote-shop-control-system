import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSupabaseEnvironment } from '../../scripts/local-supabase-env.mjs';
import { requireDisposableE2ETarget } from './support/disposable-target';

// Database-backed journey on the dedicated, profile-verified disposable stack (never the CEO preview, hosted
// development or production: requireDisposableE2ETarget refuses them). Order matters and is serial:
//   1. first-Owner onboarding through the real UI on a deployment with no shop;
//   2. cross-shop isolation: a legacy shop keeps closing while the onboarded shop is already prepared;
//   3. costing readiness, activation and a concurrent quantity change through the Owner UI.

const target = requireDisposableE2ETarget();
const projectId = String(localSupabaseEnvironment().E2E_PROJECT_ID);
const dbContainer = `supabase_db_${projectId}`;
const inbucketContainer = `supabase_inbucket_${projectId}`;

const ownerEmail = 'journey.owner@example.test';
const ownerPassword = `Journey-${randomUUID().slice(0, 8)}-Aa9!`;
const shopName = 'Journey Shop';

function sql(statement: string): string {
  return execFileSync(
    'docker',
    [
      'exec',
      dbContainer,
      'psql',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-X',
      '-At',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      statement,
    ],
    { encoding: 'utf8' },
  ).trim();
}

function mailpitOrigin(): string {
  const mapping = execFileSync('docker', ['port', inbucketContainer, '8025/tcp'], {
    encoding: 'utf8',
  }).trim();
  const port = mapping.split('\n')[0]!.split(':').pop();
  return `http://127.0.0.1:${port}`;
}

async function verificationCode(email: string): Promise<string> {
  const origin = mailpitOrigin();
  let code: string | null = null;
  await expect
    .poll(
      async () => {
        const list = (await (await fetch(`${origin}/api/v1/messages`)).json()) as {
          messages?: { ID: string; To: { Address: string }[] }[];
        };
        const message = list.messages?.find((item) => item.To.some((to) => to.Address === email));
        if (!message) return null;
        const detail = (await (await fetch(`${origin}/api/v1/message/${message.ID}`)).json()) as {
          Text?: string;
          HTML?: string;
        };
        code = /\b(\d{6,8})\b/u.exec(`${detail.Text ?? ''} ${detail.HTML ?? ''}`)?.[1] ?? null;
        return code;
      },
      { timeout: 60_000, intervals: [1000] },
    )
    .not.toBeNull();
  return code!;
}

async function request(path: string, token: string, key: string, method = 'GET', body?: unknown) {
  const response = await fetch(`${target.apiUrl}${path}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(method !== 'GET' ? { Prefer: 'return=representation' } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { response, data: (await response.json().catch(() => null)) as unknown };
}

async function rpc<T>(token: string, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await request(`/rest/v1/rpc/${name}`, token, target.anonKey, 'POST', args);
  expect(result.response.ok, `${name}: ${JSON.stringify(result.data)}`).toBeTruthy();
  return result.data as T;
}

async function passwordLogin(email: string, password: string) {
  const login = await request(
    '/auth/v1/token?grant_type=password',
    target.anonKey,
    target.anonKey,
    'POST',
    { email, password },
  );
  expect(login.response.ok, JSON.stringify(login.data)).toBeTruthy();
  return login.data as { access_token: string; refresh_token: string; user: { id: string } };
}

async function createUser(prefix: string) {
  const email = `${prefix}-${randomUUID().slice(0, 8)}@example.test`;
  const password = `Journey-${randomUUID().slice(0, 8)}-Aa9!`;
  const created = await request(
    '/auth/v1/admin/users',
    target.serviceRoleKey,
    target.serviceRoleKey,
    'POST',
    {
      email,
      password,
      email_confirm: true,
    },
  );
  expect(created.response.ok, JSON.stringify(created.data)).toBeTruthy();
  const login = await passwordLogin(email, password);
  return { email, password, id: login.user.id, token: login.access_token };
}

function envelope(
  shopId: string,
  actorId: string,
  deviceId: string,
  sessionId: string,
  localSequence: number,
  operationType: string,
  payloadVersion: number,
  payload: Record<string, unknown>,
  membershipId?: string,
) {
  return {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType,
    payloadVersion,
    shopId,
    actorId,
    ...(membershipId ? { actorMembershipId: membershipId } : {}),
    deviceId,
    localSequence,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
  };
}

test.describe.configure({ mode: 'serial' });

let onboardedShopId = '';
let ownerId = '';

test('Owner onboarding through the real UI creates a shop that is already prepared for closing', async ({
  page,
}) => {
  expect(
    sql('select count(*) from public.shops'),
    'the dedicated stack must start with no shop',
  ).toBe('0');
  sql(`select private.luna_authorize_first_owner_v1('${ownerEmail}', interval '2 days')`);

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Welcome to LUNA' })).toBeVisible();
  await page.getByLabel('Full name').fill('Journey Owner');
  await page.getByLabel('Email address').fill(ownerEmail);
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill(ownerPassword);
  await page.getByRole('textbox', { name: 'Confirm password' }).fill(ownerPassword);
  await page.getByRole('button', { name: 'Create account' }).click();

  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await page.getByLabel('Verification code').fill(await verificationCode(ownerEmail));
  await page.getByRole('button', { name: 'Verify email' }).click();

  await page.getByLabel('Shop name').fill(shopName);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Create shop' }).click();
  await expect(page).toHaveURL(/\/owner/u, { timeout: 30_000 });

  expect(sql('select count(*) from public.shops')).toBe('1');
  onboardedShopId = sql('select id from public.shops');
  ownerId = sql(
    `select user_id from public.shop_memberships where shop_id='${onboardedShopId}' and role='owner'`,
  );
  expect(sql(`select name from public.shops where id='${onboardedShopId}'`)).toBe(shopName);
  // The new shop is prepared for blind-count closing, with its own provenance, and onboarding recorded
  // no deployment-wide gate.
  expect(
    sql(
      `select capability_version from public.closing_regime_activations where shop_id='${onboardedShopId}'`,
    ),
  ).toBe('automatic-new-shop-v1');
  expect(sql('select count(*) from public.closing_regime_activation_gate')).toBe('0');
});

test('cross-shop isolation: a legacy shop keeps closing normally while the onboarded shop is prepared', async () => {
  const owner = await createUser('legacy-owner');
  const worker = await createUser('legacy-worker');
  const legacyShop = randomUUID();
  const sessionId = randomUUID();
  const deviceId = randomUUID();
  const ownerMembership = randomUUID();
  const workerMembership = randomUUID();
  const shop = await request(
    '/rest/v1/shops',
    target.serviceRoleKey,
    target.serviceRoleKey,
    'POST',
    {
      id: legacyShop,
      name: 'Legacy journey shop',
    },
  );
  expect(shop.response.status, JSON.stringify(shop.data)).toBe(201);
  const members = await request(
    '/rest/v1/shop_memberships',
    target.serviceRoleKey,
    target.serviceRoleKey,
    'POST',
    [
      { id: ownerMembership, shop_id: legacyShop, user_id: owner.id, role: 'owner' },
      { id: workerMembership, shop_id: legacyShop, user_id: worker.id, role: 'worker' },
    ],
  );
  expect(members.response.ok, JSON.stringify(members.data)).toBeTruthy();
  await rpc(worker.token, 'register_device_actor', {
    p_shop_id: legacyShop,
    p_device_id: deviceId,
  });

  // The legacy shop has no activation and the onboarded shop has one: nothing about the second changed the first.
  expect(
    sql(`select count(*) from public.closing_regime_activations where shop_id='${legacyShop}'`),
  ).toBe('0');
  expect(
    sql(
      `select count(*) from public.closing_regime_activations where shop_id='${onboardedShopId}'`,
    ),
  ).toBe('1');
  expect(sql('select count(*) from public.closing_regime_activation_gate')).toBe('0');

  await rpc(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: legacyShop });
  await rpc(owner.token, 'record_opening_cash_float', {
    p_shop_id: legacyShop,
    p_float_id: randomUUID(),
    p_shop_session_id: sessionId,
    p_amount_cents: '10000',
  });
  await rpc(owner.token, 'activate_shop_session', { p_session_id: sessionId });
  await rpc(owner.token, 'begin_shop_closing', { p_session_id: sessionId });
  const counted = await rpc<{ code: string }>(worker.token, 'cash_count', {
    p_envelope: envelope(legacyShop, worker.id, deviceId, sessionId, 1, 'cash.count', 1, {
      countId: randomUUID(),
      countedCents: '9500',
    }),
  });
  expect(counted.code).toBe('cash_counted');
  await rpc(owner.token, 'close_shop_session', { p_session_id: sessionId });
  expect(sql(`select state from public.shop_sessions where id='${sessionId}'`)).toBe('closed');
  // Still no deployment-wide switch, and the legacy shop is still untouched by the new-shop path.
  expect(sql('select count(*) from public.closing_regime_activation_gate')).toBe('0');
  expect(
    sql(`select count(*) from public.closing_regime_activations where shop_id='${legacyShop}'`),
  ).toBe('0');
});

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/sign-in');
  await page.getByLabel(/Email/i).fill(email);
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill(password);
  await page.getByRole('button', { name: /Sign in/i }).click();
  await expect(page).toHaveURL(/\/owner/u, { timeout: 30_000 });
}

test('costing readiness, activation and a concurrent quantity change through the Owner UI', async ({
  page,
}) => {
  const ownerLogin = await passwordLogin(ownerEmail, ownerPassword);
  const owner = ownerLogin.access_token;
  const sessionId = randomUUID();
  const productA = randomUUID();
  const productB = randomUUID();
  const priceA = randomUUID();
  const priceB = randomUUID();
  const ownerDevice = randomUUID();

  sql(
    `insert into private.inventory_costing_release_approvals(calculation_contract_version,approval_reference,approved_by) ` +
      `values ('luna.wac.bounded.v1','E2E dedicated disposable','journey e2e') on conflict do nothing`,
  );

  await rpc(owner, 'open_shop_session', { p_session_id: sessionId, p_shop_id: onboardedShopId });
  for (const [id, name, price] of [
    [productA, 'Journey tea', priceA],
    [productB, 'Journey coffee', priceB],
  ] as const)
    await rpc(owner, 'create_product', {
      p_product_id: id,
      p_shop_id: onboardedShopId,
      p_name: name,
      p_kind: 'physical',
      p_unit_code: 'each',
      p_pricing_mode: 'fixed',
      p_price_id: price,
      p_price_cents: 1000,
    });
  await rpc(owner, 'inventory_opening_balance', {
    p_envelope: envelope(
      onboardedShopId,
      ownerId,
      ownerDevice,
      sessionId,
      1,
      'inventory.opening_balance',
      1,
      {
        openingId: randomUUID(),
        lines: [
          { lineId: randomUUID(), productId: productA, quantityThousandths: '3000' },
          { lineId: randomUUID(), productId: productB, quantityThousandths: '2000' },
        ],
      },
    ),
  });
  await rpc(owner, 'activate_shop_session', { p_session_id: sessionId });

  let revision = 0;
  const declare = async (
    productId: string,
    quantity: string,
    valueMinor: string,
    expectedRevisionId: string | null,
  ) => {
    revision += 1;
    const result = await rpc<{ code: string }>(owner, 'inventory_costing_declaration_save_v1', {
      p_envelope: envelope(
        onboardedShopId,
        ownerId,
        ownerDevice,
        sessionId,
        10 + revision,
        'inventory.costing.declaration_save',
        1,
        {
          productId,
          expectedQuantityThousandths: quantity,
          basis: 'known',
          valueMinor,
          evidence: 'Verified receipt',
          expectedRevisionId,
        },
      ),
    });
    expect(result.code).toBe('declaration_saved');
  };
  await declare(productA, '3000', '600', null);
  await declare(productB, '2000', '400', null);

  await signIn(page, ownerEmail, ownerPassword);
  await page.goto('/owner/stock?view=costing');
  // Everything is in order and only the Owner's own device check is outstanding: not "needs attention".
  await expect(page.getByRole('heading', { name: 'Ready for your device check' })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText('Costing setup needs attention')).toHaveCount(0);

  await page.getByLabel('How many shop devices did you check?').fill('1');
  await page.getByLabel('How did you check them?').fill('Only the Owner device is in use');
  await page.getByRole('checkbox').check();

  // A Worker sells one tea after the Owner's declarations and before the Owner presses Activate.
  const worker = await createUser('journey-worker');
  const workerMembership = randomUUID();
  const workerDevice = randomUUID();
  const membership = await request(
    '/rest/v1/shop_memberships',
    target.serviceRoleKey,
    target.serviceRoleKey,
    'POST',
    {
      id: workerMembership,
      shop_id: onboardedShopId,
      user_id: worker.id,
      role: 'worker',
    },
  );
  expect(membership.response.ok, JSON.stringify(membership.data)).toBeTruthy();
  await rpc(worker.token, 'register_device_actor', {
    p_shop_id: onboardedShopId,
    p_device_id: workerDevice,
  });
  const sale = await rpc<{ code: string }>(worker.token, 'create_sale', {
    p_envelope: envelope(
      onboardedShopId,
      worker.id,
      workerDevice,
      sessionId,
      1,
      'sale.create',
      2,
      {
        saleId: randomUUID(),
        payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '1000' }],
        lines: [
          {
            lineId: randomUUID(),
            productId: productA,
            pricingMode: 'fixed',
            quantityThousandths: '1000',
            priceId: priceA,
            expectedLineTotalCents: '1000',
          },
        ],
      },
      workerMembership,
    ),
  });
  expect(sale.code).toBe('sale_recorded');

  await page.getByRole('button', { name: 'Activate costing' }).click();
  // Exact quantity equality is kept: nothing is activated and nothing is retried automatically.
  await expect(page.getByText(/Stock changed while you were activating/)).toBeVisible({
    timeout: 30_000,
  });
  expect(
    sql(
      `select count(*) from private.inventory_costing_activations where shop_id='${onboardedShopId}'`,
    ),
  ).toBe('0');
  const panel = page.getByTestId('stock-changed-products');
  await expect(panel.getByText('Journey tea')).toBeVisible();
  await expect(panel.getByText('Journey coffee')).toHaveCount(0);

  // Only the changed product is declared again; the other declaration stays valid.
  const previous = sql(
    `select revision_id from private.inventory_costing_declaration_revisions where shop_id='${onboardedShopId}' and product_id='${productA}' order by revision_number desc limit 1`,
  );
  await declare(productA, '2000', '400', previous);
  await page.getByRole('button', { name: 'Refresh activation status' }).click();
  await expect(page.getByRole('button', { name: 'Activate costing' })).toBeEnabled({
    timeout: 45_000,
  });
  await page.getByRole('button', { name: 'Activate costing' }).click();
  await expect(page.getByText('Costing activation confirmed by the server.')).toBeVisible({
    timeout: 30_000,
  });
  expect(
    sql(
      `select count(*) from private.inventory_costing_activations where shop_id='${onboardedShopId}'`,
    ),
  ).toBe('1');
  expect(
    sql(
      `select count(*) from private.inventory_costing_declaration_revisions where shop_id='${onboardedShopId}' and product_id='${productB}'`,
    ),
  ).toBe('1');
  await expect(page.getByRole('heading', { name: 'Costing is active' })).toBeVisible({
    timeout: 30_000,
  });
});
