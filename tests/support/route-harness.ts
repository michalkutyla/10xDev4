// Shared harness for route-level integration tests of `POST /api/scenes` and `POST /api/scenes/attempts/[id]/save`:
// real routes, real services, real local Supabase (RLS + storage policies), with OpenRouter stubbed at the `fetch`
// edge only.
// Runs against LOCAL Supabase only (see guard below). Every test should use fresh accounts: attempt rows cannot
// be deleted by design, so state from one test would leak into the daily count of the next.
//
// Session seam: each account signs up through an `@supabase/ssr` server client backed by an in-memory cookie
// jar; the jar is sent as the request's `Cookie` header, so `src/lib/supabase.ts` runs unmodified.

import { createServerClient, type CookieOptions } from "@supabase/ssr";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { APIContext } from "astro";
import { onTestFinished, vi } from "vitest";

import { JUDGE_FEATURES } from "../../src/lib/services/ai/judge";
import { OPENROUTER_BASE_URL } from "../../src/lib/services/ai/openrouter";
import { POST as SAVE_ATTEMPT_POST } from "../../src/pages/api/scenes/attempts/[id]/save";
import { POST } from "../../src/pages/api/scenes/index";
import type { JudgeFeature, SceneStreamEvent } from "../../src/types";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;

if (!SUPABASE_URL || !SUPABASE_KEY) {
  throw new Error("SUPABASE_URL and SUPABASE_KEY must be set (e.g. in .env) to run the route tests.");
}
const { hostname } = new URL(SUPABASE_URL);
if (hostname !== "127.0.0.1" && hostname !== "localhost") {
  throw new Error(`Route tests only run against local Supabase, refusing host "${hostname}".`);
}
const supabaseUrl = SUPABASE_URL;
const supabaseKey = SUPABASE_KEY;

const BUCKET = "images";
const PASSWORD = "Route-Test-Passw0rd!";

// A valid 1x1 transparent PNG (the bucket only accepts image MIME types); used as reference and as generated image.
export const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
export const PNG_BYTES = Uint8Array.from(atob(PNG_BASE64), (char) => char.charCodeAt(0));

// --- Accounts and fixtures -------------------------------------------------------------------------------------

interface JarCookie {
  name: string;
  value: string;
  options?: CookieOptions;
}

export interface Account {
  id: string;
  /** Authenticated client (the SSR client that signed up); use it for fixtures and read-backs. */
  client: SupabaseClient;
  /** The session cookies as a `Cookie` request header, as a browser would send them. */
  cookieHeader: string;
}

