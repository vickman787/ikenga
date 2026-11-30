"use client";

import JobBriefFields from "./JobBriefFields";
import { composeJobBrief } from "@/lib/jobBrief";
import { ensureWalletSession } from "@/lib/walletLogin";
import { useEffect, useState } from "react";
import { JOB_LABELS, JOB_TYPES, type JobType } from "@ikenga/shared";
import {
  approveAndFund,
  connectInjected,
  deployEscrow,
  ensureChain,
  explorerTxUrl,
  fetchChainConfig,
  jobPaymentFromRecord,
  readTokenBalance,
  shortAddress,
  type Address,
  type ChainConfig,
  type JobPayment,
  type PayCurrency,
} from "@/lib/contracts";

interface HireResult {
  id: string;
  jobType: JobType;
  description: string;
  status: string;
  priceUsdc: number;
  bondUsdc: number;
  /** The currency this job is paid in, and the exact price fixed at hire time. */
  payCurrency: PayCurrency;
  priceAtomic: string;
  priceRate: string | null;
  tokenAddress: string;
  vaultAddress: string;
  cfoAccepted: boolean;
  cfoReason: string;
  decisionHash: string;
}

/** What the customer actually pays, in plain words: "$1" or "1,445 cNGN". */
function priceLabel(payment: JobPayment): string {
  if (payment.currency === "cNGN") {
    return `${(payment.priceAtomic / 1_000_000n).toLocaleString("en-NG")} cNGN`;
  }
  return "$1";
}

/** A wallet balance in plain words, for the "you are short" message. */
function balanceLabel(amount: bigint, currency: PayCurrency): string {
  const whole = amount / 1_000_000n;
  const frac = amount % 1_000_000n;
  if (currency === "cNGN") return `${whole.toLocaleString("en-NG")} cNGN`;
  return `$${whole}.${frac.toString().padStart(6, "0").slice(0, 2)}`;
}

/** One example brief per job type, so the customer knows what to write. */
const DESCRIPTION_PLACEHOLDERS: Record<JobType, string> = {
  website: "e.g. A one-page website for my bakery in Yaba — bread, cakes and small chops, WhatsApp 0803…",
  "promo-video": "e.g. A short promo for my food stall in Lekki — jollof rice ₦2,500, small chops, WhatsApp 0803…",
  flyers: "e.g. A flyer for my salon in Ikeja — braids ₦15,000, cornrows ₦8,000, call 0805…",
  "market-report": "e.g. Compare payment options for my shop in Lagos — Paystack, Flutterwave, Moniepoint",
};

/**
 * The pay panel: the job's price into the job's own escrow, from the
 * customer's wallet. Used here after a hire, and on the job page when a
 * job is still waiting to be paid for. Steps, in order: connect the
 * wallet, set up the escrow, approve the price, pay it in, save the
 * payment. The work only starts once the price is in escrow.
 *
 * The payment comes from the job record — a cNGN job pays cNGN into
 * the cNGN vault at the price fixed when it was hired; a USDT job pays
 * $1 into the USDT vault. The panel checks the wallet holds enough
 * before anything is deployed, so a short wallet never wastes gas.
 */
