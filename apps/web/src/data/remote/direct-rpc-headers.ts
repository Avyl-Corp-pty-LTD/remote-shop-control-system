export interface DirectRpcHeaderConfiguration {
  readonly supabaseKey: string;
  readonly headers: Record<string, string>;
  readonly schemaName?: string;
}

/** Shared auth and content-profile headers for token-resolved direct RPC POSTs. */
export function directRpcHeaders(
  configuration: DirectRpcHeaderConfiguration,
  accessToken: string,
): Headers {
  const headers = new Headers(configuration.headers);
  headers.set('apikey', configuration.supabaseKey);
  headers.set('Authorization', `Bearer ${accessToken}`);
  headers.set('Content-Type', 'application/json');
  if (configuration.schemaName) headers.set('Content-Profile', configuration.schemaName);
  else headers.delete('Content-Profile');
  return headers;
}
