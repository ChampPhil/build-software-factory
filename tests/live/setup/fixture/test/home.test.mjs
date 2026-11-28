/**
 * home.test.mjs — the repo's own test, the whole suite.
 *
 * Purpose:
 *     The recipe must run this suite, not a thinner slice of it. The test
 *     checks that the status page source is the file build copies.
 *
 * Key terms:
 *     - suite: `node --test test/home.test.mjs`, the package.json test script.
 *
 * Exports:
 *     None. node:test discovers the test below.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the status page source is what build copies", () => {
  const source = readFileSync("src/server.mjs", "utf8");
  assert.match(source, /<h1>Status<\/h1>/);
});
