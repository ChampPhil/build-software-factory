import { DiskLoader, loadPolicy } from "../lib/config.js";
import { validate } from "../lib/schema.js";
import { plainErrors } from "../lib/plain-errors.js";
import { specProblems, type SpecGateInput, type SpecLike } from "./spec-gate.js";

/**
 * What the spec gate checks against: the default branch's policy, and the
 * checkout the spec was researched in.
 *
 * @param pipeline - the work item's pipeline; product work when none is given
 */
export async function specGateFor(pipeline: string | undefined): Promise<Omit<SpecGateInput, "spec">> {
  // No stand-in policy: a policy that is missing or cannot be read stops the check, so the gate never
  // judges a spec against a protected-paths list the repository did not write.
  const policy = await loadPolicy(new DiskLoader(process.cwd()));
  const which = pipeline ?? "product_work";
  return {
    root: process.env["GITHUB_WORKSPACE"] ?? process.cwd(),
    protectedPaths: policy.paths.protected,
    pipelineExclusions: policy.protected_files?.exclude[which] ?? [],
    ...(policy.protected_files?.policy === undefined ? {} : { protectedFilesPolicy: policy.protected_files.policy }),
    pipeline: which,
  };
}

/**
 * Everything the spec gate would refuse a spec for, in plain words.
 *
 * The shape comes first: `write-spec` stores the spec on the work item, whose
 * schema allows exactly the documented fields. An agent that passed the gate
 * but added a field lost the run at the store step. Then the gate's own rules.
 * `bsf spec check`, `bsf check` and `bsf write-spec` all use this one function.
 *
 * @param spec - the parsed spec
 * @param pipeline - the work item's pipeline
 */
export async function specCheckProblems(spec: SpecLike, pipeline: string | undefined): Promise<readonly string[]> {
  // `promises` is written in the spec file but stored on the work item, not in its spec (`writeSpec`
  // moves them), so the stored shape is checked without them. Their length is checked below, with the rest.
  const { promises: _written, ...stored } = spec;
  const stub = {
    schema: "work-item/1",
    id: "wi_00000000000000000000000000",
    created_at: "2000-01-01T00:00:00Z",
    source: { kind: "dashboard", actor: "check" },
    trigger_class: "request",
    pipeline: "product_work",
    title: "check",
    body: "",
    priority: "normal",
    fingerprint: `sha256:${"0".repeat(64)}`,
    status: "running",
    runs: [],
    pr: null,
    parent: null,
    related: [],
    spec: stored,
  };
  const shape = validate("work-item", stub);
  const shapeProblems = shape.ok
    ? []
    : plainErrors(
        shape.errors.filter((e) => e.path.startsWith("/spec") && !/must be null|must match exactly one schema/.test(e.message)),
        stub,
      );
  return [...shapeProblems, ...specProblems({ ...(await specGateFor(pipeline)), spec })];
}
