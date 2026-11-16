import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Shop Refunds restyles the shared Owner workspace pieces (panels, rows, pills, buttons).
// Every rule must be scoped to the Refunds root so the Worker refund page and other Owner
// screens never change.

// The suite runs from the repository root or from apps/web.
const file = [
  resolve(process.cwd(), 'apps/web/src/styles/luna-owner-refunds.css'),
  resolve(process.cwd(), 'src/styles/luna-owner-refunds.css'),
].find((candidate) => existsSync(candidate));
const css = file ? readFileSync(file, 'utf8') : '';

function selectors(source: string): string[] {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//gu, '');
  const found: string[] = [];
  for (const match of withoutComments.matchAll(/([^{}]+)\{/gu)) {
    const head = match[1]!.trim();
    if (!head || head.startsWith('@')) continue;
    found.push(head.replace(/\s+/gu, ' '));
  }
  return found;
}

describe('Shop Refunds stylesheet scope', () => {
  const all = selectors(css);

  it('has rules to check', () => {
    expect(all.length).toBeGreaterThan(20);
  });

  it('scopes every selector to the Shop Refunds root', () => {
    const unscoped = all
      .flatMap((head) => head.split(/,(?![^(]*\))/u).map((part) => part.trim()))
      .filter((part) => !/^(\.owner-shell )?\.luna-refunds\b/u.test(part));
    expect(unscoped).toEqual([]);
  });
});
