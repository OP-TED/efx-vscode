import * as assert from 'node:assert/strict';

// How long a test waits, at most, for a sign that VS Code or the extension has done its work. A test
// never waits a set time for that work: it waits for the sign, and only a test that fails reaches
// this bound, well within mocha's timeout.
export const SIGN_BOUND = 10_000;

/**
 * Waits until a check holds, as VS Code or the extension does its work on its own, trying the check
 * again every few milliseconds; fails with the message given once the bound is reached, also while a
 * check that waits itself, such as a command of VS Code, has not answered.
 */
export async function until(check: () => boolean | Promise<boolean>, failure: string | (() => string)): Promise<void> {
  const end = Date.now() + SIGN_BOUND;
  const fail = () => assert.fail(typeof failure === 'string' ? failure : failure());
  for (;;) {
    // A try starts, and a check that holds counts, only within the bound.
    if (Date.now() >= end) {
      fail();
    }
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<'expired'>((resolve) => {
      timer = setTimeout(() => resolve('expired'), end - Date.now());
    });
    try {
      const held = await Promise.race([Promise.resolve().then(check), expired]);
      if (held === 'expired' || Date.now() >= end) {
        fail();
      }
      if (held) {
        return;
      }
    } finally {
      clearTimeout(timer);
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(10, end - Date.now())));
  }
}
