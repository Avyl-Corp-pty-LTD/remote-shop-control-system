import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

function readProjectFile(relative: string): string {
  const file = [
    resolve(process.cwd(), `apps/web/${relative}`),
    resolve(process.cwd(), relative),
  ].find((candidate) => existsSync(candidate));
  if (!file) throw new Error(`missing ${relative}`);
  return readFileSync(file, 'utf8');
}

const html = readProjectFile('index.html');
const config = readProjectFile('vite.config.ts');

describe('the page the browser shows before the app script has loaded', () => {
  it('contains a LUNA-branded start-up inside #root, so a refresh is never a blank white page', () => {
    const root = html.match(/<div id="root">([\s\S]*?)<\/div>\s*<noscript>/u)?.[1] ?? '';
    expect(root).toContain('/brand/luna/luna-symbol.png');
    expect(root).toContain('Starting LUNA');
    expect(root).toContain('role="status"');
  });

  it('names no shop, person or data (it exists before anything is known)', () => {
    const root = html.match(/<div id="root">([\s\S]*?)<\/div>\s*<noscript>/u)?.[1] ?? '';
    expect(root).not.toMatch(/shop|owner|worker|cash|stock|sale/iu);
  });

  it('is titled LUNA, with a plain message when JavaScript is off', () => {
    expect(html).toMatch(/<title>LUNA<\/title>/u);
    expect(html).toMatch(/<noscript>[\s\S]*LUNA needs JavaScript/u);
    expect(html).not.toMatch(/AVYL Remote Shop Control/u);
  });

  it('uses the same brand background and colours as the in-app system screens', () => {
    expect(html).toContain('/brand/luna/luna-background.webp');
    expect(html).toContain('#7b3f98');
  });

  it('the background image is precached so an offline cold start keeps the LUNA look', () => {
    expect(config).toMatch(/globPatterns:[^\]]*webp/u);
  });

  it('if the app script cannot be downloaded it says so and offers a reload, with no guessing timer', () => {
    expect(html).toContain('LUNA could not load. Check your connection, then reload.');
    expect(html).toMatch(/Reload LUNA/u);
    expect(html).toMatch(/addEventListener\(\s*'error'/u);
    expect(html).not.toMatch(/setTimeout|setInterval/u);
  });
});
