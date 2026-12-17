/** Confidence assessments: what makes one valid, when a clarification opens, and who may reassess. */

export const SCORE_THRESHOLD = 8;
export const BASES = ["clarified-request", "new-evidence", "revised-work", "feedback", "user-decision"] as const;

export interface AssessmentInput {
  role: string;
  author: string;
  score?: unknown;
  explanation?: string;
  items?: string[];
  inputDigest?: string;
  basis?: string;
}
export type AssessmentError = "invalid-score" | "explanation-required" | "items-required" | "digest-required";

/** Returns ok, or an error with the correction request the bot receives. */
export function validateAssessment(input: AssessmentInput): { ok: true } | { ok: false; error: AssessmentError; correction: string } {
  const fail = (error: AssessmentError, correction: string) => ({ ok: false as const, error, correction });
  const score = input.score;
  if (typeof score !== "number" || !Number.isInteger(score) || score < 0 || score > 10) return fail("invalid-score", "Send a score from 0 to 10.");
  const explanation = (input.explanation ?? "").trim();
  if (score < SCORE_THRESHOLD && explanation.length < 15) return fail("explanation-required", "A score below 8 needs an explanation of what must change and where.");
  if (!explanation) return fail("explanation-required", "Explain the score in a sentence or more.");
  if (!input.items?.length) return fail("items-required", "Name the items you assessed.");
  if (!/^[0-9a-f]{64}$/.test(input.inputDigest ?? "")) return fail("digest-required", "Include the digest of the work you assessed.");
  return { ok: true };
}

/** A clarification opens below the threshold and not at it. */
export const needsClarification = (score: number) => score < SCORE_THRESHOLD;

export type ResponseConfidence = { score: number; explanation?: string };

export function validResponseConfidence(value: unknown): value is ResponseConfidence {
  if (!value || typeof value !== 'object' || !('score' in value)) return false;
  const { score, explanation } = value as ResponseConfidence;
  if (typeof score !== 'number' || (explanation !== undefined && (typeof explanation !== 'string' || !explanation.trim() || explanation.length > 2000))) return false;
  return Number.isInteger(score) && score >= 0 && score <= 10
    && (score >= SCORE_THRESHOLD || (explanation?.trim().length ?? 0) >= 15);
}

/** Only the reporting bot reassesses, on changed input, with a stated basis. The original stays visible. */
export function canReassess(previous: { role: string; author: string; inputDigest: string }, next: AssessmentInput): { ok: true } | { ok: false; error: "not-the-reporter" | "unchanged-input" | "basis-required" } {
  if (next.author !== previous.author || next.role !== previous.role) return { ok: false, error: "not-the-reporter" };
  if (next.inputDigest === previous.inputDigest) return { ok: false, error: "unchanged-input" };
  if (!next.basis || !(BASES as readonly string[]).includes(next.basis)) return { ok: false, error: "basis-required" };
  return { ok: true };
}
