// Runs after `npm install` / `npm ci` (npm's "prepare" lifecycle script).
// It points git at the committed hooks folder, but only inside a git repo:
// a Docker build or a source tarball has no .git, and must not fail the install.
import { spawnSync } from 'node:child_process';

function git(args) {
  // stdio 'ignore' keeps the script silent; `error` is set when git is not installed.
  return spawnSync('git', args, { stdio: 'ignore' });
}

const insideRepo = git(['rev-parse', '--git-dir']);
if (!insideRepo.error && insideRepo.status === 0) {
  git(['config', 'core.hooksPath', '.githooks']);
}
