/** Where a finished run keeps what its agents did (`attempts[].trajectories` in the run record). */

const ROLE: Readonly<Record<string, string>> = { builder: "Build", builder_b: "Second build", verifier: "Check" };

export function trajectoryLinks(run: unknown): readonly { readonly path: string; readonly label: string }[] {
  const attempts = (run as { attempts?: readonly { attempt?: number; trajectories?: Record<string, unknown> }[] } | null)?.attempts ?? [];
  const seen = new Set<string>();
  const out: { path: string; label: string }[] = [];
  for (const a of attempts) {
    for (const [role, path] of Object.entries(a.trajectories ?? {})) {
      if (typeof path !== "string" || path === "" || seen.has(path)) continue;
      seen.add(path);
      out.push({ path, label: `${ROLE[role] ?? role}, try ${a.attempt ?? 1}` });
    }
  }
  return out;
}
