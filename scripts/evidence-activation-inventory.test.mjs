import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  validateHostedEvidenceInventory,
  validateNoAlternateEvidenceIngress,
} from './evidence-activation-inventory.mjs';

const valid = {
  s3Protocol: { enabled: false, ingressRejected: true, readRejected: true, listRejected: true },
  storageCredentials: [],
  alternateIngress: [],
  signedUpload: false,
  tus: false,
  signedDownload: {
    ownerDirectGetWorks: true,
    workerUploaderDirectGetWorks: true,
    requiredListingWorks: true,
    signedSingleDenied: true,
    signedManyDenied: true,
    revokedMemberDirectReadDenied: true,
    revokedEvidenceDirectReadDenied: true,
    preexistingCapabilityExpired: true,
  },
  functions: [
    {
      name: 'finalize-evidence',
      secretNames: ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'],
    },
  ],
};

assert.equal(validateHostedEvidenceInventory(valid), true);
for (const mutant of [
  { ...valid, s3Protocol: { ...valid.s3Protocol, enabled: true } },
  { ...valid, s3Protocol: { ...valid.s3Protocol, ingressRejected: false } },
  { ...valid, storageCredentials: ['S3_ACCESS_KEY'] },
  { ...valid, alternateIngress: ['generic-upload'] },
  { ...valid, signedUpload: true },
  { ...valid, tus: true },
  ...Object.keys(valid.signedDownload).map((capability) => ({
    ...valid,
    signedDownload: { ...valid.signedDownload, [capability]: false },
  })),
  { ...valid, functions: [...valid.functions, { name: 'other', secretNames: [] }] },
  {
    ...valid,
    functions: [
      {
        ...valid.functions[0],
        secretNames: [...valid.functions[0].secretNames, 'AWS_SECRET_ACCESS_KEY'],
      },
    ],
  },
]) {
  assert.throws(
    () => validateHostedEvidenceInventory(mutant),
    'hosted activation mutation must fail closed',
  );
}

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (
      entry.isDirectory() &&
      ['.next', 'build', 'coverage', 'dist', 'dist-e2e', 'node_modules'].includes(entry.name)
    )
      return [];
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(?:[cm]?[jt]sx?)$/u.test(entry.name) ? [path] : [];
  });
}

const root = resolve(import.meta.dirname, '..');
const applicationSources = ['apps', 'packages', 'supabase/functions']
  .flatMap((directory) => sourceFiles(join(root, directory)))
  .map((path) => ({ path, source: readFileSync(path, 'utf8') }));
assert.equal(
  validateNoAlternateEvidenceIngress(applicationSources),
  true,
  'application code exposes no signed upload/download or resumable evidence ingress',
);
for (const forbidden of [
  'storage.from(bucket).createSignedUploadUrl(path)',
  'storage.from(bucket).uploadToSignedUrl(path, token, bytes)',
  'new tus.Upload(file)',
  'fetch("/storage/v1/upload/resumable")',
]) {
  assert.throws(
    () => validateNoAlternateEvidenceIngress([{ path: 'mutant.ts', source: forbidden }]),
    `architecture mutation ${forbidden} is detected`,
  );
}

console.log('hosted evidence ingress inventory mutation assertions passed');
