import { channels, redis } from './bus.js';
import { query } from './db.js';

export interface LogLine { id: number; stream: string; line: string; created_at: string }

/** Collects build output and saves it in small batches, so a chatty build does not cause one insert per line. */
export class DeploymentLog {
  private buffer: { stream: string; line: string }[] = [];
  private timer: NodeJS.Timeout | undefined;
  private writing: Promise<void> = Promise.resolve();
  private count = 0;
  private static readonly maxLines = 5000;

  constructor(private readonly deploymentId: string) {}

  write(stream: 'system' | 'build' | 'error', text: string): void {
    for (const raw of text.split(/\r?\n|\r/)) {
      // Colour codes would show up as noise in the dashboard.
      const line = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\0/g, '').trimEnd().slice(0, 2000);
      if (!line) continue;
      if (stream === 'build' && ++this.count > DeploymentLog.maxLines) {
        if (this.count === DeploymentLog.maxLines + 1) this.buffer.push({ stream: 'system', line: 'Build output truncated' });
        continue;
      }
      this.buffer.push({ stream, line });
    }
    this.timer ??= setTimeout(() => void this.flush(), 120);
  }

  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const batch = this.buffer.splice(0);
    if (batch.length) {
      // Chaining keeps batches in order even when a flush starts before the last one finished.
      this.writing = this.writing.then(() => this.save(batch)).catch((error) => console.error('log write failed', error));
    }
    return this.writing;
  }

  private async save(batch: { stream: string; line: string }[]): Promise<void> {
    const rows = await query<LogLine>(
      `INSERT INTO logs (deployment_id, stream, line)
       SELECT $1, s, l FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS t(s, l, n) ORDER BY n
       RETURNING id, stream, line, created_at`,
      [this.deploymentId, batch.map((b) => b.stream), batch.map((b) => b.line)],
    );
    await redis.publish(channels.logs(this.deploymentId), JSON.stringify(rows));
  }
}
