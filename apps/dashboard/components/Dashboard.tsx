"use client";

import { useMemo } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { useOwnerData } from "@/lib/useOwnerData";
import { Payments } from "./Payments";
import { Proof } from "./Proof";
import { StatusBand } from "./StatusBand";

export function Dashboard({ session }: { session: Session }) {
  const email = session.user.email ?? "owner";
  const { load, state, decisions, approvals, payments, fresh, live, now, freeze, approve } = useOwnerData(email);

  const names = useMemo(
    () => new Map((state?.policy?.payees ?? []).map((payee) => [payee.address, payee.name])),
    [state?.policy],
  );

  return (
    <div className="shell shell-simple">
      <header className="masthead">
        <span className="wordmark">Oversign</span>
        <span className={`live ${live ? "live-on" : ""}`}>{live ? "Live" : "Connecting"}</span>
        <span className="masthead-gap" />
        <a className="masthead-link" href="/approve">
          Phone approvals
        </a>
        <span className="who">{email}</span>
        <button className="button button-quiet" onClick={() => supabase.auth.signOut()}>
          Sign out
        </button>
      </header>

      {load === "loading" && <p className="notice">Loading your agent.</p>}
      {load === "error" && (
        <p className="notice">Supabase didn&apos;t answer. Check your connection and the project URL, then reload.</p>
      )}
      {load === "not-owner" && (
        <p className="notice">{email} isn&apos;t an owner of this agent. Sign in with the owner account.</p>
      )}
      {load === "no-agent" && (
        <p className="notice">No agent yet. Start the Oversign service once and it will appear here.</p>
      )}

      {load === "ready" && state && (
        <main className="desk">
          <StatusBand state={state} payments={payments} onFreeze={freeze} />
          <Proof />
          <Payments
            decisions={decisions}
            approvals={approvals}
            fresh={fresh}
            state={state}
            names={names}
            now={now}
            onApprove={approve}
          />
        </main>
      )}
    </div>
  );
}
