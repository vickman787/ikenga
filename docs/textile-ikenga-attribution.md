# Add Ikenga attribution to Textile FX swaps

## Goal

Make Ikenga's assigned Celo builder code appear in the ERC-8021 attribution suffix on the USDT-to-cNGN swap transaction returned by Textile FX. Preserve Textile's own attribution and keep the swap executable. Do not alter contracts or manually rewrite the returned swap calldata.

## What the repo currently does

- The worker already loads `IKENGA_ATTRIBUTION_TAG` into `config.attributionTag` in `apps/agent/src/boss-worker.ts`.
- The bill worker requests a Textile firm quote in the `firmQuote` callback in that same file, but it currently does not send `includeAttribution` or `builderCodes`.
- `packages/payments/src/textile.ts` supports `includeAttribution` and up to three `builderCodes`. The builder code validator permits `[a-z0-9_]{1,32}` and rejects only reserved `textile_` and `tp_` prefixes. The assigned `celo_...` value should fit, but validate it rather than assuming.
- The swap sender intentionally broadcasts Textile's returned swap calldata unchanged (`sendRaw`). Do not append another suffix with `sendTagged`; ERC-8021 indexers read the last suffix, so adding a second can mask the first.
- Textile's current docs say attribution is opt-in and describe `includeAttribution: true` plus `builderCodes: ["bc_yourcode"]` for partner API key requests. They say attribution suffix may be null for keyless/wallet sessions and aggregator keys.

## Implementation

1. In `apps/agent/src/boss-worker.ts`, update only the Textile firm-quote request body to include:

   ```ts
   includeAttribution: true,
   builderCodes: [config.attributionTag],
   ```

   Keep the value sourced from the existing required `IKENGA_ATTRIBUTION_TAG`; do not hard-code the code or add a second config secret. Do not change the preview request unless Textile documents a need for it; preview transactions are not broadcast.

2. Keep the execution path unchanged: approve as currently implemented, then broadcast `quote.transactions.swap` byte-for-byte via the existing raw sender. Do not send the swap through `sendTagged`, and do not manually concatenate the Celo suffix.

3. Add/update tests so they prove:
   - the firm `/v2/rfq/request` body has `includeAttribution: true` and the exact configured Celo builder code in `builderCodes`;
   - invalid or reserved builder codes still fail validation;
   - swap calldata is unchanged from Textile's response and is sent through the raw path exactly once;
   - when Textile returns `attributionSuffix`, it is present on the final calldata and includes Ikenga's builder code (test this with a realistic ERC-8021 fixture, not just a marker-byte assertion).

4. Update `docs/judge-path.md` and the relevant README section. Say the implementation requests the combined Textile + Ikenga attribution suffix, but distinguish that from verified indexer credit until an actual transaction and the hackathon/indexer confirm it.

## Credential and compatibility checks

Before representing this as working in production:

- Confirm the production worker has a Textile **partner API key** configured. Do not print, paste, or commit its value. The Textile docs state that keyless/wallet and aggregator sessions may return no attribution suffix; if the current worker is keyless, code changes alone may not result in any tag.
- Confirm the exact `IKENGA_ATTRIBUTION_TAG` is the assigned hackathon builder code (for example, `celo_...`), not a self-invented value. Do not expose the private worker key or API key.
- Check Textile's response for `attributionSuffix` and decode/check the final `transactions.swap.data` locally before signing/broadcasting. If the returned suffix is absent or does not contain Ikenga's code, fail closed for attribution-sensitive execution or clearly report the limitation; do not silently claim success.
- Ask Textile or the hackathon/indexer owner to confirm the Celo code is accepted in `builderCodes` and that the indexer credits a transaction containing Textile's code plus Ikenga's code. API acceptance alone does not prove leaderboard/indexer credit.

## Validation and rollout

1. Run the payments and agent unit tests, then the repo's normal build/typecheck.
2. Use a mocked Textile API response first. Never run a real swap as a test.
3. Deploy the worker update separately from the web app, using the existing worker rollout/rollback process. Confirm the worker starts and can request a quote before enabling any live bill execution.
4. For end-to-end proof, use only a real, user-approved bill and amount. Inspect the mined transaction calldata and the relevant Celo/indexer attribution view. Record the tx hash and whether the indexer credits Ikenga. Do not manufacture a transaction or spend funds without the user's explicit approval.

## Acceptance criteria

- Textile's firm quote request includes the configured Ikenga builder code without changing the quote's taker or payment amounts.
- Existing quote, approval, swap, and payout behavior remains intact.
- The swap is not double-tagged; the returned transaction calldata is preserved exactly.
- Tests establish request-body behavior and calldata preservation.
- Documentation clearly separates API-level tagging from confirmed on-chain/indexer attribution.
- No claim of verified attribution is made until a real approved transaction is confirmed by the relevant indexer.

## References

- Textile RFQ attribution documentation: https://docs.textilecredit.com/api/v2/rfq.html
- Textile API v2 overview: https://docs.textilecredit.com/api/v2/
- Repo implementation: `apps/agent/src/boss-worker.ts`, `apps/agent/src/bills.ts`, `packages/payments/src/textile.ts`, and `packages/payments/src/textile.test.ts`
