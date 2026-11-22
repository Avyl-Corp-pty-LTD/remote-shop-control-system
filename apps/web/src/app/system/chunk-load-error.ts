/**
 * True when a lazily loaded page's code could not be downloaded (offline, a flaky connection, or a new
 * release replaced the old files). React caches a failed lazy import, so re-rendering cannot recover it;
 * only a full reload can. Browsers word this differently, hence the several patterns.
 */
export function isChunkLoadError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '');
  return /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|loading chunk [\w-]+ failed|chunkloaderror/iu.test(
    text,
  );
}
