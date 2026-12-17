import type { ReadinessField } from './readiness.js';

export type BotLanguage = 'typescript' | 'python';
export type BotFramework = 'openai-agents' | 'langchain' | 'custom';

/** Runtime metadata describes implementation requirements, never live credentials. */
export type BotRuntime =
  | { kind: 'builtin' }
  | {
      kind: 'local';
      language: BotLanguage;
      framework: BotFramework;
      entrypoint: string;
      dependencyFile: string;
      exportName: string;
      files?: string[];
    }
  | { kind: 'remote'; protocol: 'ag-ui'; endpointEnv: string };

export interface Agent {
  id: string;
  name: string;
  role: string;
  purpose: string;
  tier: 'core' | 'optional';
  activateWhen?: string;
  prompt: string;
  tools: string[];
  resources: string[];
  environment: string;
  deliverables: string[];
  readiness?: ReadinessField[];
  /** Omitted for older definitions: equivalent to builtin. */
  runtime?: BotRuntime;
}

export interface Connection {
  id: string;
  from: string;
  to: string;
  trigger: string;
  input: string[];
  output: string[];
  onFailure: string;
}

export interface Tool {
  id: string;
  description: string;
  transport: 'mcp' | 'native' | 'http' | 'method';
  endpointEnv?: string;
  credentialEnv?: string;
  /** Exact OpenBot MCP references granted to the bot, in server-id/tool-name form. */
  nativeRefs?: string[];
  /** Bind MCP arguments to visible active-phase artifact fields for project workflow use. */
  resourceBindings?: { argumentPath: string; artifactType: string; payloadPath: string }[];
  capabilities: string[];
  access: 'read' | 'write' | 'execute';
  setup: string;
  /** Method tools only: the fixed command the workspace provider runs. A bot supplies parameter values, never the command line. */
  commandTemplate?: CommandTemplate;
}

export interface CommandTemplate {
  /** The first element is the fixed executable. Later elements are literals or `{parameter}` placeholders. */
  argv: string[];
  parameters: { id: string; pattern: string }[];
}

export const REVIEW_STAGE_IDS = ['brief', 'design', 'implementation', 'verification', 'release'] as const;
export type ReviewStageId = typeof REVIEW_STAGE_IDS[number];

/** Limits applied when a blueprint declares review stages but omits a limit block or a field. */
export const DEFAULT_MESSAGE_LIMITS = { maxRecords: 6, maxPayloadBytes: 49152, leaseMinutes: 40, maxRetries: 3, maxPerDelivery: 8, maxBotEntriesPerRound: 40 } as const;
export const DEFAULT_MEMORY_LIMITS = { maxChars: 500, maxEntries: 50 } as const;

export interface ReviewStage {
  id: ReviewStageId;
  /** Artifact type of the record the stage reviews. */
  reviewedRecord: string;
  sourcePhase: string;
  unlocks: string[];
  /** Business roles that always take part. TEAM_LEAD proposes more on top of these. */
  minimumRoles: string[];
  /** Single role that owns the next assignment, when one exists. Otherwise TEAM_LEAD decides. */
  nextOwnerRole?: string;
}

export interface MethodStep {
  id: string;
  tool: string;
  /** Evidence kind the workspace provider must record for the step. */
  evidence: string;
  required: boolean;
}

export interface Method {
  role: string;
  stage: ReviewStageId;
  steps: MethodStep[];
}

export interface MessageType {
  id: string;
  description: string;
  /** Business roles, or `user`, `system`, `any-role`, `previous-owner`. */
  producers: string[];
  /** Business roles, or `user`, `participants`, `owner`, `reporter`, `affected-roles`, `previous-owner`, `assignee`, `unanswered-recipient`, `entry-holder`, `sender`. */
  consumers: string[];
  /** A gate-critical type must carry the canonical summary line rendered from its declared fields. */
  gateCritical: boolean;
  summaryFields: string[];
  schema: Record<string, unknown>;
}

export interface MessageLimits {
  maxRecords: number; maxPayloadBytes: number; leaseMinutes: number; maxRetries: number;
  /** Entries one bot may send while answering one delivery. Default 8. */
  maxPerDelivery?: number;
  /** Entries bots may send to each other in one stage round. Default 40. */
  maxBotEntriesPerRound?: number;
}
export interface MemoryLimits { maxChars: number; maxEntries: number }
export interface ReportingLine { role: string; directReports: string[] }

export interface Resource {
  id: string;
  description: string;
  kind: 'repository' | 'documentation' | 'artifact-store' | 'local-file';
  location?: string;
  path?: string;
  access: 'read' | 'write';
}

export interface Environment {
  id: string;
  isolation: 'none' | 'container' | 'vm';
  workspace: string;
  network: 'disabled' | 'allowlist';
  allowedHosts: string[];
  cpu: number;
  memoryMb: number;
  setup: string;
}

export interface WorkflowStep {
  id: string;
  owner: string;
  dependsOn: string[];
  instructions: string;
  gates: string[];
  onFailure: string;
}

export interface QualityGate {
  id: string;
  owner: string;
  criteria: string[];
  evidence: string[];
  onFailure: string;
}

