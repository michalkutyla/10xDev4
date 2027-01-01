import { useCallback, useEffect, useRef, useState } from "react";
import type { GeneratedSceneResult, SceneRoundCharacter, SceneStreamEvent } from "@/types";

const NETWORK_ERROR_MESSAGE = "Could not reach the server. Check your connection and try again.";
const UNEXPECTED_ERROR_MESSAGE = "Something went wrong. Please try again.";
const INTERRUPTED_MESSAGE =
  "The connection was interrupted before the scene was finished. Check your gallery or try again.";

export interface SceneStreamRound {
  attempt: number;
  maxAttempts: number;
}

export interface SceneStreamRoundResult {
  attempt: number;
  /** The round's attempt id; a rejected attempt is saved through it. */
  attemptId: string;
  status: "accepted" | "rejected" | "failed";
  characters: SceneRoundCharacter[];
  /** The round's stored image; `null` for a failed round or when storing it failed. */
  imageUrl: string | null;
}

export interface SceneGenerationRequest {
  characterIds: string[];
  scenePrompt: string;
}

interface ApiErrorBody {
  error?: { kind?: string; message?: string };
}

export interface SceneStreamState {
  pending: boolean;
  /** The round in progress, from the last `round_started`; `null` before the first one. */
  round: SceneStreamRound | null;
  /** The last finished round's verdicts; `null` until the first `round_result`. */
  lastResult: SceneStreamRoundResult | null;
  /** Every finished round of the current request, in order (S-08 Phase 5). */
  attempts: SceneStreamRoundResult[];
  /** What the current request was sent with; a saved attempt is sent with the same characters and scene. */
  request: SceneGenerationRequest | null;
  scene: GeneratedSceneResult | null;
  error: string | null;
  /** The error's `kind` (e.g. `no_matching_result`); `null` when there is none or it was not reported. */
  errorKind: string | null;
  generate: (request: SceneGenerationRequest) => Promise<void>;
}

function parseLine(line: string): SceneStreamEvent | null {
  if (line.trim() === "") return null;
  try {
    const parsed: unknown = JSON.parse(line);
    return parsed && typeof parsed === "object" && "type" in parsed ? (parsed as SceneStreamEvent) : null;
  } catch {
    return null;
  }
}

/**
 * Sends a scene request to `POST /api/scenes` and follows its NDJSON progress stream (S-08).
 * Refusals before the stream opens come back as a JSON error body; after that the `done` line is the result.
 */
export function useSceneStream(): SceneStreamState {
  const [pending, setPending] = useState(false);
  const [round, setRound] = useState<SceneStreamRound | null>(null);
  const [lastResult, setLastResult] = useState<SceneStreamRoundResult | null>(null);
  const [attempts, setAttempts] = useState<SceneStreamRoundResult[]>([]);
  const [lastRequest, setLastRequest] = useState<SceneGenerationRequest | null>(null);
  const [scene, setScene] = useState<GeneratedSceneResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Leaving the page cancels the stream, which aborts the server's loop.
  useEffect(() => () => abortRef.current?.abort(), []);

  const generate = useCallback(async (request: SceneGenerationRequest) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setPending(true);
    setError(null);
    setErrorKind(null);
    // Drop the previous scene and rounds so a failed request never leaves an earlier image next to its error.
    setScene(null);
    setRound(null);
    setLastResult(null);
    setAttempts([]);
    setLastRequest(request);

    let response: Response;
    try {
      response = await fetch("/api/scenes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
        signal: controller.signal,
      });
    } catch {
      if (!controller.signal.aborted) {
        setError(NETWORK_ERROR_MESSAGE);
        setPending(false);
      }
      return;
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (!response.ok || !contentType.includes("application/x-ndjson") || !response.body) {
      // A refusal before the stream opened (validation, auth, daily limit, …) or a non-JSON proxy page.
      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        // Handled by the fallback message below.
      }
      if (!controller.signal.aborted) {
        const apiError = (body as ApiErrorBody | null)?.error;
        setError(apiError?.message ?? UNEXPECTED_ERROR_MESSAGE);
        setErrorKind(apiError?.kind ?? null);
        setPending(false);
      }
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    // An object, not a `let`: the flag is set inside `handle`, which TypeScript does not narrow through.
    const progress = { finished: false };

    const handle = (event: SceneStreamEvent) => {
      switch (event.type) {
        case "round_started":
          setRound({ attempt: event.attempt, maxAttempts: event.maxAttempts });
          break;
        case "round_result": {
          const result: SceneStreamRoundResult = {
            attempt: event.attempt,
            attemptId: event.attemptId,
            status: event.status,
            characters: event.characters,
            imageUrl: event.imageUrl,
          };
          setLastResult(result);
          setAttempts((previous) => [...previous, result]);
          break;
        }
        case "done":
          progress.finished = true;
          if (event.ok) {
            setScene(event.scene);
          } else {
            setError(event.error.message || UNEXPECTED_ERROR_MESSAGE);
            setErrorKind(event.error.kind);
          }
          break;
      }
    };

    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        // The last piece may be a partial line; keep it for the next chunk.
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const event = parseLine(line);
          if (event) handle(event);
        }
      }
      buffer += decoder.decode();
      // A final line without a trailing newline.
      const event = parseLine(buffer);
      if (event) handle(event);
    } catch {
      // The read failed mid-stream; reported below as an interrupted connection.
    }

    if (controller.signal.aborted) return;
    if (!progress.finished) setError(INTERRUPTED_MESSAGE);
    setPending(false);
  }, []);

  return { pending, round, lastResult, attempts, request: lastRequest, scene, error, errorKind, generate };
}
