import { copyFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const output = resolve('apps/web/dist-e2e/e2e-update');
mkdirSync(output, { recursive: true });
copyFileSync('tests/e2e/fixtures/update-worker-v1.js', resolve(output, 'worker-v1.js'));
copyFileSync('tests/e2e/fixtures/update-worker-v2.js', resolve(output, 'worker-v2.js'));
