import { createClient } from 'npm:@supabase/supabase-js@2.117.0';

const corsHeadersBase = {
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  Vary: 'Origin',
};
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
function json(status: number, body: Record<string, unknown>, origin: string) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeadersBase,
      'Access-Control-Allow-Origin': origin,
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}
function allowedOrigin(request: Request) {
  const configured = Deno.env.get('LUNA_ALLOWED_ORIGIN');
  const actual = request.headers.get('origin');
  if (!configured || !actual) return null;
  try {
    return new URL(actual).origin === new URL(configured).origin
      ? new URL(configured).origin
      : null;
  } catch {
    return null;
  }
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

Deno.serve(async (request) => {
  const origin = allowedOrigin(request);
  if (!origin) return new Response('forbidden', { status: 403 });
  if (request.method === 'OPTIONS')
    return new Response('ok', {
      headers: { ...corsHeadersBase, 'Access-Control-Allow-Origin': origin },
    });
  if (request.method !== 'POST') return json(405, { error: 'method_not_allowed' }, origin);
  const bearer = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/iu)?.[1];
  if (!bearer) return json(401, { error: 'unauthorized' }, origin);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(400, { error: 'invalid_request' }, origin);
  }
  if (
    !isRecord(body) ||
    Object.keys(body).some((key) => !['invitationId', 'resend'].includes(key)) ||
    typeof body.invitationId !== 'string' ||
    !uuidPattern.test(body.invitationId) ||
    (body.resend !== undefined && typeof body.resend !== 'boolean')
  ) {
    return json(400, { error: 'invalid_request' }, origin);
  }
  const url = Deno.env.get('SUPABASE_URL');
  const anon = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !anon || !serviceRole) return json(503, { error: 'delivery_unavailable' }, origin);
  const authClient = createClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await authClient.auth.getUser(bearer);
  if (authError || !authData.user) return json(401, { error: 'unauthorized' }, origin);
  const service = createClient(url, serviceRole, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: context, error: contextError } = await service.rpc(
    'luna_worker_invitation_delivery_context_v1',
    {
      p_invitation_id: body.invitationId,
      p_actor_user_id: authData.user.id,
    },
  );
  if (contextError || !isRecord(context) || typeof context.email !== 'string') {
    console.log(
      'luna_worker_invitation_delivery',
      JSON.stringify({ outcome: 'rejected', code: contextError?.code ?? 'invalid_context' }),
    );
    return json(403, { error: 'invitation_unavailable' }, origin);
  }
  if (context.deliveryStatus === 'existing_account' && body.resend !== true) {
    return json(200, { deliveryStatus: 'existing_account' }, origin);
  }
  if (context.deliveryStatus === 'sent' && body.resend !== true)
    return json(200, { deliveryStatus: 'sent' }, origin);
  const redirectTo = `${new URL(Deno.env.get('LUNA_ALLOWED_ORIGIN')!).origin}/auth/callback?flow=worker-invitation`;
  let invitedUserId: string | null = null;
  let inviteError: { code?: string } | null = null;
  if (context.deliveryStatus === 'existing_account') {
    const { data: existingUserId, error: lookupError } = await service.rpc(
      'luna_find_auth_user_v1',
      { p_email: context.email },
    );
    if (!lookupError && typeof existingUserId === 'string') {
      const { error: resendError } = await authClient.auth.signInWithOtp({
        email: context.email,
        options: { shouldCreateUser: false, emailRedirectTo: redirectTo },
      });
      if (!resendError) invitedUserId = existingUserId;
    }
  } else {
    const { data: inviteData, error } = await service.auth.admin.inviteUserByEmail(context.email, {
      redirectTo,
    });
    inviteError = error;
    invitedUserId = inviteData.user?.id ?? null;
    if (inviteError || !invitedUserId) {
      const { data: existingUserId, error: lookupError } = await service.rpc(
        'luna_find_auth_user_v1',
        { p_email: context.email },
      );
      if (!lookupError && typeof existingUserId === 'string') {
        const { error: resendError } = await authClient.auth.signInWithOtp({
          email: context.email,
          options: { shouldCreateUser: false, emailRedirectTo: redirectTo },
        });
        if (!resendError) invitedUserId = existingUserId;
      }
    }
  }
  if (!invitedUserId) {
    const { error: markError } = await service.rpc('luna_worker_invitation_delivery_result_v1', {
      p_invitation_id: body.invitationId,
      p_actor_user_id: authData.user.id,
      p_user_id: null,
      p_delivery_status: 'failed',
    });
    if (markError)
      console.error('luna_worker_invitation_status_failed', markError.code ?? 'unknown');
    console.error('luna_worker_invitation_delivery_failed', inviteError?.code ?? 'missing_user');
    return json(503, { error: 'invitation_delivery_unavailable' }, origin);
  }
  const { error: markError } = await service.rpc('luna_worker_invitation_delivery_result_v1', {
    p_invitation_id: body.invitationId,
    p_actor_user_id: authData.user.id,
    p_user_id: invitedUserId,
    p_delivery_status: 'sent',
  });
  if (markError) {
    console.error('luna_worker_invitation_status_failed', markError.code ?? 'unknown');
    return json(503, { error: 'invitation_status_unavailable' }, origin);
  }
  console.log('luna_worker_invitation_delivery', JSON.stringify({ outcome: 'sent' }));
  return json(200, { deliveryStatus: 'sent' }, origin);
});
