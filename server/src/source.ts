import { createHash } from 'node:crypto';
import { cp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { config } from './config.js';
import { run } from './docker.js';
import { isAllowedSource } from './validate.js';

export interface Source { sha: string; message: string }

export async function fetchSource(url: string, branch: string | null, target: string, onOutput: (text: string) => void): Promise<Source> {
  if (!isAllowedSource(url, config.allowExamples)) throw new Error('This repository address is not allowed');

  if (url.startsWith('example://')) {
    const name = url.slice('example://'.length);
    await cp(join(config.examplesDir, name), target, { recursive: true });
    const hash = createHash('sha1');
    for (const file of (await readdir(target, { recursive: true })).sort()) {
      if ((await stat(join(target, file))).isFile()) hash.update(file).update(await readFile(join(target, file)));
    }
    return { sha: hash.digest('hex'), message: `Example project ${name}` };
  }

  const branchArgs = branch ? ['--branch', branch] : [];
  await run('git', ['clone', '--depth', '1', '--single-branch', ...branchArgs, '--', url, target], {
    // Without this, a private or missing repository would wait forever for a password.
    env: { GIT_TERMINAL_PROMPT: '0' }, timeoutMs: 120_000, onOutput,
  });
  const [sha = '', message = ''] = (await run('git', ['log', '-1', '--format=%H%n%s'], { cwd: target })).trim().split('\n');
  await rm(join(target, '.git'), { recursive: true, force: true });
  return { sha, message: message.slice(0, 200) };
}

/** Resolves a path and refuses it if a symbolic link leads outside the cloned repository. */
async function insideRepo(repo: string, path: string): Promise<string | null> {
  const root = await realpath(repo);
  const real = await realpath(path).catch(() => null);
  if (real === null) return null;
  if (real !== root && !real.startsWith(root + sep)) throw new Error('A link in the repository points outside it');
  return real;
}

export async function projectFolder(repo: string, rootDir: string): Promise<string> {
  const folder = await insideRepo(repo, join(repo, rootDir));
  if (!folder || !(await stat(folder)).isDirectory()) throw new Error(`Folder "${rootDir}" was not found in the repository`);
  return folder;
}

export function fileReader(repo: string, folder: string) {
  return async (path: string): Promise<string | null> => {
    const file = await insideRepo(repo, join(folder, path));
    return file && (await stat(file)).isFile() ? readFile(file, 'utf8') : null;
  };
}

/** Replaces a file instead of writing through it, in case the repository made it a link. */
export async function replaceFile(path: string, content: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
  await writeFile(path, content, { flag: 'wx' });
}
