# Ikenga — judge path (Step 2)

This document began as a Step 2 verification snapshot from 2026-11-21.
It is retained as a historical checklist; the production bill proof below
was added on 2026-11-29 and supersedes the old statement that no live swap
had run. The Sepolia end-to-end job remains separate from the Celo mainnet
bill flow because Textile has no Sepolia corridor.

## Production bill proof (Celo mainnet)

The ₦1,500 Ajo bill `bill_mx05v1li_qfeas3` completed. The recorded swap
receipt is [0xb17b56edc70f08a74762406237d6b50f96cd3d51e7ba0df7c358f7d2024b6399](https://celoscan.io/tx/0xb17b56edc70f08a74762406237d6b50f96cd3d51e7ba0df7c358f7d2024b6399)
(block 83955321; 1.042252 USDT to 1,500 cNGN). The supplier payout receipt is
[0x64d8f857c5079f2e5df2d82a0476cc568cf8c36e6ead9a27d8b755d4c355ad23](https://celoscan.io/tx/0x64d8f857c5079f2e5df2d82a0476cc568cf8c36e6ead9a27d8b755d4c355ad23)
(1,500 cNGN). See [`naira-bill.md`](naira-bill.md) for the evidence limits
and full flow.

The original payer-funding transaction hash was not captured in the
available project evidence. The payer and supplier wallet addresses are
different, but their real-world relationship is not independently known.
Textile's swap attribution is also unresolved: the firm-quote request now
asks for a combined Textile + Ikenga attribution suffix (see the
attribution caveat below), but the recorded swap predates that request
and no indexer result is documented here. Do not claim those two points
as independently proven until the evidence is obtained.

## Try it in 60 seconds

1. Run the app: `pnpm install`, then `pnpm --filter @ikenga/web dev`.
   Open http://localhost:3000.
2. Pick a $1 job (website, promo video, flyers, market report), describe it,
   enter a Celo wallet address, and submit.
3. You get a job id, the $1 price, the CFO bond, and a CFO decision hash.
4. Check the public log: `GET /api/cfo` (hash-chained decisions,
   `verify.ok`), `GET /api/traction` (numbers generated from the ledger,
   never hand-typed), `GET /api/jobs/<id>` (order + decisions + FX swaps +
   reconciliation).

## Historical implementation checks (verified 2026-11-21)

- **Tests:** 132 TypeScript tests pass (9 skipped, all live-gated),
  **48 Foundry tests pass** (`forge test`, escrow + vault + invariants).
  `pnpm typecheck` and `pnpm --filter @ikenga/web build` pass.
- **Contracts:** real `JobEscrow` (fund exactly 1 USDT, accept → vault,
  reject → refund + bond, 48 h deadline release) and `IkengaVault`
  (buckets, maxMove 5 USDT, per-agent allowances, bond cover,
  propose/coSign, no function sends to an arbitrary address). Not deployed,
  not audited.
- **x402 (Celo facilitator):** real verify/settle delegation, route config,
  buyer client with spend controls, `sendTagged()` — the one chokepoint
  for the agent's own txs (CIP-64 feeCurrency + ERC-8021 attribution).
  Retry header resolved: `PAYMENT-SIGNATURE` (v2). Live `/supported`
  verified: 10 mainnet assets, Sepolia USDC only.
- **Textile FX:** full RFQ client (preview / levels / firm quote / submit /
  cancel / executeSwap). Live read-only check recorded earlier: Celo USDT→cNGN
  levels — min $1, max ≈ $42,442, 9 levels; $10 preview → 14,440.67 cNGN
  (~₦1,444/USDT, 2 bps fee). One live mainnet swap and supplier payout are
  now documented above; further production runs are not implied.
- **Self Agent ID:** `@selfxyz/agent-sdk` lookup plus direct registry read,
  sybil check, 1-hour cache, nullifier never returned/stored. Current web
  code checks Ikenga's configured agent before job creation, before escrow
  registration (before customer funding), and again before work starts.
  Refused or unavailable checks stop new work; funded jobs remain in escrow
  and can use the existing refund flow. Unit tests cover verified and refused
  responses. Production Self configuration and a live verified response
  still need to be checked separately.
- **ERC-8004:** registries verified read-only via cast (Sepolia
  `0x8004A818…`, mainnet `0x8004A169…`, `name() = "AgentIdentity"`).
  Registration script ready, not executed.
- **Ledger/agent:** hash-chained log now stores full entry text and
  verifies from it; `reconcile()` settles only with a tx hash; the agent
  loop is real (price → Self gate → work → x402 tool payments → FX leg →
  cNGN payout), with `decide()`/`decideFx()` pure and tested. The creative
  work itself is still a labelled stub — the money path is real, the
  deliverable is not yet automated.

## Historical Sepolia checklist (snapshot from 2026-11-21)

Run `pnpm --filter @ikenga/agent exec:sepolia` — it prints the blocked list
(2/6 checks pass today: Sepolia RPC reachable, agent-run refuses
fail-closed at the unregistered Self gate).

1. **Named real user** (plan §3.1): this was open in the original snapshot;
   the Ajo bill above now provides a real obligation and supplier payout.
2. **Self registration**: the user scans a real passport/ID in the Self app
   (testnet: mock documents only) — `self-agent register init --mode linked`,
   then `AGENT_PRIVATE_KEY` in `.env` only. Until then the gate refuses
   everything, by design.
3. **Funding**: a funded test wallet + `X402_API_KEY` (dashboard, GitHub
   sign-in) for Sepolia USDC settlement and a small CELO balance for deploy
   gas remain requirements for that separate testnet run. The Ajo mainnet
   bill funding and conversion are documented above.
4. **Attribution tag**: the assigned `celo_…` code from Loops registration.
   `sendTagged()` refuses to send without it — by design.
5. **Sepolia deploy**: contracts deploy + verify on Sepolia, then the
   Sepolia end-to-end job (escrow → x402 payment → accept → vault release).
6. **Mainnet swap**: one USDT→cNGN swap and supplier payout completed for
   the Ajo bill above. This does not prove repeatability or replace a
   Sepolia escrow end-to-end run.

## Attribution caveat (found in Step 2; firm-quote request updated 2026-12-01)

The bill worker's Textile firm-quote request now asks for the combined
suffix: `includeAttribution: true` plus `builderCodes:
[IKENGA_ATTRIBUTION_TAG]` (apps/agent/src/boss-worker.ts). Textile is
asked to merge Ikenga's assigned builder code into the one ERC-8021
suffix it appends to `transactions.swap.data`, and the worker still
broadcasts that calldata byte-for-byte through the raw sender — never a
second suffix at send time. When a quote lands, the worker logs what the
answer actually was (combined suffix / suffix without Ikenga's code /
no suffix), and unit tests cover the request body, code validation,
byte-for-byte calldata preservation, and suffix decoding.

That is API-level tagging, not verified indexer credit:

- The production swap above was mined before this request existed, so
  its calldata carries only Textile's own tag.
- Keyless/wallet sessions and aggregator keys can return no attribution
  suffix at all; a Textile partner API key is required for suffix
  inclusion to be dependable. Whether the production worker has one is an
  operator check — never print or commit its value.
- API acceptance of the Celo code in `builderCodes` does not prove the
  hackathon indexer credits a combined Textile + Ikenga suffix to Ikenga.
  No claim of verified attribution is made until a real, user-approved
  bill transaction is mined, its calldata is inspected, and the relevant
  indexer/hackathon view confirms the credit.

The agent's own txs
(registration, approval, cNGN payout, escrow/vault) are tagged with
Ikenga's code via `sendTagged()`; x402 settlements carry no tag today
(the facilitator submits them). Do not count x402 settlements for
traction.
