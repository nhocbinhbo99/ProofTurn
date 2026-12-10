/**
 * Minimal, explicit glob matcher for repo-relative POSIX paths.
 *   **      any number of path segments (including zero)
 *   *       any characters except '/'
 *   ?       one character except '/'
 *   {a,b}   alternation (no nesting)
 * Patterns are anchored at the repository root. A trailing '/' means "everything below".
 * No regex is accepted from users; patterns are compiled with every other character escaped.
 */
export function globToRegExp(pattern: string, caseInsensitive = false): RegExp {
  let p = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  if (p.endsWith('/')) p += '**';
  let re = '';
  let i = 0;
  let inGroup = false;
  while (i < p.length) {
    const c = p[i]!;
    if (c === '*') {
      if (p[i + 1] === '*') {
        const prevSlash = i === 0 || p[i - 1] === '/';
        const nextSlash = p[i + 2] === '/' || i + 2 === p.length;
        if (prevSlash && nextSlash) {
          if (p[i + 2] === '/') {
            re += '(?:[^/]*/)*'; // zero or more segments
            i += 3;
          } else {
            re += '.*';
            i += 2;
          }
          continue;
        }
        re += '[^/]*';
        i += 2;
        continue;
      }
      re += '[^/]*';
    } else if (c === '?') {
      re += '[^/]';
    } else if (c === '{' && !inGroup) {
      re += '(?:';
      inGroup = true;
    } else if (c === '}' && inGroup) {
      re += ')';
      inGroup = false;
    } else if (c === ',' && inGroup) {
      re += '|';
    } else {
      re += c.replace(/[.+^$()|[\]\\{}]/g, '\\$&');
    }
    i++;
  }
  if (inGroup) re += ')';
  return new RegExp(`^${re}$`, caseInsensitive ? 'iu' : 'u');
}

export class GlobSet {
  private readonly res: RegExp[];
  constructor(readonly patterns: string[], caseInsensitive: boolean) {
    this.res = patterns.map((p) => globToRegExp(p, caseInsensitive));
  }
  matches(path: string): boolean {
    const p = normalizeRel(path);
    return this.res.some((r) => r.test(p));
  }
  firstMatch(path: string): string | undefined {
    const p = normalizeRel(path);
    const idx = this.res.findIndex((r) => r.test(p));
    return idx >= 0 ? this.patterns[idx] : undefined;
  }
}

export function normalizeRel(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').normalize('NFC');
}
