/**
 * Models are named in `factory.yaml` and nowhere else.
 *
 * A step that needs a model asks for it by role. An upgrade leaves the
 * person's `factory.yaml` as it is, so a role a later release added has no
 * line there yet. Such a role borrows the model the person already chose for
 * the role it grew out of (STAND_INS), until they name one. A model is never
 * chosen in code: when neither the role nor its stand-in is named, the step
 * stops with an error that says which role and where to set it.
 */

export interface ModelSettings {
  readonly models?: Readonly<Record<string, string | undefined>> | undefined;
}

/**
 * Roles added after the first release, each with the earlier role whose
 * model it uses until factory.yaml names one. Every role a release adds goes
 * here, so a factory upgraded from any earlier release keeps running.
 */
export const STAND_INS: Readonly<Record<string, string>> = {
  // 0.9.0: the briefer writes the brief the spec used to write.
  briefer: "spec",
  // 1.0.0: the one cheap call that judges text for a reader, as triage is.
  judge: "triage",
  // 1.0.0: reads the code and builds the repository's picture, as the builder does.
  picture: "builder",
  // 1.0.3: looks at what a change made and says whether the person who asked would accept it. Looking is the builder's skill.
  acceptance: "builder",
  // 2.0.0: the nightly audit's two readers. The small one flags places that may break a written rule, as triage reads a request; the strong one confirms each, as the builder reads code.
  garden_flag: "triage",
  garden_confirm: "builder",
  // 2.0.0: reads the fresh picture and the guardrail list and says what has no guardrail. Reading code is the picture's skill.
  guardrail_finder: "picture",
};

const named = (cfg: ModelSettings | null | undefined, role: string): string | undefined => {
  const m = cfg?.models?.[role];
  return typeof m === "string" && m.trim() !== "" ? m.trim() : undefined;
};

/** The model for a role, or its stand-in's when factory.yaml names none for it; undefined when neither is named. */
export function modelOrStandIn(cfg: ModelSettings | null | undefined, role: string): string | undefined {
  const own = named(cfg, role);
  if (own !== undefined) return own;
  const stand = STAND_INS[role];
  return stand === undefined ? undefined : modelOrStandIn(cfg, stand);
}

/** The model factory.yaml names for a role (or its stand-in). Throws, naming the role, when there is none. */
export function modelFor(cfg: ModelSettings | null | undefined, role: string): string {
  const m = modelOrStandIn(cfg, role);
  if (m !== undefined) return m;
  throw new Error(`factory.yaml names no model for "${role}". Set models.${role} in .factory/definition/factory.yaml.`);
}

/** The first role in the list that has a model, for roles that share one by design. Throws, naming the first role, when none has. */
export function modelForAny(cfg: ModelSettings | null | undefined, roles: readonly [string, ...string[]]): string {
  for (const role of roles) {
    const m = modelOrStandIn(cfg, role);
    if (m !== undefined) return m;
  }
  throw new Error(`factory.yaml names no model for "${roles[0]}"${roles.length > 1 ? ` (or ${roles.slice(1).map((r) => `"${r}"`).join(", ")})` : ""}. Set models.${roles[0]} in .factory/definition/factory.yaml.`);
}
