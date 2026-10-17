/** Test harness helper: bind legacy test setup to the canonical current close attempt. */
export function withCurrentClosingAttempt(args, query) {
  if (args.p_expected_closing_attempt_seq !== undefined) return args;
  const sessionId = args.p_session_id;
  if (typeof sessionId !== 'string') throw new Error('Resume test requires p_session_id.');
  const escaped = sessionId.replaceAll("'", "''");
  const attempt = Number(
    query(
      `select coalesce(max(seq),0) from public.shop_session_state_history where session_id='${escaped}' and to_state='closing'`,
    ),
  );
  return { ...args, p_expected_closing_attempt_seq: Math.max(1, attempt) };
}

export function isResumeRpc(name) {
  return (
    name === 'resume_shop_trading' ||
    name === 'resume_shop_trading_while_holding_session_local' ||
    name === 'resume_with_session_hold_local'
  );
}
