import { verifySelfAgentId, type SelfVerificationResult } from "@ikenga/payments";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;

export type IkengaSelfGateResult =
  | { ok: true; verification: SelfVerificationResult }
  | { ok: false; status: 403 | 503; error: string; verification?: SelfVerificationResult };

/** Check Ikenga's configured Self Agent ID before any customer funds move. */
export async function checkIkengaSelfAgent(): Promise<IkengaSelfGateResult> {
  let result;
  try {
    const agentAddress = (process.env.SELF_AGENT_ADDRESS ?? ZERO_ADDRESS) as `0x${string}`;
    result = await verifySelfAgentId(agentAddress, process.env.SELF_AGENT_ID, { forceRefresh: true });
  } catch {
    return {
      ok: false,
      status: 503,
      error: "Ikenga could not check its Self Agent ID right now. No job payment was requested; please try again shortly.",
    };
  }

  if (result.verified) return { ok: true, verification: result };

  const temporaryFailure = result.reason === "CHAIN_UNREADABLE" || result.reason === "VERIFICATION_FAILED";
  return {
    ok: false,
    status: temporaryFailure ? 503 : 403,
    verification: result,
    error: temporaryFailure
      ? "Ikenga could not confirm its Self Agent ID right now. No job payment was requested; please try again shortly."
      : `Ikenga's Self Agent ID is not verified (${result.reason}). No job payment was requested. Please try again after verification is restored.`,
  };
}
