// Hands out workspaces. Takes the count past the limit never: this is the step
// the proof in .factory/guardrails models.
export function nextCount(claimed, limit) {
  return claimed < limit ? claimed + 1 : claimed;
}
