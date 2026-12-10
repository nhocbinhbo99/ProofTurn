import { existsSync, statSync, realpathSync } from 'node:fs';
import { delimiter, isAbsolute, join, relative, resolve, extname } from 'node:path';

export interface ResolvedExecutable {
  /** Absolute path of the executable that will run. */
  path: string;
  /** How it will be launched. */
  launch: 'direct' | 'cmd-wrapper';
  insideRepo: boolean;
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function inside(root: string, p: string): boolean {
  let real = p;
  try {
    real = realpathSync(p);
  } catch {
    /* keep lexical */
  }
  const r = relative(realpathSync(root), real);
  return !r.startsWith('..') && !isAbsolute(r);
}

/**
 * Resolve `file` the way a shell would, but deterministically:
 *  - explicit relative paths (./x, x/y) resolve against cwd;
 *  - bare names search PATH entries that are absolute (relative/empty entries are skipped:
 *    they would allow the current directory to shadow system tools);
 *  - on Windows, PATHEXT extensions are tried in order.
 * Returns null when nothing is found.
 */
export function resolveExecutable(file: string, cwd: string, repoRoot: string, envPath = process.env.PATH ?? process.env.Path ?? ''): ResolvedExecutable | null {
  const win = process.platform === 'win32';
  const exts = win ? (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((e) => e.toLowerCase()) : [''];
  const candidatesFor = (base: string): string[] => {
    if (!win) return [base];
    if (extname(base) && exts.includes(extname(base).toLowerCase())) return [base];
    return exts.map((e) => base + e);
  };
  const hasSep = file.includes('/') || file.includes('\\');
  let found: string | null = null;
  if (isAbsolute(file) || hasSep) {
    const base = isAbsolute(file) ? file : resolve(cwd, file);
    found = [base, ...candidatesFor(base)].find(isFile) ?? null;
  } else {
    for (const dir of envPath.split(delimiter)) {
      if (!dir || !isAbsolute(dir)) continue;
      const hit = candidatesFor(join(dir, file)).find(isFile);
      if (hit) {
        found = hit;
        break;
      }
    }
  }
  if (!found || !existsSync(found)) return null;
  const ext = extname(found).toLowerCase();
  return {
    path: found,
    launch: win && (ext === '.cmd' || ext === '.bat') ? 'cmd-wrapper' : 'direct',
    insideRepo: inside(repoRoot, found),
  };
}

/** Characters that are never safe to pass through cmd.exe, even quoted. */
const CMD_UNSAFE = /[&|<>^%!"()`\r\n\0]/;

export function cmdSafeArg(arg: string): boolean {
  return !CMD_UNSAFE.test(arg);
}

/** Quote for cmd.exe /s /c "..." given that cmdSafeArg() is true. */
export function cmdQuote(arg: string): string {
  if (arg === '') return '""';
  return /[\s,;=]/.test(arg) ? `"${arg}"` : arg;
}
