import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The Stock skin restyles shared classes (inventory-*, procurement-*, costing-*, catalogue-*) that
// Worker screens also use. Every rule must therefore be scoped to the Owner Stock or Catalogue
// roots so a later selector change cannot reach the Worker app.

// The suite runs from the repository root or from apps/web.
const file = [
  resolve(process.cwd(), 'apps/web/src/styles/luna-owner-stock.css'),
  resolve(process.cwd(), 'src/styles/luna-owner-stock.css'),
].find((candidate) => existsSync(candidate));
const css = file ? readFileSync(file, 'utf8') : '';

function selectors(source: string): string[] {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//gu, '');
  const found: string[] = [];
  const rule = /([^{}]+)\{/gu;
  for (const match of withoutComments.matchAll(rule)) {
    const head = match[1]!.trim();
    if (!head || head.startsWith('@')) continue;
    found.push(head.replace(/\s+/gu, ' '));
  }
  return found;
}

describe('Owner Stock stylesheet scope', () => {
  const all = selectors(css);

  it('has rules to check', () => {
    expect(all.length).toBeGreaterThan(40);
  });

  it('scopes every selector to the Owner Stock or Owner Catalogue root', () => {
    const unscoped = all
      .flatMap((head) => head.split(/,(?![^(]*\))/u).map((part) => part.trim()))
      .filter((part) => !/^\.owner-shell \.(luna-stock|luna-catalogue)\b/u.test(part));
    expect(unscoped).toEqual([]);
  });
});
