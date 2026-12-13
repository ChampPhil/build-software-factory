import { existsSync, readFileSync, statSync } from "node:fs";
import { activeOf, type GuardrailList } from "../lib/guardrails.js";
import { unallowed, type EgressReport } from "./egress.js";
import { isAbsolute, relative, resolve } from "node:path";

/** The kinds of proof file the evidence record knows. */
export const PROOF_KINDS = ["screenshot", "recording", "capture", "query_result", "log", "report"] as const;

/** One proof file a journey saved: what kind it is and where it is, relative to the walkthrough folder. */
export interface JourneyProof {
  readonly kind: (typeof PROOF_KINDS)[number];
  readonly file: string;
}

/**
 * Outcome recorded for a single user journey exercised by the Stage 2
 * Playwright AI walkthrough during setup boot.
 *
 * Captures the steps the browser agent executed, what it observed in the live
 * UI, the relative path to the captured screenshot, and any failure detail.
 *
 * @property name Short human-readable journey name from the feature map.
 * @property signed_in Whether the journey required an authenticated test session.
 * @property ok True only when the journey completed end-to-end without error.
 * @property steps_taken Ordered list of browser actions performed for this journey.
 * @property observed Plain-English description of the UI state and side effects seen.
 * @property screenshot Relative path (inside the walkthrough artifact dir) to a non-empty screenshot PNG, or null when a journey has no UI.
 * @property proof One proof file of any kind the evidence record knows, for a way that is not proved by a screenshot.
 * @property error Failure diagnosis when `ok` is false, otherwise null.
 */
export interface WalkthroughJourney {
  readonly name: string;
  readonly signed_in: boolean;
  readonly ok: boolean;
  readonly steps_taken: readonly string[];
  readonly observed: string;
  readonly screenshot: string | null;
  readonly proof?: JourneyProof | null;
  readonly error: string | null;
  /**
   * The manifest's `capabilities.not_exercised` item (its `what`, word for
   * word) this journey depends on and so did not drive. Such a journey is
   * reported, not failed: the recipe already says the sandbox does not cover it.
   */
  readonly not_exercised?: string;
}

/**
 * The answer the walkthrough agent gives to one runtime check on one part of the product.
 *
 * @property id The runtime check's id, as the guardrail list names it.
 * @property part The part of the product the check was done on, as the picture names it.
 * @property answer `holds`, `broken`, or `not_checked`.
 * @property seen What the agent did and what it saw, in plain words. For `broken` and `not_checked`, why.
 * @property screenshot Optional relative path to a screenshot of the part while checking it.
 * @property not_exercised The manifest's `capabilities.not_exercised` item (its `what`, word for word) that kept the check from being done.
 */
export interface RuntimeAnswer {
  readonly id: string;
  readonly part: string;
  readonly answer: "holds" | "broken" | "not_checked";
  readonly seen: string;
  readonly screenshot?: string | null;
  readonly not_exercised?: string;
}

/**
 * One runtime check the walkthrough must answer, on one part of the product.
 *
 * @property id The runtime check's id.
 * @property part The part of the product it is done on.
 * @property title A few plain words naming the check.
 * @property steps What to do in the running app.
 * @property must_be_true What must hold afterwards.
 */
export interface ExpectedRuntimeCheck {
  readonly id: string;
  readonly part: string;
  readonly title: string;
  readonly steps: readonly string[];
  readonly must_be_true: readonly string[];
}

/**
 * Every runtime check the walkthrough must answer: each active runtime guardrail, once for each part of the product it covers.
 *
 * list: the guardrail list.
 * Returns one entry per check and part, in the list's order.
 */
export function expectedRuntimeChecks(list: GuardrailList): readonly ExpectedRuntimeCheck[] {
  return activeOf(list)
    .filter((g) => g.kind === "runtime")
    .flatMap((g) =>
      (g.scope ?? []).map((part) => ({ id: g.id, part, title: g.title, steps: g.steps ?? [], must_be_true: g.must_be_true ?? [] })),
    );
}

/**
 * Backend fidelity audit emitted by the Stage 2 setup walkthrough agent so a
 * hollow frontend shell cannot pass Phase 2 while backend services, workers,
 * persistence, or stubs are missing or broken.
 *
 * @property services_verified Backing services confirmed reachable/healthy during the walkthrough.
 * @property backend_mutations_verified End-to-end UI actions verified to persist across reload or API check.
 * @property stubs_exercised Local stateful stubs observed handling real app requests.
 * @property defeatist_gaps Any critical backend gap, skipped service, or unexercised core flow (non-empty fails the gate).
 */
