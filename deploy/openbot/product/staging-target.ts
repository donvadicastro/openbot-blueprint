/** Private staging target protocol. The caller must enforce release approvals before deploy. */
export type StagingOperation = { operationId: string; projectId: string; candidateDigest: string; target: string; resourceId?: string; expectedGeneration?: number };
export type StagingReceipt = StagingOperation & { receiptId: string };
export type StagingLookup = { status: "confirmed"; receipt: StagingReceipt } | { status: "not-found" | "uncertain" | "stale" | "busy" };
export type StagingVerification = { status: "verified"; verificationId: string; receipt: StagingReceipt } | { status: "uncertain" };

export type StagingState = { resourceId: string; generation: number; candidateDigest: string | null; busy: boolean };

const validText = (item: unknown): item is string => typeof item === "string" && item.trim().length > 0 && item.length <= 300;
const validGeneration = (item: unknown): item is number => typeof item === "number" && Number.isSafeInteger(item) && item >= 0;
function validOperation(value: StagingOperation) {
  return [value.operationId, value.projectId, value.candidateDigest, value.target].every(validText) &&
    (value.resourceId === undefined && value.expectedGeneration === undefined ||
      validText(value.resourceId) && validGeneration(value.expectedGeneration));
}
function matches(value: Record<string, unknown>, operation: StagingOperation) {
  return value.operationId === operation.operationId && value.projectId === operation.projectId &&
    value.candidateDigest === operation.candidateDigest && value.target === operation.target &&
    value.resourceId === operation.resourceId && value.expectedGeneration === operation.expectedGeneration;
}

/** Only an administrator-configured endpoint is accepted; model-provided URLs never enter this API. */
export function createStagingTarget(endpoint: string, token: string) {
  const base = new URL(endpoint);
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || token.length < 32) {
    throw new Error("Configure a private staging endpoint and token.");
  }
  async function call(path: "deploy" | "lookup", operation: StagingOperation): Promise<StagingLookup> {
    if (!validOperation(operation)) throw new Error("Invalid staging operation binding.");
    try {
      const response = await fetch(new URL(`/internal/staging/${path}`, base), {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(operation),
      });
      if (!response.ok) return { status: "uncertain" };
      const payload: unknown = await response.json();
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) return { status: "uncertain" };
      const item = payload as Record<string, unknown>;
      // Only a lookup is allowed to establish absence. Deploy failures are always uncertain.
      if (path === "lookup" && item.status === "not-found" && matches(item,operation)) return { status: "not-found" };
      if (path === "deploy" && operation.resourceId && (item.status === "stale" || item.status === "busy") && matches(item,operation)) {
        return { status: item.status };
      }
      if (item.status !== "confirmed" || !item.receipt || typeof item.receipt !== "object" || Array.isArray(item.receipt)) return { status: "uncertain" };
      const receipt = item.receipt as Record<string, unknown>;
      if (!matches(receipt,operation) || typeof receipt.receiptId !== "string" || !receipt.receiptId || receipt.receiptId.length > 300) return { status: "uncertain" };
      return { status: "confirmed", receipt: { ...operation, receiptId: receipt.receiptId } };
    } catch { return { status: "uncertain" }; }
  }
  async function verify(receipt: StagingReceipt): Promise<StagingVerification> {
    if (!validOperation(receipt) || typeof receipt.receiptId !== 'string' || !receipt.receiptId || receipt.receiptId.length > 300) throw new Error('Invalid staging receipt binding.');
    try {
      const response = await fetch(new URL('/internal/staging/verify', base), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(receipt) });
      if (!response.ok) return { status: 'uncertain' };
      const payload: unknown = await response.json();
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { status: 'uncertain' };
      const item = payload as Record<string, unknown>, verified = item.verification as Record<string, unknown> | undefined;
      if (item.status !== 'verified' || !verified || typeof verified !== 'object' || Array.isArray(verified) ||
          !matches(verified,receipt) || verified.receiptId !== receipt.receiptId || typeof verified.verificationId !== 'string' ||
          !verified.verificationId || verified.verificationId.length > 300) return { status: 'uncertain' };
      return { status: 'verified', verificationId: verified.verificationId, receipt };
    } catch { return { status: 'uncertain' }; }
  }
  async function current(target: string): Promise<StagingState | undefined> {
    if (!validText(target)) throw new Error('Invalid staging target.');
    try {
      const response = await fetch(new URL('/internal/staging/current',base), {
        method:'POST', redirect:'error', signal:AbortSignal.timeout(30000),
        headers:{ 'content-type':'application/json',authorization:`Bearer ${token}` }, body:JSON.stringify({ target }),
      });
      if (!response.ok) return;
      const item = await response.json() as Partial<StagingState> & { target?:unknown } | null;
      if (item?.target !== target || !validText(item.resourceId) || !validGeneration(item.generation) ||
          (item.candidateDigest !== null && !validText(item.candidateDigest)) || typeof item.busy !== 'boolean') return;
      return { resourceId:item.resourceId,generation:item.generation,candidateDigest:item.candidateDigest,busy:item.busy };
    } catch { return undefined; }
  }
  return { deploy: (operation: StagingOperation) => call("deploy", operation), lookup: (operation: StagingOperation) => call("lookup", operation), verify, current };
}
