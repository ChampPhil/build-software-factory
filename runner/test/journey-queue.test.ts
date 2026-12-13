import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GitHub } from "../src/lib/github.js";
import type { Change } from "../src/lib/dataref.js";
import { emptyLedger, type Ledger } from "../src/lib/store.js";
import { queueJourney } from "../src/commands/journey-queue.js";

const store = vi.hoisted(() => ({
  ledger: vi.fn<() => Promise<Ledger>>(),
  commit: vi.fn<(build: () => Promise<readonly Change[]>) => Promise<string>>(),
  dispatch: vi.fn<() => Promise<{ sent: true }>>(),
}));
vi.mock("../src/lib/store.js", async (load) => ({
  ...await load<typeof import("../src/lib/store.js")>(),
  FactoryStore: class {
    ledger = store.ledger;
    data = { commitWithRetry: store.commit };
  },
}));
vi.mock("../src/commands/dispatch-run.js", () => ({ dispatchRun: store.dispatch }));

const now = "2026-12-13T12:00:00.000Z";
const gh = { repo: "owner/repo" } as GitHub;
let ledger: Ledger;
let files: readonly Change[];

beforeEach(() => {
  vi.clearAllMocks();
  ledger = emptyLedger(now);
  files = [];
  store.ledger.mockImplementation(async () => ledger);
  store.commit.mockImplementation(async (build) => {
    files = await build();
    const content = files.find((file) => file.path === "ledger.json")?.content;
    if (typeof content === "string") ledger = JSON.parse(content) as Ledger;
    return "commit";
  });
  store.dispatch.mockResolvedValue({ sent: true });
});

describe("automatic journey discovery", () => {
  it("files one definition request and dispatches it through the ordinary run path", async () => {
    const result = await queueJourney(gh, "/billing", now);
    expect(ledger.open).toMatchObject([{ work_item: result.item, pipeline: "definition", fixes: ["journey-discovery"] }]);
    const record = files.find((file) => file.path === `work-items/${result.item}.json`);
    expect(record?.content).toContain("Add one journey");
    expect(store.dispatch).toHaveBeenCalledWith({ gh, workItem: result.item, now });
  });

  it("does not queue a second change to the journey list while the first is running", async () => {
    await queueJourney(gh, "/billing", now);
    ledger.open[0]!.status = "running";
    const result = await queueJourney(gh, "/teams", now);
    expect(result).toMatchObject({ item: null, sent: false });
    expect(files).toHaveLength(0);
    expect(store.dispatch).toHaveBeenCalledTimes(1);
  });
});
