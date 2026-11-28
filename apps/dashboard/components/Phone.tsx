"use client";

import { useEffect, useMemo, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { ago, explorerTx, requestLabel, short, statusOf, toUsd, usd } from "@/lib/format";
import type { Decision } from "@/lib/types";
import { supabase } from "@/lib/supabase";
import { useOwnerData } from "@/lib/useOwnerData";
import { lastWallet } from "@/lib/mwa";
import { ApproveButton } from "./ApproveButton";
import { ControlPanel } from "./ControlPanel";
import { plainReason } from "./Flow";
import { Stamp } from "./Stamp";

const HELD_FOR_MS = 60 * 60 * 1000;
const SHOW_PAID_FOR_MS = 2 * 60 * 1000;

// The owner's phone: what needs a decision now, the kill switch, and the wallet that
// signs approvals. Built for Chrome on Android, where Mobile Wallet Adapter opens the
// wallet app on the same phone.
export function Phone({ session }: { session: Session }) {
  const email = session.user.email ?? "owner";
  const [buzz, setBuzz] = useState(0);
  const { load, state, decisions, approvals, live, now, freeze, approve } = useOwnerData(email, (decision) => {
    if (decision.decision === "REVIEW" && !decision.approved_by_owner) {
      setBuzz((count) => count + 1);
      try {
        navigator.vibrate?.([120, 80, 120]);
      } catch {
        // Vibration is optional.
      }
    }
  });

  const names = useMemo(
    () => new Map((state?.policy?.payees ?? []).map((payee) => [payee.address, payee.name])),
    [state?.policy],
  );

  // Cards for payments that need the owner, plus ones just approved, so an approval
  // stays on screen and turns green instead of vanishing.
  const cards = decisions.filter((decision) => {
    if (decision.payment === null) return false;
    const approval = approvals.get(decision.id);
    const kind = statusOf(decision, approval, now).kind;
    if (kind === "held") return now - new Date(decision.created_at).getTime() < HELD_FOR_MS;
    if (kind === "waiting") return true;
    if (kind === "released") return approval?.used_at ? now - new Date(approval.used_at).getTime() < SHOW_PAID_FOR_MS : false;
    return false;
  });
  const held = cards.filter((decision) => statusOf(decision, approvals.get(decision.id), now).kind === "held");

  // The agent's retry that used an approval, for its payment link.
  const retryFor = (decision: Decision) => {
    const approval = approvals.get(decision.id);
    if (!approval) return undefined;
    return decisions.find(
      (item) =>
        item.approved_by_owner &&
        item.request_key === decision.request_key &&
        item.payment?.amount === decision.payment?.amount &&
        new Date(item.created_at).getTime() >= new Date(approval.approved_at).getTime(),
    );
  };
  const recent = decisions.slice(0, 6);

  return (
    <div className="phone">
      <header className="masthead">
        <span className="wordmark">Oversign</span>
        <span className={`live ${live ? "live-on" : ""}`}>{live ? "Live" : "Connecting"}</span>
        <span className="masthead-gap" />
        <button className="button button-quiet" onClick={() => supabase.auth.signOut()}>
          Sign out
        </button>
      </header>

      {load === "loading" && <p className="notice">Loading your agent.</p>}
      {load === "error" && <p className="notice">Supabase didn&apos;t answer. Check your connection, then reload.</p>}
      {load === "not-owner" && <p className="notice">{email} isn&apos;t an owner of this agent.</p>}
      {load === "no-agent" && <p className="notice">No agent yet. Start the Oversign service once.</p>}

      {load === "ready" && state && (
        <main className="phone-desk">
          <section className="phone-held" aria-labelledby="phone-held-title" key={buzz}>
            <h1 id="phone-held-title" className={`phone-title ${held.length > 0 ? "phone-title-held" : ""}`}>
              {held.length === 0
                ? "Nothing needs you right now."
                : held.length === 1
                  ? "One payment needs you."
                  : `${held.length} payments need you.`}
            </h1>
            {cards.length === 0 && (
              <p className="quiet">Held payments appear here the moment Oversign holds one. Your phone buzzes when it does.</p>
            )}
            <ul className="phone-cards">
              {cards.map((decision) => {
                const payee = decision.payment?.payee ?? "";
                const kind = statusOf(decision, approvals.get(decision.id), now).kind;
                const retry = retryFor(decision);
                return (
                  <li key={decision.id} className={`phone-card ${kind === "held" ? "" : "phone-card-approved"}`}>
                    <p className="phone-amount">{usd(toUsd(decision.payment?.amount))}</p>
                    <p>
                      To <strong>{names.get(payee) ?? short(payee, 6, 6)}</strong> for{" "}
                      <span className="mono">{requestLabel(decision.url).path}</span>
                    </p>
                    {kind === "held" ? (
                      <>
                        <ul className="phone-reasons">
                          {decision.reasons.map((reason) => (
                            <li key={reason.code}>{plainReason(reason)}</li>
                          ))}
                        </ul>
                        <p className="quiet small">Asked {ago(decision.created_at, now)}. Covers one retry within 10 minutes.</p>
                        <ApproveButton decision={decision} onApprove={approve} large />
                      </>
                    ) : kind === "waiting" ? (
                      <div className="phone-status">
                        <span className="stamp stamp-allowed stamp-press">Approved</span>
                        <p>Signed by your wallet. Waiting for the agent to try again.</p>
                      </div>
                    ) : (
                      <div className="phone-status">
                        <span className="stamp stamp-allowed stamp-press">Approved and paid</span>
                        <p>
                          The agent&apos;s retry was signed once.{" "}
                          {retry?.settlement_transaction && (
                            <a href={explorerTx(retry.settlement_transaction)} target="_blank" rel="noreferrer">
                              See the payment
                            </a>
                          )}
                        </p>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>

          <ControlPanel state={state} now={now} onFreeze={freeze} />

          <WalletCard ownerWallet={state.policy?.ownerWallet ?? null} />

          <section aria-labelledby="phone-recent-title">
            <h2 id="phone-recent-title" className="section-title">
              Latest decisions
            </h2>
            <ul className="phone-recent">
              {recent.map((decision) => (
                <li key={decision.id}>
                  <Stamp status={statusOf(decision, approvals.get(decision.id), now)} />
                  <span>{decision.payment ? usd(toUsd(decision.payment.amount)) : ""}</span>
                  <span className="quiet small">{ago(decision.created_at, now)}</span>
                </li>
              ))}
            </ul>
            <p className="small">
              <a href="/">Open the full dashboard</a>
            </p>
          </section>
        </main>
      )}
    </div>
  );
}

function WalletCard({ ownerWallet }: { ownerWallet: string | null }) {
  const [last, setLast] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => setLast(lastWallet()), []);
  const matches = last !== null && ownerWallet === last;

  async function copy() {
    if (!last) return;
    try {
      await navigator.clipboard.writeText(last);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section className="wallet-card" aria-labelledby="wallet-title">
      <h2 id="wallet-title" className="section-title">
        Your approval wallet
      </h2>
      {ownerWallet ? (
        <p>
          Oversign trusts approvals signed by <span className="mono">{short(ownerWallet, 6, 6)}</span>.
        </p>
      ) : (
        <p>Oversign doesn&apos;t trust any wallet yet. Approve one payment, then add the wallet&apos;s address to the service.</p>
      )}
      {last && (
        <>
          <p className={matches ? "wallet-ok" : "wallet-warn"}>
            {matches ? "Your last approval came from the trusted wallet." : `Your last approval was signed by ${short(last, 6, 6)}, which Oversign doesn't trust yet.`}
          </p>
          {!matches && (
            <>
              <p className="mono wallet-address">{last}</p>
              <button className="button button-quiet" onClick={copy}>
                {copied ? "Copied" : "Copy address"}
              </button>
            </>
          )}
        </>
      )}
      <p className="quiet small">Your wallet opens each time you approve. Use Chrome on Android with a Solana wallet app.</p>
    </section>
  );
}
