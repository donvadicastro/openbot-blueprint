/** Pick the verified release fields from deployment evidence; anything malformed is omitted. */
export function releaseSummary(payload: unknown) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  const value = payload as Record<string, unknown>;
  if (typeof value.target !== "string" || typeof value.candidateRevision !== "string" || typeof value.receipt !== "string" || value.verified !== true) return undefined;
  return { target: value.target, candidateRevision: value.candidateRevision, receipt: value.receipt, verified: true as const };
}