export function PayPanel({
  jobId,
  description,
  customerWallet,
  payCurrency,
  priceAtomic,
  priceRate,
  tokenAddress,
  vaultAddress,
  account: initialAccount,
  onPaid,
}: {
  jobId: string;
  description: string;
  customerWallet: string;
  payCurrency?: PayCurrency;
  priceAtomic?: string;
  /** The cNGN-per-$1 rate the price was fixed at (cNGN jobs only). */
  priceRate?: string | null;
  tokenAddress?: string;
  vaultAddress?: string;
  account: Address | null;
  onPaid?: () => void;
}) {
  const [account, setAccount] = useState<Address | null>(initialAccount);
  const [chain, setChain] = useState<ChainConfig | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [escrowAddress, setEscrowAddress] = useState<string | null>(null);
  const [deployTxHash, setDeployTxHash] = useState<string | null>(null);
  const [fundTxHash, setFundTxHash] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [startWarning, setStartWarning] = useState<string | null>(null);

  // The wallet can change outside this panel (the hire form's "Change
  // wallet" button) — keep the panel's copy in step with the prop.
  useEffect(() => {
    setAccount(initialAccount);
  }, [initialAccount]);

  // The chain config tells the panel which token and vault this job's
  // currency lives in; the price itself comes from the job record.
  useEffect(() => {
    fetchChainConfig()
      .then(setChain)
      .catch(() => setChain(null));
  }, []);

  const payment: JobPayment | null = chain
    ? jobPaymentFromRecord({ payCurrency, priceAtomic, tokenAddress, vaultAddress }, chain)
    : null;
  const amount = payment ? priceLabel(payment) : "$1";

  async function connect() {
    setError(null);
    try {
      setAccount(await connectInjected());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Your wallet did not connect.");
    }
  }

  async function pay() {
    setError(null);
    setBusy(true);
    try {
      // Always ask the wallet which account is selected right now — the
      // customer may have switched accounts since connecting.
      const acct = await connectInjected();
      await ensureWalletSession(acct);
      setAccount(acct);
      if (acct.toLowerCase() !== customerWallet.toLowerCase()) {
        throw new Error(
          `That wallet (${shortAddress(acct)}) is not the wallet that ordered this job (${shortAddress(customerWallet)}). Connect the wallet that ordered it.`,
        );
      }
      const cfg = chain ?? (await fetchChainConfig());
      setChain(cfg);
      await ensureChain(cfg.chainId);
      const payWith = jobPaymentFromRecord(
        { payCurrency, priceAtomic, tokenAddress, vaultAddress },
        cfg,
      );
      // If the wallet payment succeeded but saving its receipt failed, retry
      // the server confirmation with the same hash instead of funding twice.
      if (fundTxHash) {
        setProgress("Saving your payment…");
        const fundRes = await fetch(`/api/jobs/${jobId}/fund`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ txHash: fundTxHash }),
        });
        const fundData = (await fundRes.json().catch(() => ({}))) as {
          error?: string;
          autoStarted?: boolean;
          autoStartError?: string;
        };
        if (!fundRes.ok) throw new Error(fundData.error ?? "Could not confirm the payment yet. Please retry shortly.");
        if (fundData.autoStarted === false) setStartWarning(fundData.autoStartError ?? "Your payment is safe in escrow, but the team has not started yet. Open the job to retry.");
        setProgress(null);
        setDone(true);
        onPaid?.();
        return;
      }
      // Check the wallet holds enough before deploying anything — a
      // short wallet would waste the deploy fee and still not pay.
      const balance = await readTokenBalance(cfg, acct, payWith.token);
      if (balance < payWith.priceAtomic) {
        throw new Error(
          `That wallet holds ${balanceLabel(balance, payWith.currency)} — this job costs ${priceLabel(payWith)}. Top it up first.`,
        );
      }

      // Reuse an escrow this panel already deployed, so a retry after a
      // failed save does not set up a second one.
      let esc = escrowAddress as Address | null;
      let deployHash = deployTxHash;
      if (!esc) {
        setProgress("Setting up your escrow…");
        const deployed = await deployEscrow({ account: acct, chain: cfg, payment: payWith, description });
        esc = deployed.escrowAddress;
        deployHash = deployed.txHash;
        setEscrowAddress(esc);
        setDeployTxHash(deployHash);
      }

      // Repeat the server gate on every attempt, including retries after a
      // failed save, so a previously deployed escrow cannot bypass it.
      if (!esc || !deployHash) throw new Error("Set up the escrow before paying.");
      setProgress("Checking Ikenga's Self Agent ID and saving your escrow…");
      const escrowRes = await fetch(`/api/jobs/${jobId}/escrow`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ escrowAddress: esc, txHash: deployHash }),
      });
      const escrowData = (await escrowRes.json().catch(() => ({}))) as { error?: string };
      if (!escrowRes.ok) {
        throw new Error(escrowData.error ?? "Ikenga could not verify its Self Agent ID. No funds were sent to the escrow.");
      }

      const { fundTxHash: fundHash } = await approveAndFund({
        account: acct,
        chain: cfg,
        payment: payWith,
        escrowAddress: esc,
        onProgress: (s) =>
          setProgress(
            s === "approving" ? `Asking for ${amount} approval…` : `Paying ${amount} into escrow…`,
          ),
      });
      setFundTxHash(fundHash);
      setProgress("Saving your payment…");
      const fundRes = await fetch(`/api/jobs/${jobId}/fund`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ txHash: fundHash }),
      });
      const fundData = (await fundRes.json().catch(() => ({}))) as {
        error?: string;
        autoStarted?: boolean;
        autoStartError?: string;
      };
      if (!fundRes.ok) {
        throw new Error(
          fundData.error ??
            `Your ${amount} is in escrow, but we could not save the payment. Tell us and we will sort it out.`,
        );
      }
      if (fundData.autoStarted === false) setStartWarning(fundData.autoStartError ?? "Your payment is safe in escrow, but the team has not started yet. Open the job to retry.");
      setProgress(null);
      setDone(true);
      onPaid?.();
    } catch (err) {
      setProgress(null);
      setError(
        err instanceof Error
          ? err.message
          : "The payment did not go through. Nothing was taken — try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div
        style={{
          marginTop: 16,
          borderRadius: 12,
          border: "1px solid #cfe6bc",
          background: "var(--accent-soft)",
          padding: 16,
          fontSize: 14.5,
        }}
      >
        <p style={{ fontWeight: 700, color: "var(--accent-ink)" }}>
          Paid — your {amount} is in escrow.
        </p>
        <p style={{ marginTop: 6, color: "var(--ink-2)" }}>
          {startWarning
            ? `The team has not started yet: ${startWarning} Your ${amount} remains in escrow; use the existing refund option if needed.`
            : `The team can start now. If you turn the work down, the ${amount} comes back to your wallet.`}
        </p>
        {fundTxHash && chain && (
          <p style={{ marginTop: 8 }}>
            <a
              href={explorerTxUrl(chain, fundTxHash)}
              target="_blank"
              rel="noreferrer"
              className="mono"
              style={{ fontSize: 12, wordBreak: "break-all" }}
            >
              See the {amount} payment on the chain →
            </a>
          </p>
        )}
        <p style={{ marginTop: 12 }}>
          <a href={`/jobs/${jobId}`} style={{ fontWeight: 700, color: "var(--accent-ink)" }}>
            Watch your job →
          </a>
        </p>
      </div>
    );
  }

  return (
    <div
      style={{
        marginTop: 16,
        borderRadius: 12,
        border: "1px solid var(--hatch-widget-border, #ddd6c4)",
        padding: 16,
        fontSize: 14.5,
      }}
    >
      <p style={{ fontWeight: 700 }}>Pay {amount} into escrow</p>
      <p style={{ marginTop: 6, color: "var(--ink-2)", lineHeight: 1.6 }}>
        Your {amount} sits in escrow until you accept the work. If you turn it
        down, it comes back to your wallet. You also pay the network fee in
        CELO — about 0.35 CELO in total for setting this up.
      </p>
      {payment?.currency === "cNGN" && priceRate && (
        <p style={{ marginTop: 6, color: "var(--ink-2)", lineHeight: 1.6 }}>
          Fixed at {priceRate} cNGN per $1 when you hired the job — the rate
          moving since then does not change what you pay.
        </p>
      )}
      {!account ? (
        <button onClick={connect} className="btn leaf lg block" style={{ marginTop: 14 }} type="button">
          Connect your Celo wallet
        </button>
      ) : (
        <button onClick={pay} disabled={busy || !payment} className="btn leaf lg block" style={{ marginTop: 14 }} type="button">
          {busy ? (progress ?? "Working…") : !payment ? "Loading the price…" : `Pay ${amount} into escrow`}
        </button>
      )}
      {account && (
        <p className="mono" style={{ marginTop: 10, fontSize: 12, color: "var(--muted)", wordBreak: "break-all" }}>
          Paying from {account}
        </p>
      )}
      {deployTxHash && chain && (
        <p style={{ marginTop: 10 }}>
          <a
            href={explorerTxUrl(chain, deployTxHash)}
            target="_blank"
            rel="noreferrer"
            className="mono"
            style={{ fontSize: 12, wordBreak: "break-all" }}
          >
            Escrow set up — see it on the chain →
          </a>
        </p>
      )}
      {fundTxHash && chain && (
        <p style={{ marginTop: 6 }}>
          <a
            href={explorerTxUrl(chain, fundTxHash)}
            target="_blank"
            rel="noreferrer"
            className="mono"
            style={{ fontSize: 12, wordBreak: "break-all" }}
          >
            {amount} paid — see it on the chain →
          </a>
        </p>
      )}
      {error && <p className="error" style={{ marginTop: 12 }}>{error}</p>}
    </div>
  );
}

