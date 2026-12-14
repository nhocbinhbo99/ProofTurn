import { z } from 'zod';

const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
export const idSchema = z.string().regex(ID, 'ids must match ^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$');

/** Repo-relative POSIX path or glob. No absolute paths, drive letters, or '..' segments. */
export const relPath = z
  .string()
  .min(1)
  .max(1024)
  .refine((p) => !/^([A-Za-z]:|[\\/])/.test(p), 'must be repository-relative (no absolute paths or drive letters)')
  .refine((p) => !p.split(/[\\/]/).includes('..'), "must not contain '..' segments")
  .refine((p) => !p.includes('\0'), 'must not contain NUL');

/** A path that may contain the {{reportDir}} placeholder (managed per-run directory). */
const reportPath = z
  .string()
  .min(1)
  .max(1024)
  .refine((p) => p.startsWith('{{reportDir}}/') || relPath.safeParse(p).success, 'must be repo-relative or start with {{reportDir}}/')
  .refine((p) => !p.split(/[\\/]/).includes('..'), "must not contain '..' segments");

const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);

const execSchema = z
  .object({
    file: z.string().min(1).max(512).refine((f) => !/[\r\n\0]/.test(f), 'invalid executable'),
    args: z.array(z.string().max(4096).refine((a) => !a.includes('\0'), 'NUL in arg')).max(256).default([]),
    cwd: relPath.default('.'),
    timeoutMs: z.number().int().min(100).max(3_600_000).default(120_000),
    risk: z.enum(['read-only', 'executes-project-code', 'network', 'writes-files']).default('executes-project-code'),
    env: z.record(envName, z.string().max(4096)).default({}),
    allowRepoLocal: z.boolean().default(false),
    expectExitCode: z.number().int().default(0),
  })
  .strict();

const junitReport = z
  .object({
    /** junit: JUnit XML. jest-json: `jest --json --outputFile=...` (also Vitest `--reporter=json`). */
    format: z.enum(['junit', 'jest-json']),
    path: reportPath,
    minTests: z.number().int().min(1).default(1),
    maxFailures: z.number().int().min(0).default(0),
    maxSkipped: z.number().int().min(0).default(0),
    expectedTests: z.array(z.string().min(1).max(512)).max(500).default([]),
    maxBytes: z.number().int().min(1024).max(64 * 1024 * 1024).default(10 * 1024 * 1024),
  })
  .strict();

const base = {
  id: idSchema,
  required: z.boolean().default(true),
  description: z.string().max(2000).optional(),
};

