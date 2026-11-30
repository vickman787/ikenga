import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLedger } from "@ikenga/ledger";
import { setLedgerForTests, listHires } from "@/lib/jobs";
import { POST } from "./route.js";
import { signToken, SESSION_COOKIE } from "@/lib/walletSession";

const { mockVerifySelf } = vi.hoisted(() => ({ mockVerifySelf: vi.fn() }));
vi.mock("@ikenga/payments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ikenga/payments")>();
  return { ...actual, verifySelfAgentId: mockVerifySelf };
});

const CUSTOMER = "0x0000000000000000000000000000000000000002";
const verified = {
  agentId: "213",
  agentAddress: "0x0000000000000000000000000000000000000000",
  verified: true,
  reason: "VERIFIED",
  checkedAt: new Date().toISOString(),
};

beforeEach(() => {
  vi.stubEnv("IKENGA_SESSION_SECRET", "test-only-32-character-session-secret");
  setLedgerForTests(new MemoryLedger());
  mockVerifySelf.mockResolvedValue(verified);
});
afterEach(() => vi.unstubAllEnvs());

async function createJob() {
  return POST(new Request("http://localhost/api/jobs", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "http://localhost",
      cookie: SESSION_COOKIE + "=" + signToken({ kind: "session", address: CUSTOMER, origin: "http://localhost", expires: Date.now() + 60_000 }),
    },
    body: JSON.stringify({ jobType: "flyers", description: "Flyers for a market stall", customerWallet: CUSTOMER }),
  }));
}

describe("POST /api/jobs Self Agent ID gate", () => {
  it("refuses an unverified Ikenga agent before a draft or payment is created", async () => {
    mockVerifySelf.mockResolvedValue({ ...verified, verified: false, reason: "NOT_REGISTERED" });

    const response = await createJob();
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.error).toMatch(/Self Agent ID is not verified/);
    expect(body.error).toMatch(/No job payment was requested/);
    expect(await listHires()).toHaveLength(0);
  });

  it("fails closed without creating a job when the Self registry is unavailable", async () => {
    mockVerifySelf.mockResolvedValue({ ...verified, verified: false, reason: "CHAIN_UNREADABLE" });

    const response = await createJob();
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body.error).toMatch(/could not confirm its Self Agent ID/);
    expect(body.error).toMatch(/No job payment was requested/);
    expect(await listHires()).toHaveLength(0);
  });
  it("allows a verified Ikenga agent to create the job", async () => {
    const response = await createJob();
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(body.job.id).toBeTruthy();
    expect(await listHires()).toHaveLength(1);
  });
});