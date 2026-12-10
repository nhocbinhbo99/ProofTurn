import { lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { createHash } from 'node:crypto';
import type { CheckAdapter } from './context.js';
import type { CheckConfig } from '../policy/schema.js';
import type { Finding } from '../core/types.js';
import { GlobSet } from '../git/glob.js';
import { safeRepoFile } from './files.js';
import { hashZipEntries, ZipError } from './zip.js';

type ArtifactCheck = Extract<CheckConfig, { type: 'artifact-manifest' }>;

interface ManifestRow {
  path: string;
  size: number;
  sha256: string;
}

/** Stable, sorted manifest of regular files below `dir` (symlinks reported, not followed). */
export function directoryManifest(dir: string, exclude: GlobSet, limits: { maxEntries: number; maxTotalBytes: number }): { rows: ManifestRow[]; symlinks: string[] } {
  const rows: ManifestRow[] = [];
  const symlinks: string[] = [];
  let total = 0;
  const walk = (abs: string, rel: string): void => {
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      const p = join(abs, e.name);
      if (exclude.matches(r) || exclude.matches(r + '/')) continue;
      const st = lstatSync(p);
      if (st.isSymbolicLink()) {
        symlinks.push(r);
        continue;
      }
      if (st.isDirectory()) walk(p, r);
      else if (st.isFile()) {
        total += st.size;
        if (rows.length >= limits.maxEntries) throw new Error(`more than ${limits.maxEntries} files`);
        if (total > limits.maxTotalBytes) throw new Error(`more than ${limits.maxTotalBytes} bytes`);
        rows.push({ path: r, size: st.size, sha256: createHash('sha256').update(readFileSync(p)).digest('hex') });
      }
    }
  };
  walk(dir, '');
  rows.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { rows, symlinks };
}

