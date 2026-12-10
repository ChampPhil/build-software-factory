/**
 * A finished research file and the sandbox record lines that answer it, for
 * tests about something else that must get past `bsf setup research-check`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** A research file with all seven sections, one finding in each of 2 to 5. */
export const RESEARCH_TEXT = `## 1. What the product is
A small product people use.

## 2. How it is started today
- The start command is in a script.

## 3. How it is checked today
- The test suite runs with one command.
  verdict: adopt because it already passes.

## 4. What it needs from outside
- One outside service, with a test mode.

## 5. What takes time or depends on chance
- A background job that finishes in seconds.

## 6. Where each main journey really lives
The main page.

## 7. What it could not find
Nothing was missing.
`;

/** The `from_research` lines that answer RESEARCH_TEXT. */
export const FROM_RESEARCH = [
  { finding: "The start command is in a script.", status: "followed", why: "it is the run command" },
  { finding: "The test suite runs with one command.", status: "followed", why: "it is the test command" },
  { finding: "One outside service, with a test mode.", status: "followed", why: "the test mode is used" },
  { finding: "A background job that finishes in seconds.", status: "followed", why: "waited for it" },
];

/**
 * Add the research and its answers to a recipe body.
 *
 * files: a round's files by name; a "manifest.json" gets the answers.
 * Returns the files with a research file added and the record answered.
 */
export function withResearch(files: Record<string, string>): Record<string, string> {
  if (!("manifest.json" in files)) return files;
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(files["manifest.json"]) as Record<string, unknown>;
  } catch {
    return files;
  }
  return {
    ...files,
    "manifest.json": `${JSON.stringify({ ...manifest, from_research: FROM_RESEARCH }, null, 2)}\n`,
    "research.md": "research.md" in files ? files["research.md"] : RESEARCH_TEXT,
  };
}

/** Write a research file and a record that answers it at the two paths. */
export function writeAnsweredResearch(researchPath: string, manifestPath: string): void {
  mkdirSync(dirname(researchPath), { recursive: true });
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(researchPath, RESEARCH_TEXT);
  writeFileSync(manifestPath, JSON.stringify({ schema: "sandbox/1", from_research: FROM_RESEARCH }));
}
