import { parse as parseYaml, parseDocument, isMap, isScalar } from "yaml";
import catalogue from "./settings.json";
import factorySchema from "../../schema/factory.json";
import commonSchema from "../../schema/_common.json";

/**
 * The settings a person can change on the Factory page.
 *
 * The catalogue (settings.json) is a copy of the runner's, and these
 * functions mirror the runner's `lib/settings.ts`; a runner test runs both
 * over the same inputs and fails if they ever disagree. Nobody types a file
 * name or a key: a control changes a value, and this turns it into the edited
 * file, keeping every comment.
 */

export type SettingKind = "number" | "integer" | "boolean" | "cron_hour" | "string";

export interface Setting {
  readonly id: string;
  readonly path: string;
  readonly kind: SettingKind;
  readonly min?: number;
  readonly max?: number;
  readonly unit?: string;
  readonly label: string;
  readonly help: string;
}

/** The part of the factory's schema (`schema/factory.json`) that bounds one value. */
interface SchemaRule {
  readonly type?: string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minLength?: number;
  readonly enum?: readonly unknown[];
  readonly $ref?: string;
}

/**
 * The rule the schema sets for a dotted path in factory.yaml (for example
 * `budget.monthly_usd`), following a `$ref` into `_common.json`. Null when the
 * schema says nothing there. This is the one place a value's range is written
 * down: the runner rejects a file by it, so the dashboard asks the same thing.
 */
export function schemaRule(path: string): SchemaRule | null {
  let node: unknown = factorySchema;
  for (const key of path.split(".")) {
    const props = (node as { properties?: Record<string, unknown> } | null)?.properties;
    node = props?.[key];
    if (node === undefined) return null;
  }
  const rule = node as SchemaRule;
  if (rule.$ref !== undefined) {
    const name = /\$defs\/(\w+)$/.exec(rule.$ref)?.[1];
    const def = name === undefined ? undefined : (commonSchema as { $defs: Record<string, SchemaRule> }).$defs[name];
    return def ?? null;
  }
  return rule;
}

/** A catalogue entry with its range filled in from the schema. A range the schema sets is never repeated in settings.json. */
function withSchemaRange(s: Setting): Setting {
  if (s.kind === "cron_hour") return s;
  const rule = schemaRule(s.path);
  if (rule === null) return s;
  const min = rule.minimum === undefined ? s.min : s.min === undefined ? rule.minimum : Math.max(s.min, rule.minimum);
  const max = rule.maximum === undefined ? s.max : s.max === undefined ? rule.maximum : Math.min(s.max, rule.maximum);
  return { ...s, ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) };
}

export const SETTINGS: readonly Setting[] = (catalogue as { settings: Setting[] }).settings.map(withSchemaRange);

/**
 * Whether a value the file would hold breaks the schema. Run on the finished
 * file's values just before a pull request is opened, so a value the factory
 * would refuse to start with never reaches the repository.
 */
export function schemaProblem(s: Setting, value: unknown): string | null {
  const rule = schemaRule(s.path);
  if (rule === null) return null;
  if (rule.type === "boolean" && typeof value !== "boolean") return `${s.label} must be on or off.`;
  if (rule.type === "string" && (typeof value !== "string" || (rule.minLength !== undefined && value.length < rule.minLength))) return `${s.label} cannot be empty.`;
  if (rule.type === "number" || rule.type === "integer") {
    if (typeof value !== "number" || !Number.isFinite(value)) return `${s.label} must be a number.`;
    if (rule.type === "integer" && !Number.isInteger(value)) return `${s.label} must be a whole number.`;
    if (rule.minimum !== undefined && value < rule.minimum) return `${s.label} must be at least ${rule.minimum}.`;
    if (rule.maximum !== undefined && value > rule.maximum) return `${s.label} must be at most ${rule.maximum}.`;
  }
  if (rule.enum !== undefined && !rule.enum.includes(value)) return `${s.label} is not one of the allowed values.`;
  return null;
}
/** How the factory's models are paid for, read from its settings file. Anything but "api_key" means no real money is spent per run. */
export type BillingKind = "subscription" | "credits" | "api_key";

