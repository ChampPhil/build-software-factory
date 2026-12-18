"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, Loader2 } from "lucide-react";
import type { ChatOperation } from "@bsf/shared";
import {
  FRESH_FOR_MS,
  OperationRefused,
  operationId,
  operationIsFinal,
  operationSentence,
  operationVerb,
  readDoneOperations,
  rememberOperation,
  runOperation,
  runsWithoutClick,
  type OperationWorld,
} from "@/lib/chat-operations";

type Status = { readonly kind: "ready" } | { readonly kind: "working" } | { readonly kind: "done"; readonly said: string } | { readonly kind: "failed"; readonly said: string } | { readonly kind: "skipped" };

/**
 * The actions the Chief of Staff asked for in one reply. Notes and comments run as soon as the reply is here (only
 * when the reply is new and this browser has not done them); anything that cannot be undone, or that spends money,
 * waits for a tap. Each one runs with the person's own sign-in.
 */
export function OperationList({ turnId, turnAt, operations, world, demo }: {
  readonly turnId: string;
  readonly turnAt: string;
  readonly operations: readonly ChatOperation[];
  readonly world: OperationWorld | null;
  readonly demo: boolean;
}) {
  const repo = world?.client.repo ?? null;
  const [status, setStatus] = useState<Readonly<Record<string, Status>>>(() => {
    const done = repo === null ? {} : readDoneOperations(repo);
    const out: Record<string, Status> = {};
    operations.forEach((_, i) => {
      const said = done[operationId(turnId, i)];
      if (said !== undefined) out[operationId(turnId, i)] = { kind: "done", said };
    });
    return out;
  });
  const started = useRef<Set<string>>(new Set());
  const worldRef = useRef(world);
  worldRef.current = world;

  const run = useCallback(async (index: number): Promise<void> => {
    const w = worldRef.current;
    const op = operations[index];
    const id = operationId(turnId, index);
    if (w === null || op === undefined || started.current.has(id)) return;
    started.current.add(id);
    setStatus((s) => ({ ...s, [id]: { kind: "working" } }));
    try {
      const said = await runOperation(id, op, w);
      rememberOperation(w.client.repo, id, said);
      setStatus((s) => ({ ...s, [id]: { kind: "done", said } }));
    } catch (err) {
      started.current.delete(id);
      const said = err instanceof OperationRefused ? err.message : `GitHub said no: ${err instanceof Error ? err.message.slice(0, 160) : "something went wrong"}.`;
      setStatus((s) => ({ ...s, [id]: { kind: "failed", said } }));
    }
  }, [operations, turnId]);

  // Notes and comments go out by themselves, once, and only for a reply that has just arrived.
  const fresh = Date.now() - Date.parse(turnAt) < FRESH_FOR_MS;
  useEffect(() => {
    if (demo || world === null || !fresh) return;
    operations.forEach((op, i) => {
      const id = operationId(turnId, i);
      if (runsWithoutClick(op) && status[id] === undefined && !started.current.has(id)) void run(i);
    });
  }, [demo, world, fresh, operations, turnId, status, run]);

  return (
    <div className="chat-ops" role="group" aria-label="Actions">
      {operations.map((op, i) => {
        const id = operationId(turnId, i);
        const st: Status = status[id] ?? { kind: "ready" };
        const auto = runsWithoutClick(op);
        const waiting = st.kind === "ready" && (!auto || !fresh);
        return (
          <div key={id} className={`chat-op op-${st.kind}`}>
            <div className="chat-op-main">
              {(st.kind === "working" || st.kind === "done" || st.kind === "failed") && (
                <span className="chat-op-icon" aria-hidden="true">
                  {st.kind === "working" ? <Loader2 size={15} className="spin" /> : st.kind === "done" ? <Check size={15} /> : <AlertTriangle size={15} />}
                </span>
              )}
              <span className="chat-op-text">
                <strong>{operationSentence(op, world?.state ?? null)}</strong>
                {st.kind === "done" || st.kind === "failed" ? <span className="chat-op-said">{st.said}</span> : null}
                {waiting && operationIsFinal(op) ? <span className="chat-op-said">This cannot be undone.</span> : null}
                {op.op === "request_changes" || op.op === "comment" ? <span className="chat-op-body">{op.body}</span> : null}
                {op.op === "steer" ? <span className="chat-op-body">{op.note}</span> : null}
                {op.op === "drop_request" ? <span className="chat-op-body">Reason: {op.why}</span> : null}
              </span>
            </div>
            {(st.kind === "ready" || st.kind === "failed") && !(auto && st.kind === "ready" && fresh && !demo) && (
              <div className="chat-op-actions">
                {st.kind === "ready" && !auto && (
                  <button type="button" className="chat-qr-btn" onClick={() => setStatus((s) => ({ ...s, [id]: { kind: "skipped" } }))}>Not now</button>
                )}
                <button type="button" className={`btn small${operationIsFinal(op) ? "" : " go"}`} disabled={world === null || demo} onClick={() => void run(i)}>
                  {st.kind === "failed" ? "Try again" : auto ? "Do it" : operationVerb(op)}
                </button>
              </div>
            )}
            {st.kind === "skipped" && (
              <div className="chat-op-actions"><button type="button" className="chat-qr-btn" onClick={() => setStatus((s) => ({ ...s, [id]: { kind: "ready" } }))}>Show again</button></div>
            )}
          </div>
        );
      })}
    </div>
  );
}
