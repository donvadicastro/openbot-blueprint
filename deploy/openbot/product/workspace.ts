import { ProductError } from "./access.js";
export async function workspaceCall(operation: "ensure" | "check" | "source" | "import" | "run" | "reconcile" | "reset" | "draft" |
  "git-state" | "git-stage" | "git-apply" | "git-lookup" | "method", input: Record<string, unknown>) {
  const endpoint = process.env.WORKSPACE_PROVIDER_URL;
  const token = process.env.WORKSPACE_PROVIDER_TOKEN;
  if (!endpoint || !token) throw new ProductError(409, "workspace_unconfigured", "Configure the project workspace provider before initialization.");
  const installationId = process.env.WORKSPACE_PROVIDER_INSTALLATION_ID;
  const payload = installationId ? { ...input, installationId } : input;
  let response: Response;
  try {
    response = await fetch(new URL("/" + operation, endpoint), {
      method: "POST", redirect: "error", headers: { "content-type": "application/json", authorization: "Bearer " + token },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(240000),
    });
  } catch {
    throw new ProductError(409, "workspace_unavailable", "The project workspace operation needs attention.");
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { code?: string } | null;
    if (body?.code === "workspace_path_too_long") throw new ProductError(409, body.code, "The VM provider path is too long. Set LIMA_HOME to a shorter host directory and restart the workspace provider.");
    throw new ProductError(409, "workspace_unavailable", "The project workspace operation needs attention.");
  }
  const result: unknown = await response.json().catch(() => null);
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new ProductError(409, "workspace_unavailable", "The project workspace returned an invalid response.");
  return result as { id?: string; ready?: boolean; isolated?: boolean; qaSandbox?: string; status?: string; revision?: string | null; baseCommit?: string;
    commit?: string; resourceIdentity?: string; preserves?: boolean; basedOnAccepted?: boolean; receipt?: { id: string; expected: string; candidate: string };
    hasProject?: boolean; files?: number; excludesUncommittedChanges?: boolean; excludedPaths?: string[]; exitCode?: number; stdout?: string; stderr?: string;
    tool?: string; version?: string; parameterDigest?: string; resultDigest?: string };
}
