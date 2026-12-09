// Hands out workspaces. The limit is checked and the claim made in one
// synchronous step, which is what the proof in .factory/guardrails models.
const LIMIT = 3;
let claimed = 0;

export function claimWorkspace() {
  if (claimed >= LIMIT) return false;
  claimed += 1;
  return true;
}
