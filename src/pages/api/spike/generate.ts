// F-02 spike: one generate + one judge on an uploaded reference image. Protected and switched off by default.
// Returns JSON (not redirects): the caller is a script, not a form.

import type { APIRoute } from "astro";
import { OPENROUTER_API_KEY, SPIKE_ENABLED } from "astro:env/server";
import { z } from "zod";

import { AiProviderError, type AiErrorKind } from "@/lib/services/ai/openrouter";
import { DEFAULT_GENERATOR_MODEL, GENERATOR_MODELS, generateScene } from "@/lib/services/ai/imageGenerator";
import { JUDGE_MODEL, computeVerdict, judgeScene } from "@/lib/services/ai/judge";

export const prerender = false;

const REFERENCE_MEDIA_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
const MAX_REFERENCE_BYTES = 4 * 1024 * 1024;

const spikeRequestSchema = z.object({
  reference: z
    .instanceof(File, { message: "reference must be a file" })
    .refine((file) => (REFERENCE_MEDIA_TYPES as readonly string[]).includes(file.type), {
      message: `reference must be one of: ${REFERENCE_MEDIA_TYPES.join(", ")}`,
    })
    .refine((file) => file.size > 0, { message: "reference is empty" })
    .refine((file) => file.size <= MAX_REFERENCE_BYTES, { message: "reference must be at most 4 MB" }),
  scenePrompt: z.string().trim().min(1).max(1000),
  generatorModel: z.enum(GENERATOR_MODELS).optional(),
});

const PROVIDER_ERROR_STATUS: Partial<Record<AiErrorKind, number>> = {
  rate_limit: 429,
  timeout: 504,
};

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function errorResponse(status: number, kind: string, message: string, extra?: Record<string, unknown>): Response {
  return json({ error: { kind, message, ...extra } }, status);
}

/** Missing form fields come back as `null`; zod's `.optional()` expects `undefined`. */
function field(form: FormData, name: string): FormDataEntryValue | undefined {
  return form.get(name) ?? undefined;
}

function sumCosts(...costs: (number | null)[]): number | null {
  return costs.some((cost) => cost === null) ? null : costs.reduce<number>((total, cost) => total + (cost ?? 0), 0);
}

export const POST: APIRoute = async ({ request, locals }) => {
  if (!SPIKE_ENABLED) {
    return errorResponse(404, "not_found", "Not found");
  }
  if (!locals.user) {
    return errorResponse(401, "unauthorized", "Sign in to use the spike endpoint");
  }
  if (!OPENROUTER_API_KEY) {
    return errorResponse(503, "not_configured", "OPENROUTER_API_KEY is not configured");
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return errorResponse(400, "invalid_request", "Expected a multipart/form-data body");
  }

  const parsed = spikeRequestSchema.safeParse({
    reference: field(form, "reference"),
    scenePrompt: field(form, "scenePrompt"),
    generatorModel: field(form, "generatorModel"),
  });
  if (!parsed.success) {
    return errorResponse(400, "invalid_request", "Validation failed", {
      fields: z.flattenError(parsed.error).fieldErrors,
    });
  }

  const { reference: referenceFile, scenePrompt, generatorModel = DEFAULT_GENERATOR_MODEL } = parsed.data;
  const apiKey = OPENROUTER_API_KEY;
  const startedAt = Date.now();

  try {
    const reference = { bytes: new Uint8Array(await referenceFile.arrayBuffer()), mediaType: referenceFile.type };
    const image = await generateScene({
      references: [{ name: referenceFile.name || "Character", image: reference }],
      scenePrompt,
      model: generatorModel,
      apiKey,
    });
    const judged = await judgeScene({
      reference,
      candidate: { bytes: image.bytes, mediaType: image.mediaType },
      apiKey,
    });
    const totalMs = Date.now() - startedAt;

    return json(
      {
        models: { generator: image.model, judge: judged.model },
        image: { mediaType: image.mediaType, base64: image.base64 },
        verdict: computeVerdict(judged.checks),
        checks: judged.checks,
        timings: { generateMs: image.durationMs, judgeMs: judged.durationMs, totalMs },
        cost: {
          generateUsd: image.costUsd,
          judgeUsd: judged.costUsd,
          totalUsd: sumCosts(image.costUsd, judged.costUsd),
        },
        sizes: {
          referenceBytes: reference.bytes.byteLength,
          imageBytes: image.bytes.byteLength,
          responseBase64Chars: image.base64.length,
        },
      },
      200,
    );
  } catch (error) {
    const context = {
      generatorModel,
      judgeModel: JUDGE_MODEL,
      referenceBytes: referenceFile.size,
      elapsedMs: Date.now() - startedAt,
    };
    if (error instanceof AiProviderError) {
      // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
      console.error("[spike/generate] AI provider error", {
        ...context,
        kind: error.kind,
        status: error.status,
        message: error.message,
      });
      return errorResponse(PROVIDER_ERROR_STATUS[error.kind] ?? 502, error.kind, error.message);
    }
    // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
    console.error("[spike/generate] Unexpected error", {
      ...context,
      message: error instanceof Error ? error.message : String(error),
    });
    return errorResponse(500, "internal", "Unexpected server error");
  }
};
