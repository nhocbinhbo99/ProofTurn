import { describe, it, expect } from 'vitest';
import { globToRegExp, GlobSet } from '../../src/git/glob.js';
import { redact, stripControl } from '../../src/runner/redact.js';
import { cmdSafeArg } from '../../src/runner/resolve.js';

describe('glob', () => {
  const m = (p: string, path: string, ci = false): boolean => globToRegExp(p, ci).test(path);
  it('matches ** across segments including zero', () => {
    expect(m('src/**', 'src/a.ts')).toBe(true);
    expect(m('src/**', 'src/a/b/c.ts')).toBe(true);
    expect(m('src/**/x.ts', 'src/x.ts')).toBe(true);
    expect(m('src/**/x.ts', 'src/a/b/x.ts')).toBe(true);
    expect(m('src/**', 'srcx/a.ts')).toBe(false);
    expect(m('**', 'anything/at/all')).toBe(true);
  });
  it('* does not cross /', () => {
    expect(m('src/*.ts', 'src/a.ts')).toBe(true);
    expect(m('src/*.ts', 'src/a/b.ts')).toBe(false);
  });
  it('supports ?, braces and trailing slash', () => {
    expect(m('a?.js', 'ab.js')).toBe(true);
    expect(m('*.{js,ts}', 'x.ts')).toBe(true);
    expect(m('*.{js,ts}', 'x.rb')).toBe(false);
    expect(m('dist/', 'dist/a/b')).toBe(true);
  });
  it('escapes regex metacharacters (no user regex)', () => {
    expect(m('a+b(c).js', 'a+b(c).js')).toBe(true);
    expect(m('a+b(c).js', 'aab(c)xjs')).toBe(false);
  });
  it('is anchored and case-policy aware', () => {
    expect(m('src/**', 'lib/src/a')).toBe(false);
    expect(m('SRC/**', 'src/a', true)).toBe(true);
    expect(m('SRC/**', 'src/a', false)).toBe(false);
  });
  it('normalises backslashes and NFC unicode', () => {
    const g = new GlobSet(['tài-liệu/**'], false);
    expect(g.matches('tài-liệu\\a.md')).toBe(true);
    expect(g.matches('ta\u0300i-liê\u0323u/a.md')).toBe(true);
  });
});

describe('redact', () => {
  it('removes common token formats', () => {
    const input = [
      'token ghp_' + 'a'.repeat(36),
      'key sk-ant-' + 'b'.repeat(30),
      'AKIAABCDEFGHIJKLMNOP',
      'Authorization: Bearer abc.def.ghi',
      'DB_PASSWORD=hunter2hunter2',
      'https://user:pa55word@example.com/x',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----',
    ].join('\n');
    const r = redact(input);
    expect(r.redacted).toBe(true);
    expect(r.text).not.toContain('ghp_aaaa');
    expect(r.text).not.toContain('sk-ant-bbbb');
    expect(r.text).not.toContain('AKIAABCDEFGHIJKLMNOP');
    expect(r.text).not.toContain('hunter2');
    expect(r.text).not.toContain('pa55word');
    expect(r.text).not.toContain('MIIE');
  });
  it('removes literal secret env values', () => {
    expect(redact('value=SuperSecretValue123 end', ['SuperSecretValue123']).text).toBe('value=[REDACTED:env] end');
  });
  it('leaves ordinary text alone', () => {
    expect(redact('35 tests passed, 298 assertions').redacted).toBe(false);
  });
  it('strips terminal escape sequences', () => {
    expect(stripControl('\x1b[31mred\x1b[0m\x07')).toBe('red');
  });
});

describe('cmd argument safety', () => {
  it('rejects cmd.exe metacharacters', () => {
    for (const bad of ['a&b', 'a|b', 'a>b', '%PATH%', 'a^b', '"x"', '!x!', '(a)', 'a\nb']) expect(cmdSafeArg(bad)).toBe(false);
    for (const ok of ['run', 'build', '--flag=value', 'C:/path with space/x', 'tài-liệu']) expect(cmdSafeArg(ok)).toBe(true);
  });
});
