/**
 * Boss worker config — pure parts only (no chain, no site, no keys
 * leave this file): .env parsing, config resolution, picking the
 * deliverable content out of a stored report, and the bill firm-quote
 * attribution asks (the request body carrying includeAttribution plus
 * the configured builder code, and the plain-words reporter for
 * Textile's answer — the HTTP exchange is a mocked fetch). The live
 * passes are proven by the Sepolia end-to-end run, not by unit tests.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encodeFunctionData, parseAbi, type Hex } from "viem";
import {
  buildRfqRequestBody,
  ERC8021_MARKER,
  parseAttribution,
  TEXTILE_CELO_REACTOR,
  TextileClient,
  toDataSuffix,
  type FirmQuote,
} from "@ikenga/payments";
import { CNGN_ADDRESS } from "./bills.js";
import {
  billFirmQuoteInput,
  describeFirmQuoteAttribution,
  MAINNET_TOKEN_ADDRESS,
  MAINNET_VAULT_ADDRESS,
  MAX_STEP_CALLS_PER_JOB_PER_RUN,
  driveInProgressJobs,
  loadEnvFile,
  parseEnvFile,
  reportToDeliverableContent,
  resolveBossConfig,
} from "./boss-worker.js";

const BOSS_KEY = `0x${"1".repeat(64)}`;
/** A plain public address (bills.test.ts uses the same one) — not a key. */
const TAKER_ADDRESS = "0x61aD7AEAC0B94C91B4681d1D8624d82d5DaF4Fc0";
const IKENGA_TAG = "celo_5144280c393f";

describe("parseEnvFile", () => {
  it("parses KEY=VALUE, skips comments and blanks, strips export and quotes", () => {
    const parsed = parseEnvFile(
      [
        "# a comment",
        "",
        "IKENGA_CHAIN=sepolia",
        "export IKENGA_BOSS_PRIVATE_KEY=0xabc",
        'IKENGA_ATTRIBUTION_TAG="celo_5144280c393f"',
        "IKENGA_SITE_URL='http://localhost:3000'",
      ].join("\n"),
    );
    expect(parsed).toEqual({
      IKENGA_CHAIN: "sepolia",
      IKENGA_BOSS_PRIVATE_KEY: "0xabc",
      IKENGA_ATTRIBUTION_TAG: "celo_5144280c393f",
      IKENGA_SITE_URL: "http://localhost:3000",
    });
  });

  it("never includes a key for a line without =", () => {
    expect(parseEnvFile("JUSTAKEY\nA=1")).toEqual({ A: "1" });
  });
});

describe("resolveBossConfig", () => {
  const base = {
    IKENGA_BOSS_PRIVATE_KEY: BOSS_KEY,
    IKENGA_ATTRIBUTION_TAG: "celo_5144280c393f",
  };

  it("mainnet defaults to the deployed vault, token and Ankr RPC", () => {
    const config = resolveBossConfig({ ...base });
    expect(config.chain).toBe("mainnet");
    expect(config.chainId).toBe(42220);
    expect(config.vaultAddress).toBe(MAINNET_VAULT_ADDRESS);
    expect(config.tokenAddress).toBe(MAINNET_TOKEN_ADDRESS);
    expect(config.rpcUrl).toBe("https://rpc.ankr.com/celo");
    expect(config.siteUrl).toBe("https://ikenga-two.vercel.app");
  });

  it("sepolia needs both addresses from env — it never guesses them", () => {
    expect(() =>
      resolveBossConfig({ ...base, IKENGA_CHAIN: "sepolia" }),
    ).toThrow(/IKENGA_VAULT_ADDRESS/);
    const config = resolveBossConfig({
      ...base,
      IKENGA_CHAIN: "sepolia",
      IKENGA_VAULT_ADDRESS: "0x1A6d11A97e83f563bdA7811413097212362e0EcD",
      IKENGA_TOKEN_ADDRESS: "0x01C5C0122039549AD1493B8220cABEdD739BC44E",
      IKENGA_SITE_URL: "http://localhost:3000/",
    });
    expect(config.chain).toBe("sepolia");
    expect(config.chainId).toBe(11142220);
    expect(config.rpcUrl).toBe("https://rpc.ankr.com/celo_sepolia");
    expect(config.siteUrl).toBe("http://localhost:3000");
  });

  it("refuses a bad chain, a missing boss key, and a missing tag", () => {
    expect(() => resolveBossConfig({ ...base, IKENGA_CHAIN: "base" })).toThrow(/IKENGA_CHAIN/);
    expect(() => resolveBossConfig({ IKENGA_ATTRIBUTION_TAG: "celo_5144280c393f" })).toThrow(
      /No boss key found/,
    );
    expect(() => resolveBossConfig({ IKENGA_BOSS_PRIVATE_KEY: "not-a-key" })).toThrow(
      /No boss key found/,
    );
    expect(() => resolveBossConfig({ IKENGA_BOSS_PRIVATE_KEY: BOSS_KEY })).toThrow(
      /IKENGA_ATTRIBUTION_TAG/,
    );
  });

  it("falls back to the agent key on mainnet and the test key on sepolia", () => {
    const mainnet = resolveBossConfig({
      IKENGA_AGENT_PRIVATE_KEY: BOSS_KEY,
      IKENGA_ATTRIBUTION_TAG: "celo_5144280c393f",
    });
    expect(mainnet.bossPrivateKey).toBe(BOSS_KEY);
    const sepolia = resolveBossConfig({
      IKENGA_CHAIN: "sepolia",
      IKENGA_TEST_PRIVATE_KEY: BOSS_KEY,
      IKENGA_ATTRIBUTION_TAG: "celo_5144280c393f",
      IKENGA_VAULT_ADDRESS: "0x1A6d11A97e83f563bdA7811413097212362e0EcD",
      IKENGA_TOKEN_ADDRESS: "0x01C5C0122039549AD1493B8220cABEdD739BC44E",
    });
    expect(sepolia.bossPrivateKey).toBe(BOSS_KEY);
    // An explicit boss key always wins over the fallback.
    const explicit = resolveBossConfig({
      IKENGA_CHAIN: "sepolia",
      IKENGA_BOSS_PRIVATE_KEY: `0x${"2".repeat(64)}`,
      IKENGA_TEST_PRIVATE_KEY: BOSS_KEY,
      IKENGA_ATTRIBUTION_TAG: "celo_5144280c393f",
      IKENGA_VAULT_ADDRESS: "0x1A6d11A97e83f563bdA7811413097212362e0EcD",
      IKENGA_TOKEN_ADDRESS: "0x01C5C0122039549AD1493B8220cABEdD739BC44E",
    });
    expect(explicit.bossPrivateKey).toBe(`0x${"2".repeat(64)}`);
  });
});