export interface WalkthroughFidelityAudit {
  readonly services_verified: readonly string[];
  readonly backend_mutations_verified: readonly string[];
  readonly stubs_exercised: readonly string[];
  readonly defeatist_gaps: readonly string[];
}

/**
 * Structured report written by the Stage 2 setup walkthrough agent
 * (`setup-walkthrough/1`) after driving every finish-line journey in Chromium.
 *
 * Checked mechanically by `bsf sandbox walkthrough-check` so a blank render,
 * broken auth cookie, console crash, defeatist backend gap, or hallucinated
 * screenshot path fails loudly before setup moves past Phase 2.
 *
 * @property schema Fixed schema tag (`"setup-walkthrough/1"`).
 * @property verdict Overall walkthrough outcome (`"pass"` or `"fail"`).
 * @property summary Plain-English summary of what clicked through and any issues found.
 * @property console_errors Fatal browser console errors or uncaught page errors observed.
 * @property failed_requests Failed app or API network requests observed in Chromium.
 * @property journeys Per-journey outcomes recorded in execution order.
 * @property fidelity_audit Optional backend fidelity verification summary emitted by Stage 2.
 * @property accounted One line per recorded item the gate asked about: what it was, and what the person sees because of it.
 * @property runtime_checks One answer for each runtime check on each part of the product the guardrail list names.
 */
export interface WalkthroughReport {
  readonly schema: "setup-walkthrough/1";
  readonly verdict: "pass" | "fail";
  readonly summary: string;
  readonly console_errors: readonly string[];
  readonly failed_requests: readonly string[];
  readonly journeys: readonly WalkthroughJourney[];
  readonly fidelity_audit?: WalkthroughFidelityAudit;
  readonly accounted?: readonly WalkthroughAccounted[];
  readonly runtime_checks?: readonly RuntimeAnswer[];
}

/**
 * One recorded item the agent has accounted for.
 *
 * @property what The item's key exactly as the gate printed it, so nothing is matched by guesswork.
 * @property seen_by_person What a person using the app sees because of it.
 */
export interface WalkthroughAccounted {
  readonly what: string;
  readonly seen_by_person: string;
}

/**
 * One response the recording pass-through saw, as a line of `requests.jsonl`.
 *
 * @property t When the request started.
 * @property method The HTTP method.
 * @property path The path, with query values removed.
 * @property status The status the app answered with.
 * @property dest The request's `Sec-Fetch-Dest` header, or null.
 * @property bytes Bytes of the response body.
 */
export interface RecordedRequest {
  readonly t?: string;
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly dest: string | null;
  readonly bytes?: number;
  /** Set when the app did not answer at all and the factory's own proxy gave the 502: the app was down or restarting, it did not fail a request. */
  readonly unreachable?: boolean;
}

/**
 * What was recorded outside the agent's hands, which the gate judges the report against.
 *
 * @property requests The app's responses from the request log, or null when there is no log.
 * @property egress What the firewall refused, or null when its log was not read.
 * @property egressAllowed The manifest's `egress` list; a host on it is not asked about.
 * @property egressRefused Hosts the manifest's `egress_refused` already decided stay refused; not asked about either.
 * @property notExercised The manifest's declared `not_exercised` items; repeating one is not a gap.
 */
export interface WalkthroughEvidence {
  readonly requests?: readonly RecordedRequest[] | null;
  readonly egress?: EgressReport | null;
  readonly egressAllowed?: readonly string[];
  readonly egressRefused?: readonly string[];
  readonly notExercised?: readonly string[];
  /** The runtime checks that must each have an answer. None when the list has no runtime check. */
  readonly runtimeChecks?: readonly ExpectedRuntimeCheck[];
  readonly expectedJourneys?: readonly string[];
  /** False when no way of using the product is proved by a screenshot. Absent means true, as a website needs one. */
  readonly screenshotRequired?: boolean;
  /** False when no way of using the product has an address: the request log and the firewall log are then not read. Absent means true. */
  readonly hasAddress?: boolean;
}

/**
 * The key a recorded response is accounted for by: method, path and status.
 *
 * r: the recorded response.
 */