export async function createAccount(label: string): Promise<Account> {
  let jar: JarCookie[] = [];
  const client = createServerClient(supabaseUrl, supabaseKey, {
    cookies: {
      getAll: () => jar.map(({ name, value }) => ({ name, value })),
      setAll: (cookiesToSet) => {
        // `setAll` gets the full set of auth cookies; an empty value (or max-age 0) means "delete".
        const next = new Map(jar.map((cookie) => [cookie.name, cookie]));
        for (const cookie of cookiesToSet) {
          if (cookie.value === "" || cookie.options.maxAge === 0) next.delete(cookie.name);
          else next.set(cookie.name, cookie);
        }
        jar = [...next.values()];
      },
    },
  });

  const email = `route-${label}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const { data, error } = await client.auth.signUp({ email, password: PASSWORD });
  if (error) throw error;
  if (!data.user || !data.session) {
    throw new Error("signUp returned no session - disable email confirmation in local Supabase.");
  }
  if (jar.length === 0) {
    throw new Error("signUp wrote no session cookies to the jar.");
  }

  // `parseCookieHeader` (used by `src/lib/supabase.ts`) URI-decodes values, so encode them here.
  const cookieHeader = jar.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join("; ");
  return { id: data.user.id, client, cookieHeader };
}

/** Uploads a PNG reference to `<uid>/references/<uuid>.png` and inserts a `characters` row pointing at it. */
export async function createCharacter(account: Account, name: string): Promise<{ id: string; name: string }> {
  const imagePath = `${account.id}/references/${crypto.randomUUID()}.png`;
  const { error: uploadError } = await account.client.storage
    .from(BUCKET)
    .upload(imagePath, PNG_BYTES, { contentType: "image/png" });
  if (uploadError) throw uploadError;

  const { data, error } = await account.client
    .from("characters")
    .insert({ name, image_path: imagePath })
    .select("id, name")
    .single<{ id: string; name: string }>();
  if (error) throw error;
  return data;
}

/**
 * Inserts `count` finished `scene_attempts` rows through the user's own session (insert is allowed; only update
 * and delete are revoked). `createdAt` backdates them, e.g. to place them outside the daily window.
 */
export async function seedAttempts(account: Account, count: number, createdAt?: Date): Promise<void> {
  const requestId = crypto.randomUUID();
  const rows = Array.from({ length: count }, (_, index) => ({
    request_id: requestId,
    attempt_number: index + 1,
    generator_model: "seed/fixture",
    status: "rejected",
    ...(createdAt ? { created_at: createdAt.toISOString() } : {}),
  }));
  const { error } = await account.client.from("scene_attempts").insert(rows);
  if (error) throw error;
}

export interface StoredAttemptSeed {
  status?: "pending" | "accepted" | "rejected" | "failed";
  /** Backdates the row, e.g. past the attempt-image retention. */
  createdAt?: Date;
  characterResults?: { name: string; accepted: boolean; reasons: string[] }[] | null;
  /** Upload a file to the attempt's path and record it as `image_path` (default `true`). */
  withFile?: boolean;
  costUsd?: number | null;
  requestId?: string;
  attemptNumber?: number;
}

export interface StoredAttempt {
  id: string;
  requestId: string;
  /** The attempt's file path (`<uid>/attempts/<request_id>/<n>.png`), whether or not it was uploaded. */
  imagePath: string;
}

/**
 * Inserts one finished `scene_attempts` row through the user's own session, as the loop would leave it, with a PNG
 * at its attempts path recorded as `image_path` (unless `withFile: false`).
 */
export async function seedStoredAttempt(account: Account, seed: StoredAttemptSeed = {}): Promise<StoredAttempt> {
  const requestId = seed.requestId ?? crypto.randomUUID();
  const attemptNumber = seed.attemptNumber ?? 1;
  const imagePath = `${account.id}/attempts/${requestId}/${attemptNumber}.png`;
  const withFile = seed.withFile ?? true;
  if (withFile) {
    const { error: uploadError } = await account.client.storage
      .from(BUCKET)
      .upload(imagePath, PNG_BYTES, { contentType: "image/png" });
    if (uploadError) throw uploadError;
  }
  const { data, error } = await account.client
    .from("scene_attempts")
    .insert({
      request_id: requestId,
      attempt_number: attemptNumber,
      generator_model: "seed/fixture",
      status: seed.status ?? "rejected",
      cost_usd: seed.costUsd ?? null,
      character_results: seed.characterResults ?? null,
      image_path: withFile ? imagePath : null,
      ...(seed.createdAt ? { created_at: seed.createdAt.toISOString() } : {}),
    })
    .select("id")
    .single<{ id: string }>();
  if (error) throw error;
  return { id: data.id, requestId, imagePath };
}

// --- OpenRouter stub -------------------------------------------------------------------------------------------

/** One generate (`POST /images`) response: an accepted PNG, or an HTTP error status (e.g. 500, 429). */
export type GenerateOutcome = "image" | { status: number };
/** One judge (`POST /chat/completions`) verdict: all features match, or a critical `outfit` mismatch. */
export type JudgeOutcome = "accept" | "reject";

export interface OpenRouterScript {
  /** Fixed outcome, or one per call (`call` is 1-based). Default: `"image"`. */
  generate?: GenerateOutcome | ((call: number) => GenerateOutcome);
  /**
   * Fixed verdict, or one per call (`call` is 1-based, counted over all characters). `characterName` is the
   * character the multi-character judge instruction names, or `null` for the single-character instruction.
   * Default: `"accept"`.
   */
  judge?: JudgeOutcome | ((call: number, characterName: string | null) => JudgeOutcome);
  /** Delay before each generate response, to keep concurrent requests overlapping. */
  generateDelayMs?: number;
  /** Every upload into an `attempts/` folder fails with HTTP 500 at the storage API (S-08 Phase 5). */
  failAttemptUploads?: boolean;
}

export interface OpenRouterCalls {
  generateCalls: number;
  judgeCalls: number;
}

// Matches `multiCharacterInstruction` in src/lib/services/ai/judge.ts.
const JUDGED_CHARACTER = /Image 1 \(REFERENCE\) shows one character, (.+?)\. Image 2 \(CANDIDATE\)/;

/** The character a judge request's instruction names; `null` for the single-character instruction. */
function judgedCharacter(init: RequestInit | undefined): string | null {
  if (typeof init?.body !== "string") return null;
  const body = JSON.parse(init.body) as { messages?: { content?: { type?: string; text?: string }[] }[] };
  const text = body.messages?.[0]?.content?.find((part) => part.type === "text")?.text ?? "";
  return JUDGED_CHARACTER.exec(text)?.[1] ?? null;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function judgeContent(outcome: JudgeOutcome) {
  const mismatch: JudgeFeature | null = outcome === "reject" ? "outfit" : null;
  return {
    checks: Object.fromEntries(
      JUDGE_FEATURES.map((feature) => [
        feature,
        feature === mismatch
          ? { result: "mismatch", evidence: "different outfit" }
          : { result: "match", evidence: "same" },
      ]),
    ),
    summary: outcome === "reject" ? "Outfit differs." : "Same character.",
  };
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/**
 * Replaces the global `fetch`: OpenRouter URLs get scripted responses and are counted by endpoint; every other URL
 * (Supabase auth, PostgREST, storage) goes to the real `fetch`. Any other OpenRouter URL (e.g. the
 * `GET /generation` cost lookup) fails the current test. Call inside a test; undo with `vi.unstubAllGlobals()`.
 */
export function stubOpenRouter(script: OpenRouterScript = {}): OpenRouterCalls {
  const realFetch = globalThis.fetch;
  const calls: OpenRouterCalls = { generateCalls: 0, judgeCalls: 0 };
  const unexpected: string[] = [];

  onTestFinished(() => {
    if (unexpected.length > 0) {
      throw new Error(`Unexpected OpenRouter calls: ${unexpected.join(", ")}`);
    }
  });

  const stub = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = requestUrl(input);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (
      script.failAttemptUploads &&
      method === "POST" &&
      new URL(url).pathname.startsWith(`/storage/v1/object/${BUCKET}/`) &&
      url.includes("/attempts/")
    ) {
      return jsonResponse({ statusCode: "500", error: "stubbed", message: "stubbed attempt upload failure" }, 500);
    }
    if (!url.startsWith("https://openrouter.ai/")) {
      return realFetch(input, init);
    }

    if (method === "POST" && url === `${OPENROUTER_BASE_URL}/images`) {
      calls.generateCalls++;
      const call = calls.generateCalls;
      if (script.generateDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, script.generateDelayMs));
      }
      const outcome = typeof script.generate === "function" ? script.generate(call) : (script.generate ?? "image");
      if (outcome !== "image") {
        return jsonResponse({ error: { message: `stubbed HTTP ${outcome.status}` } }, outcome.status);
      }
      return jsonResponse({
        id: `gen-image-${call}`,
        data: [{ b64_json: PNG_BASE64, media_type: "image/png" }],
        usage: { cost: 0.01 },
      });
    }

    if (method === "POST" && url === `${OPENROUTER_BASE_URL}/chat/completions`) {
      calls.judgeCalls++;
      const call = calls.judgeCalls;
      const outcome =
        typeof script.judge === "function" ? script.judge(call, judgedCharacter(init)) : (script.judge ?? "accept");
      return jsonResponse({
        id: `gen-judge-${call}`,
        choices: [
          { finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(judgeContent(outcome)) } },
        ],
        usage: { cost: 0.004 },
      });
    }

    unexpected.push(`${method} ${url}`);
    return jsonResponse({ error: { message: "unexpected OpenRouter call in test" } }, 500);
  };

  vi.stubGlobal("fetch", vi.fn<typeof fetch>(stub));
  return calls;
}

// --- Route caller ----------------------------------------------------------------------------------------------

export type DoneEvent = Extract<SceneStreamEvent, { type: "done" }>;

export interface RouteResult {
  status: number;
  /** The JSON body of a response refused before the stream opened; `null` for an NDJSON stream. */
  body: Record<string, unknown> | null;
  /** Every NDJSON line of a streamed response, in order; `[]` for a JSON response. */
  events: SceneStreamEvent[];
  /** The stream's terminal event, when it arrived (`null` for a JSON response or a cancelled read). */
  done: DoneEvent | null;
}

export interface CallOptions {
  /** Becomes `request.signal`, as a client disconnect would abort it. */
  signal?: AbortSignal;
  /** Cancels the response stream (a closed tab) right after the first event this returns `true` for. */
  cancelOn?: (event: SceneStreamEvent) => boolean;
}

/** Reads an NDJSON body line by line; stops early (cancelling the stream) when `cancelOn` matches. */
async function readEvents(
  stream: ReadableStream<Uint8Array>,
  cancelOn?: (event: SceneStreamEvent) => boolean,
): Promise<SceneStreamEvent[]> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const events: SceneStreamEvent[] = [];
  let buffered = "";
  for (;;) {
    const { value, done } = await reader.read();
    buffered += decoder.decode(value, { stream: !done });
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim() === "") continue;
      const event = JSON.parse(line) as SceneStreamEvent;
      events.push(event);
      if (cancelOn?.(event)) {
        await reader.cancel();
        return events;
      }
    }
    if (done) {
      if (buffered.trim() !== "") throw new Error(`Unterminated NDJSON line: ${buffered}`);
      return events;
    }
  }
}

/**
 * Calls the real exported `POST` of `/api/scenes`. The middleware does not run, so `locals.user` is set here from
 * the account (the route reads only its nullness and `id`); `null` means an anonymous request. A JSON response
 * (refused before the stream) fills `body`; an NDJSON stream fills `events` and `done`.
 */
export async function callScenesRoute(
  account: Account | null,
  body: unknown,
  options: CallOptions = {},
): Promise<RouteResult> {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (account) headers.set("Cookie", account.cookieHeader);
  const request = new Request("http://localhost/api/scenes", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: options.signal,
  });
  const context = {
    request,
    locals: { user: account ? ({ id: account.id } as User) : null },
    cookies: { set: () => undefined },
  } as unknown as APIContext;

  return readRouteResponse(await POST(context), options.cancelOn);
}

/** Turns a route response into a `RouteResult` by its content type (JSON, or NDJSON events). */
export async function readRouteResponse(
  response: Response,
  cancelOn?: (event: SceneStreamEvent) => boolean,
): Promise<RouteResult> {
  const contentType = response.headers.get("Content-Type") ?? "";
  if (contentType.startsWith("application/json")) {
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown>,
      events: [],
      done: null,
    };
  }
  if (!contentType.startsWith("application/x-ndjson") || !response.body) {
    throw new Error(`Unexpected route response type: "${contentType}"`);
  }
  const events = await readEvents(response.body, cancelOn);
  const last = events.at(-1);
  return { status: response.status, body: null, events, done: last?.type === "done" ? last : null };
}

/** Calls the real exported `POST` of `/api/scenes/attempts/[id]/save`; always a JSON response. */
export async function callSaveAttemptRoute(
  account: Account | null,
  attemptId: string,
  body: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (account) headers.set("Cookie", account.cookieHeader);
  const context = {
    request: new Request(`http://localhost/api/scenes/attempts/${attemptId}/save`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
    params: { id: attemptId },
    locals: { user: account ? ({ id: account.id } as User) : null },
    cookies: { set: () => undefined },
  } as unknown as APIContext;
  const response = await SAVE_ATTEMPT_POST(context);
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

