import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Shop Reports restyles shared pieces (pills, tables, the expense register's controls). Every rule
// must be scoped to the Reports page root so no other Owner or Worker screen changes.

// The suite runs from the repository root or from apps/web.
const file = [
  resolve(process.cwd(), 'apps/web/src/styles/luna-owner-reports.css'),
  resolve(process.cwd(), 'src/styles/luna-owner-reports.css'),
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

describe('Shop Reports stylesheet scope', () => {
  const all = selectors(css);

  it('has rules to check', () => {
    expect(all.length).toBeGreaterThan(20);
  });

  it('scopes every selector to the Shop Reports root', () => {
    const unscoped = all
      .flatMap((head) => head.split(/,(?![^(]*\))/u).map((part) => part.trim()))
      .filter((part) => !/^(\.owner-shell )?\.luna-reports\b/u.test(part));
    expect(unscoped).toEqual([]);
  });
});