export function requestKey(r: RecordedRequest): string {
  return `${r.method} ${r.path} ${r.status}`;
}

/**
 * The key a refused host is accounted for by.
 *
 * host: the refused host.
 */
export function deniedHostKey(host: string): string {
  return `denied host ${host}`;
}

/**
 * Read the request log, one JSON object per line. Lines that are not a response are skipped.
 *
 * path: the log file.
 * Returns the responses, or null when the file does not exist.
 */
export function readRequestLog(path: string): RecordedRequest[] | null {
  if (!existsSync(path)) return null;
  const out: RecordedRequest[] = [];
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    if (line.trim() === "") continue;
    try {
      const o = JSON.parse(line) as Record<string, unknown>;
      if (typeof o["method"] === "string" && typeof o["path"] === "string" && typeof o["status"] === "number") {
        out.push({ method: o["method"], path: o["path"], status: o["status"], dest: typeof o["dest"] === "string" ? o["dest"] : null, ...(o["status"] === 502 && typeof o["error"] === "string" ? { unreachable: true } : {}) });
      }
    } catch {
      /* a half-written last line */
    }
  }
  return out;
}

/**
 * What the recorded evidence makes the gate ask about.
 *
 * Fatal: any 5xx from the app, and any failed script or stylesheet (the page
 * cannot be what it should be without it). A 502 the factory's own proxy gave
 * because nothing answered (the app was starting or rebuilding) is not a 5xx
 * from the app: it has to be accounted for, and does not fail the walkthrough. To be accounted for: every other
 * distinct method, path and status of 400 or above, every refused host not
 * already in `egress` or decided in `egress_refused`, and every console error the agent reported.
 *
 * evidence: the request log and the firewall's refusals.
 * consoleErrors: the console messages the agent reported, verbatim.
 * Returns fatal keys and keys that need an `accounted` line, each distinct and in order.
 */
export function recordedItems(
  evidence: WalkthroughEvidence,
  consoleErrors: readonly string[],
): { fatal: string[]; toAccount: string[] } {
  const fatal = new Set<string>();
  const toAccount = new Set<string>();
  for (const r of evidence.requests ?? []) {
    if (r.status < 400) continue;
    const key = requestKey(r);
    if (r.unreachable === true) toAccount.add(key);
    else if (r.status >= 500 || r.dest === "script" || r.dest === "style") fatal.add(key);
    else toAccount.add(key);
  }
  if (evidence.egress !== undefined && evidence.egress !== null) {
    for (const d of unallowed(evidence.egress, [...(evidence.egressAllowed ?? []), ...(evidence.egressRefused ?? [])])) toAccount.add(deniedHostKey(d.host));
  }
  for (const c of consoleErrors) toAccount.add(c);
  return { fatal: [...fatal], toAccount: [...toAccount] };
}

/**
 * A report skeleton with every journey named, so the shape is right from the first keystroke.
 *
 * journeys: the journey names on the finish line.
 * runtimeChecks: the runtime checks to answer, one row each.
 * Returns an object to write as `report.json`; every text field says what goes there.
 */
export function walkthroughTemplate(journeys: readonly string[], runtimeChecks: readonly ExpectedRuntimeCheck[] = []): WalkthroughReport & { readonly runtime_checks?: readonly (RuntimeAnswer & Record<string, unknown>)[] } {
  return {
    schema: "setup-walkthrough/1",
    verdict: "fail",
    summary: "FILL IN: what was clicked and what was found",
    console_errors: [],
    failed_requests: [],
    fidelity_audit: { services_verified: [], backend_mutations_verified: [], stubs_exercised: [], defeatist_gaps: [] },
    accounted: [],
    ...(runtimeChecks.length === 0
      ? {}
      : {
          // The check's own words ride along, so the agent sees what to do and what must hold.
          runtime_checks: runtimeChecks.map((c) => ({
            id: c.id,
            part: c.part,
            title: c.title,
            do: c.steps,
            must_be_true: c.must_be_true,
            answer: "not_checked" as const,
            seen: "FILL IN: what you did and what you saw. Answer holds, broken or not_checked.",
          })),
        }),
    journeys: (journeys.length === 0 ? ["FILL IN: journey name"] : journeys).map((name) => ({
      name,
      signed_in: false,
      ok: false,
      steps_taken: ["FILL IN"],
      observed: "FILL IN",
      screenshot: null,
      proof: null,
      error: "FILL IN, or null when the journey passed",
    })),
  };
}

