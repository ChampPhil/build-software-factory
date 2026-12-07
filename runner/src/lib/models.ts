/**
 * Models are named in `factory.yaml` and nowhere else.
 *
 * A step that needs a model asks for it by role. When `factory.yaml` names
 * none for that role, the step stops with an error that says which role and
 * where to set it. It never falls back to a model chosen in code, because that
 * would spend money on a model the person did not pick.
 */

export interface ModelSettings {
  readonly models?: Readonly<Record<string, string | undefined>> | undefined;
}

/** The model factory.yaml names for a role. Throws, naming the role, when there is none. */
export function modelFor(cfg: ModelSettings | null | undefined, role: string): string {
  const named = cfg?.models?.[role];
  if (typeof named === "string" && named.trim() !== "") return named.trim();
  throw new Error(`factory.yaml names no model for "${role}". Set models.${role} in .factory/definition/factory.yaml.`);
}

/** The first role in the list that has a model, for roles that share one by design. Throws, naming the first role, when none has. */
export function modelForAny(cfg: ModelSettings | null | undefined, roles: readonly [string, ...string[]]): string {
  for (const role of roles) {
    const named = cfg?.models?.[role];
    if (typeof named === "string" && named.trim() !== "") return named.trim();
  }
  throw new Error(`factory.yaml names no model for "${roles[0]}"${roles.length > 1 ? ` (or ${roles.slice(1).map((r) => `"${r}"`).join(", ")})` : ""}. Set models.${roles[0]} in .factory/definition/factory.yaml.`);
}
