#!/usr/bin/env node
/**
 * Live proof that no write to the factory's data is lost when many writers
 * write at once (fix 4).
 *
 * What it does, against a real GitHub repository:
 *   1. Makes a scratch ref, `refs/factory-test/writes-<time>`. It never touches
 *      `refs/factory/data` itself.
 *   2. Starts WRITERS writers at the same moment. Each one adds its own key to
 *      one JSON file, through the same code the factory writes its data with
 *      (`DataRefStore.updateJson`, built into runner/dist).
 *   3. Does that ROUNDS times, then reads the file once and checks that every
 *      key is there.
 *   4. Deletes the scratch ref, whatever happened.
 *
 * It writes as the signed-in `gh` user, who needs write access to the repo.
 * Run it only on the factory's own live harness, never on a person's repo.
 *
 *   npm -w @bsf/runner run build
 *   node tests/live/data-writes.mjs --repo ChampPhil/bsf-live-setup-harness [--writers 20] [--rounds 2]
 *
 * Exit code 0 means every write landed. 1 means one was lost, and the keys
 * that are missing are printed.
 */
import { DataRefStore } from "../../runner/dist/lib/dataref.js";
import { GitHub } from "../../runner/dist/lib/github.js";

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? fallback : argv[i + 1];
};
const repo = opt("repo");
const writers = Number(opt("writers", "20"));
const rounds = Number(opt("rounds", "2"));
if (!repo) {
  console.error("usage: node tests/live/data-writes.mjs --repo OWNER/REPO [--writers N] [--rounds N]");
  process.exit(2);
}

const ref = `refs/factory-test/writes-${Date.now()}`;
const file = "keys.json";
// One client per writer, as separate jobs would have: nothing cached is shared.
const store = () => new DataRefStore(new GitHub({ repo }), ref);

let lost = [];
const started = Date.now();
try {
  await store().commit([{ path: file, content: "{}\n" }], "data-writes: start");
  const want = [];
  for (let r = 0; r < rounds; r++) {
    const keys = Array.from({ length: writers }, (_, i) => `r${r}-w${i}`);
    want.push(...keys);
    const from = Date.now();
    await Promise.all(
      keys.map((k) =>
        store().updateJson(file, (cur) => ({ next: cur?.[k] === true ? null : { ...(cur ?? {}), [k]: true }, result: undefined }), `data-writes: ${k}`, 40),
      ),
    );
    console.log(`round ${r + 1}: ${writers} writers finished in ${((Date.now() - from) / 1000).toFixed(1)} s`);
  }
  const have = JSON.parse((await store().read(file)) ?? "{}");
  lost = want.filter((k) => have[k] !== true);
  console.log(lost.length === 0 ? `all ${want.length} writes landed (${((Date.now() - started) / 1000).toFixed(1)} s in all)` : `LOST ${lost.length} of ${want.length}: ${lost.join(", ")}`);
} finally {
  // Delete the scratch ref through REST: it is a test ref, not the factory's data.
  await new GitHub({ repo }).send("DELETE", `repos/${repo}/git/refs/${ref.replace(/^refs\//, "")}`).catch((e) => console.error(`could not delete ${ref}: ${e.message}`));
}
process.exit(lost.length === 0 ? 0 : 1);
