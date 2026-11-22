import { lstatSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';

export function assertNoSymlinkWorkdirAncestors(candidate, allowedRoot) {
  let rootRealpath;
  try {
    rootRealpath = realpathSync(allowedRoot);
  } catch {
    throw new Error('Refusing provisioning: approved new-stack root must already exist.');
  }
  if (rootRealpath !== allowedRoot)
    throw new Error('Refusing provisioning: approved new-stack root cannot be a symlink.');
  const segments = candidate.slice(`${allowedRoot}${sep}`.length).split(sep);
  let cursor = allowedRoot;
  for (const segment of segments.slice(0, -1)) {
    cursor = join(cursor, segment);
    let stat;
    try {
      stat = lstatSync(cursor);
    } catch (cause) {
      if (cause.code === 'ENOENT') break;
      throw cause;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory())
      throw new Error('Refusing provisioning: workdir ancestors must be real directories.');
    const physicalPath = realpathSync(cursor);
    if (physicalPath !== cursor || !physicalPath.startsWith(`${rootRealpath}${sep}`))
      throw new Error(
        'Refusing provisioning: workdir ancestor resolves outside the approved root.',
      );
  }
}