/**
 * The one reading of the plan, so no page guesses it again.
 *
 * yaml: the settings file's text, or null while it is unread or missing.
 */
export function billingFromSettings(yaml: string | null | undefined): BillingKind {
  const text = yaml ?? "";
  if (/\bauth:\s*["']?(?:subscription|self_hosted)["']?/m.test(text)) return "subscription";
  if (/\bdriver:\s*["']?copilot["']?/m.test(text) && !/\bauth:\s*["']?api_key["']?/m.test(text)) return "credits";
  return "api_key";
}

export const FACTORY_YAML = ".factory/definition/factory.yaml";
export const GARDEN_WORKFLOW = ".github/workflows/factory-schedule.yml";
export { SETTINGS_LABEL } from "@bsf/shared";

export type SettingValue = number | boolean | string | null;
export type SettingChanges = Readonly<Record<string, number | boolean | string>>;

export interface SettingsProblem {
  readonly id: string | null;
  readonly message: string;
}

export function settingById(id: string): Setting | undefined {
  return SETTINGS.find((s) => s.id === id);
}

export function cronHour(cron: unknown): number | null {
  if (typeof cron !== "string") return null;
  const m = /^\s*0\s+(\d{1,2})\s+\*\s+\*\s+\*\s*$/.exec(cron);
  if (m === null) return null;
  const h = Number(m[1]);
  return h >= 0 && h <= 23 ? h : null;
}

export const hourToCron = (hour: number): string => `0 ${hour} * * *`;

function getPath(doc: unknown, path: string): unknown {
  let cur: unknown = doc;
  for (const key of path.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

function problemWith(s: Setting, v: unknown): string | null {
  if (s.kind === "boolean") return typeof v === "boolean" ? null : `${s.label} must be on or off.`;
  if (s.kind === "string") return typeof v === "string" && v.trim().length > 0 ? null : `${s.label} cannot be empty.`;
  if (typeof v !== "number" || !Number.isFinite(v)) return `${s.label} must be a number.`;
  if ((s.kind === "integer" || s.kind === "cron_hour") && !Number.isInteger(v)) return `${s.label} must be a whole number.`;
  if (s.min !== undefined && v < s.min) return `${s.label} must be at least ${s.min}.`;
  if (s.max !== undefined && v > s.max) return `${s.label} must be at most ${s.max}.`;
  return null;
}

export function validateChanges(changes: SettingChanges): readonly SettingsProblem[] {
  const out: SettingsProblem[] = [];
  for (const [id, v] of Object.entries(changes)) {
    const s = settingById(id);
    if (s === undefined) { out.push({ id, message: `${id} is not a setting that can be changed here.` }); continue; }
    const p = problemWith(s, v) ?? (s.kind === "cron_hour" ? null : schemaProblem(s, v));
    if (p !== null) out.push({ id, message: p });
  }
  return out;
}

export function readSettings(yamlText: string): Readonly<Record<string, SettingValue>> {
  const doc = parseYaml(yamlText) as unknown;
  const out: Record<string, SettingValue> = {};
  for (const s of SETTINGS) {
    const v = getPath(doc, s.path);
    if (s.kind === "cron_hour") out[s.id] = cronHour(v);
    else if (s.kind === "string") out[s.id] = typeof v === "string" ? v : null;
    else out[s.id] = typeof v === "number" || typeof v === "boolean" ? v : null;
  }
  return out;
}

export interface ApplyResult {
  readonly yaml: string;
  readonly cron: string | null;
  readonly problems: readonly SettingsProblem[];
}

export function applySettings(yamlText: string, changes: SettingChanges): ApplyResult {
  const problems = [...validateChanges(changes)];
  if (problems.length > 0) return { yaml: yamlText, cron: null, problems };
  const doc = parseDocument(yamlText);
  if (doc.errors.length > 0 || !isMap(doc.contents)) {
    return { yaml: yamlText, cron: null, problems: [{ id: null, message: "The factory's settings could not be read." }] };
  }
  let cron: string | null = null;
  // Each value is replaced where it stands, so the owner's comments, spacing
  // and order stay exactly as written. Only a setting the file does not have
  // yet makes the whole file be written out again.
  const edits: { from: number; to: number; text: string }[] = [];
  let rewrite = false;
  for (const [id, v] of Object.entries(changes)) {
    const s = settingById(id)!;
    const value = s.kind === "cron_hour" ? hourToCron(v as number) : v;
    if (s.kind === "cron_hour") cron = value as string;
    const path = s.path.split(".");
    const node = doc.getIn(path, true);
    const was = isScalar(node) ? node.value : undefined;
    doc.setIn(path, value);
    if (isScalar(node) && node.range) {
      if (was === value) continue;
      const text = typeof value === "string" ? JSON.stringify(value) : String(value);
      edits.push({ from: node.range[0], to: node.range[1], text });
    } else {
      rewrite = true;
    }
  }
  let out = yamlText;
  if (rewrite) {
    out = doc.toString({ lineWidth: 0 });
  } else {
    for (const e of edits.sort((a, b) => b.from - a.from)) out = out.slice(0, e.from) + e.text + out.slice(e.to);
  }
  return { yaml: out, cron, problems: [] };
}

export function replaceCron(workflowText: string, cron: string): string | null {
  const dailyRe = /^(\s*-\s*cron:\s*)"0 \d{1,2} \* \* \*"(\s*)$/m;
  if (dailyRe.test(workflowText)) return workflowText.replace(dailyRe, `$1"${cron}"$2`);
  const re = /^(\s*-\s*cron:\s*)"[^"]*"(\s*)$/m;
  const matches = workflowText.match(new RegExp(re.source, "gm"));
  if (matches === null || matches.length !== 1) return null;
  return workflowText.replace(re, `$1"${cron}"$2`);
}

/** Only what differs from the current values; unchanged controls are not sent. */
export function changesFrom(current: Readonly<Record<string, SettingValue>>, draft: Readonly<Record<string, SettingValue>>): SettingChanges {
  const out: Record<string, number | boolean | string> = {};
  for (const s of SETTINGS) {
    const d = draft[s.id];
    if (d === null || d === undefined) continue;
    if (d !== current[s.id]) out[s.id] = d;
  }
  return out;
}

export function describeValue(s: Setting, v: SettingValue): string {
  if (v === null) return "not set";
  if (typeof v === "boolean") return v ? "on" : "off";
  if (s.unit === "usd") return `$${v}`;
  if (s.unit === "percent") return `${v}%`;
  if (s.unit === "utc_hour") return `${String(v).padStart(2, "0")}:00 UTC`;
  return String(v);
}

/**
 * What setup recorded about enforcement in factory.yaml (`enforcement.branch_protection`),
 * for the first load, before a rollup has written `health.enforcement`.
 * "off" means the plan cannot require checks; "auto" means setup has not decided.
 */
export function storedEnforcement(yaml: string | null | undefined): "branch_protection" | "audit" | null {
  const mode = /^enforcement:\s*\n(?:[ \t]+.*\n)*?[ \t]+mode:[ \t]*(\w+)/m.exec(yaml ?? "");
  if (mode?.[1] === "strict") return "branch_protection";
  if (mode?.[1] === "advisory" || mode?.[1] === "audit") return "audit";
  const m = /^enforcement:\s*\n(?:[ \t]+.*\n)*?[ \t]+branch_protection:[ \t]*(\w+)/m.exec(yaml ?? "");
  if (m?.[1] === "on") return "branch_protection";
  if (m?.[1] === "off") return "audit";
  return null;
}
