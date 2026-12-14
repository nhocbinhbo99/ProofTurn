// Behaviour probe for ProofTurn's behavior-diff check: prints one "key<TAB>result" record per input.
// Deterministic (seeded generator, no clock). Runs src/index.ts directly via Node's type stripping.
import { parse, format } from '../src/index.ts';

const show = (f, ...a) => {
  try {
    const v = f(...a);
    return typeof v === 'number' && !Number.isFinite(v) ? String(v) : JSON.stringify(v);
  } catch (e) {
    return `THROW ${e.constructor.name}: ${e.message}`;
  }
};
const out = [];
let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

const nums = [0, 1, -1, 0.5, -0.5, 1.5, 2, 10, 53, 100, 1e3, 1e6, 1e9, 1e12, -1e12, 999, 1000, 1001, 59999, 60000, 3599999, 3600000, 86399999, 86400000, 604800000, 2629800000, 31557600000, 1e15, 1e21, NaN, Infinity, -Infinity, 1.7976931348623157e308, -0];
for (let i = 0; i < 3000; i++) nums.push(Math.round((rand() * 2 - 1) * 10 ** Math.floor(rand() * 13)));
for (const x of nums) for (const long of [false, true]) out.push(`format/${long ? 'long' : 'short'}/${Object.is(x, -0) ? '-0' : String(x)}\t${show(format, x, { long })}`);

const units = ['', 'ms', 's', 'm', 'h', 'd', 'w', 'mo', 'y', ' ms', ' seconds', ' MINUTES', 'Hours', 'day', 'weeks', 'months', 'yrs', 'millisecond'];
const heads = ['1', '-1', '.5', '-.5', '1.5', '1.', '1e3', '0x10', '1_000', '+5', '', '   ', 'abc', '1 2', '1  s', '1\ts', '١٢٣', 'Infinity', 'NaN', '-0', '00', '1.2.3', '--1', '1 fortnight', '1'.repeat(101), `${'1'.repeat(100)}s`];
for (const h of heads) for (const u of units) out.push(`parse/${JSON.stringify(h + u)}\t${show(parse, h + u)}`);

process.stdout.write(`${out.join('\n')}\n`);