describe("loadEnvFile", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ikenga-boss-env-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("fills missing vars from IKENGA_ENV_FILE and never overrides existing env", () => {
    const file = join(dir, ".env");
    writeFileSync(file, "IKENGA_BOSS_PRIVATE_KEY=0xaaa\nIKENGA_ATTRIBUTION_TAG=celo_5144280c393f\n");
    const env: NodeJS.ProcessEnv = { IKENGA_ATTRIBUTION_TAG: "celo_000000000000", IKENGA_ENV_FILE: file };
    loadEnvFile(env);
    expect(env.IKENGA_BOSS_PRIVATE_KEY).toBe("0xaaa");
    expect(env.IKENGA_ATTRIBUTION_TAG).toBe("celo_000000000000");
  });

  it("is silent when no .env exists anywhere", () => {
    const env: NodeJS.ProcessEnv = { IKENGA_ENV_FILE: join(dir, "no-such.env") };
    expect(() => loadEnvFile(env)).not.toThrow();
    expect(env.IKENGA_BOSS_PRIVATE_KEY).toBeUndefined();
  });
});

describe("reportToDeliverableContent", () => {
  it("picks report, html and slides — and null when there is nothing to seal", () => {
    expect(reportToDeliverableContent(null)).toBeNull();
    expect(reportToDeliverableContent({ report: "", html: "", slides: [] })).toBeNull();
    expect(reportToDeliverableContent({ report: "Paystack charges 1.5%." })).toEqual({
      report: "Paystack charges 1.5%.",
    });
    expect(
      reportToDeliverableContent({
        html: "<h1>Ada's Kitchen</h1>",
        slides: [{ title: "Real food", text: "Home cooking." }],
      }),
    ).toEqual({
      html: "<h1>Ada's Kitchen</h1>",
      slides: [{ title: "Real food", text: "Home cooking." }],
    });
  });
});

