import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const viteConfig = readFileSync(resolve(process.cwd(), 'apps/web/vite.config.ts'), 'utf8');

describe('service worker offline policy', () => {
  it('keeps Workbox runtime caches empty and does not register Background Sync', () => {
    expect(viteConfig).toMatch(/runtimeCaching:\s*\[\s*\]/u);
    expect(viteConfig).not.toMatch(/backgroundSync|periodicSync/u);
  });
});
