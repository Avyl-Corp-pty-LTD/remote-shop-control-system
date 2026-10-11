export type LocalStorageErrorCode =
  | 'app_update_required'
  | 'storage_unavailable'
  | 'local_state_incompatible';

function errorNames(error: unknown, depth = 0, names: string[] = []): string[] {
  if (!error || typeof error !== 'object' || depth > 3) return names;
  const value = error as {
    readonly name?: unknown;
    readonly inner?: unknown;
    readonly cause?: unknown;
  };
  if (typeof value.name === 'string') names.push(value.name);
  errorNames(value.inner, depth + 1, names);
  errorNames(value.cause, depth + 1, names);
  return names;
}

export function classifyLocalStorageError(error: unknown): LocalStorageErrorCode | null {
  const names = errorNames(error);
  if (names.some((name) => name === 'VersionError' || name === 'DatabaseVersionError'))
    return 'app_update_required';
  if (names.some((name) => name === 'QuotaExceededError')) return 'storage_unavailable';
  if (names.some((name) => name === 'InvalidStateError')) return 'local_state_incompatible';
  return null;
}

export class StorageUnavailableError extends Error {
  readonly code = 'STORAGE_UNAVAILABLE';
  readonly diagnostic = 'storage_unavailable';
  constructor(options?: { readonly cause?: unknown }) {
    super('Durable local storage is unavailable.', options);
    this.name = 'StorageUnavailableError';
  }
}

export class AppUpdateRequiredError extends Error {
  readonly code = 'LOCAL_STATE_INCOMPATIBLE';
  readonly diagnostic = 'app_update_required';
  constructor(options?: { readonly cause?: unknown }) {
    super('AVYL was updated. Refresh this tab before continuing.', options);
    this.name = 'AppUpdateRequiredError';
  }
}

export class LocalStateIncompatibleStorageError extends Error {
  readonly code = 'LOCAL_STATE_INCOMPATIBLE';
  readonly diagnostic = 'local_state_incompatible';
  constructor(options?: { readonly cause?: unknown }) {
    super('The local database connection is no longer usable.', options);
    this.name = 'LocalStateIncompatibleStorageError';
  }
}

export function mapLocalStorageError(error: unknown): Error {
  const code = classifyLocalStorageError(error);
  if (code === 'app_update_required') return new AppUpdateRequiredError({ cause: error });
  if (code === 'storage_unavailable') return new StorageUnavailableError({ cause: error });
  if (code === 'local_state_incompatible')
    return new LocalStateIncompatibleStorageError({ cause: error });
  return error instanceof Error ? error : new Error('Unknown local database failure.');
}
