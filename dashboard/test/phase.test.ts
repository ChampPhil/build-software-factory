import { describe, expect, it } from "vitest";
import { elapsedText, heartbeatState, LIVE_HEARTBEAT_SEC, nowWording, phaseGaps, phaseOf, phaseTimes } from "../lib/phase";
import { pathFor, stationName } from "../lib/view";
import type { LiveFile, Pipeline, PhaseName } from "../lib/types";

const T0 = Date.parse("2026-12-06T10:00:00Z");
const live = (pipeline: Pipeline, step: string, phase: LiveFile["phase"]): LiveFile =>
  ({ schema: "live/1", run: "r1", work_item: "w1", pipeline, step, started_at: "2026-12-06T09:00:00Z", phase }) as unknown as LiveFile;

describe("the now wording", () => {
  it("names the wait between stations with the elapsed time", () => {
    const l = live("product_work", "build", { name: "waiting_for_runner", since: "2026-12-06T09:58:50Z" });
    expect(nowWording(l, T0)).toBe("Start sandbox done. Waiting for a runner to start Build, 1m 10s");
  });
  it("covers every phase with words, never the raw name", () => {
    const names: PhaseName[] = ["waiting_for_runner", "starting_up", "working", "handing_over", "waiting_on_checks", "waiting_on_person", "paused", "blocked", "done"];
    for (const name of names) {
      const w = nowWording(live("product_work", "spec", { name, since: "2026-12-06T09:59:00Z", until: "2026-12-06T10:05:00Z" }), T0);
      expect(w, name).not.toBeNull();
      expect(w, name).not.toMatch(/_/);
    }
    expect(nowWording(live("product_work", "spec", { name: "paused", since: "2026-12-06T09:59:00Z", until: "2026-12-06T10:05:00Z" }), T0)).toBe("Paused by a rate limit for 5m 0s more");
  });
  it("is null for an older free-text phase", () => {
    expect(phaseOf(live("product_work", "spec", "installing"))).toBeNull();
    expect(nowWording(live("product_work", "spec", "installing"), T0)).toBeNull();
  });
  it("leaves nothing between stations unnamed in any pipeline's path", () => {
    const pipelines: Pipeline[] = ["product_work", "gardening", "hardening", "definition", "conflict"];
    for (const pipeline of pipelines) {
      for (const kind of [null, "bug", "feature"]) {
        const path = pathFor(pipeline, kind);
        for (let i = 1; i < path.length; i++) {
          const step = path[i]!;
          const prev = stationName(path[i - 1]!, kind);
          const here = stationName(step, kind);
          const w = nowWording(live(pipeline, step, { name: "waiting_for_runner", since: "2026-12-06T09:59:50Z" }), T0, kind);
          expect(w, `${pipeline}/${kind}/${step}`).toBe(`${prev} done. Waiting for a runner to start ${here}, 10s`);
          const h = nowWording(live(pipeline, path[i - 1]!, { name: "handing_over", since: "2026-12-06T09:59:50Z" }), T0, kind);
          expect(h, `${pipeline}/${kind}/${path[i - 1]}`).toContain(`Handing over to ${here}`);
        }
      }
    }
  });
});

describe("the heartbeat", () => {
  it("is live within the window and says how long it has been quiet after", () => {
    const at = (s: number) => new Date(T0 - s * 1000).toISOString();
    expect(heartbeatState(at(30), T0).live).toBe(true);
    expect(heartbeatState(at(LIVE_HEARTBEAT_SEC), T0).live).toBe(true);
    const quiet = heartbeatState(at(5 * 60), T0);
    expect(quiet.live).toBe(false);
    expect(quiet.text).toBe("no update for 5 min");
    expect(heartbeatState(undefined, T0).live).toBe(false);
  });
});

describe("per-phase times", () => {
  const p = (name: PhaseName, at: string, ended_at: string | null) => ({ name, at, ended_at });
  it("adds up each phase in order and merges neighbours of the same name", () => {
    const t = phaseTimes([
      p("waiting_for_runner", "2026-12-06T09:00:00Z", "2026-12-06T09:01:10Z"),
      p("working", "2026-12-06T09:01:10Z", "2026-12-06T09:11:10Z"),
      p("working", "2026-12-06T09:11:10Z", "2026-12-06T09:12:10Z"),
      p("done", "2026-12-06T09:12:10Z", null),
    ]);
    expect(t.map((x) => [x.name, elapsedText(x.ms)])).toEqual([["waiting_for_runner", "1m 10s"], ["working", "11m 0s"]]);
  });
  it("finds a silent gap longer than a few seconds", () => {
    expect(phaseGaps([p("working", "2026-12-06T09:00:00Z", "2026-12-06T09:01:00Z"), p("handing_over", "2026-12-06T09:01:03Z", null)])).toEqual([]);
    expect(phaseGaps([p("working", "2026-12-06T09:00:00Z", "2026-12-06T09:01:00Z"), p("handing_over", "2026-12-06T09:02:00Z", null)])).toHaveLength(1);
  });
});