// --- Read-backs ------------------------------------------------------------------------------------------------

export async function countScenes(account: Account): Promise<number> {
  const { count, error } = await account.client.from("scenes").select("id", { count: "exact", head: true });
  if (error) throw error;
  return count ?? 0;
}

/** File names under `<uid>/scenes/` in the `images` bucket. */
export async function listSceneFiles(account: Account): Promise<string[]> {
  const { data, error } = await account.client.storage.from(BUCKET).list(`${account.id}/scenes`);
  if (error) throw error;
  return data.map((file) => file.name);
}

/** Whether the account can download `path` from the `images` bucket. */
export async function fileExists(account: Account, path: string): Promise<boolean> {
  const { error } = await account.client.storage.from(BUCKET).download(path);
  return !error;
}

export interface AttemptReadBack {
  id: string;
  request_id: string;
  attempt_number: number;
  status: string;
  created_at: string;
  error_kind: string | null;
  character_results: { name: string; accepted: boolean; reasons: string[] }[] | null;
  image_path: string | null;
}

/** The account's `scene_attempts` rows, oldest first. */
export async function listAttempts(account: Account): Promise<AttemptReadBack[]> {
  const { data, error } = await account.client
    .from("scene_attempts")
    .select("id, request_id, attempt_number, status, created_at, error_kind, character_results, image_path")
    .order("created_at", { ascending: true })
    .order("attempt_number", { ascending: true })
    .overrideTypes<AttemptReadBack[], { merge: false }>();
  if (error) throw error;
  return data;
}
