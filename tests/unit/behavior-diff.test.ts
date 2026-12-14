import { describe, it, expect } from 'vitest';
import { diffBehavior, parseRecords } from '../../src/checks/behavior.js';

describe('behaviour diff', () => {
  it('keys records by the text before the first TAB', () => {
    const r = parseRecords('parse/1s\t1000\r\nparse/1m\t60000\nno key here\nparse/1s\tdup\n');
    expect([...r.entries()]).toEqual([
      ['parse/1s', '1000'],
      ['parse/1m', '60000'],
      ['#3', 'no key here'],
      ['parse/1s#2', 'dup'],
    ]);
  });

  it('identical output has no changes', () => {
    const d = diffBehavior('a\t1\nb\t2\n', 'a\t1\nb\t2\n', []);
    expect([d.records, d.changes.length]).toEqual([2, 0]);
  });

  it('reports changed, removed and added records and splits them by allowChanged', () => {
    const d = diffBehavior('parse/1 fortnight\tundefined\nparse/1d\t86400000\nformat/-1\t"-1ms"\n', 'parse/1 fortnight\t1209600000\nparse/1d\t86400001\nnew\tx\n', ['parse/*fortnight*']);
    expect(d.changes.map((c) => `${c.kind}:${c.key}`).sort()).toEqual(['added:new', 'changed:parse/1 fortnight', 'changed:parse/1d', 'removed:format/-1']);
    expect(d.allowed.map((c) => c.key)).toEqual(['parse/1 fortnight']);
    expect(d.unexpected).toHaveLength(3);
    expect(d.unexpected.find((c) => c.key === 'parse/1d')).toMatchObject({ before: '86400000', after: '86400001' });
  });
});