export const artifactAdapter: CheckAdapter<ArtifactCheck> = {
  type: 'artifact-manifest',
  assertion:
    'Every file under `source` (minus reviewed excludes) is present in the artifact under `archivePrefix` with identical SHA-256, and the artifact contains no extra files.',
  limitations: [
    'Content identity only: says nothing about artifact authenticity, signing or who produced it.',
    'Supports ZIP (no ZIP64/encryption) and directories. RAR/7z require an approved external tool and are reported UNVERIFIED.',
  ],
  async run(check, ctx) {
    const o = check.options;
    const exclude = new GlobSet(o.exclude, true);
    const src = safeRepoFile(ctx, o.source);
    if (!src) return { status: 'FAILED', summary: `Source ${o.source} does not exist.`, findings: [{ code: 'F-ARTIFACT-SOURCE-MISSING', severity: 'high', category: 'human-review', message: 'Source missing.' }] };
    if ('error' in src) return { status: 'ERROR', summary: src.error, findings: [{ code: 'F-PATH-ESCAPE', severity: 'high', category: 'security-policy', message: src.error, blocking: true }] };
    const art = safeRepoFile(ctx, o.artifact);
    if (!art) return { status: 'FAILED', summary: `Artifact ${o.artifact} does not exist.`, findings: [{ code: 'F-ARTIFACT-MISSING', severity: 'high', category: 'repairable', message: `Artifact ${o.artifact} missing.`, subjects: [o.artifact] }] };
    if ('error' in art) return { status: 'ERROR', summary: art.error, findings: [{ code: 'F-PATH-ESCAPE', severity: 'high', category: 'security-policy', message: art.error, blocking: true }] };

    let source: ReturnType<typeof directoryManifest>;
    try {
      source = directoryManifest(src.abs, exclude, o);
    } catch (e) {
      return { status: 'ERROR', summary: `Source manifest failed: ${(e as Error).message}`, findings: [{ code: 'F-ARTIFACT-LIMIT', severity: 'medium', category: 'environment', message: (e as Error).message }] };
    }
    let artifactRows: ManifestRow[];
    const ext = extname(o.artifact).toLowerCase();
    try {
      if (statSync(art.abs).isDirectory()) {
        artifactRows = directoryManifest(art.abs, new GlobSet([], true), o).rows;
      } else if (ext === '.zip' || ext === '.jar') {
        const prefix = o.archivePrefix.replace(/\\/g, '/').replace(/^\/+/, '');
        const norm = prefix && !prefix.endsWith('/') ? prefix + '/' : prefix;
        artifactRows = hashZipEntries(art.abs, o)
          .filter((e) => !e.isDirectory)
          .map((e) => ({ path: e.name, size: e.size, sha256: e.sha256 }))
          .filter((e) => {
            if (!norm) return true;
            return e.path.startsWith(norm);
          })
          .map((e) => ({ ...e, path: norm ? e.path.slice(norm.length) : e.path }))
          .filter((e) => !exclude.matches(e.path));
      } else {
        return {
          status: 'UNVERIFIED',
          summary: `Archive format '${ext || '(none)'}' is not supported by the built-in reader.`,
          findings: [{ code: 'F-ARTIFACT-UNSUPPORTED', severity: 'medium', category: 'environment', message: 'Use ZIP, a directory, or an approved external archiver check. Not treated as PASS.' }],
        };
      }
    } catch (e) {
      const msg = e instanceof ZipError ? e.message : `Artifact read failed: ${(e as Error).message}`;
      return { status: 'FAILED', summary: msg, findings: [{ code: 'F-ARTIFACT-UNSAFE', severity: 'high', category: 'security-policy', message: msg, blocking: e instanceof ZipError }] };
    }
    const a = new Map(artifactRows.map((r) => [r.path, r]));
    const s = new Map(source.rows.map((r) => [r.path, r]));
    const missing = [...s.keys()].filter((p) => !a.has(p));
    const extra = [...a.keys()].filter((p) => !s.has(p));
    const changed = [...s.values()].filter((r) => a.has(r.path) && a.get(r.path)!.sha256 !== r.sha256).map((r) => r.path);
    // Name files the way a reviewer finds them: repo-relative for sources, archive!/entry for extras.
    const srcRel = (p: string): string => (check.options.source === '.' ? p : `${check.options.source.replace(/\/+$/, '')}/${p}`);
    const inArtifact = (p: string): string => `${check.options.artifact}!/${check.options.archivePrefix}${p}`;
    const findings: Finding[] = [];
    if (missing.length) findings.push({ code: 'F-ARTIFACT-MISSING-FILES', severity: 'high', category: 'repairable', message: `${missing.length} source file(s) missing from artifact.`, subjects: missing.slice(0, 50).map(srcRel) });
    if (extra.length) findings.push({ code: 'F-ARTIFACT-EXTRA-FILES', severity: 'medium', category: 'human-review', message: `${extra.length} file(s) in artifact not in source.`, subjects: extra.slice(0, 50).map(inArtifact) });
    if (changed.length) findings.push({ code: 'F-ARTIFACT-STALE', severity: 'high', category: 'repairable', message: `${changed.length} file(s) differ between artifact and source (stale artifact).`, subjects: changed.slice(0, 50).map(srcRel) });
    if (source.symlinks.length) findings.push({ code: 'F-ARTIFACT-SOURCE-SYMLINK', severity: 'low', category: 'human-review', message: 'Symlinks in source were not followed.', subjects: source.symlinks.slice(0, 20) });
    const id = ctx.evidence.add(check.id, 'observed_artifact', `source ${source.rows.length} files vs artifact ${artifactRows.length} files`, {
      data: {
        source: o.source,
        artifact: o.artifact,
        sourceFiles: source.rows.length,
        artifactFiles: artifactRows.length,
        missing: missing.slice(0, 200),
        extra: extra.slice(0, 200),
        changed: changed.slice(0, 200).map((p) => ({ path: p, source: s.get(p)!.sha256, artifact: a.get(p)!.sha256 })),
      },
    });
    const ok = !missing.length && !extra.length && !changed.length;
    return {
      status: ok ? 'VERIFIED' : 'FAILED',
      summary: ok ? `Artifact matches ${source.rows.length} source file(s) byte-for-byte.` : `${missing.length} missing, ${extra.length} extra, ${changed.length} changed.`,
      findings,
      evidenceIds: [id],
    };
  },
};
