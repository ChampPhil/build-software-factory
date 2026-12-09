#!/usr/bin/env node
/**
 * Live proof of a request's whole life on a real harness repository: the
 * conversation, agreement, the run, parking, stopping, tidying, merging early,
 * cost agreement and the allowance. Latencies come from GitHub's own
 * timestamps. It files issues and posts replies as the signed-in `gh` user,
 * who must be trusted on the harness. Never point it at a repository whose
 * owner has not asked for it.
 *
 *   node tests/live/requests/run.mjs <scenario> --repo OWNER/REPO --out FILE.json [--issue N] [--resume]
 *
 * Scenarios: l1 l2 l3 l4 l5 l6 l7 retry-at-teardown cost report v1
 *   v1 is the whole proof for a release on one harness: upgrade, picture, one request, doctor (90 min cap).
 *   v1 writes down each stage it finishes in FILE.state.json. If this computer
 *   stops partway, run the same command again with --resume: it carries on with
 *   the first stage that is not finished, and does not repeat (or pay for) the
 *   ones that are. --resume needs the same --repo and --out as the stopped run.
 * Every scenario writes its row into FILE.json and a table beside it (.md).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { api, dataFile, gh } from "./github.mjs";
import { emptyState, readState, stagesToRun, statePath, withFinished, withNote, writeState } from "./progress.mjs";

const argv = process.argv.slice(2);
const scenario = argv[0];
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? fallback : argv[i + 1];
};
const REPO = opt("repo");
const OUT = opt("out");
if (!scenario || !REPO || !OUT) {
  console.error("usage: node tests/live/requests/run.mjs <scenario> --repo OWNER/REPO --out FILE.json [--issue N] [--resume]");
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().slice(11, 19);
const log = (...a) => console.log(stamp(), ...a);
const secs = (from, to) => (from && to ? Math.round((Date.parse(to) - Date.parse(from)) / 100) / 10 : null);

const post = (path, body) => JSON.parse(gh(["api", "-X", "POST", path, "--input", "-"], JSON.stringify(body)));
/** A file on the factory's data ref, or null. */
const data = (path) => dataFile(REPO, path);

const issue = (n) => api(`repos/${REPO}/issues/${n}`);
const comments = (n) => api(`repos/${REPO}/issues/${n}/comments?per_page=100`);
function fileIssue(title, body, labels = []) {
  const made = post(`repos/${REPO}/issues`, { title, body, labels });
  log(`filed #${made.number} ${title}`);
  return made;
}
function reply(n, body) {
  const made = post(`repos/${REPO}/issues/${n}/comments`, { body });
  log(`#${n} replied: ${body.split("\n")[0].slice(0, 90)}`);
  return made;
}

/** The factory's conversation messages on an issue, oldest first. */
function messages(n) {
  const out = [];
  for (const c of comments(n)) {
    if (!c.body.includes("<!-- bsf:brainstorm -->")) continue;
    const dataLine = /<!-- bsf:talk-data (.*?) -->/s.exec(c.body)?.[1];
    const summary = /<!-- bsf:summary:[^:]+:v(\d+) -->/.exec(c.body);
    if (summary) {
      out.push({ kind: "summary", version: Number(summary[1]), c, done: true });
    } else if (dataLine) {
      const d = JSON.parse(dataLine);
      const text = /<!-- bsf:talk-text -->\n?([\s\S]*?)\n?<!-- \/bsf:talk-text -->/.exec(c.body)?.[1] ?? "";
      out.push({ kind: "talk", done: d.state === "done", steps: d.steps.length, text, c });
    } else {
      out.push({ kind: "note", done: true, text: c.body, c });
    }
  }
  return out;
}

/** The ledger entry and work item behind an issue. */
function workItemOf(n) {
  const ledger = data("ledger.json");
  const open = ledger?.open?.find((o) => o.source_ref === `#${n}`);
  if (open) return { id: open.work_item, entry: open, item: data(`work-items/${open.work_item}.json`) };
  const index = data("index.json");
  const closed = (index?.items ?? index?.work_items ?? []).find((o) => o.source_ref === `#${n}`);
  const id = closed?.work_item ?? closed?.id;
  return id ? { id, entry: closed, item: data(`work-items/${id}.json`) } : null;
}

async function until(what, fn, { timeoutSec = 600, everySec = 3 } = {}) {
  const end = Date.now() + timeoutSec * 1000;
  for (;;) {
    const got = await fn();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out after ${timeoutSec}s waiting for ${what}`);
    await sleep(everySec * 1000);
  }
}

/**
 * Wait for the factory to finish answering what came after `since` (an ISO
 * time): returns when its first word appeared, when it was done, and the
 * messages.
 */
async function answer(n, since, { timeoutSec = 600 } = {}) {
  let first = null;
  const seen = await until(
    `an answer on #${n}`,
    () => {
      const after = messages(n).filter((m) => Date.parse(m.c.created_at) >= Date.parse(since) - 999);
      if (after.length === 0) return null;
      if (first === null) {
        first = after[0].c.created_at;
        log(`#${n} first activity ${secs(since, first)}s`);
      }
      const last = after.at(-1);
      return after.every((m) => m.done) && Date.now() - Date.parse(last.c.updated_at) > 8000 ? after : null;
    },
    { timeoutSec, everySec: 2 },
  );
  const summary = seen.findLast((m) => m.kind === "summary") ?? null;
  const done = seen.at(-1).c.updated_at;
  log(`#${n} done ${secs(since, done)}s ${summary ? `summary v${summary.version}` : "message"}`);
  return { first, done, seen, summary, firstSec: secs(since, first), doneSec: secs(since, done) };
}

const GO_AHEAD = "Go with whatever you recommend for each of those. Keep it small.";

