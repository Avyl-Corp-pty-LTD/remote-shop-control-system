import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { localRecoveryClaimsPageSchema } from '../../data/remote/operation-resolution';

// Static security checks for the Sprint 13.4 slice (design §16.11, §16.8): EV-N1, SEC-T6, SEC-T7
// and REF-T6. They read production source only (tests and test support are excluded).

const srcRoot = join(__dirname, '../..');
function productionFiles(directory = srcRoot): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory())
      return name === 'test' || name === 'e2e' ? [] : productionFiles(path);
    return /\.(ts|tsx)$/u.test(name) && !/\.test\.(ts|tsx)$/u.test(name) ? [path] : [];
  });
}
const files = productionFiles().map((path) => ({
  path: relative(srcRoot, path),
  text: readFileSync(path, 'utf8'),
}));

const SPRINT_13_4_FILES = [
  'features/resolution/attempt-copy.ts',
  'features/resolution/outcome.ts',
  'features/resolution/owner-commands.ts',
  'features/resolution/presentation.ts',
  'features/resolution/tablet-reference.ts',
  'features/resolution/use-attention-search.ts',
  'features/resolution/worker-claim.ts',
  'features/resolution/worker-presentation.ts',
  'data/local/resolution-journal.ts',
  'data/local/resolution-observation.ts',
  'data/remote/resolution-transport.ts',
  'routes/owner/ResolutionPanel.tsx',
  'routes/owner/AttentionItemViews.tsx',
  'routes/worker/WorkerSavedItemPage.tsx',
  'routes/worker/saved-item-data.ts',
  'routes/worker/SavedItemChip.tsx',
];

describe('Sprint 13.4 static security checks', () => {
  it('EV-N1 no production screen issues an evidence RPC', () => {
    const offenders = files.filter(({ text }) =>
      /rpc\(\s*['"`][a-z_]*evidence[a-z_]*['"`]|\/rest\/v1\/rpc\/[a-z_]*evidence/u.test(text),
    );
    expect(offenders.map((file) => file.path)).toEqual([]);
  });

  it('SEC-T7 13.4 logging carries codes only, never an envelope, payload, note or amount', () => {
    for (const path of SPRINT_13_4_FILES) {
      const text = files.find((file) => file.path === path)?.text;
      expect(text, path).toBeDefined();
      for (const call of text!.matchAll(/console\.(?:log|info|warn|error|debug)\(([^;]*)\);/gu))
        expect(call[1], `${path}: ${call[0]}`).not.toMatch(/envelope|payload|note|amount|cents/iu);
    }
  });

  it('SEC-T6 the Owner claims reader has no payload field', () => {
    const claimShape = localRecoveryClaimsPageSchema.shape.claims.element.shape;
    expect(Object.keys(claimShape)).not.toContain('payload');
    expect(Object.keys(claimShape)).not.toContain('claimEnvelope');
  });

  it('REF-T6 the tablet reference is derived only where the design shows or freezes it', () => {
    const users = files
      .filter(
        ({ path, text }) =>
          path !== 'features/resolution/tablet-reference.ts' &&
          /deriveTabletReference\(/u.test(text),
      )
      .map((file) => file.path)
      .sort();
    expect(users).toEqual([
      'features/resolution/worker-claim.ts',
      'routes/owner/ResolutionPanel.tsx',
      'routes/worker/saved-item-data.ts',
    ]);
    // Never placed in a URL: no route path or search parameter is built from it.
    for (const { path, text } of files)
      expect(text, path).not.toMatch(/[?&](?:reference|tabletReference|code)=\$\{/u);
  });
});
