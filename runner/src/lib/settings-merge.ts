import { isMap, isScalar, isSeq, parse as parseYaml, parseDocument } from "yaml";
import { CATALOGUE } from "./settings.js";
import { STAND_INS } from "./models.js";
import { PAST_DEFAULTS, PAST_POLICY_PATHS, type PastDefaults } from "./past-defaults.js";

/**
 * Moving an installed settings file to a new release's defaults, without
 * touching anything the owner chose.
 *
 * The rule for each setting, one at a time:
 *   - the file has no such setting yet: it gets the new default;
 *   - the file's value is already the new default: nothing to do;
 *   - the file's value is one the factory itself once shipped as the default
 *     for that setting: the owner never chose it, so it moves to the new one;
 *   - any other value is the owner's choice: it stays, and is reported, so the
 *     owner sees what was left alone and what the new default would have been.
 *
 * Nothing here reads a file or the network. The caller gives it text and gets
 * text back, which is what makes it testable on any setting.
 */

/** A setting that followed the new default. */
export interface MovedSetting {
  readonly path: string;
  readonly label: string;
  readonly was: unknown;
  readonly now: unknown;
}

/** A setting the owner chose, left as it is. */
export interface KeptSetting {
  readonly path: string;
  readonly label: string;
  readonly value: unknown;
  readonly newDefault: unknown;
}

/** A setting the file did not have, now written. */
export interface AddedSetting {
  readonly path: string;
  readonly label: string;
  readonly value: unknown;
}

export interface SettingsMerge {
  /** The new file's text. Equal to the installed text when nothing changed. */
  readonly text: string;
  readonly moved: readonly MovedSetting[];
  readonly kept: readonly KeptSetting[];
  readonly added: readonly AddedSetting[];
  /** Set when a file could not be read, in plain words; the text is then the installed text, untouched. */
  readonly problem?: string;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Every setting in a parsed document, as dotted path and value. A list or a single value is one setting. */
function leaves(value: unknown, prefix: string, out: Map<string, unknown>): void {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) leaves(v, prefix === "" ? k : `${prefix}.${k}`, out);
  } else {
    out.set(prefix, value);
  }
}

/** A setting's name as a person would say it: "verifier model", "monthly budget". */
export function settingLabel(path: string): string {
  const known = CATALOGUE.settings.find((s) => s.path === path);
  if (known !== undefined) return known.label.toLowerCase();
  const parts = path.split(".");
  if (parts[0] === "models" && parts.length === 2) return `${parts[1]!.replace(/_/g, " ")} model`;
  return parts.join(" ").replace(/_/g, " ");
}

/** A value as a person would read it in a sentence. */
export function showValue(v: unknown): string {
  if (v === null || v === undefined) return "not set";
  if (typeof v === "boolean") return v ? "on" : "off";
  return typeof v === "string" || typeof v === "number" ? String(v) : JSON.stringify(v);
}

/** A scalar written the way the rest of the file is: plain when it reads as itself, quoted when it would not. */
function scalarText(v: unknown): string {
  if (typeof v === "string") return /^[A-Za-z][A-Za-z0-9_./-]*$/.test(v) && !/^(true|false|null|yes|no|on|off)$/i.test(v) ? v : JSON.stringify(v);
  return String(v);
}

/**
 * Bring an installed `factory.yaml` to a release's defaults.
 *
 * installed: the repository's current text.
 * defaults: the release's template text.
 * past: every default ever shipped, by setting (see past-defaults.ts).
 */
