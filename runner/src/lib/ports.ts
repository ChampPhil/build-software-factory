/**
 * Which runner ports the agent can reach, and what each is used for.
 *
 * The agent runs in a firewalled container. The firewall lets it reach only
 * the ports written into the compiled workflow, and those cannot change at
 * run time. So the factory has a fixed pool of nine ports, and which job takes
 * which port is decided when the sandbox starts, from what is free.
 *
 * - An app or service that already listens on a pool port is reached on that
 *   port directly. No forwarder is started for it, so nothing collides.
 * - Everything else the factory needs (a forwarder for the app, one per
 *   service, the browser, the control endpoint) takes a free pool port.
 * - The choice is written into the sandbox info file and the agent's
 *   environment file. Every reader takes ports from there, never from a
 *   constant.
 *
 * The app and the services take ports from the low end of the pool, and the
 * browser and the control endpoint from the high end, so on a repo that uses
 * none of these ports the plan is the same one every time.
 */

/** The ports the compiled workflows let the agent reach. Kept in step with `runner/scripts/host-variants.mjs` by a test. */
export const PORT_POOL: readonly number[] = [8787, 8788, 8789, 8790, 8791, 8792, 8793, 8794, 8795];

/** One service as the agent reaches it. */
export interface ServicePort {
  readonly name: string;
  /** Where the service listens on the runner. */
  readonly port: number;
  /** Where the agent reaches it. The same as `port` when the service is on a pool port already. */
  readonly agentPort: number;
  /** True when no forwarder is needed. */
  readonly direct: boolean;
}

export interface PortPlan {
  /** The app: where it listens, where the agent reaches it, and whether a forwarder carries it. Null with no app. */
  readonly app: { readonly port: number; readonly agentPort: number; readonly direct: boolean } | null;
  readonly services: readonly ServicePort[];
  /** The port the browser server listens on. */
  readonly browser: number;
  /** The port the control endpoint listens on. */
  readonly control: number;
}

export type PortPlanResult = { readonly ok: true; readonly plan: PortPlan } | { readonly ok: false; readonly message: string };

/**
 * Choose the ports. Pure: what is busy on the runner is passed in.
 *
 * @param input.appPort - where the app listens, or null when the sandbox has no app
 * @param input.services - the services, in order, with where each listens
 * @param input.busy - pool ports something else on the runner is already listening on
 */
export function planPorts(input: {
  readonly appPort: number | null;
  readonly services: readonly { readonly name: string; readonly port: number }[];
  readonly busy?: ReadonlySet<number>;
}): PortPlanResult {
  const busy = input.busy ?? new Set<number>();
  const inPool = (p: number): boolean => PORT_POOL.includes(p);
  const claimed = new Set<number>();
  if (input.appPort !== null && inPool(input.appPort)) claimed.add(input.appPort);
  for (const s of input.services) if (inPool(s.port)) claimed.add(s.port);

  const free = PORT_POOL.filter((p) => !claimed.has(p) && !busy.has(p));
  const low = [...free];
  const high = [...free].reverse();
  const taken = new Set<number>();
  const take = (from: number[]): number | null => {
    for (const p of from) {
      if (!taken.has(p)) {
        taken.add(p);
        return p;
      }
    }
    return null;
  };

  const forwardsNeeded =
    (input.appPort !== null && !inPool(input.appPort) ? 1 : 0) + input.services.filter((s) => !inPool(s.port)).length + 2;
  if (forwardsNeeded > free.length) {
    const usedByApp = input.appPort !== null && inPool(input.appPort) ? ` Your app listens on ${input.appPort}, and the factory needs that port to stay free for it.` : "";
    return {
      ok: false,
      message:
        `The factory needs ${forwardsNeeded} free ports between ${PORT_POOL[0]} and ${PORT_POOL[PORT_POOL.length - 1]} to let the agent reach the app, and only ${free.length} are free.` +
        `${usedByApp} Move the app or its services to ports outside that range, or stop whatever else uses them.`,
    };
  }

  // With no app, the first port stays unused when there is room, so the services sit where they always have.
  if (input.appPort === null && free.length - forwardsNeeded >= 1) take(low);
  let app: PortPlan["app"] = null;
  if (input.appPort !== null) {
    if (inPool(input.appPort)) app = { port: input.appPort, agentPort: input.appPort, direct: true };
    else app = { port: input.appPort, agentPort: take(low) as number, direct: false };
  }
  const services = input.services.map((s): ServicePort =>
    inPool(s.port) ? { name: s.name, port: s.port, agentPort: s.port, direct: true } : { name: s.name, port: s.port, agentPort: take(low) as number, direct: false },
  );
  const control = take(high) as number;
  const browser = take(high) as number;
  return { ok: true, plan: { app, services, browser, control } };
}

/** The plan as the info file records it. Numbers only: nothing here is secret. */
export function portsRecord(plan: PortPlan): {
  readonly app: number | null;
  readonly services: readonly { readonly name: string; readonly port: number }[];
  readonly browser: number;
  readonly control: number;
} {
  return {
    app: plan.app === null ? null : plan.app.agentPort,
    services: plan.services.map((s) => ({ name: s.name, port: s.agentPort })),
    browser: plan.browser,
    control: plan.control,
  };
}

/** Read the ports an info file records. Null when there are none or they are not whole numbers. */
export function readPortsRecord(text: string): ReturnType<typeof portsRecord> | null {
  try {
    const ports = (JSON.parse(text) as { ports?: unknown }).ports as Partial<ReturnType<typeof portsRecord>> | undefined;
    if (ports === undefined || typeof ports.browser !== "number" || typeof ports.control !== "number") return null;
    if (ports.app !== null && typeof ports.app !== "number") return null;
    return { app: ports.app ?? null, services: Array.isArray(ports.services) ? ports.services : [], browser: ports.browser, control: ports.control };
  } catch {
    return null;
  }
}