/** Reply until a summary is on the table. Returns the exchange. */
async function toSummary(n, since, answers) {
  const rounds = [];
  let at = since;
  for (let i = 0; i < 6; i += 1) {
    const a = await answer(n, at);
    rounds.push({ firstSec: a.firstSec, doneSec: a.doneSec, summary: a.summary?.version ?? null, text: a.seen.map((m) => m.text ?? m.c.body).join("\n").slice(0, 4000) });
    if (a.summary) return { rounds, summary: a.summary };
    at = reply(n, answers[i] ?? GO_AHEAD).created_at;
  }
  throw new Error(`#${n}: no summary after six replies`);
}

const workflowRuns = (file, since) => api(`repos/${REPO}/actions/workflows/${file}/runs?per_page=50&created=${encodeURIComponent(`>=${since.slice(0, 19)}Z`)}`).workflow_runs;

/** Agree, and measure how long until factory-run exists. */
async function agree(n, text = "/agree") {
  const wi = await until("the work item", () => workItemOf(n), { timeoutSec: 300, everySec: 5 });
  const said = reply(n, text);
  const run = await until(
    "factory-run to start",
    () => workflowRuns("factory-run.yml", said.created_at).find((r) => (r.display_title ?? r.name).includes(wi.id)),
    { timeoutSec: 180, everySec: 3 },
  );
  const sec = secs(said.created_at, run.created_at);
  log(`#${n} factory-run ${run.html_url} ${sec}s after /agree`);
  return { workItem: wi.id, agreedAt: said.created_at, runSec: sec, run: run.html_url, runId: run.id };
}

/** Wait until a pull request's checks have all finished (and, with `gates`, factory/gates has). Returns the check runs. */
async function waitChecks(num, { gates = false, timeoutSec = 3600, graceSec = 120 } = {}) {
  const began = Date.now();
  return until(
    `checks on #${num}`,
    () => {
      const head = api(`repos/${REPO}/pulls/${num}`).head.sha;
      const list = api(`repos/${REPO}/commits/${head}/check-runs?per_page=100`).check_runs;
      const done = list.find((c) => c.name === "factory/gates" && c.status === "completed");
      const busy = list.filter((c) => c.status !== "completed" && !["factory/policy"].includes(c.name) && !c.name.startsWith("factory/live"));
      // Checks appear one workflow at a time: a few finished ones are not all of
      // them. Wait out the grace period, and until no workflow run on this commit
      // is still queued or running.
      const runs = api(`repos/${REPO}/actions/runs?head_sha=${head}&per_page=100`).workflow_runs;
      const running = runs.filter((r) => r.status !== "completed");
      const ready = (gates ? done : true) && Date.now() - began > graceSec * 1000 && running.length === 0;
      return ready && busy.length === 0 ? list : null;
    },
    { timeoutSec, everySec: 20 },
  );
}

/** Wait for the request's pull request and its checks to finish. */
async function greenPr(n, { timeoutSec = 3600 } = {}) {
  const pr = await until(
    `a pull request for #${n}`,
    () => {
      const w = workItemOf(n);
      const num = w?.item?.pr ?? w?.entry?.pr;
      if (num) return api(`repos/${REPO}/pulls/${num}`);
      if (w?.item && ["failed", "dropped", "stuck"].includes(w.item.status)) throw new Error(`#${n} is ${w.item.status}`);
      return null;
    },
    { timeoutSec, everySec: 20 },
  );
  log(`#${n} PR #${pr.number} ${pr.html_url}`);
  // A failed gate is not the end: the factory reads it and tries again on the
  // same pull request. Judge only when the gates pass, or when the request
  // has stopped trying (failed, stuck, dropped, escalated or blocked).
  const began = Date.now();
  const judged = new Set();
  for (;;) {
    const head = api(`repos/${REPO}/pulls/${pr.number}`).head.sha;
    if (judged.has(head)) {
      const status = workItemOf(n)?.item?.status;
      const resting = ["failed", "dropped", "stuck", "escalated", "blocked", "needs_info"].includes(status) || workItemOf(n)?.item?.blocked;
      if (resting || Date.now() - began > timeoutSec * 1000) {
        const checks = api(`repos/${REPO}/commits/${head}/check-runs?per_page=100`).check_runs;
        const final = api(`repos/${REPO}/pulls/${pr.number}`);
        log(`#${n} stopped trying (${status}) after ${judged.size} attempt(s)`);
        return { pr: final.number, url: final.html_url, gates: checks.find((c) => c.name === "factory/gates")?.conclusion ?? "none", draft: final.draft, failed: checks.filter((c) => c.conclusion === "failure").map((c) => c.name), attempts: judged.size };
      }
      await new Promise((r) => setTimeout(r, 30_000));
      continue;
    }
    const checks = await waitChecks(pr.number, { gates: true, timeoutSec });
    const gates = checks.find((c) => c.name === "factory/gates");
    judged.add(head);
    if (gates?.conclusion === "success") {
      const final = api(`repos/${REPO}/pulls/${pr.number}`);
      return { pr: final.number, url: final.html_url, gates: gates.conclusion, draft: final.draft, failed: checks.filter((c) => c.conclusion === "failure").map((c) => c.name), attempts: judged.size };
    }
    log(`#${n} gates ${gates?.conclusion} on ${head.slice(0, 7)}: waiting for the factory's next attempt`);
  }
}

function save(row, result) {
  const doc = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : { repo: REPO, rows: {} };
  doc.rows[row] = { ...result, recorded_at: new Date().toISOString() };
  writeFileSync(OUT, `${JSON.stringify(doc, null, 2)}\n`);
  const lines = [`# Live proof on ${REPO}`, "", "| Row | Result | Measures |", "|---|---|---|"];
  for (const [name, r] of Object.entries(doc.rows).sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))) {
    const checks = Object.entries(r.checks ?? {}).map(([k, v]) => `${v ? "✅" : "❌"} ${k}`);
    const facts = Object.entries(r.measures ?? {}).map(([k, v]) => `${k}: ${v}`);
    const links = (r.links ?? []).map((u) => `[link](${u})`);
    lines.push(`| ${name} | ${checks.join("<br>")} | ${[...facts, links.join(" ")].join("<br>")} |`);
  }
  writeFileSync(OUT.replace(/\.json$/, ".md"), `${lines.join("\n")}\n`);
  const failed = Object.entries(result.checks ?? {}).filter(([, v]) => !v);
  log(`${row}: ${failed.length === 0 ? "PASS" : `FAIL (${failed.map(([k]) => k).join("; ")})`}`);
}

