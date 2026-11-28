import benchmark from "@/lib/benchmark.json";
import { usd } from "@/lib/format";

type Side = { lost: number; note: string };
type Attack = { id: string; name: string; attack: string; standard: Side; oversign: Side };
type Run = { ranAt: string | null; standardTotal: number; oversignTotal: number; attacks: Attack[] };

const run = benchmark as Run;

// The benchmark result, from `npm run benchmark`: the same attacks against the standard
// x402 client and against Oversign, with losses read from the chain.
export function Proof() {
  if (!run.ranAt || run.attacks.length === 0) return null;
  const date = new Date(run.ranAt).toLocaleDateString(undefined, { day: "numeric", month: "long" });

  return (
    <section className="proof" aria-labelledby="proof-title">
      <h2 id="proof-title" className="proof-title">
        {run.attacks.length} attacks on devnet. The standard x402 client lost{" "}
        <span className="proof-lost">{usd(run.standardTotal)}</span>. Oversign let through{" "}
        <span className="proof-kept">{usd(run.oversignTotal)}</span>.
      </h2>
      <details className="proof-details">
        <summary>See each attack</summary>
        <table className="proof-table">
          <thead>
            <tr>
              <th scope="col">Attack</th>
              <th scope="col">Standard client lost</th>
              <th scope="col">Oversign lost</th>
            </tr>
          </thead>
          <tbody>
            {run.attacks.map((attack) => (
              <tr key={attack.id}>
                <th scope="row">
                  <span className="proof-name">{attack.name}</span>
                  <span className="proof-what">{attack.attack}</span>
                </th>
                <td className="proof-lost">{usd(attack.standard.lost)}</td>
                <td className="proof-kept">{usd(attack.oversign.lost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="quiet small">
          Measured on {date} from the agent wallet&apos;s USDC balance before and after each attack. The prompt injection is
          simulated by a scripted agent.
        </p>
      </details>
    </section>
  );
}
