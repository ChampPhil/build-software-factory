"use client";

/** What the agents did, kept after the run ends: one section per try, one row per agent, opening its full record. */
import { useState } from "react";
import { TrajectoryDrawer } from "@/components/trajectory-drawer";
import { useApp } from "@/components/app";
import { ROLE_WORDS, trajectoryLinks, type TrajectoryLink } from "@/lib/run-history";

const NAME: Readonly<Record<string, string>> = { builder: "Build", builder_b: "Second build", verifier: "Check" };

export function RunHistory({ run, title }: { run: unknown; title: string }) {
  const { client } = useApp();
  const [open, setOpen] = useState<TrajectoryLink | null>(null);
  const links = trajectoryLinks(run);
  if (links.length === 0) return null;
  const tries = [...new Set(links.map((l) => l.attempt))];
  return (
    <div className="run-history">
      <h3>What the agents did</h3>
      {tries.map((t) => (
        <section className="run-try" key={t}>
          {tries.length > 1 && <h4>Try {t}</h4>}
          <ul>
            {links.filter((l) => l.attempt === t).map((l) => (
              <li key={l.path}>
                <button type="button" className="run-agent" onClick={() => setOpen(l)}>
                  <span className="run-agent-name">{NAME[l.role] ?? l.role}</span>
                  <span className="run-agent-what">{ROLE_WORDS[l.role] ?? ""}</span>
                  <span className="run-agent-go" aria-hidden="true">Open</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {open !== null && <TrajectoryDrawer client={client} path={open.path} title={`${title}: ${open.label}`} onClose={() => setOpen(null)} />}
    </div>
  );
}
