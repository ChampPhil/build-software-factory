"use client";

/** What the agents did, kept after the run ends: one button per try and agent, opening its full record. */
import { useState } from "react";
import { TrajectoryDrawer } from "@/components/trajectory-drawer";
import { useApp } from "@/components/app";
import { trajectoryLinks } from "@/lib/run-history";

export function RunHistory({ run, title }: { run: unknown; title: string }) {
  const { client } = useApp();
  const [open, setOpen] = useState<{ path: string; label: string } | null>(null);
  const links = trajectoryLinks(run);
  if (links.length === 0) return null;
  return (
    <div className="run-history">
      <h3>What the agents did</h3>
      <div className="acts">
        {links.map((l) => (
          <button key={l.path} type="button" className="btn quiet" onClick={() => setOpen(l)}>{l.label}</button>
        ))}
      </div>
      {open !== null && <TrajectoryDrawer client={client} path={open.path} title={`${title}: ${open.label}`} onClose={() => setOpen(null)} />}
    </div>
  );
}
