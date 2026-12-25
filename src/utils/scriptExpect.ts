function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  if (typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a as Record<string, unknown>);
    const kb = Object.keys(b as Record<string, unknown>);
    if (ka.length !== kb.length) return false;
    return ka.every((k) =>
      deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])
    );
  }
  return false;
}

function getTypeName(val: unknown): string {
  if (val === null) return "null";
  if (Array.isArray(val)) return "array";
  return typeof val;
}

export interface ExpectChain {
  to: ExpectChain;
  be: ExpectChain;
  have: ExpectChain;
  been: ExpectChain;
  is: ExpectChain;
  that: ExpectChain;
  which: ExpectChain;
  and: ExpectChain;
  with: ExpectChain;
  at: ExpectChain;
  not: ExpectChain;
  ok: ExpectChain;
  true: ExpectChain;
  false: ExpectChain;
  null: ExpectChain;
  undefined: ExpectChain;
  empty: ExpectChain;
  equal: (expected: unknown) => ExpectChain;
  eql: (expected: unknown) => ExpectChain;
  include: (expected: unknown) => ExpectChain;
  contain: (expected: unknown) => ExpectChain;
  above: (n: number) => ExpectChain;
  below: (n: number) => ExpectChain;
  least: (n: number) => ExpectChain;
  most: (n: number) => ExpectChain;
  lengthOf: (n: number) => ExpectChain;
  property: (name: string, val?: unknown) => ExpectChain;
  a: (typeName: string) => ExpectChain;
  an: (typeName: string) => ExpectChain;
  match: (pattern: RegExp | string) => ExpectChain;
  oneOf: (list: unknown[]) => ExpectChain;
}

function makeChain(actual: unknown, negated: boolean): ExpectChain {
  const check = (cond: boolean, msg: string) => {
    const ok = negated ? !cond : cond;
    if (!ok) throw new Error(negated ? `Expected NOT: ${msg}` : msg);
  };

  const chain: ExpectChain = {
    get to() { return chain; },
    get be() { return chain; },
    get have() { return chain; },
    get been() { return chain; },
    get is() { return chain; },
    get that() { return chain; },
    get which() { return chain; },
    get and() { return chain; },
    get with() { return chain; },
    get at() { return chain; },
    get not() { return makeChain(actual, !negated); },
    get ok() {
      check(Boolean(actual), `Expected ${JSON.stringify(actual)} to be truthy`);
      return chain;
    },
    get true() {
      check(actual === true, `Expected ${JSON.stringify(actual)} to be true`);
      return chain;
    },
    get false() {
      check(actual === false, `Expected ${JSON.stringify(actual)} to be false`);
      return chain;
    },
    get null() {
      check(actual === null, `Expected ${JSON.stringify(actual)} to be null`);
      return chain;
    },
    get undefined() {
      check(actual === undefined, `Expected ${JSON.stringify(actual)} to be undefined`);
      return chain;
    },
    get empty() {
      const len =
        typeof actual === "string" || Array.isArray(actual)
          ? actual.length
          : actual && typeof actual === "object"
            ? Object.keys(actual as Record<string, unknown>).length
            : -1;
      check(len === 0, `Expected ${JSON.stringify(actual)} to be empty`);
      return chain;
    },
    equal(expected: unknown) {
      check(actual === expected, `Expected ${JSON.stringify(actual)} to equal ${JSON.stringify(expected)}`);
      return chain;
    },
    eql(expected: unknown) {
      check(deepEqual(actual, expected), `Expected ${JSON.stringify(actual)} to deep-equal ${JSON.stringify(expected)}`);
      return chain;
    },
    include(expected: unknown) {
      let ok = false;
      if (typeof actual === "string") ok = actual.includes(String(expected));
      else if (Array.isArray(actual)) ok = actual.some((v) => deepEqual(v, expected));
      else if (actual && typeof actual === "object" && expected && typeof expected === "object") {
        ok = Object.entries(expected as Record<string, unknown>).every(([k, v]) =>
          deepEqual((actual as Record<string, unknown>)[k], v)
        );
      }
      check(ok, `Expected ${JSON.stringify(actual)} to include ${JSON.stringify(expected)}`);
      return chain;
    },
    contain(expected: unknown) {
      return chain.include(expected);
    },
    above(n: number) {
      check(typeof actual === "number" && actual > n, `Expected ${String(actual)} to be above ${n}`);
      return chain;
    },
    below(n: number) {
      check(typeof actual === "number" && actual < n, `Expected ${String(actual)} to be below ${n}`);
      return chain;
    },
    least(n: number) {
      check(typeof actual === "number" && actual >= n, `Expected ${String(actual)} to be >= ${n}`);
      return chain;
    },
    most(n: number) {
      check(typeof actual === "number" && actual <= n, `Expected ${String(actual)} to be <= ${n}`);
      return chain;
    },
    lengthOf(n: number) {
      const len = typeof actual === "string" || Array.isArray(actual) ? actual.length : -1;
      check(len === n, `Expected length ${len} to equal ${n}`);
      return chain;
    },
    property(name: string, val?: unknown) {
      const has = Boolean(actual && typeof actual === "object" && name in (actual as Record<string, unknown>));
      check(has, `Expected object to have property "${name}"`);
      if (has && arguments.length >= 2) {
        const propVal = (actual as Record<string, unknown>)[name];
        check(deepEqual(propVal, val), `Expected property "${name}" (${JSON.stringify(propVal)}) to equal ${JSON.stringify(val)}`);
      }
      return chain;
    },
    a(typeName: string) {
      const actualType = getTypeName(actual);
      check(actualType === typeName.toLowerCase(), `Expected type "${actualType}" to be "${typeName}"`);
      return chain;
    },
    an(typeName: string) {
      return chain.a(typeName);
    },
    match(pattern: RegExp | string) {
      const re = typeof pattern === "string" ? new RegExp(pattern) : pattern;
      check(typeof actual === "string" && re.test(actual), `Expected ${JSON.stringify(actual)} to match ${String(re)}`);
      return chain;
    },
    oneOf(list: unknown[]) {
      check(list.some((item) => deepEqual(actual, item)), `Expected ${JSON.stringify(actual)} to be one of ${JSON.stringify(list)}`);
      return chain;
    },
  };
  return chain;
}

export function createExpect(actual: unknown): ExpectChain {
  return makeChain(actual, false);
}
