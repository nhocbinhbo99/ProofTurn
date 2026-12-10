import { XMLParser } from 'fast-xml-parser';

export interface JUnitCase {
  name: string;
  classname: string;
  status: 'passed' | 'failed' | 'error' | 'skipped';
  message?: string;
}

export interface JUnitSummary {
  tests: number;
  passed: number;
  failures: number;
  errors: number;
  skipped: number;
  cases: JUnitCase[];
  /** Declared totals in <testsuite(s)> attributes, when present. */
  declared: { tests?: number; failures?: number; errors?: number; skipped?: number };
}

export class JUnitError extends Error {}

const MAX_DEPTH = 64;
const MAX_CASES = 200_000;

/**
 * Parse JUnit XML safely: DOCTYPE/ENTITY rejected (no XXE, no billion laughs), entities not expanded,
 * bounded depth and record counts. Totals are computed from <testcase> elements, not trusted attributes.
 */
export function parseJUnit(xml: string): JUnitSummary {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new JUnitError('JUnit XML contains a DOCTYPE/ENTITY declaration; refused.');
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@',
    processEntities: false,
    allowBooleanAttributes: true,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: true,
    isArray: (name) => name === 'testsuite' || name === 'testcase',
  });
  let doc: Record<string, unknown>;
  try {
    doc = parser.parse(xml, true) as Record<string, unknown>;
  } catch (e) {
    throw new JUnitError(`Malformed JUnit XML: ${(e as Error).message.split('\n')[0]}`);
  }
  const root = (doc.testsuites ?? doc.testsuite) as unknown;
  if (root === undefined) throw new JUnitError('No <testsuites> or <testsuite> root element.');
  const cases: JUnitCase[] = [];
  const declared: JUnitSummary['declared'] = {};

  const num = (v: unknown): number | undefined => {
    if (typeof v !== 'string' || !/^\d+$/.test(v)) return undefined;
    return Number(v);
  };
  if (doc.testsuites && typeof doc.testsuites === 'object') {
    const a = doc.testsuites as Record<string, unknown>;
    declared.tests = num(a['@tests']);
    declared.failures = num(a['@failures']);
    declared.errors = num(a['@errors']);
    declared.skipped = num(a['@skipped']);
  }

  const walk = (node: unknown, depth: number): void => {
    if (depth > MAX_DEPTH) throw new JUnitError('JUnit XML nesting too deep.');
    if (Array.isArray(node)) {
      for (const n of node) walk(n, depth + 1);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    if (obj.testcase) {
      for (const tc of obj.testcase as unknown[]) {
        if (cases.length >= MAX_CASES) throw new JUnitError('Too many test cases.');
        const t = (tc && typeof tc === 'object' ? tc : {}) as Record<string, unknown>;
        let status: JUnitCase['status'] = 'passed';
        let message: string | undefined;
        const pick = (k: string): unknown => t[k];
        if (pick('failure') !== undefined) status = 'failed';
        else if (pick('error') !== undefined) status = 'error';
        else if (pick('skipped') !== undefined) status = 'skipped';
        const detail = pick('failure') ?? pick('error') ?? pick('skipped');
        if (detail && typeof detail === 'object') {
          const m = (Array.isArray(detail) ? detail[0] : detail) as Record<string, unknown>;
          if (typeof m?.['@message'] === 'string') message = m['@message'];
        } else if (typeof detail === 'string' && detail) message = detail;
        cases.push({
          name: String(t['@name'] ?? ''),
          classname: String(t['@classname'] ?? t['@class'] ?? ''),
          status,
          ...(message ? { message: message.slice(0, 500) } : {}),
        });
      }
    }
    if (obj.testsuite) walk(obj.testsuite, depth + 1);
  };
  walk(root, 0);

  if (!doc.testsuites && Array.isArray(doc.testsuite) && doc.testsuite.length === 1) {
    const a = doc.testsuite[0] as Record<string, unknown>;
    declared.tests = num(a['@tests']);
    declared.failures = num(a['@failures']);
    declared.errors = num(a['@errors']);
    declared.skipped = num(a['@skipped']);
  }

  const count = (s: JUnitCase['status']): number => cases.filter((c) => c.status === s).length;
  return {
    tests: cases.length,
    passed: count('passed'),
    failures: count('failed'),
    errors: count('error'),
    skipped: count('skipped'),
    cases,
    declared,
  };
}
