/**
 * The live run's progress, kept in a file beside its results.
 *
 * A live proof takes most of an hour, and the computer running it can stop
 * partway (low memory stopped it twice). The factory's own work carries on in
 * GitHub, but the proof's checks were lost with the run. So after each stage
 * that passes, the run writes down which stages are finished and the few facts
 * the next stage needs (which request it filed, where its clone is).
 * `--resume` reads that file and continues with the first stage not finished,
 * instead of starting over.
 *
 * Nothing here talks to GitHub or runs a command, so it can be tested alone.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

/** Where a run's progress is kept: the results file's name with `.state.json` in place of `.json`. */
export function statePath(out) {
  return `${out.replace(/\.json$/, "")}.state.json`;
}

/** A run that has done nothing yet. */
export function emptyState(repo) {
  return { repo, finished: [], notes: {} };
}

/**
 * The saved progress, or a plain sentence on why it cannot be used.
 * A missing, unreadable or foreign file is an error: continuing from the wrong
 * place would spend money on the wrong repository.
 */
export function readState(file, repo) {
  if (!existsSync(file)) throw new Error(`nothing to resume: ${file} does not exist. Start the run again without --resume.`);
  let state;
  try {
    state = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error(`cannot resume: ${file} is not readable. Delete it and start the run again without --resume.`);
  }
  if (state === null || typeof state !== "object" || !Array.isArray(state.finished) || typeof state.notes !== "object" || state.notes === null) {
    throw new Error(`cannot resume: ${file} is not a progress file. Delete it and start the run again without --resume.`);
  }
  if (state.repo !== repo) throw new Error(`cannot resume: ${file} belongs to ${String(state.repo)}, not ${repo}.`);
  return { repo, finished: state.finished.filter((s) => typeof s === "string"), notes: state.notes };
}

/** Write the progress in one step, so a stop in the middle never leaves half a file. */
export function writeState(file, state) {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, file);
}

/** The state with one more stage finished. The stage is listed once. */
export function withFinished(state, stage) {
  return state.finished.includes(stage) ? state : { ...state, finished: [...state.finished, stage] };
}

/** The state with a fact kept for a later stage. */
export function withNote(state, key, value) {
  return { ...state, notes: { ...state.notes, [key]: value } };
}

/** The stages still to run, in order: every stage that is not finished. */
export function stagesToRun(all, state) {
  return all.filter((stage) => !state.finished.includes(stage));
}
