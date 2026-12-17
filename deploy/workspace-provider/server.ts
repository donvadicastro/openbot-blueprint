import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";
import { join, resolve } from "node:path";
import type { BusinessWorkspace } from "../../src/types.js";
import { workspaceEgressFromEnv } from "./egress-runtime.js";
import { LimaPathError, LimaWorkspaceProvider } from "./lima.js";
import { draftBindingPattern, gitRevisionPattern } from "./draft-workspace.js";
import { installedMethodsFromBlueprint, runInstalledMethod, type InstalledMethod } from "./method-run.js";

export function workspaceServer(options: {
  token: string;
  installationId: string;
  sourceRoot: string;
  provider?: LimaWorkspaceProvider;
  methods?: readonly InstalledMethod[];
}) {
  if (options.token.length < 32) throw new Error("Configure a workspace provider token of at least 32 characters.");
  const provider = options.provider ?? new LimaWorkspaceProvider();
  const pending = new Map<string, Promise<unknown>>();
  const imports = new Map<string, Promise<unknown>>();
  return createServer(async (request, response) => {
    const provided = Buffer.from(request.headers.authorization ?? "");
    const expected = Buffer.from("Bearer " + options.token);
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      response.writeHead(401).end();
      return;
    }
    if (request.method !== "POST") { response.writeHead(405).end(); return; }
    try {
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of request) {
        length += chunk.length;
        if (length > 65536) throw new Error("Request is too large.");
        chunks.push(chunk);
      }
      const input = JSON.parse(Buffer.concat(chunks).toString());
      if (input.installationId !== options.installationId || typeof input.projectId !== "string"
        || !/^[a-zA-Z0-9-]{1,80}$/.test(input.projectId)) throw new Error("Project binding is invalid.");
      const id = provider.id(options.installationId, input.projectId);
      let result: unknown;
      if (request.url === "/check") result = await provider.check(id);
      else if (request.url === "/source") result = await provider.sourceStatus(id);
      else if (request.url === "/ensure") {
        let operation = pending.get(id);
        if (!operation) {
          operation = provider.ensure(options.installationId, input.projectId, input.profile as BusinessWorkspace);
          pending.set(id, operation);
          operation.finally(() => pending.delete(id)).catch(() => {});
        }
        result = await operation;
      } else if (request.url === "/draft") {
        if (typeof input.draft !== "string" || !draftBindingPattern.test(input.draft) ||
            typeof input.sourceRevision !== "string" || !gitRevisionPattern.test(input.sourceRevision) ||
            (input.previousCandidate !== undefined && (typeof input.previousCandidate !== "string" || !gitRevisionPattern.test(input.previousCandidate))) ||
            (input.deployedCandidate !== undefined && (typeof input.deployedCandidate !== "string" || !gitRevisionPattern.test(input.deployedCandidate)))) {
          throw new Error("Invalid draft binding.");
        }
        result = await provider.prepareDraft(id,input.draft,input.sourceRevision,input.previousCandidate,input.deployedCandidate);
      } else if (request.url === "/git-state" || request.url === "/git-stage" ||
                 request.url === "/git-apply" || request.url === "/git-lookup") {
        if (typeof input.sourceRevision !== "string" || !gitRevisionPattern.test(input.sourceRevision)) throw new Error("Invalid Git source.");
        if (request.url === "/git-state") result = await provider.sharedGitState(id,input.sourceRevision);
        else if (request.url === "/git-stage") {
          if (typeof input.draft !== "string" || !draftBindingPattern.test(input.draft) ||
              typeof input.candidate !== "string" || !gitRevisionPattern.test(input.candidate) ||
              (input.previous !== undefined && (typeof input.previous !== "string" || !gitRevisionPattern.test(input.previous)))) throw new Error("Invalid Git candidate.");
          result = await provider.stageGitCandidate(id,input.draft,input.sourceRevision,input.candidate,input.previous);
        } else {
          const operation = input.operation;
          if (!operation || typeof operation.id !== "string" || !draftBindingPattern.test(operation.id) ||
              typeof operation.expected !== "string" || !gitRevisionPattern.test(operation.expected) ||
              typeof operation.candidate !== "string" || !gitRevisionPattern.test(operation.candidate)) throw new Error("Invalid Git operation.");
          result = request.url === "/git-apply" ? await provider.applySharedGit(id,input.sourceRevision,operation)
            : await provider.lookupSharedGit(id,input.sourceRevision,operation);
        }
      } else if (request.url === "/reset") {
        if (typeof input.operationKey !== "string" || !/^[a-zA-Z0-9._:-]{1,200}$/.test(input.operationKey)) throw new Error("Invalid operation key.");
        result = await provider.resetWorkspace(id, input.operationKey);
      } else if (request.url === "/method") {
        const method = options.methods?.find(candidate => candidate.tool === input.tool);
        if (!method || typeof input.operationKey !== "string" || !/^[a-f0-9]{64}$/.test(input.operationKey) ||
            (input.draft !== undefined && (typeof input.draft !== "string" || !draftBindingPattern.test(input.draft)))) {
          throw new Error("The requested method is not installed for this workspace.");
        }
        result = await runInstalledMethod(method, input.parameters, argv =>
          provider.runAction(id, input.operationKey, argv, undefined, input.draft));
      } else if (request.url === "/run" || request.url === "/reconcile") {
        if (input.draft !== undefined && (typeof input.draft !== "string" || !draftBindingPattern.test(input.draft))) throw new Error("Invalid draft binding.");
        if (typeof input.operationKey !== "string" || !/^[a-zA-Z0-9._:-]{1,200}$/.test(input.operationKey)) throw new Error("Invalid operation key.");
        if (request.url === "/run") {
          if (!Array.isArray(input.argv) || input.argv.length < 1 || input.argv.length > 128 || input.argv.some((value: unknown) => typeof value !== "string" || value.includes("\0") || value.length > 8192) || !input.argv[0]) throw new Error("Invalid action arguments.");
          if (input.qa !== undefined && (!input.qa || typeof input.qa !== 'object' || Array.isArray(input.qa) || Object.keys(input.qa).some(key => key !== 'revision') || typeof input.qa.revision !== 'string' || !/^[a-f0-9]{40,64}$/.test(input.qa.revision))) throw new Error('Invalid QA candidate binding.');
          result = input.draft === undefined
            ? input.qa === undefined
              ? await provider.runAction(id, input.operationKey, input.argv)
              : await provider.runAction(id, input.operationKey, input.argv, input.qa)
            : await provider.runAction(id, input.operationKey, input.argv, input.qa, input.draft);
        } else result = input.draft === undefined ? await provider.reconcileAction(id, input.operationKey)
          : await provider.reconcileAction(id, input.operationKey, input.draft);
      } else if (request.url === "/import") {
        if (typeof input.source !== "string") throw new Error("Choose a source folder.");
        const selectedPath = input.source === "/projects" ? options.sourceRoot
          : input.source.startsWith("/projects/") ? join(options.sourceRoot, input.source.slice("/projects/".length))
          : input.source;
        const previous = imports.get(id);
        const operation = (previous ? previous.catch(() => undefined) : Promise.resolve())
          .then(() => provider.importSource(id, options.sourceRoot, selectedPath,
            input.replace === true ? { expectedRevision: input.expectedRevision } : undefined));
        imports.set(id, operation);
        operation.finally(() => {
          if (imports.get(id) === operation) imports.delete(id);
        }).catch(() => {});
        result = await operation;
      } else { response.writeHead(404).end(); return; }
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result));
    } catch (error) {
      // Host-local diagnostic: operation, error class and a short sanitized reason. No request body or token.
      console.warn(JSON.stringify({ event: "workspace-operation-failed", operation: String(request.url).slice(0, 30),
        errorName: error instanceof Error ? error.name.replace(/[^A-Za-z0-9]/g, "").slice(0, 60) : typeof error,
        reason: error instanceof Error ? error.message.replace(/[^A-Za-z0-9 .,:_()\/-]/g, "").slice(0, 300) : undefined }));
      if (error instanceof LimaPathError) {
        response.writeHead(422, { "content-type": "application/json" }).end(JSON.stringify({ code: "workspace_path_too_long" }));
        return;
      }
      response.writeHead(422, { "content-type": "application/json" })
        .end(JSON.stringify({ error: "The workspace operation could not complete. Verify the project binding, source, and VM provider." }));
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { WORKSPACE_PROVIDER_TOKEN, BLUEPRINT_INSTALLATION_ID, PROJECTS_HOST_DIR } = process.env;
  if (!WORKSPACE_PROVIDER_TOKEN || !BLUEPRINT_INSTALLATION_ID || !PROJECTS_HOST_DIR) {
    throw new Error("Set WORKSPACE_PROVIDER_TOKEN, BLUEPRINT_INSTALLATION_ID, and PROJECTS_HOST_DIR.");
  }
  // Resolve a relative folder against the working directory, like Compose does
  const sourceRoot = resolve(PROJECTS_HOST_DIR);
  const egress = workspaceEgressFromEnv();
  const provider = new LimaWorkspaceProvider(undefined, undefined, egress);
  try {
    await provider.command(["--version"]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new Error("Cannot find limactl. Install Lima on the host or set LIMACTL_PATH to its executable before starting the workspace provider.");
  }
  // The blueprint file names the method tools this installation runs; without it no method is installed.
  const methods = process.env.WORKSPACE_BLUEPRINT_FILE
    ? installedMethodsFromBlueprint(JSON.parse(readFileSync(process.env.WORKSPACE_BLUEPRINT_FILE, "utf8"))) : undefined;
  const server = workspaceServer({
    provider, token: WORKSPACE_PROVIDER_TOKEN, installationId: BLUEPRINT_INSTALLATION_ID, sourceRoot, ...(methods ? { methods } : {}),
  }).listen(Number(process.env.WORKSPACE_PROVIDER_PORT ?? 4511), "127.0.0.1");
  process.on("SIGTERM", () => { void provider.close().finally(() => server.close()); });
  process.on("SIGINT", () => { void provider.close().finally(() => server.close()); });
}
