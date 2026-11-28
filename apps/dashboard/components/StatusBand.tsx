"use client";

import { useState } from "react";
import { toUsd, usd } from "@/lib/format";
import type { AgentState, Payment } from "@/lib/types";
import { Seal } from "./Seal";
import { SpendRail } from "./SpendRail";

type Props = {
  state: AgentState;
  payments: Payment[];
  onFreeze: (frozen: boolean) => Promise<string | null>;
};

// One band: is the agent allowed to pay, how much it has spent today, and the switch.
// Freezing is one click. Resuming asks once more.
export function StatusBand({ state, payments, onFreeze }: Props) {
  const [confirmResume, setConfirmResume] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = state.policy?.name ?? "your agent";
  const spent = payments.reduce((sum, payment) => sum + toUsd(payment.amount), 0);
  const budget = state.policy?.dailyBudget;

  async function flip(frozen: boolean) {
    setBusy(true);
    setError(null);
    setError(await onFreeze(frozen));
    setConfirmResume(false);
    setBusy(false);
  }

  return (
    <section className={`band ${state.frozen ? "band-frozen" : ""}`} aria-labelledby="band-title">
      <Seal frozen={state.frozen} size={84} />
      <div className="band-body">
        <h1 id="band-title" className="band-title">
          {state.frozen ? `${name} is frozen. Nothing can be paid.` : `Oversign is signing for ${name}.`}
        </h1>
        <p className="band-spend">
          {budget !== undefined ? (
            <>
              <strong>{usd(spent)}</strong> spent in the last 24 hours, of a {usd(budget)} daily budget.
            </>
          ) : (
            <>
              <strong>{usd(spent)}</strong> spent in the last 24 hours.
            </>
          )}
        </p>
        {state.policy && (
          <details className="band-rules">
            <summary>Spending and rules</summary>
            <SpendRail payments={payments} policy={state.policy} />
          </details>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="band-actions">
        {!state.frozen && (
          <button className="button button-seal" disabled={busy} onClick={() => flip(true)}>
            Freeze agent
          </button>
        )}
        {state.frozen && !confirmResume && (
          <button className="button button-ink" disabled={busy} onClick={() => setConfirmResume(true)}>
            Resume signing
          </button>
        )}
        {state.frozen && confirmResume && (
          <>
            <button className="button button-ink" disabled={busy} onClick={() => flip(false)}>
              Yes, let it pay again
            </button>
            <button className="button button-quiet" disabled={busy} onClick={() => setConfirmResume(false)}>
              Keep frozen
            </button>
          </>
        )}
      </div>
    </section>
  );
}
