// Tiny vitest-style `expect` on top of node:assert, so the harness tests run with
// plain `node --test` — no npm install needed in a brand-new project.
import assert from "node:assert/strict";

/** Does `actual` contain every key/value of `expected` (recursively)? */
function matches(actual, expected) {
  if (expected === null || typeof expected !== "object") return Object.is(actual, expected);
  if (actual === null || typeof actual !== "object") return false;
  return Object.keys(expected).every((k) => matches(actual[k], expected[k]));
}

export function expect(actual, label) {
  const msg = (m) => (label ? `${label}: ${m}` : m);
  const api = (negate) => {
    const check = (ok, m) => assert.ok(negate ? !ok : ok, msg((negate ? "not " : "") + m));
    return {
      toBe: (v) => (negate ? assert.notStrictEqual(actual, v, label) : assert.strictEqual(actual, v, label)),
      toEqual: (v) => (negate ? assert.notDeepStrictEqual(actual, v, label) : assert.deepStrictEqual(actual, v, label)),
      toBeNull: () => check(actual === null, `expected null, got ${JSON.stringify(actual)}`),
      toBeTruthy: () => check(!!actual, `expected truthy, got ${JSON.stringify(actual)}`),
      toContain: (v) => check(actual.includes(v), `expected ${JSON.stringify(actual).slice(0, 200)} to contain ${JSON.stringify(v)}`),
      toMatch: (re) => check(re.test(actual), `expected ${JSON.stringify(actual)} to match ${re}`),
      toMatchObject: (v) => check(matches(actual, v), `expected ${JSON.stringify(actual)} to match ${JSON.stringify(v)}`),
      toHaveLength: (n) => check(actual.length === n, `expected length ${n}, got ${actual.length}`),
      toThrow: (re) => {
        let err = null;
        try { actual(); } catch (e) { err = e; }
        check(!!err && (!re || re.test(String(err.message))), `expected function to throw${re ? " " + re : ""}`);
      },
    };
  };
  return Object.assign(api(false), { not: api(true) });
}
