import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Shop Attention restyles shared pieces (the cash variance review, the resolution panel, refund
// status) and keeps the legacy `.owner-attention*` row classes that the Home preview also uses.
// Every rule must be scoped to the Attention root so Shop Cash, Home and Worker screens never change.

// The suite runs from the repository root or from apps/web.
const file = [
  resolve(process.cwd(), 'apps/web/src/styles/luna-owner-attention.css'),
  resolve(process.cwd(), 'src/styles/luna-owner-attention.css'),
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

describe('Shop Attention stylesheet scope', () => {
  const all = selectors(css);

  it('has rules to check', () => {
    expect(all.length).toBeGreaterThan(40);
  });

  it('scopes every selector to the Shop Attention root inside the Owner shell', () => {
    const unscoped = all
      .flatMap((head) => head.split(/,(?![^(]*\))/u).map((part) => part.trim()))
      .filter((part) => !/^\.owner-shell \.luna-attention\b/u.test(part));
    expect(unscoped).toEqual([]);
  });

  it('adds no new colour palette beyond the LUNA and Financial Performance tokens', () => {
    const hex = Array.from(new Set(css.match(/#[0-9a-f]{3,8}\b/giu) ?? [])).map((value) =>
      value.toLowerCase(),
    );
    // Severity text and bar colours, declared once as custom properties on the root.
    const declared = Array.from(css.matchAll(/--luna-attn-[a-z-]+:\s*(#[0-9a-f]{3,8})/giu)).map(
      (match) => match[1]!.toLowerCase(),
    );
    const shared = ['#fff', '#8a8a90', '#9a9aa0', '#4a2a00'];
    expect(hex.filter((value) => !declared.includes(value) && !shared.includes(value))).toEqual([]);
  });
});
