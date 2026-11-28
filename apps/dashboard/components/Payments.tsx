"use client";

import { useState } from "react";
import type { ApprovalProof } from "@/lib/approval";
import { ago, short, statusOf } from "@/lib/format";
import type { AgentState, Approval, Decision } from "@/lib/types";
import { ApproveButton } from "./ApproveButton";
import { Flow, summarise } from "./Flow";
import { Stamp } from "./Stamp";

const HELD_FOR_MS = 60 * 60 * 1000;

type Props = {
  decisions: Decision[];
  approvals: Map<string, Approval>;
  fresh: Set<string>;
  state: AgentState;
  names: Map<string, string>;
  now: number;
  onApprove: (id: string, proof: ApprovalProof) => Promise<string | null>;
};

// Every payment the agent asked for, one sentence each. Payments waiting for the owner
// come first. Opening a row shows each step Oversign took.
export function Payments({ decisions, approvals, fresh, state, names, now, onApprove }: Props) {
  const [open, setOpen] = useState<string | null>(null);

  const isHeld = (decision: Decision) =>
    statusOf(decision, approvals.get(decision.id), now).kind === "held" &&
    now - new Date(decision.created_at).getTime() < HELD_FOR_MS;
  const ordered = [...decisions.filter(isHeld), ...decisions.filter((decision) => !isHeld(decision))].slice(0, 60);

  return (
    <section className="payments" aria-labelledby="payments-title">
      <h2 id="payments-title" className="section-title">
        Payments
      </h2>

      {ordered.length === 0 && (
        <p className="empty">No payments yet. Each one appears here the moment Oversign decides on it.</p>
      )}

      <ol className="rows">
        {ordered.map((decision) => {
          const status = statusOf(decision, approvals.get(decision.id), now);
          const payee = decision.payment?.payee;
          const summary = summarise(decision, status, payee ? names.get(payee) ?? short(payee, 4, 4) : "unknown");
          const expanded = open === decision.id;
          const held = isHeld(decision);
          return (
            <li key={decision.id} className={`row row-${summary.tone} ${held ? "row-needs" : ""} ${fresh.has(decision.id) ? "row-fresh" : ""}`}>
              <button
                className="row-main"
                aria-expanded={expanded}
                aria-controls={`steps-${decision.id}`}
                onClick={() => setOpen(expanded ? null : decision.id)}
              >
                <span className="row-stamp">
                  <Stamp status={status} fresh={fresh.has(decision.id)} />
                </span>
                <span className="row-text">
                  <span className="row-title">{summary.title}</span>
                  <span className="row-why">{summary.why}</span>
                </span>
                <span className="row-time">{ago(decision.created_at, now)}</span>
                <span className="row-toggle" aria-hidden="true">
                  {expanded ? "Hide steps" : "Steps"}
                </span>
              </button>

              {held && (
                <div className="row-action">
                  <ApproveButton decision={decision} onApprove={onApprove} />
                </div>
              )}

              {expanded && (
                <div className="row-detail" id={`steps-${decision.id}`}>
                  <Flow
                    decision={decision}
                    approval={approvals.get(decision.id)}
                    policy={state.policy}
                    names={names}
                    now={now}
                    run={false}
                    onApprove={onApprove}
                    embedded
                  />
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
