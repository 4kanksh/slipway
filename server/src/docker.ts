import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from './config.js';

export interface RunOptions { onOutput?: (text: string) => void; timeoutMs?: number; cwd?: string; env?: Record<string, string> }

/** Runs a program without a shell, so nothing in the arguments can be interpreted as a command. */
export function run(command: string, args: string[], options: RunOptions = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let timedOut = false;
    const timer = options.timeoutMs
      ? setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, options.timeoutMs) : undefined;
    for (const pipe of [child.stdout, child.stderr]) {
      pipe.setEncoding('utf8');
      let partial = '';
      pipe.on('data', (chunk: string) => {
        output = (output + chunk).slice(-20_000);
        const lines = (partial + chunk).split('\n');
        partial = lines.pop() ?? '';
        if (lines.length) options.onOutput?.(lines.join('\n'));
      });
      pipe.on('end', () => { if (partial) options.onOutput?.(partial); });
    }
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new Error(`Timed out after ${Math.round(options.timeoutMs! / 1000)} seconds`));
      else if (code === 0) resolve(output);
      else reject(new Error(output.trim().split('\n').slice(-3).join('\n') || `${command} exited with code ${code}`));
    });
  });
}

export const containerName = (deploymentId: string): string => `slipway-app-${deploymentId}`;
export const imageName = (projectId: string, deploymentId: string): string => `slipway/${projectId}:${deploymentId}`;

export async function startContainer(deploymentId: string, image: string, port: number, env: Record<string, string>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'slipway-env-'));
  try {
    // A file keeps secrets out of the process list, where command arguments are visible.
    const envFile = join(dir, 'env');
    await writeFile(envFile, Object.entries({ ...env, PORT: String(port) }).map(([k, v]) => `${k}=${v}`).join('\n'), { mode: 0o600 });
    await removeContainer(deploymentId);
    await run('docker', [
      'run', '--detach', '--name', containerName(deploymentId), '--network', config.appsNetwork,
      '--memory', config.appMemory, '--memory-swap', config.appMemory, '--cpus', config.appCpus, '--pids-limit', '256',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--restart', 'unless-stopped',
      '--log-opt', 'max-size=5m', '--log-opt', 'max-file=2',
      '--label', 'slipway.app=true', '--env-file', envFile, image,
    ], { timeoutMs: 60_000 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function removeContainer(deploymentId: string): Promise<void> {
  await run('docker', ['rm', '--force', containerName(deploymentId)]).catch((error: Error) => {
    if (!/no such container/i.test(error.message)) throw error;
  });
}

export async function removeImage(image: string): Promise<void> {
  await run('docker', ['image', 'rm', '--force', image]).catch(() => undefined);
}

/** How many times Docker has restarted this app after it exited. */
export async function restartCount(deploymentId: string): Promise<number> {
  return Number(await run('docker', ['inspect', '--format', '{{.RestartCount}}', containerName(deploymentId)]).catch(() => 0)) || 0;
}

export async function containerLogs(deploymentId: string, lines = 25): Promise<string> {
  return run('docker', ['logs', '--tail', String(lines), containerName(deploymentId)]).catch(() => '');
}
