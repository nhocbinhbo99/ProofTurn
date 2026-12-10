import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';

export interface Out {
  json: boolean;
  /** Human output (stdout, or stderr when --json so stdout stays machine-readable). */
  info(msg: string): void;
  warn(msg: string): void;
  data(value: unknown): void;
}

export function makeOut(json: boolean): Out {
  return {
    json,
    info: (m) => (json ? process.stderr : process.stdout).write(m + '\n'),
    warn: (m) => process.stderr.write(m + '\n'),
    data: (v) => process.stdout.write(JSON.stringify(v, null, 2) + '\n'),
  };
}

/** Package root (contains policies/, schemas/, integrations/). */
export function packageRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 5; i++) {
    if (existsSync(join(dir, 'package.json')) && existsSync(join(dir, 'policies'))) return dir;
    dir = dirname(dir);
  }
  throw new Error('Cannot locate AgentLens package root.');
}

export async function prompt(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

export async function readStdin(maxBytes: number): Promise<string> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const chunk of process.stdin) {
    const b = chunk as Buffer;
    n += b.length;
    if (n > maxBytes) throw new Error(`stdin larger than ${maxBytes} bytes`);
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString('utf8');
}
