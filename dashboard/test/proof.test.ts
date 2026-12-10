import { describe, it, expect } from "vitest";
import { briefedProof, artifactsFromManifest, artifactsFromReports, currencyLabel, groupProof, isManifest, NOT_VIEWED_WORDS, observedWords, OTHER_CHECK, proofArtifacts, type EvidenceManifest } from "../lib/proof.js";
import type { StoredRoleReport } from "../lib/types.js";

const report: StoredRoleReport = {
  role: "verifier",
  attempt: 1,
  media_prefix: "reports/wi-1/verifier-1",
  report: {
    blocks: [
      { type: "file", file: "shots/a.png", caption: "FAIL: the banner is cut off" },
      { type: "file", file: "shots/b.png", caption: "The form after submit" },
      { type: "file", file: "rec.mp4", caption: "PASS: the flow works" },
    ],
  },
};
const reports = [{ role: "verifier", report }];

const manifest: EvidenceManifest = {
  schema: "evidence-manifest/1",
  artifacts: [
    { id: "a1", kind: "screenshot", file: "shots/a.png", commit: "abc1234", check: "Waitlist form shows", observed: "holds", route: "/waitlist", viewport: "390x844", line: "Form visible with email field.", role: "verifier" },
    { id: "a2", kind: "recording", file: "rec.mp4", commit: "abc1234", check: "Waitlist form shows", observed: "informational", line: "Walkthrough.", role: "verifier", poster: "rec.gif" },
    { id: "a3", kind: "screenshot", file: "shots/c.png", commit: "old0000", check: "Error is readable", observed: "does_not_hold", line: "Error text is dim.", role: "verifier" },
    { id: "a4", kind: "log", file: "console.log", commit: null, check: null, observed: "not_viewed", line: "Console output.", role: "builder" },
    { id: "a5", kind: "screenshot", file: "shots/d.png", commit: null, check: null, observed: "not_viewed", line: "Extra.", role: "verifier" },
  ],
};

describe("proof grouping", () => {
  it("groups artifacts by acceptance check and keeps the rest", () => {
    const arts = artifactsFromManifest(manifest, reports);
    const v = groupProof(arts, "![x](https://github.com/o/r/blob/ref/shots/d.png)");
    expect(v.groups.map((g) => g.check)).toEqual(["Waitlist form shows", "Error is readable", OTHER_CHECK]);
    expect(v.groups[0]!.artifacts.map((a) => a.id)).toEqual(["a1", "a2"]);
    expect(v.rest.map((a) => a.id)).toEqual(["a4"]);
    expect(v.failing).toBe(1);
  });

  it("resolves media paths and posters from the role's report prefix", () => {
    const arts = artifactsFromManifest(manifest, reports);
    expect(arts[0]!.path).toBe("reports/wi-1/verifier-1/shots/a.png");
    expect(arts[1]!.posterPath).toBe("reports/wi-1/verifier-1/rec.gif");
  });

  it("drops nothing: groups plus rest cover every artifact", () => {
    const v = groupProof(artifactsFromManifest(manifest, reports));
    expect(v.groups.flatMap((g) => g.artifacts).length + v.rest.length).toBe(5);
  });
});

describe("fallback from stored reports", () => {
  it("derives artifacts when there is no manifest", () => {
    expect(isManifest(null)).toBe(false);
    expect(isManifest({ schema: "other", artifacts: [] })).toBe(false);
    const arts = proofArtifacts(null, reports);
    expect(arts.map((a) => a.file)).toEqual(["rec.mp4", "shots/a.png", "shots/b.png"]);
    expect(arts.find((a) => a.file === "shots/a.png")!.observed).toBe("does_not_hold");
    expect(arts.find((a) => a.file === "rec.mp4")!.observed).toBe("holds");
    expect(arts.find((a) => a.file === "shots/b.png")!.observed).toBe("informational");
    expect(arts.every((a) => a.check === null && a.commit === null)).toBe(true);
    // Derived artifacts stay in the collapsed list: nothing hidden, none promoted.
    expect(groupProof(arts).rest).toHaveLength(3);
  });

  it("uses the manifest when it is valid", () => {
    expect(proofArtifacts(manifest, reports)).toHaveLength(5);
    expect(artifactsFromReports([])).toEqual([]);
  });
});

describe("currency label", () => {
  it("labels an artifact taken against other code", () => {
    expect(currencyLabel({ commit: "old0000" }, "abc1234def")).toBe("Taken earlier; code changed since");
  });
  it("is silent when the commit matches (short or full) or is unknown", () => {
    expect(currencyLabel({ commit: "abc1234" }, "abc1234def")).toBeNull();
    expect(currencyLabel({ commit: "abc1234def" }, "abc1234")).toBeNull();
    expect(currencyLabel({ commit: null }, "abc1234def")).toBeNull();
    expect(currencyLabel({ commit: "abc1234" }, null)).toBeNull();
  });
});

describe("observed wording", () => {
  it("names each state and never calls an unviewed capture fine", () => {
    expect(observedWords("holds")).toBe("Holds");
    expect(observedWords("does_not_hold")).toBe("Does not hold");
    expect(observedWords("informational")).toBe("Informational");
    expect(observedWords("not_viewed")).toBe("Not viewed");
    expect(NOT_VIEWED_WORDS).toMatch(/unreviewed/);
    expect(NOT_VIEWED_WORDS).not.toMatch(/fine|\bok\b/i);
  });
  it("treats an unknown observed value as not viewed", () => {
    const m = { ...manifest, artifacts: [{ ...manifest.artifacts[0]!, observed: "weird" as never }] };
    expect(artifactsFromManifest(m, reports)[0]!.observed).toBe("not_viewed");
  });
});

describe("briefedProof: the dashboard shows the proof the way the pull request does", () => {
  const briefer = {
    role: "briefer",
    report: {
      role: "briefer",
      attempt: 1,
      media_prefix: "reports/wi-1/briefer-1",
      report: {
        blocks: [
          { type: "diagram", title: "Where it sits", mermaid: "flowchart TD\n A-->B\n B-->C" },
          { type: "file", file: "@verifier/shots/b.png", caption: "The briefer's own words" },
          { type: "file", file: "@verifier/missing.png", caption: "Not stored" },
        ],
        technical: "How it works.",
        conceptual: "Why it matters.",
      },
    } as unknown as StoredRoleReport,
  };
  const all = [...reports, briefer];

  it("keeps the diagram, uses the briefer's caption for a file, and marks that file as shown", () => {
    const b = briefedProof(all, artifactsFromReports(all));
    expect(b.items.map((i) => i.kind)).toEqual(["diagram", "artifact"]);
    const art = b.items[1];
    expect(art?.kind === "artifact" && art.artifact.line).toBe("The briefer's own words");
    expect(b.used.size).toBe(1);
    expect(b.technical).toBe("How it works.");
    expect(b.conceptual).toBe("Why it matters.");
  });

  it("is empty when there is no briefing", () => {
    const b = briefedProof(reports, artifactsFromReports(reports));
    expect(b.items).toEqual([]);
    expect(b.technical).toBe("");
  });
});
