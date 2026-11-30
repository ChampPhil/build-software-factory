import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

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
 * @property error Failure diagnosis when `ok` is false, otherwise null.
 */
export interface WalkthroughJourney {
  readonly name: string;
  readonly signed_in: boolean;
  readonly ok: boolean;
  readonly steps_taken: readonly string[];
  readonly observed: string;
  readonly screenshot: string | null;
  readonly error: string | null;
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
 */
export interface WalkthroughReport {
  readonly schema: "setup-walkthrough/1";
  readonly verdict: "pass" | "fail";
  readonly summary: string;
  readonly console_errors: readonly string[];
  readonly failed_requests: readonly string[];
  readonly journeys: readonly WalkthroughJourney[];
  readonly fidelity_audit?: WalkthroughFidelityAudit;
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
export function validateWalkthroughReport(raw: unknown, artifactDir: string): WalkthroughCheckResult {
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
      const error = j["error"] === null || typeof j["error"] === "string" ? j["error"] : undefined;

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
        error !== undefined
      ) {
        journeys.push({
          name,
          signed_in: signedIn,
          ok,
          steps_taken: stepsTaken,
          observed,
          screenshot,
          error,
        });
      }
    });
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
  };

  if (report.verdict !== "pass") {
    errors.push(`walkthrough verdict was "fail": ${report.summary}`);
  }
  if (report.console_errors.length > 0) {
    errors.push(`fatal browser console errors (${report.console_errors.length}): ${report.console_errors.slice(0, 5).join(" | ")}`);
  }
  if (report.fidelity_audit !== undefined && report.fidelity_audit.defeatist_gaps.length > 0) {
    errors.push(
      `fidelity audit found backend/sandbox gap(s) (${report.fidelity_audit.defeatist_gaps.length}): ${report.fidelity_audit.defeatist_gaps.join(" | ")}`,
    );
  }
  let validScreenshots = 0;
  for (const j of report.journeys) {
    if (!j.ok) {
      errors.push(`journey "${j.name}" failed: ${j.error ?? j.observed}`);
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
        }
      }
    }
  }
  if (validScreenshots === 0) {
    errors.push("walkthrough recorded zero valid screenshot files on disk");
  }

  return { ok: errors.length === 0, errors, report };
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
 * @returns Structured `WalkthroughCheckResult` for CLI output and exit status.
 */
export function checkWalkthroughFile(reportFile: string, artifactDir: string): WalkthroughCheckResult {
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
  return validateWalkthroughReport(parsed, artifactDir);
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
      ...result.report.journeys.map((j) => `  [ok] ${j.name} (${j.screenshot ?? "no screenshot"}): ${j.observed}`),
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
