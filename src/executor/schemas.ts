import { resolve } from "node:path";
import { z } from "zod";

export const AgyUsageSchema = z
  .object({
    input_tokens: z.number().optional(),
    output_tokens: z.number().optional(),
    thinking_tokens: z.number().optional(),
    cache_read_tokens: z.number().optional(),
    total_tokens: z.number().optional(),
  })
  .passthrough();

export const AgyDeniedActionSchema = z
  .object({
    action: z.string(),
    display_name: z.string().optional(),
  })
  .passthrough();

export const AgyJsonOutputSchema = z.object({
  conversation_id: z.string().min(1),
  status: z.string().min(1),
  response: z.string().default(""),
  duration_seconds: z.number().optional(),
  num_turns: z.number().optional(),
  usage: AgyUsageSchema.optional(),
  denied_actions: z.array(AgyDeniedActionSchema).optional(),
});
export type AgyJsonOutput = z.infer<typeof AgyJsonOutputSchema>;

export const ImplementerOutputSchema = z
  .object({
    prTitle: z.string().min(1),
    summary: z.string(),
    blocked: z.boolean(),
  })
  .strict();
export type ImplementerOutput = z.infer<typeof ImplementerOutputSchema>;

export const ReviewerInlineCommentSchema = z
  .object({
    path: z.string().min(1),
    line: z.number().int().min(1),
    side: z.enum(["LEFT", "RIGHT"]).optional(),
    body: z.string().min(1),
  })
  .strict();
export type ReviewerInlineComment = z.infer<typeof ReviewerInlineCommentSchema>;

export const ReviewerOutputSchema = z
  .object({
    verdict: z.enum(["APPROVE", "REQUEST_CHANGES"]),
    summary: z.string(),
    checkSummary: z.string(),
    inlineComments: z.array(ReviewerInlineCommentSchema),
  })
  .strict();
export type ReviewerOutput = z.infer<typeof ReviewerOutputSchema>;

export function getImplementerSchemaPath(): string {
  return resolve(import.meta.dirname, "schemas", "implementer-output.json");
}

export function getReviewerSchemaPath(): string {
  return resolve(import.meta.dirname, "schemas", "reviewer-output.json");
}

/**
 * Parses strict JSON matching `schema`, allowing a single surrounding markdown code fence fallback.
 */
export function parseStructuredJson<T>(raw: string, schema: z.ZodType<T>): T {
  const trimmed = raw.trim();
  const candidates: string[] = [trimmed];

  const fenceMatch = trimmed.match(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i);
  if (fenceMatch?.[1]) {
    candidates.push(fenceMatch[1].trim());
  }

  let lastError: unknown;
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      return schema.parse(parsed);
    } catch (error) {
      lastError = error;
    }
  }

  const detail = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`Failed to parse structured JSON output: ${detail}`);
}