export function mergeSettings(installed: string, defaults: string, past: PastDefaults = PAST_DEFAULTS): SettingsMerge {
  const nothing = (problem: string): SettingsMerge => ({ text: installed, moved: [], kept: [], added: [], problem });
  const doc = parseDocument(installed);
  if (doc.errors.length > 0 || !isMap(doc.contents)) return nothing("The settings file in your repository could not be read, so it was left as it is.");
  let wanted: unknown;
  try {
    wanted = parseYaml(defaults);
  } catch {
    return nothing("The release's settings could not be read, so your settings file was left as it is.");
  }
  const want = new Map<string, unknown>();
  leaves(wanted, "", want);

  const moved: MovedSetting[] = [];
  const kept: KeptSetting[] = [];
  const missing: string[] = [];
  const edits: { from: number; to: number; text: string }[] = [];
  let rewrite = false;
  // These settings have no meaning in the rewritten factory. Removing them
  // during the update keeps the definition valid and the monthly cap intact.
  const retired = new Map<string, unknown>();
  for (const path of ["budget.shares", "models.acceptance", "models.guardrail_finder", "models.triage", "models.spec"]) {
    const keys = path.split(".");
    if (!doc.hasIn(keys) || want.has(path) || [...want.keys()].some((key) => key.startsWith(`${path}.`))) continue;
    retired.set(path, doc.getIn(keys));
    doc.deleteIn(keys);
    rewrite = true;
  }
  // What each setting holds once this is done, for a new setting that borrows another's.
  const final = new Map<string, unknown>();

  for (const [path, newValue] of want) {
    if (path === "") continue;
    const keys = path.split(".");
    const node = doc.getIn(keys, true);
    if (node === undefined) {
      missing.push(path);
      continue;
    }
    if (!isScalar(node)) {
      // The file holds a block where the release has a single value. That is the owner's shape, not a default.
      kept.push({ path, label: settingLabel(path), value: "(a block of settings)", newDefault: newValue });
      continue;
    }
    const has = node.value;
    final.set(path, has);
    if (same(has, newValue)) continue;
    const shipped = past[path] ?? [];
    if (shipped.some((p) => same(p, has))) {
      moved.push({ path, label: settingLabel(path), was: has, now: newValue });
      final.set(path, newValue);
      if (node.range !== undefined && node.range !== null) edits.push({ from: node.range[0], to: node.range[1], text: scalarText(newValue) });
      else rewrite = true;
      doc.setIn(keys, newValue);
      continue;
    }
    // A setting whose release default is "not set" has no default to follow: the value is the repository's own.
    if (newValue === null) continue;
    kept.push({ path, label: settingLabel(path), value: has, newDefault: newValue });
  }

  const added: AddedSetting[] = [];
  for (const path of missing) {
    let value = want.get(path);
    // A role a release added borrows the model its owner already chose for the role it grew out of.
    // That is what the runner does until the file names one, so writing the default now must not undo it.
    const parts = path.split(".");
    if (parts[0] === "models" && parts.length === 2) {
      let stand = STAND_INS[parts[1]!];
      while (stand !== undefined) {
        const chosen = kept.find((k) => k.path === `models.${stand}`);
        if (chosen !== undefined) {
          value = chosen.value;
          break;
        }
        const oldPath = "models." + stand;
        const old = retired.get(oldPath);
        if (typeof old === "string" && !(past[oldPath] ?? []).some((defaultValue) => same(defaultValue, old))) {
          value = old;
          break;
        }
        stand = STAND_INS[stand];
      }
    }
    added.push({ path, label: settingLabel(path), value });
    final.set(path, value);
    doc.setIn(path.split("."), value);
    rewrite = true;
  }

  let text = installed;
  if (rewrite) {
    text = doc.toString({ lineWidth: 0 });
  } else if (edits.length > 0) {
    for (const e of edits.sort((a, b) => b.from - a.from)) text = text.slice(0, e.from) + e.text + text.slice(e.to);
  }
  return { text, moved, kept, added };
}

/** A line of a pull request about one setting the merge did not move. */
export function keptLine(k: KeptSetting): string {
  return `kept your choice: ${k.label} = ${showValue(k.value)}; the new default is ${showValue(k.newDefault)}`;
}

/** A line about one setting that followed the new default. */
export function movedLine(m: MovedSetting): string {
  return `${m.label} was ${showValue(m.was)}, which was only the old default; it is now ${showValue(m.now)}`;
}

/* ----------------------------------------------------------------- the policy file */

export interface PolicyMerge {
  readonly text: string;
  /** Each path added, with the list it joined: `{ list: "protected", path: ".github/bsf/**" }`. */
  readonly added: readonly { readonly list: string; readonly path: string }[];
  readonly problem?: string;
}

/**
 * Add the protections a release brings to an installed `policy.yaml`.
 *
 * Only paths no earlier release shipped are added, so a protection the owner
 * took away stays away, and nothing is ever removed or loosened. A new
 * protection is what lets an upgrade carry a new kind of file (the prompts
 * under `.github/bsf/`) under the same human approval the workflows have.
 */
export function mergePolicyPaths(installed: string, defaults: string, past: Readonly<Record<string, readonly string[]>> = PAST_POLICY_PATHS): PolicyMerge {
  const doc = parseDocument(installed);
  if (doc.errors.length > 0 || !isMap(doc.contents)) return { text: installed, added: [], problem: "The policy file in your repository could not be read, so it was left as it is." };
  let wanted: { paths?: Record<string, unknown>; pipelines?: { gardening?: { may_change?: readonly string[] } } };
  try {
    wanted = (parseYaml(defaults) ?? {}) as typeof wanted;
  } catch {
    return { text: installed, added: [], problem: "The release's policy could not be read, so your policy file was left as it is." };
  }
  const added: { list: string; path: string }[] = [];
  for (const [list, entries] of Object.entries(wanted.paths ?? {})) {
    if (!Array.isArray(entries)) continue;
    const have = doc.getIn(["paths", list], true);
    if (!isSeq(have)) continue;
    const present = new Set(have.items.map((i) => (isScalar(i) ? String(i.value) : "")));
    for (const e of entries) {
      if (typeof e !== "string" || present.has(e) || (past[list] ?? []).includes(e)) continue;
      have.add(doc.createNode(e));
      added.push({ list, path: e });
    }
  }
  const gardenPermissions = ["pipelines", "gardening", "may_change"];
  const current = doc.getIn(gardenPermissions, true);
  const gardenDefault = wanted.pipelines?.gardening?.may_change;
  if (isSeq(current) && same(current.toJSON(), ["code", "tests"]) && same(gardenDefault, ["code", "tests", "guardrails:tighten"])) {
    current.add(doc.createNode("guardrails:tighten"));
    added.push({ list: "pipelines.gardening.may_change", path: "guardrails:tighten" });
  }
  return { text: added.length === 0 ? installed : doc.toString({ lineWidth: 0 }), added };
}
