import { describe, expect, it } from "vitest";
import { groupRunMedia } from "@/components/run-proof-gallery";
import type { RunAttemptRecord } from "@/lib/types";

describe("groupRunMedia", () => {
  it("groups interactive jsx, visual images/svgs, videos, and text logs without duplicates", () => {
    const attempts: RunAttemptRecord[] = [
      {
        attempt: 1,
        builder_report: "Built feature",
        builder_complete: true,
        verifier_verdict: "pass",
        verifier_breakdown: "Verified cleanly",
        cost_usd: 0.5,
        duration_sec: 80,
        media: [
          { name: "flow.jsx", kind: "jsx", path: "runs/r1/media/presenter-flow.jsx", role: "presenter" },
          { name: "home.png", kind: "image", path: "runs/r1/media/attempt-1-verifier-home.png", role: "verifier" },
          { name: "diagram.svg", kind: "svg", path: "runs/r1/media/attempt-1-builder-diagram.svg", role: "builder" },
          { name: "walkthrough.mp4", kind: "video", path: "runs/r1/media/attempt-1-verifier-walkthrough.mp4", role: "verifier" },
          { name: "transcript.txt", kind: "text", path: "runs/r1/media/attempt-1-verifier-transcript.txt", role: "verifier" },
          { name: "home.png", kind: "image", path: "runs/r1/media/attempt-1-verifier-home.png", role: "verifier" },
        ],
      },
    ];

    const grouped = groupRunMedia(attempts);
    expect(grouped.interactive).toHaveLength(1);
    expect(grouped.visuals).toHaveLength(2);
    expect(grouped.videos).toHaveLength(1);
    expect(grouped.logs).toHaveLength(1);
  });
});