describe("driveInProgressJobs — the page-closed case", () => {
  it("drives an in-progress job stage by stage until done, and skips jobs that are not in-progress", async () => {
    const calls: string[] = [];
    let steps = 0;
    const fetchStep = async (jobId: string) => {
      calls.push(jobId);
      steps += 1;
      // Two stages, then the job is delivered.
      return { status: 200, done: steps >= 3 };
    };
    const result = await driveInProgressJobs(
      [
        { id: "job-a", status: "in-progress" },
        { id: "job-b", status: "delivered" },
        { id: "job-c", status: "escrowed" },
      ],
      fetchStep,
    );
    expect(calls).toEqual(["job-a", "job-a", "job-a"]);
    expect(result).toEqual({ jobsDriven: 1, stagesDriven: 3, delivered: ["job-a"] });
  });

  it("caps the calls per job — a job that never finishes waits for the next run", async () => {
    let calls = 0;
    const fetchStep = async () => {
      calls += 1;
      return { status: 200, done: false };
    };
    const result = await driveInProgressJobs([{ id: "job-a", status: "in-progress" }], fetchStep);
    expect(calls).toBe(MAX_STEP_CALLS_PER_JOB_PER_RUN);
    expect(result).toEqual({ jobsDriven: 1, stagesDriven: MAX_STEP_CALLS_PER_JOB_PER_RUN, delivered: [] });
  });

  it("stops a job on a failed stage call and drives nothing for it", async () => {
    let calls = 0;
    const fetchStep = async () => {
      calls += 1;
      return { status: 500, done: false };
    };
    const result = await driveInProgressJobs([{ id: "job-a", status: "in-progress" }], fetchStep);
    expect(calls).toBe(1);
    expect(result).toEqual({ jobsDriven: 0, stagesDriven: 0, delivered: [] });
  });

  it("caps the total calls across jobs in one run", async () => {
    let calls = 0;
    const fetchStep = async () => {
      calls += 1;
      return { status: 200, done: false };
    };
    const jobs = [
      { id: "job-a", status: "in-progress" },
      { id: "job-b", status: "in-progress" },
      { id: "job-c", status: "in-progress" },
      { id: "job-d", status: "in-progress" },
    ];
    const result = await driveInProgressJobs(jobs, fetchStep, { maxTotal: 5 });
    expect(calls).toBe(5);
    expect(result.stagesDriven).toBe(5);
    expect(result.jobsDriven).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Bill firm quote — the Textile attribution asks (mocked HTTP only).
// ---------------------------------------------------------------------------

const REACTOR_ABI = parseAbi(["function executeBatch((bytes order, bytes signature)[] orders) returns (bytes)"]);

/** A realistic Textile-attributed swap: an executeBatch-style call whose
 * calldata ends with a genuine ERC-8021 schema-0 suffix carrying
 * Textile's own code plus Ikenga's assigned builder code — what the
 * attribution asks request from Textile. Built with the real tag library,
 * not hand-sliced marker bytes. */
function combinedSuffixSwapData(): Hex {
  const body = encodeFunctionData({
    abi: REACTOR_ABI,
    functionName: "executeBatch",
    args: [[{ order: "0x1111", signature: "0x2222" }]],
  });
  return `${body}${toDataSuffix(["textile_api", IKENGA_TAG]).slice(2)}` as Hex;
}

function firmQuoteFixture(overrides: Partial<FirmQuote> = {}): FirmQuote {
  return {
    rfqId: "rfq_test_1",
    claimToken: "rfqc_test_1",
    status: "quoted",
    sellAmount: "3462600",
    buyAmount: "5000000000",
    feeAmount: "10000",
    takerPays: "3462600",
    rateRay: "1444000000000000000000000000000",
    expiresAt: "2030-01-01T00:01:00.000Z",
    orderDeadline: "2030-01-01T00:01:03.000Z",
    latestOrderDeadline: "2030-01-01T00:01:03.000Z",
    reactor: TEXTILE_CELO_REACTOR,
    taker: TAKER_ADDRESS,
    encodedOrder: "0x1111",
    signature: "0x2222",
    orders: [],
    transactions: { swap: { to: TEXTILE_CELO_REACTOR, data: "0x1234", value: "0" } },
    attributionSuffix: null,
    ...overrides,
  };
}

/** Minimal mocked Textile API: records every fetch call, answers one quoted RFQ. */
function recordingQuotedFetch() {
  const calls: { url: string; init: RequestInit; body: unknown }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init: init ?? {}, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return {
      status: 200,
      headers: new Headers({ "X-Request-Id": "req_test_1" }),
      json: async () => ({
        data: {
          rfqId: "rfq_test_1",
          claimToken: "rfqc_test_1",
          status: "quoted",
          quote: {
            sellAmount: "3462600",
            buyAmount: "5000000000",
            feeAmount: "10000",
            takerPays: "3462600",
            rateRay: "1444000000000000000000000000000",
            expiresAt: "2030-01-01T00:01:00.000Z",
            orderDeadline: "2030-01-01T00:01:03.000Z",
            latestOrderDeadline: "2030-01-01T00:01:03.000Z",
            reactor: TEXTILE_CELO_REACTOR,
            taker: TAKER_ADDRESS,
            encodedOrder: "0x1111",
            signature: "0x2222",
            orders: [],
          },
          transactions: { swap: { to: TEXTILE_CELO_REACTOR, data: "0x1234", value: "0", chainId: 42220 } },
          attributionSuffix: null,
        },
      }),
    };
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

describe("billFirmQuoteInput — the firm-quote attribution ask", () => {
  const config = {
    chainId: 42220,
    tokenAddress: MAINNET_TOKEN_ADDRESS,
    attributionTag: IKENGA_TAG,
  };

  it("requests the combined Textile + Ikenga attribution on the exact-output corridor quote", () => {
    const input = billFirmQuoteInput(config, TAKER_ADDRESS, "5000000000");
    expect(input).toMatchObject({
      chainId: 42220,
      sellToken: MAINNET_TOKEN_ADDRESS,
      buyToken: CNGN_ADDRESS,
      buyAmount: "5000000000",
      taker: TAKER_ADDRESS,
      includeAttribution: true,
      builderCodes: [IKENGA_TAG],
    });
    expect(input.sellAmount).toBeUndefined();
  });

  it("reaches the POST /v2/rfq/request body with includeAttribution: true and the exact configured code", async () => {
    const { fetchFn, calls } = recordingQuotedFetch();
    const client = new TextileClient({ fetchFn });
    const res = await client.requestFirmQuote(billFirmQuoteInput(config, TAKER_ADDRESS, "5000000000"));
    expect(res.kind).toBe("quoted");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/v2/rfq/request");
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].body).toMatchObject({
      chainId: 42220,
      sellToken: MAINNET_TOKEN_ADDRESS,
      buyToken: CNGN_ADDRESS,
      buyAmount: "5000000000",
      taker: TAKER_ADDRESS,
      includeAttribution: true,
      builderCodes: [IKENGA_TAG],
    });
  });

  it("fails request-body validation before any request when the configured code is invalid or reserved", async () => {
    const { fetchFn, calls } = recordingQuotedFetch();
    const client = new TextileClient({ fetchFn });
    const badTags = ["textile_mine", "tp_mine", "CELO_5144280C393F", "not a code", "x".repeat(33)];
    for (const bad of badTags) {
      const input = billFirmQuoteInput({ ...config, attributionTag: bad }, TAKER_ADDRESS, "5000000000");
      expect(() => buildRfqRequestBody(input)).toThrow(/builderCode|reserved/);
      // The client fails while building the request — nothing is sent.
      await expect(client.requestFirmQuote(input)).rejects.toThrow(/builderCode|reserved/);
    }
    expect(calls).toHaveLength(0);
  });
});

describe("describeFirmQuoteAttribution — reporting the answer, never claiming credit", () => {
  it("reports the combined Textile + Ikenga suffix as requested, not indexer-verified", () => {
    const swapData = combinedSuffixSwapData();
    const parsed = parseAttribution(swapData);
    expect(parsed?.schemaId).toBe(0);
    expect(parsed?.codes).toContain(IKENGA_TAG);
    const message = describeFirmQuoteAttribution(
      firmQuoteFixture({
        transactions: { swap: { to: TEXTILE_CELO_REACTOR, data: swapData, value: "0" } },
        attributionSuffix: toDataSuffix(["textile_api", IKENGA_TAG]).slice(2),
      }),
      IKENGA_TAG,
    );
    expect(message).toMatch(/combined Textile \+ Ikenga/);
    expect(message).toMatch(/not yet indexer-verified/);
  });

  it("reports an absent suffix (keyless/wallet and aggregator sessions) as a limit", () => {
    const message = describeFirmQuoteAttribution(firmQuoteFixture(), IKENGA_TAG);
    expect(message).toMatch(/no attribution suffix/);
    expect(message).toMatch(/exactly as returned/);
  });

  it("reports a returned suffix that does not include Ikenga's builder code", () => {
    const textileOnly = toDataSuffix(["textile_api"]);
    const swapData = `${encodeFunctionData({
      abi: REACTOR_ABI,
      functionName: "executeBatch",
      args: [[{ order: "0x1111", signature: "0x2222" }]],
    })}${textileOnly.slice(2)}` as Hex;
    const message = describeFirmQuoteAttribution(
      firmQuoteFixture({
        transactions: { swap: { to: TEXTILE_CELO_REACTOR, data: swapData, value: "0" } },
        attributionSuffix: textileOnly.slice(2),
      }),
      IKENGA_TAG,
    );
    expect(message).toMatch(/does not include Ikenga's builder code/);
    expect(message).toContain(IKENGA_TAG);
  });

  it("reports a returned suffix the swap calldata does not actually carry", () => {
    const message = describeFirmQuoteAttribution(
      firmQuoteFixture({ attributionSuffix: `abcd0200${ERC8021_MARKER.slice(2)}` }),
      IKENGA_TAG,
    );
    expect(message).toMatch(/no readable ERC-8021 suffix/);
  });
});