export default function HireForm() {
  const [jobType, setJobType] = useState<JobType>("website");
  const [description, setDescription] = useState("");
  const [briefDetails, setBriefDetails] = useState<Record<string,string>>({});
  const [account, setAccount] = useState<Address | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<HireResult | null>(null);
  const [chain, setChain] = useState<ChainConfig | null>(null);
  const [currency, setCurrency] = useState<PayCurrency>("USDT");
  const [quote, setQuote] = useState<{ priceDisplay: string; rate: string } | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quoteAttempt, setQuoteAttempt] = useState(0);

  // Which currencies this chain offers, and whether cNGN is actually
  // switched on (its vault has to be deployed first).
  useEffect(() => {
    fetchChainConfig()
      .then((cfg) => {
        setChain(cfg);
        if (!cfg.payTokens.includes(currency)) setCurrency(cfg.payTokens[0] ?? "USDT");
      })
      .catch(() => setChain(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The cNGN amount moves with the rate — show the live one, and refresh
  // it while the customer is choosing. The hire itself fixes the price
  // on the server, so this is indicative only.
  useEffect(() => {
    if (currency !== "cNGN") {
      setQuote(null);
      setQuoteError(null);
      return;
    }
    let live = true;
    const load = () => {
      // The rate request used to have no timeout: a stalled request sat
      // on "loading the rate…" forever with no error and no way to retry.
      // Give up after 10 seconds so the customer sees the error and can
      // try again (the 30 s refresh below keeps retrying on its own).
      const controller = new AbortController();
      const abortTimer = setTimeout(() => controller.abort(), 10_000);
      fetch("/api/quote?currency=cNGN", { signal: controller.signal })
        .then((r) => r.json())
        .then((d) => {
          if (!live) return;
          if (d.error) {
            setQuote(null);
            setQuoteError(d.error as string);
          } else {
            setQuote({ priceDisplay: d.priceDisplay as string, rate: d.rate as string });
            setQuoteError(null);
          }
        })
        .catch(() => {
          if (live) {
            setQuote(null);
            setQuoteError("Could not read the naira rate right now.");
          }
        })
        .finally(() => clearTimeout(abortTimer));
    };
    load();
    const timer = setInterval(load, 30_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [currency, quoteAttempt]);

  const cngnReady = chain?.payTokens.includes("cNGN") && Boolean(chain?.vaults.cNGN);

  // Service cards and the hero menu on the home page pick the job type
  // here, so "Order" lands on the hire form with the right job selected.
  useEffect(() => {
    const onSelect = (e: Event) => {
      const t = (e as CustomEvent<JobType>).detail;
      if (JOB_TYPES.includes(t)) setJobType(t);
    };
    window.addEventListener("ikenga:select-job", onSelect);
    return () => window.removeEventListener("ikenga:select-job", onSelect);
  }, []);

  async function connect() {
    setConnectError(null);
    try {
      setAccount(await connectInjected());
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : "Your wallet did not connect.");
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!account) {
      setError("Connect your Celo wallet first — the job is paid from that wallet.");
      return;
    }
    setBusy(true);
    try {
      composeJobBrief(jobType, description, briefDetails);
      await ensureWalletSession(account);
      const res = await fetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobType, description, briefDetails, customerWallet: account, payCurrency: currency }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not create the job");
      setResult(data.job);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the job");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card pad">
      <span className="chip live">
        <span className="dot" /> Hire Ikenga
      </span>
      <h2 style={{ fontSize: 24, marginTop: 14 }}>Every job costs $1.</h2>
      <p style={{ marginTop: 8, color: "var(--ink-2)", lineHeight: 1.6 }}>
        You pay $1 into escrow and only pay if you accept the work. If you
        turn it down, you get your $1 back.
      </p>

      <form onSubmit={submit} style={{ marginTop: 24, display: "grid", gap: 20 }}>
        <div>
          <label className="field">
            What do you need done?
            <span className="hint">Pick a job — every job is $1.</span>
          </label>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginTop: 10 }}>
            {JOB_TYPES.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setJobType(t)}
                className={`job-pick ${jobType === t ? "on" : ""}`}
              >
                {JOB_LABELS[t]} <span className="price">· $1</span>
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="field">
            How do you want to pay?
            <span className="hint">Every job is $1 — in USDT, or in naira (cNGN) at the live rate.</span>
          </label>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginTop: 10 }}>
            {(chain?.payTokens ?? ["USDT"]).map((t) => {
              const isCngn = t === "cNGN";
              const disabled = isCngn && !cngnReady;
              return (
                <button
                  key={t}
                  type="button"
                  disabled={disabled}
                  onClick={() => setCurrency(t)}
                  className={`job-pick ${currency === t ? "on" : ""}`}
                  style={disabled ? { opacity: 0.55, cursor: "not-allowed" } : undefined}
                >
                  {t === "USDC" ? "Test USDC" : t}{" "}
                  <span className="price">
                    ·{" "}
                    {isCngn
                      ? disabled
                        ? "not on yet"
                        : quote
                          ? `about ${quote.priceDisplay}`
                          : quoteError
                            ? "rate not loading"
                            : "loading the rate…"
                      : "$1"}
                  </span>
                </button>
              );
            })}
          </div>
          {currency === "cNGN" && quote && (
            <p style={{ marginTop: 8, fontSize: 13, color: "var(--muted)" }}>
              About {quote.rate} cNGN per $1 right now. The exact amount is
              fixed when you hire — the rate moving after that does not
              change what you pay.
            </p>
          )}
          {currency === "cNGN" && quoteError && (
            <p style={{ marginTop: 8, fontSize: 13, color: "var(--muted)" }}>
              {quoteError}{" "}
              <button
                type="button"
                onClick={() => setQuoteAttempt((n) => n + 1)}
                style={{ textDecoration: "underline", background: "none", border: "none", padding: 0, font: "inherit", color: "inherit", cursor: "pointer" }}
              >
                Try again
              </button>{" "}
              — or pay in USDT for now.
            </p>
          )}
          {chain?.payTokens.includes("cNGN") && !cngnReady && (
            <p style={{ marginTop: 8, fontSize: 13, color: "var(--muted)" }}>
              Paying in naira is not switched on yet — pay in USDT for now.
            </p>
          )}
        </div>

        <JobBriefFields jobType={jobType} values={briefDetails} onChange={(key,value)=>setBriefDetails(previous=>({...previous,[key]:value}))} />
        <div>
          <label htmlFor="description" className="field">
            {jobType === "market-report" ? "Questions the report must answer" : "Services, prices and other details"}
            <span className="hint">Include exact facts, opening hours and anything the finished work must contain.</span>
          </label>
          <textarea
            id="description"
            required
            rows={5}
            maxLength={2500}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={DESCRIPTION_PLACEHOLDERS[jobType]}
            style={{ marginTop: 10, width: "100%", resize: "vertical" }}
          />
          {jobType === "promo-video" && <p className="hint" style={{marginTop:8}}>Your promo includes animated slides and an HTML download. Compatible browsers can also export a silent video as MP4 or WebM.</p>}
        </div>

        <div>
          <label className="field">
            Your Celo wallet
            <span className="hint">Connect the wallet you will pay from. Only that wallet can accept or turn down the work.</span>
          </label>
          {!account ? (
            <button onClick={connect} className="btn leaf lg block" style={{ marginTop: 10 }} type="button">
              Connect your Celo wallet
            </button>
          ) : (
            <div style={{ marginTop: 10, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              <input
                type="text"
                value={account}
                readOnly
                aria-label="Your connected wallet address"
                style={{ flex: 1, minWidth: 200 }}
              />
              <button onClick={connect} className="btn" type="button">
                Change wallet
              </button>
            </div>
          )}
          {connectError && <p className="error" style={{ marginTop: 10 }}>{connectError}</p>}
        </div>

        {error && <p className="error">{error}</p>}

        <button type="submit" disabled={busy || !account} className="btn leaf lg block">
          {busy
            ? "Checking with the CFO…"
            : currency === "cNGN" && quote
              ? `Hire Ikenga — about ${quote.priceDisplay}`
              : "Hire Ikenga — $1"}
        </button>
        <p className="note" style={{ textAlign: "center" }}>
          First you connect your wallet, then you pay{" "}
          {currency === "cNGN" && quote ? `about ${quote.priceDisplay}` : "$1"} into escrow. The
          work only starts once the money is in.
        </p>
      </form>

      {result && (
        <div
          style={{
            marginTop: 20,
            borderRadius: 12,
            border: "1px solid #cfe6bc",
            background: "var(--accent-soft)",
            padding: 16,
            fontSize: 14.5,
          }}
        >
          <p style={{ fontWeight: 700, color: "var(--accent-ink)" }}>
            Job created — {result.id}
          </p>
          <p style={{ marginTop: 6 }}>
            {JOB_LABELS[result.jobType]} ·{" "}
            {result.payCurrency === "cNGN"
              ? `${(BigInt(result.priceAtomic) / 1_000_000n).toLocaleString("en-NG")} cNGN`
              : `$${result.priceUsdc}`}
            {result.payCurrency === "cNGN" && result.priceRate ? ` (fixed at ${result.priceRate} cNGN per $1)` : ""}
          </p>
          <p style={{ marginTop: 6, color: "var(--ink-2)" }}>{result.cfoReason}</p>
          <p className="mono" style={{ marginTop: 10, fontSize: 12, color: "var(--muted)", wordBreak: "break-all" }}>
            The CFO&apos;s decision, written down: {result.decisionHash}
          </p>
          <PayPanel
            jobId={result.id}
            description={result.description}
            customerWallet={account ?? ""}
            payCurrency={result.payCurrency}
            priceAtomic={result.priceAtomic}
            priceRate={result.priceRate}
            tokenAddress={result.tokenAddress}
            vaultAddress={result.vaultAddress}
            account={account}
          />
        </div>
      )}
    </div>
  );
}
