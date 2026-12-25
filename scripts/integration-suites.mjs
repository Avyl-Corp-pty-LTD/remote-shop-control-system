// Each registered child has a saved command and a mandatory live disposable
// identity contract. The package entrypoint applies that contract before
// starting the command, including when a suite is run outside the aggregate.
import manifest from './integration-suite-manifest.json' with { type: 'json' };

export const INTEGRATION_SUITE_MANIFEST = Object.freeze(manifest);
export const INTEGRATION_SUITES = Object.freeze(
  Object.keys(INTEGRATION_SUITE_MANIFEST).sort(
    (left, right) =>
      Number(INTEGRATION_SUITE_MANIFEST[left].rebuildsDatabase) -
      Number(INTEGRATION_SUITE_MANIFEST[right].rebuildsDatabase),
  ),
);

export function integrationSuitesFrom(startSuite = '') {
  if (startSuite === '') return INTEGRATION_SUITES;
  const index = INTEGRATION_SUITES.indexOf(startSuite);
  if (index < 0) throw new Error(`Unknown integration suite start: ${startSuite}`);
  return INTEGRATION_SUITES.slice(index);
}

export const DATABASE_REBUILDING_SUITE = 'migration-stop-paths';