/**
 * Mechanical validation result produced by `validateWalkthroughReport`.
 *
 * Separates structural/evidence failures from the parsed report so callers
 * can both fail CI with exact diagnostics and display what journeys ran.
 *
 * @property ok True only when the report is valid, passed, has zero fatal errors, and every UI screenshot exists on disk.
 * @property errors Ordered list of human-readable failure reasons (empty when `ok` is true).
 * @property report Parsed report when the input matched the `setup-walkthrough/1` shape, otherwise null.
 */
export interface WalkthroughCheckResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly report: WalkthroughReport | null;
  /**
   * What the walkthrough noticed beyond its journeys: the backend fidelity
   * audit's gaps. Reported beside the verdict and never part of it, because
   * the verdict judges the journeys as written; a gap the journeys did not ask
   * about flipped verdicts between boots with nothing in the app changed.
   */
  readonly advisories?: readonly string[];
}

/**
 * Resolve `rel` safely inside `baseDir`, returning null if the path escapes
 * `baseDir` (via `..` or absolute paths).
 *
 * @param baseDir Root artifact directory containing walkthrough screenshots.
 * @param rel Relative screenshot path reported by the walkthrough agent.
 * @returns Resolved absolute path strictly inside `baseDir`, or null if unsafe.
 */
function safeArtifactPath(baseDir: string, rel: string): string | null {
  if (rel.trim() === "" || isAbsolute(rel)) return null;
  const base = resolve(baseDir);
  const full = resolve(base, rel);
  const diff = relative(base, full);
  if (diff === "" || diff.startsWith("..") || isAbsolute(diff)) return null;
  return full;
}

/**
 * Narrow an unknown value into a string array, returning null when any element
 * is not a string.
 *
 * @param value Candidate JSON value expected to be a list of strings.
 * @returns Normalized string array, or null if malformed.
 */
function asStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    out.push(item);
  }
  return out;
}

/**
 * Validate a parsed Stage 2 setup walkthrough report and verify that every
 * declared journey passed with real, non-empty screenshots on disk.
 *
 * Rejects missing/malformed reports, `verdict !== "pass"`, empty journey lists,
 * any failed journey, fatal browser console errors, path-traversal screenshot
 * strings, and missing or zero-byte screenshot files.
 *
 * @param raw Parsed JSON value read from the walkthrough report file.
 * @param artifactDir Directory where the walkthrough agent saved its screenshots.
 * @returns Structured `WalkthroughCheckResult` with `ok`, `errors`, and parsed `report`.
 */
