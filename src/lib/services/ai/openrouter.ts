// Thin OpenRouter client: auth header, timeout, error mapping and cost extraction.
// Deliberately free of `astro:env` and Workers-only APIs: the API key is passed in, so this runs in vitest,
// in the Worker (`nodejs_compat` provides `node:buffer`) and on any Node host.

import { Buffer } from "node:buffer";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

const COST_LOOKUP_TIMEOUT_MS = 10_000;

/**
 * `invalid_request`: the caller passed input the service refuses before any provider call (e.g. reference count).
 * `aborted`: the caller's `signal` aborted the request (e.g. the client closed the tab); not a provider failure.
 */
export type AiErrorKind =
  "auth" | "rate_limit" | "content_filtered" | "timeout" | "bad_response" | "upstream" | "invalid_request" | "aborted";

export class AiProviderError extends Error {
  readonly kind: AiErrorKind;
  /** HTTP status of the provider response, when there was one. */
  readonly status: number | undefined;
  /** Set by the scene loop when it rethrows: attempts used and their summed cost, for logging. */
  attempts?: number;
  totalCostUsd?: number | null;

  constructor(kind: AiErrorKind, message: string, status?: number) {
    super(message);
    this.name = "AiProviderError";
    this.kind = kind;
    this.status = status;
  }
}

/** An image passed to a provider: raw bytes plus their MIME type. */
export interface ImageInput {
  bytes: Uint8Array;
  mediaType: string;
}

export interface OpenRouterRequestOptions {
  apiKey: string;
  timeoutMs: number;
  /** Overrides `OPENROUTER_BASE_URL`; only the local E2E build sets it (pointing at a mock). */
  baseUrl?: string;
  /** Caller's abort signal (e.g. the incoming request's), combined with the timeout; aborting rejects with `aborted`. */
  signal?: AbortSignal;
}

export interface OpenRouterResponse {
  json: Record<string, unknown>;
  /** `usage.cost`, or the generation lookup's `total_cost` when the response carries no cost; `null` if neither. */
  costUsd: number | null;
}

/** Base64-encodes bytes with `Buffer` (never `String.fromCharCode(...bytes)`, which overflows the stack on large images). */
export function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

export function fromBase64(base64: string): Uint8Array {
  const buffer = Buffer.from(base64, "base64");
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

export function toDataUrl(image: ImageInput): string {
  return `data:${image.mediaType};base64,${toBase64(image.bytes)}`;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function kindForStatus(status: number): AiErrorKind {
  if (status === 401 || status === 402) return "auth"; // 402 = insufficient credits on the account
  if (status === 403) return "content_filtered"; // OpenRouter: input flagged by moderation
  if (status === 408) return "timeout";
  if (status === 429) return "rate_limit";
  return "upstream";
}

function errorMessage(json: unknown, fallback: string): string {
  if (isRecord(json) && isRecord(json.error) && typeof json.error.message === "string") {
    return json.error.message.slice(0, 500);
  }
  return fallback;
}

async function send(
  url: string,
  init: RequestInit,
  { apiKey, timeoutMs, signal }: Pick<OpenRouterRequestOptions, "apiKey" | "timeoutMs" | "signal">,
): Promise<Record<string, unknown>> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${apiKey}`);
  const timeout = AbortSignal.timeout(timeoutMs);
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, {
      ...init,
      headers,
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    text = await response.text();
  } catch (error) {
    // Checked first: the caller's abort is not a provider failure, whatever error the fetch rejected with.
    if (signal?.aborted) {
      throw new AiProviderError("aborted", "OpenRouter request was aborted by the caller");
    }
    // `AbortSignal.timeout` rejects with a "TimeoutError" DOMException; a manual abort uses "AbortError".
    const name = typeof error === "object" && error !== null && "name" in error ? error.name : undefined;
    if (name === "TimeoutError" || name === "AbortError") {
      throw new AiProviderError("timeout", `OpenRouter request timed out after ${timeoutMs} ms`);
    }
    throw new AiProviderError("upstream", `OpenRouter request failed: ${String(error)}`);
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }

  if (!response.ok) {
    throw new AiProviderError(
      kindForStatus(response.status),
      errorMessage(json, `OpenRouter returned HTTP ${response.status}`),
      response.status,
    );
  }
  if (!isRecord(json)) {
    throw new AiProviderError("bad_response", "OpenRouter returned a non-JSON body", response.status);
  }
  // OpenRouter can report a provider error inside a 200 body.
  if (isRecord(json.error)) {
    const code = typeof json.error.code === "number" ? json.error.code : 502;
    throw new AiProviderError(kindForStatus(code), errorMessage(json, "OpenRouter reported an error"), code);
  }
  return json;
}

function costFromUsage(json: Record<string, unknown>): number | null {
  const usage = json.usage;
  if (isRecord(usage) && typeof usage.cost === "number") return usage.cost;
  return null;
}

/**
 * Looks up the cost of a finished generation (`GET /generation?id=`), for responses that carry no `usage.cost`.
 * Best effort: the image was already paid for, so a failed lookup yields `null` instead of failing the call.
 */
export async function lookupGenerationCost(id: string, options: OpenRouterRequestOptions): Promise<number | null> {
  try {
    const json = await send(
      `${options.baseUrl ?? OPENROUTER_BASE_URL}/generation?id=${encodeURIComponent(id)}`,
      { method: "GET" },
      options,
    );
    const data = json.data;
    return isRecord(data) && typeof data.total_cost === "number" ? data.total_cost : null;
  } catch {
    return null;
  }
}

/** POSTs `body` as JSON to `(options.baseUrl ?? OPENROUTER_BASE_URL) + path`; returns the parsed JSON plus the cost in USD. */
export async function openRouterRequest(
  path: string,
  body: unknown,
  options: OpenRouterRequestOptions,
): Promise<OpenRouterResponse> {
  const json = await send(
    `${options.baseUrl ?? OPENROUTER_BASE_URL}${path}`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    options,
  );
  let costUsd = costFromUsage(json);
  if (costUsd === null && typeof json.id === "string") {
    costUsd = await lookupGenerationCost(json.id, {
      apiKey: options.apiKey,
      timeoutMs: COST_LOOKUP_TIMEOUT_MS,
      baseUrl: options.baseUrl,
      signal: options.signal,
    });
  }
  return { json, costUsd };
}
