// F-02/F-03 spike: one generate on 1-5 named reference images, then one judge per character in parallel.
// Judge-only mode (S-06): an optional `candidate` image skips generate and judges that image instead.
// Protected and switched off by default. Returns JSON (not redirects): the caller is a script, not a form.

import type { APIRoute } from "astro";
import { OPENROUTER_API_KEY, SPIKE_ENABLED } from "astro:env/server";
import { z } from "zod";

import { MAX_NAME_LENGTH, MAX_REFERENCE_BYTES, REFERENCE_MEDIA_TYPES } from "@/lib/characters-constants";
import { AiProviderError, toBase64, type AiErrorKind } from "@/lib/services/ai/openrouter";
import {
  DEFAULT_GENERATOR_MODEL,
  GENERATOR_MODELS,
  MAX_SCENE_CHARACTERS,
  generateScene,
} from "@/lib/services/ai/imageGenerator";
import { JUDGE_MODEL, JUDGE_MODELS, computeVerdict, judgeScene } from "@/lib/services/ai/judge";

export const prerender = false;

/** Name used when a single reference is sent without a `name` field (F-02 clients such as scripts/bakeoff.mjs). */
const DEFAULT_SINGLE_CHARACTER_NAME = "Character";

function imageFileSchema(label: string) {
  return z
    .instanceof(File, { message: `${label} must be a file` })
    .refine((file) => (REFERENCE_MEDIA_TYPES as readonly string[]).includes(file.type), {
      message: `${label} must be one of: ${REFERENCE_MEDIA_TYPES.join(", ")}`,
    })
    .refine((file) => file.size > 0, { message: `${label} is empty` })
    .refine((file) => file.size <= MAX_REFERENCE_BYTES, { message: `${label} must be at most 4 MB` });
}

const referenceFileSchema = imageFileSchema("reference");

const spikeRequestSchema = z
  .object({
    reference: z
      .array(referenceFileSchema)
      .min(1, { message: "at least one reference is required" })
      .max(MAX_SCENE_CHARACTERS, { message: `at most ${MAX_SCENE_CHARACTERS} references are allowed` }),
    name: z.array(
      z.string({ message: "name must be text" }).trim().min(1, { message: "name is empty" }).max(MAX_NAME_LENGTH),
    ),
    scenePrompt: z.string().trim().min(1).max(1000).optional(),
    generatorModel: z.enum(GENERATOR_MODELS).optional(),
    judgeModel: z.enum(JUDGE_MODELS).optional(),
    /** Judge-only mode: judge this image against the references instead of generating one. */
    candidate: imageFileSchema("candidate").optional(),
  })
  .refine((data) => data.name.length === data.reference.length, {
    message: "send exactly one name per reference",
    path: ["name"],
  })
  .refine((data) => data.candidate !== undefined || data.scenePrompt !== undefined, {
    message: "scenePrompt is required unless a candidate is sent",
    path: ["scenePrompt"],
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

  const referenceEntries = form.getAll("reference");
  const nameEntries = form.getAll("name");
  const parsed = spikeRequestSchema.safeParse({
    reference: referenceEntries,
    // Backward compatibility: a single reference with no name gets a default name.
    name: referenceEntries.length === 1 && nameEntries.length === 0 ? [DEFAULT_SINGLE_CHARACTER_NAME] : nameEntries,
    scenePrompt: field(form, "scenePrompt"),
    generatorModel: field(form, "generatorModel"),
    judgeModel: field(form, "judgeModel"),
    candidate: field(form, "candidate"),
  });
  if (!parsed.success) {
    return errorResponse(400, "invalid_request", "Validation failed", {
      fields: z.flattenError(parsed.error).fieldErrors,
    });
  }

  const {
    reference: referenceFiles,
    name: names,
    scenePrompt,
    generatorModel = DEFAULT_GENERATOR_MODEL,
    judgeModel = JUDGE_MODEL,
    candidate: candidateFile,
  } = parsed.data;
  const characterCount = referenceFiles.length;
  const apiKey = OPENROUTER_API_KEY;
  const startedAt = Date.now();

  try {
    const references = await Promise.all(
      referenceFiles.map(async (file, index) => ({
        name: names[index],
        image: { bytes: new Uint8Array(await file.arrayBuffer()), mediaType: file.type },
      })),
    );
    let image: {
      bytes: Uint8Array;
      mediaType: string;
      base64: string;
      model: string | null;
      durationMs: number;
      costUsd: number | null;
    };
    if (candidateFile) {
      // Judge-only: no generate call, so its time and cost are zero.
      const bytes = new Uint8Array(await candidateFile.arrayBuffer());
      image = {
        bytes,
        mediaType: candidateFile.type,
        base64: toBase64(bytes),
        model: null,
        durationMs: 0,
        costUsd: 0,
      };
    } else {
      // The schema requires scenePrompt whenever there is no candidate.
      image = await generateScene({ references, scenePrompt: scenePrompt ?? "", model: generatorModel, apiKey });
    }
    const candidate = { bytes: image.bytes, mediaType: image.mediaType };

    const judgesStartedAt = Date.now();
    const judged = await Promise.all(
      references.map((ref) =>
        judgeScene({
          reference: ref.image,
          candidate,
          model: judgeModel,
          apiKey,
          ...(characterCount > 1
            ? { multiCharacter: { characterName: ref.name, otherCharacterCount: characterCount - 1 } }
            : {}),
        }),
      ),
    );
    const judgesWallMs = Date.now() - judgesStartedAt;
    const totalMs = Date.now() - startedAt;

    const characters = references.map((ref, index) => ({
      name: ref.name,
      verdict: computeVerdict(judged[index].checks, { multiCharacter: characterCount > 1 }),
      checks: judged[index].checks,
      judgeMs: judged[index].durationMs,
      judgeUsd: judged[index].costUsd,
    }));
    const judgeUsd = sumCosts(...judged.map((result) => result.costUsd));

    return json(
      {
        models: { generator: image.model, judge: judgeModel },
        image: { mediaType: image.mediaType, base64: image.base64 },
        characters,
        scene: { accepted: characters.every((character) => character.verdict.accepted) },
        timings: { generateMs: image.durationMs, judgesWallMs, totalMs },
        cost: {
          generateUsd: image.costUsd,
          judgeUsd,
          totalUsd: sumCosts(image.costUsd, judgeUsd),
        },
        sizes: {
          referenceBytes: references.map((ref) => ref.image.bytes.byteLength),
          imageBytes: image.bytes.byteLength,
          responseBase64Chars: image.base64.length,
        },
      },
      200,
    );
  } catch (error) {
    const context = {
      generatorModel: candidateFile ? null : generatorModel,
      judgeModel,
      characterCount,
      referenceBytes: referenceFiles.map((file) => file.size),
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
