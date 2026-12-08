import { describe, it, expect } from "vitest";
import { PORT_POOL, planPorts, portsRecord, readPortsRecord } from "../src/lib/ports.js";
// @ts-expect-error a plain script, not a module with types
import { HOST_PORTS, BROWSER_PORT, CONTROL_PORT } from "../scripts/host-variants.mjs";

const ok = (r: ReturnType<typeof planPorts>) => {
  if (!r.ok) throw new Error(r.message);
  return r.plan;
};

describe("the ports the agent can reach", () => {
  it("are the ports the compiled workflows allow", () => {
    expect([...PORT_POOL]).toEqual([...(HOST_PORTS as number[]), BROWSER_PORT as number, CONTROL_PORT as number]);
  });

  it("start from the same place every time when the repo uses none of them", () => {
    const plan = ok(planPorts({ appPort: 3000, services: [{ name: "db", port: 5432 }, { name: "cache", port: 6379 }] }));
    expect(plan.app).toEqual({ port: 3000, agentPort: 8787, direct: false });
    expect(plan.services.map((s) => s.agentPort)).toEqual([8788, 8789]);
    expect(plan.browser).toBe(8794);
    expect(plan.control).toBe(8795);
  });

  it("let an app that already listens on 8787 be reached there, with no forwarder", () => {
    const plan = ok(planPorts({ appPort: 8787, services: [] }));
    expect(plan.app).toEqual({ port: 8787, agentPort: 8787, direct: true });
    expect(plan.browser).toBe(8794);
  });

  it("let a service on a pool port be reached there and give its port to no one else", () => {
    const plan = ok(planPorts({ appPort: 3000, services: [{ name: "db", port: 8788 }, { name: "q", port: 5672 }] }));
    expect(plan.services[0]).toMatchObject({ agentPort: 8788, direct: true });
    expect(plan.app?.agentPort).toBe(8787);
    expect(plan.services[1]?.agentPort).toBe(8789);
  });

  it("skip a pool port something else on the runner is using", () => {
    const plan = ok(planPorts({ appPort: 3000, services: [], busy: new Set([8787, 8795]) }));
    expect(plan.app?.agentPort).toBe(8788);
    expect(plan.control).toBe(8794);
    expect(plan.browser).toBe(8793);
  });

  it("never hand out one port twice", () => {
    const plan = ok(planPorts({ appPort: 8790, services: Array.from({ length: 5 }, (_, i) => ({ name: `s${i}`, port: 9000 + i })) }));
    const used = [plan.app?.agentPort, ...plan.services.map((s) => s.agentPort), plan.browser, plan.control];
    expect(new Set(used).size).toBe(used.length);
    for (const p of used) expect(PORT_POOL).toContain(p);
  });

  it("says plainly which port the app uses when there are too few free", () => {
    const r = planPorts({ appPort: 8787, services: Array.from({ length: 7 }, (_, i) => ({ name: `s${i}`, port: 9000 + i })) });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toContain("8787");
      expect(r.message).toContain("needs 9 free ports");
      expect(r.message).toContain("Move the app or its services");
    }
  });

  it("is written into the info file and read back from it", () => {
    const plan = ok(planPorts({ appPort: 8787, services: [{ name: "db", port: 5432 }] }));
    const text = JSON.stringify({ url: "x", ports: portsRecord(plan) });
    expect(readPortsRecord(text)).toEqual({ app: 8787, services: [{ name: "db", port: 8788 }], browser: 8794, control: 8795 });
    expect(readPortsRecord("{}")).toBeNull();
    expect(readPortsRecord("not json")).toBeNull();
  });
});