export function validateWalkthroughReport(raw: unknown, artifactDir: string, evidence: WalkthroughEvidence = {}): WalkthroughCheckResult {
  const errors: string[] = [];
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: ["walkthrough report must be a JSON object"], report: null };
  }
  const doc = raw as Record<string, unknown>;
  if (doc["schema"] !== "setup-walkthrough/1") {
    errors.push(`expected schema "setup-walkthrough/1", got ${JSON.stringify(doc["schema"])}`);
  }
  const verdict = doc["verdict"];
  if (verdict !== "pass" && verdict !== "fail") {
    errors.push(`verdict must be "pass" or "fail", got ${JSON.stringify(verdict)}`);
  }
  const summary = doc["summary"];
  if (typeof summary !== "string" || summary.trim() === "") {
    errors.push("summary must be a non-empty string");
  }
  const consoleErrors = asStringArray(doc["console_errors"]);
  if (consoleErrors === null) {
    errors.push("console_errors must be an array of strings");
  }
  const failedRequests = asStringArray(doc["failed_requests"]);
  if (failedRequests === null) {
    errors.push("failed_requests must be an array of strings");
  }
  const rawJourneys = doc["journeys"];
  const journeys: WalkthroughJourney[] = [];
  if (!Array.isArray(rawJourneys) || rawJourneys.length === 0) {
    errors.push("journeys must be a non-empty array");
  } else {
    rawJourneys.forEach((entry, index) => {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        errors.push(`journeys[${index}] must be an object`);
        return;
      }
      const j = entry as Record<string, unknown>;
      const name = typeof j["name"] === "string" && j["name"].trim() !== "" ? j["name"].trim() : null;
      const signedIn = typeof j["signed_in"] === "boolean" ? j["signed_in"] : null;
      const ok = typeof j["ok"] === "boolean" ? j["ok"] : null;
      const stepsTaken = asStringArray(j["steps_taken"]);
      const observed = typeof j["observed"] === "string" ? j["observed"].trim() : null;
      const screenshot =
        j["screenshot"] === null || typeof j["screenshot"] === "string" ? j["screenshot"] : undefined;
      const rawProof = j["proof"];
      const proofOk =
        rawProof === undefined || rawProof === null ||
        (typeof rawProof === "object" && !Array.isArray(rawProof) &&
          (PROOF_KINDS as readonly unknown[]).includes((rawProof as Record<string, unknown>)["kind"]) &&
          typeof (rawProof as Record<string, unknown>)["file"] === "string" && ((rawProof as Record<string, unknown>)["file"] as string).trim() !== "");
      const proof: JourneyProof | null = proofOk && rawProof !== undefined && rawProof !== null ? (rawProof as JourneyProof) : null;
      const error = j["error"] === null || typeof j["error"] === "string" ? j["error"] : undefined;
      const notExercised = j["not_exercised"];
      if (notExercised !== undefined && notExercised !== null && (typeof notExercised !== "string" || notExercised.trim() === "")) {
        errors.push(`journeys[${index}].not_exercised must be the manifest's not_exercised "what", word for word, when present`);
      }

      if (name === null) errors.push(`journeys[${index}].name must be a non-empty string`);
      if (signedIn === null) errors.push(`journeys[${index}].signed_in must be a boolean`);
      if (ok === null) errors.push(`journeys[${index}].ok must be a boolean`);
      if (stepsTaken === null || stepsTaken.length === 0) {
        errors.push(`journeys[${index}].steps_taken must be a non-empty array of strings`);
      }
      if (observed === null || observed === "") {
        errors.push(`journeys[${index}].observed must be a non-empty string`);
      }
      if (screenshot === undefined) {
        errors.push(`journeys[${index}].screenshot must be a relative path string or null`);
      }
      if (!proofOk) {
        errors.push(`journeys[${index}].proof must be null, or {"kind": one of ${PROOF_KINDS.join(", ")}, "file": a relative path}`);
      }
      if (error === undefined) {
        errors.push(`journeys[${index}].error must be a string or null`);
      }
      if (
        name !== null &&
        signedIn !== null &&
        ok !== null &&
        stepsTaken !== null &&
        stepsTaken.length > 0 &&
        observed !== null &&
        observed !== "" &&
        screenshot !== undefined &&
        proofOk &&
        error !== undefined
      ) {
        journeys.push({
          name,
          signed_in: signedIn,
          ok,
          steps_taken: stepsTaken,
          observed,
          screenshot,
          ...(proof === null ? {} : { proof }),
          error,
          ...(typeof notExercised === "string" && notExercised.trim() !== "" ? { not_exercised: notExercised.trim() } : {}),
        });
      }
    });
  }

  const accounted: WalkthroughAccounted[] = [];
  if (doc["accounted"] !== undefined) {
    const rawAccounted = doc["accounted"];
    if (!Array.isArray(rawAccounted)) {
      errors.push("accounted must be an array of {what, seen_by_person} objects");
    } else {
      rawAccounted.forEach((entry, index) => {
        const a = entry !== null && typeof entry === "object" && !Array.isArray(entry) ? (entry as Record<string, unknown>) : null;
        const what = a !== null && typeof a["what"] === "string" && a["what"].trim() !== "" ? a["what"] : null;
        const seen = a !== null && typeof a["seen_by_person"] === "string" && a["seen_by_person"].trim() !== "" ? a["seen_by_person"] : null;
        if (what === null || seen === null) {
          errors.push(`accounted[${index}] must be an object with a non-empty string "what" and a non-empty string "seen_by_person"`);
        } else {
          accounted.push({ what, seen_by_person: seen });
        }
      });
    }
  }

  let fidelityAudit: WalkthroughFidelityAudit | undefined;
  if (doc["fidelity_audit"] !== undefined) {
    const rawAudit = doc["fidelity_audit"];
    if (rawAudit === null || typeof rawAudit !== "object" || Array.isArray(rawAudit)) {
      errors.push("fidelity_audit must be an object when present");
    } else {
      const a = rawAudit as Record<string, unknown>;
      const servicesVerified = asStringArray(a["services_verified"]);
      const backendMutationsVerified = asStringArray(a["backend_mutations_verified"]);
      const stubsExercised = asStringArray(a["stubs_exercised"]);
      const defeatistGaps = asStringArray(a["defeatist_gaps"]);
      if (servicesVerified === null) errors.push("fidelity_audit.services_verified must be an array of strings");
      if (backendMutationsVerified === null) errors.push("fidelity_audit.backend_mutations_verified must be an array of strings");
      if (stubsExercised === null) errors.push("fidelity_audit.stubs_exercised must be an array of strings");
      if (defeatistGaps === null) errors.push("fidelity_audit.defeatist_gaps must be an array of strings");
      if (
        servicesVerified !== null &&
        backendMutationsVerified !== null &&
        stubsExercised !== null &&
        defeatistGaps !== null
      ) {
        fidelityAudit = {
          services_verified: servicesVerified,
          backend_mutations_verified: backendMutationsVerified,
          stubs_exercised: stubsExercised,
          defeatist_gaps: defeatistGaps,
        };
      }
    }
  }

  const runtimeAnswers: RuntimeAnswer[] = [];
  if (doc["runtime_checks"] !== undefined) {
    const rawRuntime = doc["runtime_checks"];
    if (!Array.isArray(rawRuntime)) {
      errors.push("runtime_checks must be an array of answers");
    } else {
      rawRuntime.forEach((entry, index) => {
        const a = entry !== null && typeof entry === "object" && !Array.isArray(entry) ? (entry as Record<string, unknown>) : null;
        const id = a !== null && typeof a["id"] === "string" && a["id"].trim() !== "" ? a["id"].trim() : null;
        const part = a !== null && typeof a["part"] === "string" && a["part"].trim() !== "" ? a["part"].trim() : null;
        const answer = a !== null && (a["answer"] === "holds" || a["answer"] === "broken" || a["answer"] === "not_checked") ? a["answer"] : null;
        const seen = a !== null && typeof a["seen"] === "string" ? a["seen"].trim() : null;
        const shot = a === null ? undefined : a["screenshot"] === undefined || a["screenshot"] === null || typeof a["screenshot"] === "string" ? a["screenshot"] : false;
        const excuse = a === null ? undefined : a["not_exercised"];
        if (id === null || part === null || answer === null || seen === null || shot === false) {
          errors.push(`runtime_checks[${index}] must have an "id", a "part", an "answer" of holds, broken or not_checked, a "seen" text, and a screenshot path or nothing`);
          return;
        }
        if (excuse !== undefined && excuse !== null && (typeof excuse !== "string" || excuse.trim() === "")) {
          errors.push(`runtime_checks[${index}].not_exercised must be the manifest's not_exercised "what", word for word, when present`);
          return;
        }
        runtimeAnswers.push({
          id, part, answer, seen,
          ...(typeof shot === "string" ? { screenshot: shot } : {}),
          ...(typeof excuse === "string" ? { not_exercised: excuse.trim() } : {}),
        });
      });
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors, report: null };
  }

  const report: WalkthroughReport = {
    schema: "setup-walkthrough/1",
    verdict: verdict as "pass" | "fail",
    summary: (summary as string).trim(),
    console_errors: consoleErrors!,
    failed_requests: failedRequests!,
    journeys,
    ...(fidelityAudit === undefined ? {} : { fidelity_audit: fidelityAudit }),
    ...(doc["accounted"] === undefined ? {} : { accounted }),
    ...(doc["runtime_checks"] === undefined ? {} : { runtime_checks: runtimeAnswers }),
  };

  if (report.verdict !== "pass") {
    errors.push(`walkthrough verdict was "fail": ${report.summary}`);
  }
  // What was recorded outside the agent's hands decides; the agent's own
  // lists are checked against it. A console error is the agent's to report,
  // since only the browser sees it, and like a recorded failure it needs a
  // line saying what the person sees; it is not fatal by being listed.
  // A product with no address has no request log and no firewall log to read.
  const recorded = evidence.hasAddress === false ? { ...evidence, requests: null, egress: null } : evidence;
  const { fatal, toAccount } = recordedItems(recorded, report.console_errors);
  for (const key of fatal) {
    errors.push(`the app failed a request the page needs (from the request log): ${key}`);
  }
  const said = new Set(accounted.map((a) => a.what));
  for (const key of toAccount) {
    if (!said.has(key)) errors.push(`not accounted for: ${key} — add {"what": ${JSON.stringify(key)}, "seen_by_person": "..."} to accounted`);
  }
  // A declared not_exercised item repeated as a gap is not a new gap.
  const declared = (evidence.notExercised ?? []).map((n) => n.trim().toLowerCase()).filter((n) => n !== "");
  const gaps = (report.fidelity_audit?.defeatist_gaps ?? []).filter((g) => !declared.some((d) => g.toLowerCase().includes(d)));
  const advisories: string[] = gaps.length > 0 ? [`fidelity audit found backend/sandbox gap(s) (${gaps.length}): ${gaps.join(" | ")}`] : [];
  const declaredWhat = new Map((evidence.notExercised ?? []).map((n) => [n.trim().toLowerCase(), n.trim()]));
  let validScreenshots = 0;
  let validProofs = 0;
  for (const j of report.journeys) {
    if (j.not_exercised !== undefined) {
      // Only what the recipe declares: an agent cannot excuse a failure by naming its own reason.
      if (!declaredWhat.has(j.not_exercised.toLowerCase())) {
        errors.push(
          `journey "${j.name}" says it depends on "${j.not_exercised}", which the manifest's capabilities.not_exercised does not declare` +
            (declaredWhat.size > 0 ? ` (it declares: ${[...declaredWhat.values()].join("; ")})` : ""),
        );
      } else if (!j.ok) {
        advisories.push(`journey "${j.name}" was not exercised: the recipe declares "${declaredWhat.get(j.not_exercised.toLowerCase()) ?? ""}" not exercised`);
      }
    } else if (!j.ok) {
      errors.push(`journey "${j.name}" failed: ${j.error ?? j.observed}`);
    }
    if (j.proof !== undefined && j.proof !== null) {
      const full = safeArtifactPath(artifactDir, j.proof.file);
      if (full === null) {
        errors.push(`journey "${j.name}" proof file path escapes the folder: ${j.proof.file}`);
      } else if (!existsSync(full)) {
        errors.push(`journey "${j.name}" proof file not found: ${j.proof.file}`);
      } else if (!statSync(full).isFile() || statSync(full).size === 0) {
        errors.push(`journey "${j.name}" proof file is empty: ${j.proof.file}`);
      } else {
        validProofs += 1;
        if (j.proof.kind === "screenshot") validScreenshots += 1;
      }
    }
    if (j.screenshot !== null) {
      const full = safeArtifactPath(artifactDir, j.screenshot);
      if (full === null) {
        errors.push(`journey "${j.name}" screenshot path escapes artifact dir: ${j.screenshot}`);
      } else if (!existsSync(full)) {
        errors.push(`journey "${j.name}" screenshot file not found: ${j.screenshot}`);
      } else {
        const st = statSync(full);
        if (!st.isFile() || st.size === 0) {
          errors.push(`journey "${j.name}" screenshot file is empty: ${j.screenshot}`);
        } else {
          validScreenshots += 1;
          validProofs += 1;
        }
      }
    }
  }
  // Every runtime check on every part it covers needs an answer, and the
  // private copy is not finished until each one holds. A check the recipe
  // declares it cannot do is reported, as a journey is, and never excused otherwise.
  const counted = new Set(journeys.map((journey) => journey.name));
  if (counted.size !== journeys.length) errors.push("Each journey must appear only once.");
  for (const name of evidence.expectedJourneys ?? []) {
    if (!counted.has(name)) errors.push("The report did not check this journey: " + name);
  }
  for (const want of evidence.runtimeChecks ?? []) {
    const label = `runtime check "${want.title}" on "${want.part}"`;
    const got = report.runtime_checks?.find((r) => r.id === want.id && r.part === want.part);
    if (got === undefined) {
      errors.push(`${label} has no answer: add {"id": ${JSON.stringify(want.id)}, "part": ${JSON.stringify(want.part)}, "answer": "holds" | "broken" | "not_checked", "seen": "..."} to runtime_checks`);
    } else if (got.answer === "broken") {
      errors.push(`${label} is broken: ${got.seen === "" ? "no reason given" : got.seen}`);
    } else if (got.answer === "not_checked") {
      if (got.not_exercised !== undefined && declaredWhat.has(got.not_exercised.toLowerCase())) {
        advisories.push(`${label} was not checked: the recipe declares "${declaredWhat.get(got.not_exercised.toLowerCase()) ?? ""}" not exercised`);
      } else {
        errors.push(`${label} was not checked: ${got.seen === "" ? "no reason given" : got.seen}`);
      }
    } else if (got.seen === "") {
      errors.push(`${label} says it holds but does not say what was done and seen`);
    }
    if (got?.screenshot !== undefined && got.screenshot !== null) {
      const full = safeArtifactPath(artifactDir, got.screenshot);
      if (full === null || !existsSync(full) || !statSync(full).isFile() || statSync(full).size === 0) {
        errors.push(`${label}: the screenshot ${got.screenshot} is missing or empty`);
      }
    }
  }
  if (evidence.screenshotRequired === false) {
    if (validProofs === 0) errors.push("walkthrough recorded no proof file on disk: save one file that shows what the product did (a screenshot, a recording, a capture, a query result, a log or a report)");
  } else if (validScreenshots === 0) {
    errors.push("walkthrough recorded zero valid screenshot files on disk");
  }
  if (!report.journeys.some((j) => j.ok)) {
    errors.push("no journey was exercised and passed: a walkthrough that drove nothing proves nothing");
  }

  return { ok: errors.length === 0, errors, report, ...(advisories.length > 0 ? { advisories } : {}) };
}