const cut = (text) => text.includes("▍") || text.includes("_Writing…_");

const scenarios = {
  /** A feature: talked through, disagreed with once, agreed, built, green. */
  async l1() {
    const made = fileIssue(opt("title", "[Feature] Let me mark an invoice as disputed"), `### What do you want?\n\n${opt("body", "Sometimes a customer disputes an invoice. I want to mark that on the invoice so I stop chasing it.")}\n`, []);
    const n = made.number;
    const first = await toSummary(n, made.created_at, [opt("answer", "Just a flag with a short reason, set from the invoice page. Go with your recommendation for the rest.")]);
    const again = reply(n, opt("change", "Something's off: I also want the disputed flag to show on the invoices list, next to the status."));
    const second = await answer(n, again.created_at);
    // A further question instead of a new summary waits on a reply: nothing
    // more arrives until one is given.
    const v2 = second.summary ? second.summary.version : (await toSummary(n, reply(n, GO_AHEAD).created_at, [])).summary.version;
    const started = await agree(n);
    const all = messages(n);
    const quick = [second.firstSec, ...first.rounds.slice(1).map((r) => r.firstSec)].filter((v) => v !== null);
    save(opt("row", "L1"), {
      issue: n,
      checks: {
        "first activity within 30 s": first.rounds[0].firstSec <= 30,
        "first message within 60 s": first.rounds[0].doneSec <= 60,
        "replies answered within 10 s": quick.length > 0 && quick.every((v) => v <= 10),
        "a new summary after disagreeing": v2 >= 2,
        "no message left cut off": all.every((m) => m.done && !cut(m.c.body)),
        "factory-run within 15 s of /agree": started.runSec <= 15,
      },
      measures: { "first activity (s)": first.rounds[0].firstSec, "first message done (s)": first.rounds[0].doneSec, "reply first activity (s)": quick.join(", "), "run after agree (s)": started.runSec, "work item": started.workItem },
      first_message: first.rounds[0].text,
      links: [made.html_url, started.run],
    });
  },

  /** Parks when nobody replies, and a later reply wakes it with the transcript. Needs a short idle_minutes. */
  async l2() {
    const idle = Number(opt("idle", "3"));
    const made = opt("issue") ? issue(Number(opt("issue"))) : fileIssue("[Feature] Show who last edited an invoice", "### What do you want?\n\nOn the invoice page I want to know who last changed it.\n");
    const n = made.number;
    const opening = await answer(n, made.created_at);
    const id = (await until("the work item", () => workItemOf(n), { timeoutSec: 300, everySec: 5 })).id;
    const parked = await until("the conversation to park", () => { const b = data(`brainstorms/${id}.json`); return b?.state === "parked" ? b : null; }, { timeoutSec: idle * 60 + 420, everySec: 10 });
    const parkedAt = new Date().toISOString();
    const before = data(`brainstorms/${id}.json`).turns.length;
    const later = reply(n, "Name and date is enough. What would you need to change?");
    const back = await answer(n, later.created_at);
    const after = data(`brainstorms/${id}.json`);
    save("L2", {
      issue: n,
      checks: {
        [`parks after about ${idle} min`]: parked.state === "parked" && secs(opening.done, parkedAt) >= idle * 60 - 20,
        "a later reply is answered within 60 s": back.firstSec <= 60,
        "the transcript is intact": after.turns.length > before && after.turns[0]?.text === parked.turns[0]?.text,
      },
      measures: { "parked after (s)": secs(opening.done, parkedAt), "woke in (s)": back.firstSec, "work item": id },
      links: [made.html_url],
    });
    reply(n, "Never mind, I no longer want this.");
  },

  /** A reply posted at the moment of parking is not lost. Needs a short idle_minutes. */
  async l3() {
    const idle = Number(opt("idle", "3"));
    const made = fileIssue("[Feature] Let me sort the invoices list by due date", "### What do you want?\n\nI want the invoices list sorted by when they are due.\n");
    const n = made.number;
    const opening = await answer(n, made.created_at);
    const wait = Date.parse(opening.done) + idle * 60_000 - Date.now();
    log(`replying as it parks, in ${Math.round(wait / 1000)}s`);
    await sleep(Math.max(0, wait - 1500));
    const said = reply(n, "Soonest due first, and keep paid ones at the bottom.");
    const back = await answer(n, said.created_at, { timeoutSec: 240 });
    save("L3", {
      issue: n,
      checks: { "a reply at the moment of parking is answered": back.firstSec !== null && back.firstSec <= 90 },
      measures: { "answered after (s)": back.firstSec },
      links: [made.html_url],
    });
    reply(n, "Never mind, I no longer want this.");
  },

  /** A bug: talked through, agreed, reproduced with the full triage, fixed. */
  async l4() {
    const made = fileIssue(
      "[Bug] A customer name starting with = runs as a formula in the exported CSV",
      "### What happened?\n\nIf a customer is called something like `=1+1`, the CSV from Export opens in a spreadsheet with that cell calculated as a formula.\n\n### What did you expect?\n\nThe name as text.\n",
    );
    const n = made.number;
    const first = await toSummary(n, made.created_at, ["Any cell that starts with =, +, - or @ should be made safe, without changing normal values."]);
    const started = await agree(n);
    save("L4", {
      issue: n,
      checks: { "talked through and agreed": first.summary.version >= 1 },
      measures: { "run after agree (s)": started.runSec, "work item": started.workItem, run_id: started.runId },
      links: [made.html_url, started.run],
    });
  },

  /** A typo fix goes straight to gardening: no conversation, no triage. */
  async l5() {
    const made = opt("issue") ? issue(Number(opt("issue"))) : fileIssue("[Tidy] README: say which Node version to use", "The README's local development section does not say which Node version is needed. Say Node 22.", []);
    const n = made.number;
    if (argv.includes("--file-only")) return;
    const wi = await until("a work item", () => workItemOf(n), { timeoutSec: 300, everySec: 5 });
    const run = await until("factory-run", () => workflowRuns("factory-run.yml", made.created_at).find((r) => (r.display_title ?? "").includes(wi.id)), { timeoutSec: 600, everySec: 5 });
    const pr = await greenPr(n);
    const jobs = api(`repos/${REPO}/actions/runs/${run.id}/jobs?per_page=100`).jobs.filter((j) => j.conclusion !== "skipped");
    save("L5", {
      issue: n,
      checks: { "no conversation": messages(n).length === 0, "no triage": !jobs.some((j) => /triage|reproduce|spec/i.test(j.name)), "the pull request's gates pass": pr.gates === "success" },
      measures: { "filed to run (s)": secs(made.created_at, run.created_at), "filed to PR (s)": secs(made.created_at, api(`repos/${REPO}/pulls/${pr.pr}`).created_at), pr: pr.pr, jobs: jobs.map((j) => j.name).join(", ") },
      links: [made.html_url, run.html_url, pr.url],
    });
  },

  /** "Already fixed" stops a conversation; closing an issue stops one too. */
  async l6() {
    // --one and --two read back a scenario already played, when only the check was interrupted.
    const played = opt("one") && opt("two");
    const one = played ? issue(Number(opt("one"))) : fileIssue("[Feature] Show the currency on the dashboard totals", "### What do you want?\n\nShow which currency the outstanding total is in.\n");
    if (!played) await answer(one.number, one.created_at);
    const said = played ? comments(one.number).find((m) => /already fixed/i.test(m.body)) : reply(one.number, "Oh, I already fixed this on my side, no need.");
    const closed = await until("the issue to close", () => { const i = issue(one.number); return i.state === "closed" ? i : null; }, { timeoutSec: 240, everySec: 3 });
    const two = played ? issue(Number(opt("two"))) : fileIssue("[Feature] Add a dark mode to the dashboard", "### What do you want?\n\nA dark theme.\n");
    if (!played) await answer(two.number, two.created_at);
    const shut = played ? two : JSON.parse(gh(["api", "-X", "PATCH", `repos/${REPO}/issues/${two.number}`, "-f", "state=closed", "-f", "state_reason=not_planned"]));
    if (!played) await sleep(150_000);
    const ids = [one.number, two.number].map((n) => workItemOf(n)?.id).filter(Boolean);
    const started = workflowRuns("factory-run.yml", one.created_at).filter((r) => ids.some((id) => (r.display_title ?? "").includes(id)));
    save("L6", {
      issues: [one.number, two.number],
      checks: {
        "the factory says it is stopping": comments(one.number).some((c) => /stop here/i.test(c.body) && Date.parse(c.created_at) >= Date.parse(said.created_at)),
        "the issue is closed": closed.state === "closed",
        "closing the other stops it": shut.state === "closed",
        "no run starts": started.length === 0,
      },
      measures: { "closed after (s)": secs(said.created_at, closed.closed_at) },
      links: [one.html_url, two.html_url],
    });
  },

  /** Merge a factory pull request seconds after its latest push: the audit waits and passes. */
  async l7() {
    const num = Number(opt("pr"));
    const pr = api(`repos/${REPO}/pulls/${num}`);
    try {
      gh(["api", "-X", "PUT", `repos/${REPO}/pulls/${num}/update-branch`]);
    } catch (e) {
      if (!/no new commits/i.test(e.message)) throw e;
      // Already up to date: an empty commit is the fresh push.
      const tree = api(`repos/${REPO}/git/commits/${pr.head.sha}`).tree.sha;
      const made = JSON.parse(gh(["api", `repos/${REPO}/git/commits`, "--input", "-"], JSON.stringify({ message: "Fresh push before merging", tree, parents: [pr.head.sha] })));
      gh(["api", "-X", "PATCH", `repos/${REPO}/git/refs/heads/${pr.head.ref}`, "-f", `sha=${made.sha}`]);
    }
    const pushed = await until("the new head", () => { const p = api(`repos/${REPO}/pulls/${num}`); return p.head.sha !== pr.head.sha && p.mergeable !== null ? p : null; }, { timeoutSec: 120, everySec: 3 });
    if (pushed.draft) gh(["pr", "ready", String(num), "-R", REPO]);
    gh(["pr", "merge", String(num), "-R", REPO, "--squash"]);
    const merged = api(`repos/${REPO}/pulls/${num}`);
    log(`merged #${num} at ${merged.merged_at}`);
    const audit = await until(
      "the audit",
      () => workflowRuns("factory-audit.yml", merged.merged_at).find((r) => r.status === "completed" && r.event === "push"),
      { timeoutSec: 1800, everySec: 20 },
    );
    await sleep(20_000);
    const doc = data("audit.json");
    const text = JSON.stringify(doc);
    save("L7", {
      checks: { "the audit run is green": audit.conclusion === "success", "the merge reads merged early or ok": /ok_merged_early|merged_early|"ok"/.test(text) },
      measures: { audit: audit.conclusion, "audit took (s)": secs(merged.merged_at, audit.updated_at), verdicts: [...text.matchAll(/"verdict":"([a-z_]+)"/g)].slice(-3).map((m) => m[1]).join(", ") },
      links: [merged.html_url, audit.html_url],
    });
  },

  /** `/retry` while a run is in teardown: the item runs again as soon as that run ends. */
  async "retry-at-teardown"() {
    const n = Number(opt("issue"));
    const id = workItemOf(n).id;
    const running = await until("a run in progress", () => api(`repos/${REPO}/actions/workflows/factory-run.yml/runs?status=in_progress&per_page=20`).workflow_runs.find((r) => (r.display_title ?? "").includes(id)), { timeoutSec: 3600, everySec: 10 });
    const before = new Set((workItemOf(n).item.runs ?? []));
    await until("the run to finish its work", () => { const w = workItemOf(n); const last = w?.item?.runs?.at(-1); return last && data(`live/${last}.json`) === null && data(`runs/${last}.json`) !== null ? last : null; }, { timeoutSec: 5400, everySec: 3 });
    const status = api(`repos/${REPO}/actions/runs/${running.id}`).status;
    const said = reply(n, "/retry");
    const ended = await until("the first run to end", () => { const r = api(`repos/${REPO}/actions/runs/${running.id}`); return r.status === "completed" ? r : null; }, { timeoutSec: 900, everySec: 3 });
    const next = await until("the next run", () => workflowRuns("factory-run.yml", said.created_at).find((r) => r.id !== running.id && (r.display_title ?? "").includes(id)), { timeoutSec: 300, everySec: 3 });
    const from = Date.parse(ended.updated_at) > Date.parse(said.created_at) ? ended.updated_at : said.created_at;
    const started = await until("the next run to leave the queue", () => { const r = api(`repos/${REPO}/actions/runs/${next.id}`); return r.status !== "queued" && r.status !== "pending" ? new Date().toISOString() : null; }, { timeoutSec: 300, everySec: 2 });
    save("L3b", {
      issue: n,
      checks: { "/retry arrived while the run was tearing down": status !== "completed", "dispatched within 30 s of the run ending": secs(from, next.created_at) <= 30 && secs(from, started) <= 60 },
      measures: { "run status at /retry": status, "next run created after end (s)": secs(from, next.created_at), "earlier runs": before.size },
      links: [ended.html_url, next.html_url],
    });
  },

  /** Every step's cost agrees: the proxy's log, the step record, the run record and the activity. */
  async cost() {
    const since = opt("since");
    if (!since) throw new Error("cost needs --since <ISO time>");
    const runs = workflowRuns("factory-run.yml", since).filter((r) => r.status === "completed" && r.conclusion !== "skipped");

    /** What the proxy metered in one Actions run, and the step records of it. */
    const measured = new Map();
    const measure = (id) => {
      if (measured.has(id)) return measured.get(id);
      const dir = mkdtempSync(join(tmpdir(), "bsf-cost-"));
      const names = api(`repos/${REPO}/actions/runs/${id}/artifacts?per_page=100`).artifacts.map((a) => a.name).filter((a) => /usage/i.test(a));
      let proxy = 0;
      let requests = 0;
      for (const name of names) {
        const into = join(dir, name);
        gh(["run", "download", String(id), "-R", REPO, "-n", name, "-D", into]);
        const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
        for (const f of walk(into).filter((p) => /token[-_]usage\.jsonl$/.test(p))) {
          for (const line of readFileSync(f, "utf8").split("\n").filter(Boolean)) {
            const o = JSON.parse(line);
            if (typeof o.ai_credits_this_response === "number") {
              proxy += o.ai_credits_this_response * 0.01;
              requests += 1;
            }
          }
        }
      }
      let files = [];
      try {
        files = api(`repos/${REPO}/contents/steps/${id}?ref=refs/factory/data`);
      } catch (e) {
        // a run with no agent step
        if (!/404/.test(e.message)) throw e;
      }
      const steps = files.map((f) => ({ key: `${id}-${/-(\d+)\.json$/.exec(f.name)[1]}-${f.name.replace(/-\d+\.json$/, "")}`, usd: data(f.path)?.cost_usd ?? 0 }));
      const got = { proxy, requests, steps, stepUsd: steps.reduce((t, s) => t + s.usd, 0) };
      measured.set(id, got);
      return got;
    };

    const rows = [];
    for (const r of runs) {
      const wi = /wi_[0-9A-Z]+/i.exec(r.display_title ?? "")?.[0] ?? null;
      const item = wi ? data(`work-items/${wi}.json`) : null;
      // A run record names the Actions runs it came from only in its activity
      // paths, and its verifier and briefer run in the gates' Actions run. A
      // run still waiting on its gates has none yet: it is the one that
      // started while this Actions run was going.
      const records = (item?.runs ?? []).map((id) => data(`runs/${id}.json`)).filter(Boolean);
      const record =
        records.find((d) => (d.activity ?? []).some((p) => p.startsWith(`activity/${r.id}/`))) ??
        records.find((d) => !d.activity?.length && d.started_at >= r.created_at && d.started_at <= r.updated_at);
      const linked = [...new Set([r.id, ...(record?.activity ?? []).map((p) => Number(p.split("/")[1]))])];
      const parts = linked.map((id) => ({ id, ...measure(id) }));
      const sum = (k) => parts.reduce((t, p) => t + p[k], 0);
      rows.push({ run: r.id, url: r.html_url, work_item: wi, run_record: record?.id ?? null, actions_runs: linked, requests: sum("requests"), proxy_usd: +sum("proxy").toFixed(6), steps_usd: +sum("stepUsd").toFixed(6), run_usd: record ? +record.cost_usd.toFixed(6) : null });
      const x = rows.at(-1);
      log(`${r.id} proxy $${x.proxy_usd.toFixed(4)} steps $${x.steps_usd.toFixed(4)} run ${record ? `$${x.run_usd.toFixed(4)}` : "-"}`);
    }

    // What the budget was charged: how far its total moved at each settle.
    const spentAt = (ref) => Object.values(JSON.parse(gh(["api", "-H", "Accept: application/vnd.github.raw+json", `repos/${REPO}/contents/budget.json?ref=${ref}`])).spent_usd).reduce((t, v) => t + v, 0);
    const head = api(`repos/${REPO}/git/ref/factory/data`).object.sha;
    const commits = [];
    for (let page = 1; ; page += 1) {
      const got = api(`repos/${REPO}/commits?sha=${head}&path=budget.json&since=${since.slice(0, 19)}Z&per_page=100&page=${page}`);
      commits.push(...got);
      if (got.length < 100) break;
    }
    const ids = new Set(measured.keys());
    const steps = new Map([...measured.values()].flatMap((m) => m.steps.map((s) => [s.key, s.usd])));
    const charges = new Map();
    for (const c of commits) {
      const key = /^budget: settle (\S+)$/.exec(c.commit.message.split("\n")[0])?.[1];
      if (!key || !ids.has(Number(key.split("-")[0]))) continue;
      charges.set(key, (charges.get(key) ?? 0) + spentAt(c.sha) - spentAt(c.parents[0].sha));
    }
    const budget = [...new Set([...steps.keys(), ...charges.keys()])].map((key) => ({ key, step_usd: steps.get(key) ?? null, charged_usd: charges.has(key) ? +charges.get(key).toFixed(6) : null }));

    const same = (a, b) => a !== null && b !== null && Math.abs(a - b) <= 0.01;
    const used = rows.filter((r) => r.requests > 0 || r.steps_usd > 0);
    // A comparison with nothing to compare has not passed.
    const all = (list, ok) => list.length > 0 && list.every(ok);
    save("L9", {
      checks: {
        "step records equal the proxy's log to $0.01": all(used, (r) => r.requests > 0 && same(r.proxy_usd, r.steps_usd)),
        "run records equal the step records to $0.01": all(used, (r) => same(r.run_usd, r.steps_usd)),
        "budget charges equal the step records to $0.01": all(budget, (b) => same(b.charged_usd, b.step_usd)),
      },
      measures: {
        runs: used.length,
        charges: budget.length,
        "proxy total ($)": used.reduce((t, r) => t + r.proxy_usd, 0).toFixed(4),
        "step total ($)": used.reduce((t, r) => t + r.steps_usd, 0).toFixed(4),
        "charges that disagree": budget.filter((b) => !same(b.charged_usd, b.step_usd)).map((b) => `${b.key} charged ${b.charged_usd} step ${b.step_usd}`).join("; ") || "none",
        "runs that disagree": used.filter((r) => !same(r.run_usd, r.steps_usd)).map((r) => `${r.run} record ${r.run_usd} steps ${r.steps_usd}`).join("; ") || "none",
      },
      rows,
      budget,
    });
  },

  /** The release's one live proof on a harness: upgrade, picture, one request, doctor. Hard cap 90 minutes. */
  async v1() {
    const began = Date.now();
    const sh = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
    const STAGES = ["V1-upgrade", "V1-picture", "V1-request", "V1-doctor"];
    // Progress is kept in a file after every stage. Without --resume a new run starts clean.
    const progressFile = statePath(OUT);
    let progress = argv.includes("--resume") ? readState(progressFile, REPO) : emptyState(REPO);
    // --issue N picks up a request already filed and agreed (a run that was
    // cut off by hand): the upgrade and picture stages are not repeated or paid again.
    if (opt("issue")) progress = withNote(withFinished(withFinished(progress, "V1-upgrade"), "V1-picture"), "issue", Number(opt("issue")));
    const keep = (key, value) => {
      progress = withNote(progress, key, value);
      writeState(progressFile, progress);
    };
    writeState(progressFile, progress);
    const todo = new Set(stagesToRun(STAGES, progress));
    if (progress.finished.length > 0) log(`resuming: finished ${progress.finished.join(", ")}; still to do ${[...todo].join(", ") || "nothing"}`);
    // A step that fails is recorded with its plain cause and stops the scenario.
    const stage = async (row, fn) => {
      if (!todo.has(row)) return;
      const t = Date.now();
      if (t - began > 90 * 60_000) throw new Error(`${row}: the 90 minute limit passed before this step`);
      let r;
      try {
        r = await fn();
      } catch (e) {
        const cause = String(e.message ?? e).split("\n")[0].slice(0, 300);
        save(row, { checks: { [cause]: false }, measures: { "took (s)": Math.round((Date.now() - t) / 1000) } });
        throw new Error(`${row}: ${cause}`);
      }
      save(row, { ...r, measures: { ...r.measures, "took (s)": Math.round((Date.now() - t) / 1000) } });
      const bad = Object.entries(r.checks).filter(([, v]) => !v).map(([k]) => k);
      if (bad.length > 0) throw new Error(`${row}: ${bad[0]}`);
      progress = withFinished(progress, row);
      writeState(progressFile, progress);
    };
    const limit = setTimeout(() => {
      save("V1-timeout", { checks: { "finished within 90 minutes": false }, measures: {} });
      console.error("V1-timeout: the 90 minute limit passed");
      process.exit(1);
    }, 90 * 60_000);
    const base = gh(["repo", "view", REPO, "--json", "defaultBranchRef", "-q", ".defaultBranchRef.name"]).trim();
    // The clone lives in a folder named in the progress file, so a resumed run finds it again.
    let dir = typeof progress.notes.dir === "string" ? progress.notes.dir : null;
    if (dir === null) {
      dir = join(mkdtempSync(join(tmpdir(), "bsf-v1-")), "harness");
      keep("dir", dir);
    }
    const ensureClone = () => {
      if (!existsSync(join(dir, ".git"))) gh(["repo", "clone", REPO, dir, "--", "--depth=1"]);
    };
    const resume = typeof progress.notes.issue === "number" ? progress.notes.issue : null;
    try {
      await stage("V1-upgrade", async () => {
        let num = typeof progress.notes.upgrade_pr === "number" ? progress.notes.upgrade_pr : null;
        let url = typeof progress.notes.upgrade_url === "string" ? progress.notes.upgrade_url : null;
        ensureClone();
        // The pull request is opened once: a resumed run carries on from it.
        if (num === null) {
          const out = sh("node", [join(process.cwd(), "skill", "scripts", "install-factory.mjs"), "--into", dir], dir);
          const bodyFile = /wrote the upgrade PR body to (.+)/.exec(out)?.[1]?.trim();
          if (!bodyFile) throw new Error("the installer did not say it wrote an upgrade PR body (is this repo already on this release?)");
          const branch = sh("git", ["branch", "--show-current"], dir).trim();
          if (branch === base) throw new Error(`the installer left the clone on ${base} instead of a factory/update branch`);
          sh("git", ["add", "-A"], dir);
          sh("git", ["commit", "-q", "-m", "Upgrade the software factory"], dir);
          sh("git", ["push", "-q", "-u", "origin", branch], dir);
          url = gh(["pr", "create", "-R", REPO, "--base", base, "--head", branch, "--title", "Upgrade the software factory", "--body-file", bodyFile]).trim();
          num = Number(/\/pull\/(\d+)/.exec(url)?.[1]);
          keep("upgrade_pr", num);
          keep("upgrade_url", url);
        }
        log(`upgrade PR ${url}`);
        const checks = await waitChecks(num, { timeoutSec: 1800 });
        const failed = checks.filter((c) => c.conclusion === "failure").map((c) => c.name);
        if (failed.length > 0) throw new Error(`the upgrade pull request has failing checks: ${failed.join(", ")}`);
        if (api(`repos/${REPO}/pulls/${num}`).merged !== true) gh(["pr", "merge", String(num), "-R", REPO, "--squash"]);
        sh("git", ["checkout", "-q", base], dir);
        sh("git", ["pull", "-q", "--ff-only", "origin", base], dir);
        const flows = join(dir, ".github", "workflows");
        const text = (f) => readFileSync(join(flows, f), "utf8");
        // The push workflows that name branches (one, like journeys, runs on every branch on purpose).
        const branchLine = (f) => /^  push:\s*\r?\n\s+branches:\s*(.+)$/m.exec(text(f))?.[1]?.trim() ?? "";
        const pushed = readdirSync(flows).filter((f) => f.startsWith("factory-") && f.endsWith(".yml") && branchLine(f) !== "");
        return {
          checks: {
            "the upgrade pull request had no failed checks": true,
            "some installed workflows run on push": pushed.length > 0,
            [`every push workflow names the default branch (${base})`]: pushed.length > 0 && pushed.every((f) => branchLine(f) === `[${base}]`),
            "no workflow still has the branch placeholder": !readdirSync(flows).some((f) => text(f).includes("__DEFAULT_BRANCH__")),
          },
          measures: { "default branch": base, "push workflows": pushed.join(", ") },
          links: [url],
        };
      });

      await stage("V1-picture", async () => {
        const at = new Date().toISOString();
        await until("the picture dispatch to be accepted", () => {
          try {
            gh(["workflow", "run", "factory-review.yml", "-R", REPO, "--ref", base, "-f", "refresh_picture=true"]);
            return true;
          } catch (e) {
            if (/HTTP 404|HTTP 422/.test(e.message)) return false;
            throw e;
          }
        }, { timeoutSec: 180, everySec: 10 });
        const run = await until("the review run", () => workflowRuns("factory-review.yml", at).find((r) => r.event === "workflow_dispatch"), { timeoutSec: 180, everySec: 5 });
        const done = await until("the review run to finish", () => { const r = api(`repos/${REPO}/actions/runs/${run.id}`); return r.status === "completed" ? r : null; }, { timeoutSec: 3000, everySec: 20 });
        const jobs = api(`repos/${REPO}/actions/runs/${run.id}/jobs?per_page=100`).jobs;
        const job = jobs.find((j) => /picture/i.test(j.name) && !/budget/i.test(j.name));
        const picture = data("context/picture.json");
        const age = picture?.built_at ? secs(picture.built_at, new Date().toISOString()) : null;
        return {
          checks: {
            "the review run finished green": done.conclusion === "success",
            "a picture job ran and passed": job?.conclusion === "success",
            "context/picture.json is on the data ref and parses": picture !== null && picture.schema === "picture/1",
            "the picture was built after the refresh was asked for": !!picture?.built_at && Date.parse(picture.built_at) >= Date.parse(at) - 60_000,
          },
          measures: { "picture built at": picture?.built_at ?? "none", "picture age (s)": age, commit: String(picture?.commit ?? "").slice(0, 7), "run took (s)": secs(done.created_at, done.updated_at) },
          links: [done.html_url],
        };
      });

      await stage("V1-request", async () => {
        let made, body, started;
        if (resume === null) {
          made = fileIssue(
            "[Feature] Show how many customers there are on the dashboard",
            "### What do you want?\n\nOn the dashboard, next to Drafts, I want a line called \"Customers\" with the number of customers in my organisation. It must match the number of different customers on the Invoices page.\n",
          );
          const talk = await toSummary(made.number, made.created_at, ["Just a count on the dashboard, no link and no chart. The label is exactly: Customers. Go with your recommendation for the rest."]);
          body = talk.summary.c.body;
          started = await agree(made.number);
          // Kept now, so a run that stops during the build carries on from this request instead of filing another.
          keep("issue", made.number);
        } else {
          made = api(`repos/${REPO}/issues/${resume}`);
          const summary = messages(resume).filter((m) => m.kind === "summary").pop();
          if (!summary) throw new Error(`#${resume} has no summary to pick up from`);
          body = summary.c.body;
          const wi = workItemOf(resume);
          if (!wi) throw new Error(`#${resume} has no work item: it was never agreed`);
          const run = workflowRuns("factory-run.yml", made.created_at).find((r) => (r.display_title ?? r.name).includes(wi.id));
          started = { workItem: wi.id, runSec: null, run: run?.html_url ?? null };
          log(`picking up #${resume} (${wi.id})`);
        }
        const n = made.number;
        const promises = [...body.matchAll(/^- \[ \] (.+)$/gm)].map((m) => m[1].trim());
        const pr = await greenPr(n);
        const prBody = api(`repos/${REPO}/pulls/${pr.pr}`).body ?? "";
        const one = (t) => t.replace(/\s+/g, " ").trim();
        const section = /### Each promise\n([\s\S]*?)(?:\n### |<\/details>|$)/.exec(prBody)?.[1] ?? "";
        const w = workItemOf(n);
        const stored = data(`reports/${started.workItem}/verifier.json`);
        const answers = stored?.report?.answers ?? [];
        const verdict = answers.length > 0 && answers.every((a) => a.answer === "holds") ? "pass" : answers.some((a) => a.answer === "broken") ? "fail" : "not_checked";
        // The acceptance judge looked at what was made, after the verifier.
        const judged = data(`reports/${started.workItem}/acceptance.json`);
        const judge = judged?.acceptance ?? null;
        return {
          checks: {
            "the summary lists at least two promises": promises.length >= 2,
            "the pull request body leads with '### What changed'": prBody.includes("### What changed"),
            "the pull request lists each promise": prBody.includes("### Each promise"),
            "nothing in the pull request is listed as failed": !/### Failed \(/.test(prBody),
            "the acceptance judge ran, or the pull request says why it was skipped": judge !== null || /acceptance/i.test(prBody),
            "the acceptance judge accepted every surface it looked at": judge === null || (judge.surfaces ?? []).every((x) => x.accept === true),
            "every promise is ticked in the pull request": promises.length > 0 && promises.every((p) => section.includes(`- [x] ${one(p)}`)) && !/^- \[ \]/m.test(section),
            "factory/gates succeeded": pr.gates === "success",
            "no check failed": pr.failed.length === 0,
            "the work item is in review, queued or merged": ["in_review", "queued_to_merge", "merged"].includes(w?.item?.status),
            "the verifier passed every promise": verdict === "pass",
          },
          measures: { issue: n, "work item": started.workItem, "work item status": w?.item?.status, pr: pr.pr, promises: promises.join(" | "), "verifier verdict": verdict, acceptance: judge === null ? "skipped" : (judge.surfaces ?? []).map((x) => `${x.surface}: ${x.accept ? "accepted" : "rejected"}`).join(" | "), "acceptance attempt": judge?.attempt ?? null, "verifier answers": answers.map((a) => `${a.answer}: ${one(a.promise)}`).join(" | "), "run after agree (s)": started.runSec, attempts: pr.attempts },
          links: [made.html_url, started.run, pr.url],
        };
      });

      await stage("V1-doctor", async () => {
        const cli = join(process.cwd(), "runner", "dist", "cli.js");
        if (!existsSync(cli)) throw new Error("runner/dist/cli.js is missing: build the runner first");
        // `bsf doctor --root DIR --repo OWNER/REPO` reads DIR's files and REPO's data ref, so the pulled clone stands in for the harness's own checkout.
        ensureClone();
        sh("git", ["pull", "-q", "--ff-only", "origin", base], dir);
        const r = spawnSync("node", [cli, "doctor", "--root", dir, "--repo", REPO, "--json"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: process.env });
        let report;
        try {
          report = JSON.parse(r.stdout);
        } catch {
          throw new Error(`doctor printed no report (exit ${r.status}): ${String(r.stderr).split("\n")[0]}`);
        }
        const found = report.findings.filter((f) => f.check === "picture");
        const broken = report.findings.filter((f) => f.severity === "broken").map((f) => f.check);
        return {
          checks: {
            "doctor checked the picture": (report.checked ?? []).includes("picture"),
            "the picture check is not broken": found.every((f) => f.severity !== "broken"),
            "doctor found nothing broken": broken.length === 0,
          },
          measures: { "picture finding": found.map((f) => `${f.severity}: ${f.detail}`).join("; ") || "none (the picture is fresh)", "broken checks": broken.join(", ") || "none" },
        };
      });
    } catch (e) {
      console.error(String(e.message ?? e).split("\n")[0]);
      process.exitCode = 1;
    } finally {
      clearTimeout(limit);
    }
  },

  /** A row whose facts were gathered by hand: --row NAME --file JSON. */
  async record() {
    save(opt("row"), JSON.parse(readFileSync(opt("file"), "utf8")));
  },

  /** Add the pull request's outcome to a row; run again until it has one. --row L1|L4 */
  async pr() {
    const row = opt("row");
    const doc = JSON.parse(readFileSync(OUT, "utf8"));
    const r = doc.rows[row];
    const pr = await greenPr(r.issue, { timeoutSec: 560 });
    r.checks["the pull request's gates pass"] = pr.gates === "success" && pr.failed.length === 0;
    if (row === "L4" && r.measures.run_id) {
      const jobs = api(`repos/${REPO}/actions/runs/${r.measures.run_id}/jobs?per_page=100`).jobs;
      r.checks["a reproduce job ran"] = jobs.some((j) => /reproduce/i.test(j.name) && j.conclusion === "success");
    }
    Object.assign(r.measures, { pr: pr.pr, gates: pr.gates, "failed checks": pr.failed.join(", ") || "none" });
    r.links = [...r.links.filter((u) => u !== pr.url), pr.url];
    save(row, r);
  },

  async report() {
    console.log(readFileSync(OUT.replace(/\.json$/, ".md"), "utf8"));
  },
};

const run = scenarios[scenario];
if (!run) {
  console.error(`no scenario ${scenario}`);
  process.exit(2);
}
await run();
