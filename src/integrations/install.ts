import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ProofTurnError } from '../core/errors.js';
import { openWorkspace } from '../core/orchestrator.js';
import { loadPolicy } from '../policy/load.js';
import { packageRoot, type Out } from '../cli/io.js';
import type { Flags } from '../cli/commands.js';
import { adapterFor } from './adapters.js';
import type { Provider } from './types.js';

export const MARKER = 'proofturn-hook';
type Json = Record<string, unknown>;

export interface HookCommand {
  node: string;
  main: string;
}

export function hookCommand(): HookCommand {
  return { node: process.execPath, main: join(packageRoot(), 'dist', 'cli', 'main.js') };
}

function posixQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}
function winQuote(s: string): string {
  return `"${s.replace(/"/g, '""')}"`;
}

export function isOwnHandler(h: unknown): boolean {
  return JSON.stringify(h ?? null).includes(MARKER);
}

/** Remove every handler we own from `hooks.<event>[].hooks[]`, dropping empty groups. Others untouched. */
export function stripOwn(config: Json): Json {
  const c = structuredClone(config);
  const hooks = c.hooks as Record<string, unknown> | undefined;
  if (!hooks || typeof hooks !== 'object') return c;
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    const kept: unknown[] = [];
    for (const g of groups) {
      if (!g || typeof g !== 'object' || !Array.isArray((g as Json).hooks)) {
        kept.push(g);
        continue;
      }
      const list = (g as Json).hooks as unknown[];
      const filtered = list.filter((h) => !isOwnHandler(h));
      if (filtered.length === list.length) kept.push(g);
      else if (filtered.length > 0) kept.push({ ...(g as Json), hooks: filtered });
      // else: the group only held our handler(s): drop it
    }
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
  if (Object.keys(hooks).length === 0) delete c.hooks;
  return c;
}

export function addOwn(config: Json, provider: Provider, cmd: HookCommand, timeoutSec: number): Json {
  const c = stripOwn(config);
  const hooks = (c.hooks && typeof c.hooks === 'object' ? c.hooks : {}) as Record<string, unknown[]>;
  const push = (event: string, handler: Json): void => {
    hooks[event] = [...(Array.isArray(hooks[event]) ? hooks[event] : []), { hooks: [handler] }];
  };
  if (provider === 'claude-code') {
    push('Stop', { type: 'command', command: cmd.node, args: [cmd.main, 'hook', 'claude', 'Stop'], timeout: timeoutSec, statusMessage: `ProofTurn verification (${MARKER})` });
  } else if (provider === 'codex') {
    const unix = `${posixQuote(cmd.node)} ${posixQuote(cmd.main)} hook codex Stop`;
    const win = `${winQuote(cmd.node)} ${winQuote(cmd.main)} hook codex Stop`;
    push('Stop', { type: 'command', command: unix, commandWindows: win, timeout: timeoutSec, statusMessage: `ProofTurn verification (${MARKER})` });
    push('Interrupt', { type: 'command', command: unix.replace(/Stop$/, 'Interrupt'), commandWindows: win.replace(/Stop$/, 'Interrupt'), timeout: 3, statusMessage: `ProofTurn (${MARKER})` });
  } else {
    // EXPERIMENTAL: schema not confirmed against current Antigravity docs.
    push('Stop', { name: MARKER, type: 'command', command: `${winQuote(cmd.node)} ${winQuote(cmd.main)} hook antigravity Stop`, timeout: timeoutSec });
  }
  c.hooks = hooks;
  return c;
}

function readConfig(path: string): Json {
  if (!existsSync(path)) return {};
  const text = readFileSync(path, 'utf8').replace(/^﻿/, '');
  if (!text.trim()) return {};
  try {
    const j = JSON.parse(text) as unknown;
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('not an object');
    return j as Json;
  } catch (e) {
    throw new ProofTurnError('E_INTEGRATION', `${path} is not valid JSON (${(e as Error).message}); refusing to modify it.`, 'Fix the file by hand first. ProofTurn never overwrites a config it cannot parse.');
  }
}

export function cmdIntegrate(out: Out, providerArg: string | undefined, flags: Flags): number {
  const adapter = adapterFor(providerArg);
  if (!adapter) throw new ProofTurnError('E_USAGE', 'integrate <claude|codex|antigravity> [--dry-run|--apply|--remove|--status]');
  const ws = openWorkspace(process.cwd());
  const path = join(ws.root, adapter.configFile);
  const before = readConfig(path);
  const installed = JSON.stringify(before).includes(MARKER);
  if (flags.status) {
    if (out.json) out.data({ provider: adapter.provider, configFile: adapter.configFile, installed, liveVerified: false });
    else out.info(`${adapter.provider}: ${installed ? 'ProofTurn hook present' : 'not installed'} in ${adapter.configFile}. Live behaviour is not verified by this command.`);
    return 0;
  }
  let timeoutSec = 60;
  try {
    timeoutSec = Math.ceil(loadPolicy(ws.root).policy.feedback.maxHookCheckMs / 1000) + 15;
  } catch {
    /* no policy yet: default */
  }
  const after = flags.remove ? stripOwn(before) : addOwn(before, adapter.provider, hookCommand(), timeoutSec);
  const beforeText = JSON.stringify(before, null, 2);
  const afterText = JSON.stringify(after, null, 2);
  out.info(`${flags.remove ? 'Remove from' : 'Install into'} ${adapter.configFile} (${adapter.provider})${adapter.provider === 'antigravity' ? ' — EXPERIMENTAL: schema unverified' : ''}`);
  out.info('--- before');
  out.info(beforeText);
  out.info('+++ after');
  out.info(afterText);
  if (!flags.apply && !flags.remove) {
    out.info('\nDry run: nothing written. Re-run with --apply to write this file.');
    return 0;
  }
  if (adapter.provider === 'antigravity' && flags.apply && !flags.experimental) {
    out.warn('Antigravity hook schema is unverified. Pass --experimental together with --apply if you accept that.');
    return 2;
  }
  if (beforeText === afterText) {
    out.info('No change needed.');
    return 0;
  }
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path)) {
    const bak = `${path}.proofturn-backup-${Date.now()}`;
    copyFileSync(path, bak);
    out.info(`Backup: ${bak}`);
  }
  writeFileSync(path, afterText + '\n');
  out.info(`Wrote ${adapter.configFile}.`);
  if (!flags.remove) {
    const trust =
      adapter.provider === 'codex'
        ? 'Codex skips new hooks until you trust them: open Codex and review them with /hooks.'
        : adapter.provider === 'claude-code'
          ? 'Claude Code loads hooks from .claude/settings.json at session start; review them with /hooks. Do not enable this in the session that is building ProofTurn itself.'
          : 'Confirm the hook in Antigravity’s hook settings; a failing hook may be ignored (fail-open).';
    out.info(trust);
    out.info('Automatic repair stays off unless policy feedback.mode is balanced or strict. Hooks are not a security boundary; use CI as the gate.');
  }
  return 0;
}
