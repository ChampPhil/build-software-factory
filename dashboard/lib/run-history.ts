/** Where a finished run keeps what its agents did (`attempts[].trajectories` in the run record). */

const ROLE: Readonly<Record<string, string>> = { builder: "Build", builder_b: "Second build", verifier: "Check" };

export interface TrajectoryLink { readonly path: string; readonly label: string; readonly attempt: number; readonly role: string }

export const ROLE_WORDS: Readonly<Record<string, string>> = { builder: "Writes the change", builder_b: "Writes it a second way", verifier: "Checks the change" };

export function trajectoryLinks(run: unknown): readonly TrajectoryLink[] {
  const attempts = (run as { attempts?: readonly { attempt?: number; trajectories?: Record<string, unknown> }[] } | null)?.attempts ?? [];
  const seen = new Set<string>();
  const out: TrajectoryLink[] = [];
  for (const a of attempts) {
    for (const [role, path] of Object.entries(a.trajectories ?? {})) {
      if (typeof path !== "string" || path === "" || seen.has(path)) continue;
      seen.add(path);
      out.push({ path, label: `${ROLE[role] ?? role}, try ${a.attempt ?? 1}`, attempt: a.attempt ?? 1, role });
    }
  }
  return out;
}
