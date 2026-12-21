import { z } from 'zod';

const githubRepo = /^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+?(?:\.git)?\/?$/;
const exampleRepo = /^example:\/\/[a-z0-9-]+$/;

/** Only public GitHub repositories are accepted, so a project cannot make the server fetch internal URLs. */
export function isAllowedSource(url: string, allowExamples: boolean): boolean {
  return githubRepo.test(url) || (allowExamples && exampleRepo.test(url));
}

export const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
});

const branch = z.string().trim().max(200).regex(/^(?!-)[A-Za-z0-9._/-]*$/, 'Invalid branch name');
const rootDir = z.string().trim().max(200).regex(/^[A-Za-z0-9._/-]*$/, 'Invalid folder')
  .refine((dir) => !dir.startsWith('/') && !dir.split('/').includes('..'), 'Folder must be inside the repository');
const healthPath = z.string().trim().max(200).regex(/^\/[A-Za-z0-9._~/?=&%-]*$/, 'Health path must start with /');
const env = z.record(
  z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Invalid variable name').max(100),
  z.string().max(5000).regex(/^[^\r\n\0]*$/, 'Values must be a single line'),
);

export const createProject = z.object({
  name: z.string().trim().min(2).max(40),
  repoUrl: z.string().trim().max(300),
  branch: branch.optional(),
  rootDir: rootDir.default(''),
  healthPath: healthPath.default('/'),
  env: env.default({}),
});

export const updateProject = z.object({
  repoUrl: z.string().trim().max(300), branch, rootDir, healthPath, autoRollback: z.boolean(), env,
}).partial();

export function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'app';
}