export const checkSchema = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('git-scope'), options: z.object({}).strict().default({}) }).strict(),
  z.object({ ...base, type: z.literal('command'), exec: execSchema, report: junitReport.optional() }).strict(),
  z
    .object({
      ...base,
      type: z.literal('json-key-parity'),
      options: z
        .object({
          left: relPath,
          right: relPath,
          allowedMissing: z.array(z.string().max(512)).max(10_000).default([]),
          maxBytes: z.number().int().min(1).max(32 * 1024 * 1024).default(5 * 1024 * 1024),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...base,
      type: z.literal('file-exists'),
      options: z.object({ paths: z.array(relPath).min(1).max(1000) }).strict(),
    })
    .strict(),
  z
    .object({
      ...base,
      type: z.literal('file-hash'),
      options: z
        .object({ files: z.array(z.object({ path: relPath, sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict()).min(1).max(1000) })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...base,
      type: z.literal('artifact-manifest'),
      options: z
        .object({
          source: relPath,
          artifact: relPath,
          /** Prefix inside the archive that corresponds to `source`. */
          archivePrefix: z.string().max(512).default(''),
          exclude: z.array(z.string().max(512)).max(500).default([]),
          maxEntries: z.number().int().min(1).max(200_000).default(20_000),
          maxTotalBytes: z.number().int().min(1).max(4 * 1024 * 1024 * 1024).default(512 * 1024 * 1024),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...base,
      type: z.literal('test-integrity'),
      options: z
        .object({
          testGlobs: z.array(z.string().max(512)).min(1).max(100),
          /** Fail (instead of warn) when weakening patterns are found. */
          failOnWeakening: z.boolean().default(false),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...base,
      type: z.literal('regression-proof'),
      exec: execSchema,
      options: z
        .object({
          /** Test files copied from HEAD into the base snapshot (the new regression test). */
          testPaths: z.array(relPath).min(1).max(100),
          maxSnapshotBytes: z.number().int().min(1).max(2 * 1024 * 1024 * 1024).default(200 * 1024 * 1024),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...base,
      type: z.literal('behavior-diff'),
      /** Probe command. It prints one record per line; text before the first TAB is the record key. */
      exec: execSchema,
      options: z
        .object({
          /** Probe files. They must exist at the base commit and be unchanged in the current subject. */
          probePaths: z.array(relPath).min(1).max(100),
          /** Record keys (glob syntax, '/' separates segments) that the task is allowed to change. */
          allowChanged: z.array(z.string().min(1).max(512)).max(500).default([]),
          /** fail: unexpected differences fail the check. review: they leave it UNVERIFIED for a human. */
          onChange: z.enum(['fail', 'review']).default('fail'),
          /** Directories linked (not copied) from the working tree into the base snapshot, e.g. node_modules. */
          linkPaths: z.array(relPath).max(20).default([]),
          maxOutputBytes: z.number().int().min(1024).max(64 * 1024 * 1024).default(8 * 1024 * 1024),
          maxSnapshotBytes: z.number().int().min(1).max(2 * 1024 * 1024 * 1024).default(200 * 1024 * 1024),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...base,
      type: z.literal('receipt'),
      options: z
        .object({
          path: reportPath,
          producer: z.enum(['trustbut', 'proofturn']).default('trustbut'),
          maxBytes: z.number().int().min(1).max(16 * 1024 * 1024).default(2 * 1024 * 1024),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...base,
      type: z.literal('manual'),
      options: z.object({ instructions: z.string().max(4000).default('') }).strict().default({ instructions: '' }),
    })
    .strict(),
]);

export type CheckConfig = z.infer<typeof checkSchema>;
export type CommandCheck = Extract<CheckConfig, { type: 'command' }>;
export type ExecConfig = z.infer<typeof execSchema>;

export const policySchema = z
  .object({
    schemaVersion: z.literal(1),
    project: z.object({ id: idSchema, root: z.literal('.').default('.') }).strict(),
    trust: z
      .object({
        requirePolicyApproval: z.literal(true).default(true),
        allowNetworkCommands: z.boolean().default(false),
      })
      .strict()
      .default({ requirePolicyApproval: true, allowNetworkCommands: false }),
    scope: z
      .object({
        allow: z.array(z.string().min(1).max(512)).max(1000).default(['**']),
        deny: z.array(z.string().min(1).max(512)).max(1000).default([]),
        includeUntracked: z.boolean().default(true),
        generatedPaths: z.array(z.string().min(1).max(512)).max(1000).default([]),
        caseSensitive: z.enum(['auto', 'true', 'false']).default('auto'),
      })
      .strict()
      .default({ allow: ['**'], deny: [], includeUntracked: true, generatedPaths: [], caseSensitive: 'auto' }),
    profiles: z
      .record(idSchema, z.object({ checks: z.array(idSchema).max(200) }).strict())
      .refine((p) => Object.keys(p).length > 0, 'at least one profile is required'),
    checks: z.array(checkSchema).min(1).max(200),
    feedback: z
      .object({
        mode: z.enum(['manual', 'balanced', 'strict']).default('manual'),
        maxRepairRounds: z.number().int().min(0).max(5).default(1),
        maxElapsedMs: z.number().int().min(1000).max(24 * 3600 * 1000).default(900_000),
        maxHookCheckMs: z.number().int().min(1000).max(600_000).default(45_000),
        maxReasonChars: z.number().int().min(200).max(20_000).default(4000),
        stopOnRepeatedFinding: z.boolean().default(true),
        stopOnNoProgress: z.boolean().default(true),
        hookProfile: idSchema.default('quick'),
      })
      .strict()
      .default({
        mode: 'manual',
        maxRepairRounds: 1,
        maxElapsedMs: 900_000,
        maxHookCheckMs: 45_000,
        maxReasonChars: 4000,
        stopOnRepeatedFinding: true,
        stopOnNoProgress: true,
        hookProfile: 'quick',
      }),
    storage: z
      .object({
        maxRuns: z.number().int().min(1).max(10_000).default(50),
        maxBytes: z.number().int().min(1024 * 1024).max(10 * 1024 * 1024 * 1024).default(104_857_600),
        maxLogBytesPerStream: z.number().int().min(1024).max(16 * 1024 * 1024).default(262_144),
        retainRawLogs: z.boolean().default(false),
      })
      .strict()
      .default({ maxRuns: 50, maxBytes: 104_857_600, maxLogBytesPerStream: 262_144, retainRawLogs: false }),
  })
  .strict();

export type Policy = z.infer<typeof policySchema>;

export const criterionSchema = z
  .object({
    id: idSchema,
    description: z.string().min(1).max(2000),
    required: z.boolean().default(true),
    kind: z.enum(['automated', 'manual']).default('automated'),
    requires: z.array(idSchema).max(50).default([]),
    rationale: z.string().max(2000).optional(),
  })
  .strict();

export const taskSchema = z
  .object({
    schemaVersion: z.literal(1),
    task: z
      .object({
        id: idSchema,
        title: z.string().min(1).max(300),
        description: z.string().max(10_000).default(''),
        criteria: z.array(criterionSchema).max(200),
      })
      .strict(),
  })
  .strict();

export type TaskFile = z.infer<typeof taskSchema>;
export type Criterion = z.infer<typeof criterionSchema>;