export interface Blueprint {
  $schema?: string;
  schemaVersion: '1.0';
  id: string;
  name: string;
  version: string;
  projectType: string;
  description: string;
  entrypoint: string;
  intake?: { welcomeMessage: string; handoffTo?: string; discoveryBy?: string; form?: boolean };
  inputs: string[];
  outputs: string[];
  agents: Agent[];
  connections: Connection[];
  tools: Tool[];
  resources: Resource[];
  environments: Environment[];
  workflow: WorkflowStep[];
  qualityGates: QualityGate[];
  extensionPolicy: { strategy: 'additive'; rules: string[] };
  executionPolicy: {
    maxConcurrentAgents: number;
    maxHandoffs: number;
    maxReworkCycles: number;
    timeoutMinutes: number;
    approvalRequiredFor: string[];
    onBudgetExceeded: string;
  };
  deployment?: {
    runtime: 'openbot';
    environmentFile: string;
    files?: string[];
  };
  extensions?: Record<string, unknown>;
  /** Optional operating contract. Older blueprint packages remain valid without it. */
  business?: BusinessContract;
}

/** Proposed runner boundary. SDK-specific state stays inside each adapter. */
export interface BotRequest {
  requestId: string;
  objective: string;
  baseRevision: string;
  acceptanceCriteria: string[];
  artifactPaths: string[];
}

export interface BotResult {
  requestId: string;
  baseRevision: string;
  status: 'ready' | 'needs-rework' | 'blocked';
  summary: string;
  artifactPaths: string[];
  evidence: string[];
  unresolvedRisks: string[];
}

export interface BotAdapter {
  readonly language: BotLanguage;
  readonly framework: BotFramework;
  /** A future runner supplies isolation, grants, cancellation and budget enforcement. */
  execute(agent: Agent, request: BotRequest, signal: AbortSignal): Promise<BotResult>;
}


export type BusinessResultStatus = 'succeeded' | 'needs-input' | 'blocked' | 'failed';

export type BusinessStartupCheck =
  | { id: string; description: string; kind: 'artifact-access'; artifactType: string }
  | { id: string; description: string; kind: 'workspace-ready' | 'role-ready'; artifactType?: never };

/** A change a role asks the Team Lead to consider. The source names the artifact type a project binds. */
export type BusinessInterest =
  | { id: string; description: string; source: { kind: 'file'; artifactType: string };
      scope: { paths: string[] }; condition: { change: 'created' | 'modified' | 'deleted' | 'any' } }
  | { id: string; description: string; source: { kind: 'metric'; artifactType: string };
      scope: { metric: string }; condition: { operator: '>' | '>=' | '<' | '<='; threshold: number } }
  | { id: string; description: string; source: { kind: 'queue'; artifactType: string };
      scope: { queue: string }; condition: { event: string } };

/** Every role declares a versioned set; a role without monitoring duties declares `items: []`. */
export interface BusinessInterests {
  version: number;
  items: BusinessInterest[];
}

export interface BusinessRole {
  id: string;
  agentId: string;
  responsibility: string;
  actions: string[];
  startupChecks: BusinessStartupCheck[];
  requiredForReadiness?: boolean;
  viewId: string;
  skills?: string[];
  interests: BusinessInterests;
}

export interface BusinessArtifactType {
  id: string;
  description: string;
  owner: string;
  producers: string[];
  consumers: string[];
  schema: Record<string, unknown>;
  states: string[];
  relationships: { field: string; targetType: string; many: boolean }[];
}

export interface BusinessAction {
  id: string;
  role: string;
  inputTypes: string[];
  outputTypes: string[];
  prerequisites: string[];
  results: {
    status: BusinessResultStatus;
    requiredOutputTypes: string[];
    requiredEvidence: string[];
  }[];
  retry: { maxAttempts: number; delaySeconds: number };
  approvalRequired?: boolean;
}

export type BusinessPhase =
  | { id: string; action: string; terminal?: never }
  | { id: string; terminal: true; action?: never };

export interface BusinessTransition {
  from: string;
  to: string;
  when: {
    status: BusinessResultStatus;
    decision?: string;
    recordType?: string;
    field?: string;
    equals?: string;
  };
}

export interface BusinessWorkflow {
  id: string;
  description: string;
  outcomes: string[];
  startPhase: string;
  terminalPhases: string[];
  phases: BusinessPhase[];
  transitions: BusinessTransition[];
}

export interface BusinessView {
  id: string;
  role: string;
  recordTypes: string[];
  summaryFields: string[];
  detailFields: string[];
  renderer: string;
}

export type BusinessWorkspace =
  | { kind: 'none' }
  | {
      kind: 'vm';
      provider: 'lima';
      image: string;
      imageDigest: string;
      cpus: number;
      memoryMb: number;
      diskGb: number;
      /** Pinned tools installed in the guest by the provider, never by project commands. */
      toolchain?: {
        node: { version: string; sha256: { arm64: string; x64: string } };
        /** Method tools, each pinned and verified before it is installed. */
        tools?: {
          ripgrep?: { version: string; sha256: { arm64: string; x64: string } };
          specKit?: { version: string; lockSha256: string };
        };
      };
    };

export interface BusinessContract {
  teamLeadRole: string;
  roles: BusinessRole[];
  artifactTypes: BusinessArtifactType[];
  initialization: {
    requiredArtifacts: string[];
    recommendedArtifacts: string[];
    workspace: BusinessWorkspace;
  };
  actions: BusinessAction[];
  workflows: BusinessWorkflow[];
  views: BusinessView[];
  /** Optional review configuration, declared with the roles, phases and records it refers to. Without it a blueprint keeps the earlier workflow behavior. */
  messageTypes?: MessageType[];
  reviewStages?: ReviewStage[];
  methods?: Method[];
  areaTags?: string[];
  messageLimits?: MessageLimits;
  memoryLimits?: MemoryLimits;
  reportingLines?: ReportingLine[];
}

export type BusinessDefinition = BusinessContract;
