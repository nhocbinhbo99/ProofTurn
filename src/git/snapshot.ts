import { lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { git, headSha, currentBranch, splitZ } from './git.js';

export type ChangeStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'T' | 'U' | '?';

export interface Change {
  status: ChangeStatus;
  path: string;
  /** Previous path for renames/copies. */
  oldPath?: string;
  oldMode?: string;
  newMode?: string;
  kind: 'file' | 'symlink' | 'submodule' | 'unknown';
  untracked: boolean;
}

const LARGE_FILE = 256 * 1024 * 1024;

/** Hash of a working-tree path's current content (or a marker if missing/large/special). */
export function hashWorkingFile(root: string, rel: string): string {
  const abs = join(root, rel);
  let st;
  try {
    st = lstatSync(abs);
  } catch {
    return 'missing';
  }
  if (st.isSymbolicLink()) {
    try {
      return 'symlink:' + readlinkSync(abs);
    } catch {
      return 'symlink:?';
    }
  }
  if (st.isDirectory()) return 'dir'; // nested repo / submodule checkout
  if (st.size > LARGE_FILE) return `large:${st.size}:${st.mtimeMs}`;
  return createHash('sha256').update(readFileSync(abs)).digest('hex');
}

export interface WorkingTreeState {
  headSha: string | null;
  branch: string | null;
  dirty: boolean;
  /** Paths (relative) that differ from HEAD or are untracked, with content hashes. */
  entries: Array<{ path: string; code: string; hash: string }>;
  fingerprint: string;
}

/** Deterministic fingerprint of HEAD + index + working tree (+ untracked, not ignored). */
export function workingTreeState(root: string, exclude?: (path: string) => boolean): WorkingTreeState {
  const head = headSha(root);
  const branch = currentBranch(root);
  const out = splitZ(git(root, ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--no-renames', '--ignore-submodules=none']).stdout);
  const entries: WorkingTreeState['entries'] = [];
  for (const line of out) {
    if (!line) continue;
    const t = line[0];
    if (t === '1') {
      // 1 XY sub mH mI mW hH hI path
      const parts = line.split(' ');
      const path = parts.slice(8).join(' ');
      entries.push({ path, code: parts.slice(0, 8).join(' '), hash: hashWorkingFile(root, path) });
    } else if (t === 'u') {
      const parts = line.split(' ');
      const path = parts.slice(10).join(' ');
      entries.push({ path, code: 'unmerged', hash: hashWorkingFile(root, path) });
    } else if (t === '?') {
      const path = line.slice(2);
      entries.push({ path, code: '?', hash: hashWorkingFile(root, path) });
    }
  }
  if (exclude) for (let i = entries.length - 1; i >= 0; i--) if (exclude(entries[i]!.path)) entries.splice(i, 1);
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const h = createHash('sha256');
  h.update(`head:${head ?? 'none'}\n`);
  for (const e of entries) h.update(`${e.path}\0${e.code}\0${e.hash}\n`);
  return { headSha: head, branch, dirty: entries.length > 0, entries, fingerprint: h.digest('hex') };
}

function kindFromMode(mode: string | undefined): Change['kind'] {
  if (!mode) return 'unknown';
  if (mode === '120000') return 'symlink';
  if (mode === '160000') return 'submodule';
  if (mode.startsWith('100')) return 'file';
  return 'unknown';
}

/** All changes between `base` commit and the current working tree (committed, staged, unstaged, untracked). */
export function changesSince(root: string, base: string, includeUntracked: boolean): Change[] {
  const raw = splitZ(git(root, ['diff', '--raw', '-z', '-M', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', base, '--']).stdout);
  const changes: Change[] = [];
  for (let i = 0; i < raw.length; ) {
    const meta = raw[i++];
    if (!meta || !meta.startsWith(':')) continue;
    const [oldMode, newMode, , , statusField] = meta.slice(1).split(' ');
    const st = (statusField ?? '?')[0] as ChangeStatus;
    if (st === 'R' || st === 'C') {
      const oldPath = raw[i++] ?? '';
      const path = raw[i++] ?? '';
      changes.push({ status: st, path, oldPath, oldMode, newMode, kind: kindFromMode(newMode), untracked: false });
    } else {
      const path = raw[i++] ?? '';
      const mode = st === 'D' ? oldMode : newMode;
      changes.push({ status: st, path, oldMode, newMode, kind: kindFromMode(mode), untracked: false });
    }
  }
  if (includeUntracked) {
    for (const p of splitZ(git(root, ['ls-files', '--others', '--exclude-standard', '-z']).stdout)) {
      let kind: Change['kind'] = 'file';
      try {
        const st = lstatSync(join(root, p));
        if (st.isSymbolicLink()) kind = 'symlink';
      } catch {
        /* raced away */
      }
      changes.push({ status: '?', path: p, kind, untracked: true });
    }
  }
  return changes;
}