/**
 * Load a walkthrough report file from disk and run `validateWalkthroughReport`
 * against `artifactDir`.
 *
 * Converts missing files and JSON syntax errors into clean validation failures
 * instead of unhandled exceptions so CI logs show actionable root causes.
 *
 * @param reportFile Path to the `report.json` written by the walkthrough agent.
 * @param artifactDir Directory holding the walkthrough's screenshots.
 * @param evidence What was recorded outside the agent's hands: the request log and the firewall's refusals.
 * @returns Structured `WalkthroughCheckResult` for CLI output and exit status.
 */
export function checkWalkthroughFile(reportFile: string, artifactDir: string, evidence: WalkthroughEvidence = {}): WalkthroughCheckResult {
  if (!existsSync(reportFile)) {
    return {
      ok: false,
      errors: [`walkthrough report not found at ${reportFile} — the Playwright walkthrough agent did not finish writing report.json`],
      report: null,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(reportFile, "utf8")) as unknown;
  } catch (err) {
    return {
      ok: false,
      errors: [`walkthrough report at ${reportFile} is not valid JSON: ${(err as Error).message}`],
      report: null,
    };
  }
  return validateWalkthroughReport(parsed, artifactDir, evidence);
}

/**
 * Format a `WalkthroughCheckResult` into a concise human- and agent-readable
 * summary for CI logs.
 *
 * Includes per-journey pass/fail lines on success, or bulleted failure reasons
 * plus any recorded failed requests on failure.
 *
 * @param result Validation result returned by `checkWalkthroughFile` or `validateWalkthroughReport`.
 * @returns Multi-line formatted summary string ready for stdout or stderr.
 */
export function formatWalkthroughResult(result: WalkthroughCheckResult): string {
  if (result.ok && result.report !== null) {
    const lines = [
      `walkthrough passed: ${result.report.journeys.length} journey(s) verified — ${result.report.summary}`,
      ...result.report.journeys.map((j) => `  [ok] ${j.name} (${j.screenshot ?? j.proof?.file ?? "no proof file"}): ${j.observed}`),
      ...(result.report.runtime_checks ?? []).map((r) => `  [${r.answer}] runtime check ${r.id} on ${r.part}: ${r.seen}`),
      ...(result.advisories ?? []).map((a) => `  noticed (does not decide the verdict): ${a}`),
    ];
    return lines.join("\n");
  }
  const lines = [
    `walkthrough failed (${result.errors.length} issue(s)):`,
    ...result.errors.map((e) => `  - ${e}`),
  ];
  if (result.report !== null && result.report.failed_requests.length > 0) {
    lines.push(`failed requests (${result.report.failed_requests.length}):`);
    for (const req of result.report.failed_requests.slice(0, 10)) {
      lines.push(`  - ${req}`);
    }
  }
  return lines.join("\n");
}
