import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The Worker LUNA skin must never reach the Owner application. Every rule is scoped to the Worker
// shell root, and the Worker tokens never redefine the Owner's --luna-* names.

function read(name: string) {
  const file = [
    resolve(process.cwd(), `apps/web/src/styles/${name}`),
    resolve(process.cwd(), `src/styles/${name}`),
  ].find((candidate) => existsSync(candidate));
  return file ? readFileSync(file, 'utf8') : '';
}
const css = read('luna-worker.css');

function selectors(source: string): string[] {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//gu, '');
  const found: string[] = [];
  for (const match of withoutComments.matchAll(/([^{};]+)\{/gu)) {
    const head = match[1]!.trim();
    if (!head || head.startsWith('@')) continue;
    found.push(head.replace(/\s+/gu, ' '));
  }
  return found;
}

describe('Worker LUNA stylesheet scope', () => {
  const all = selectors(css);

  it('has rules to check', () => {
    expect(all.length).toBeGreaterThan(40);
  });

  it('scopes every selector to the Worker shell root', () => {
    const unscoped = all
      .flatMap((head) => head.split(/,(?![^(]*\))/u).map((part) => part.trim()))
      .filter((part) => !/^\.worker-app(\[|\s|:|$)/u.test(part));
    expect(unscoped).toEqual([]);
  });

  it('declares only Worker-scoped custom properties', () => {
    const declared = [...css.matchAll(/(--[a-z0-9-]+)\s*:/gu)].map((match) => match[1]!);
    expect(declared.length).toBeGreaterThan(10);
    expect(declared.filter((name) => !name.startsWith('--worker-'))).toEqual([]);
  });

  it('is imported by the Worker shell, never by global or Owner styles', () => {
    for (const name of ['global.css', 'luna-owner.css', 'luna-owner-workspaces.css'])
      expect(read(name)).not.toContain('luna-worker');
  });
});
