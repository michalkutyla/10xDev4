import { useCallback, useState } from "react";
import type { GeneratedSceneResult } from "@/types";
import type { SceneGenerationRequest } from "@/components/hooks/useSceneStream";

const NETWORK_ERROR_MESSAGE = "Could not reach the server. Check your connection and try again.";
const UNEXPECTED_ERROR_MESSAGE = "Could not save the attempt. Please try again.";

export type AttemptSaveState =
  { status: "saving" } | { status: "saved"; scene: GeneratedSceneResult | null } | { status: "error"; message: string };

interface ApiBody {
  scene?: GeneratedSceneResult;
  error?: { kind?: string; message?: string };
}

/**
 * Saves rejected attempts to the gallery with `POST /api/scenes/attempts/[id]/save` (S-08 Phase 5), one state per
 * attempt id. `already_saved` (409) counts as saved: the attempt is in the gallery either way.
 */
export function useAttemptSave() {
  const [states, setStates] = useState<Readonly<Record<string, AttemptSaveState>>>({});

  const setState = useCallback((attemptId: string, state: AttemptSaveState) => {
    setStates((previous) => ({ ...previous, [attemptId]: state }));
  }, []);

  const save = useCallback(
    async (attemptId: string, request: SceneGenerationRequest) => {
      setState(attemptId, { status: "saving" });
      let response: Response;
      try {
        response = await fetch(`/api/scenes/attempts/${encodeURIComponent(attemptId)}/save`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request),
        });
      } catch {
        setState(attemptId, { status: "error", message: NETWORK_ERROR_MESSAGE });
        return;
      }
      let body: ApiBody | null = null;
      try {
        body = (await response.json()) as ApiBody;
      } catch {
        // Handled by the fallback message below.
      }
      if (response.ok) {
        setState(attemptId, { status: "saved", scene: body?.scene ?? null });
      } else if (body?.error?.kind === "already_saved") {
        setState(attemptId, { status: "saved", scene: null });
      } else {
        setState(attemptId, { status: "error", message: body?.error?.message ?? UNEXPECTED_ERROR_MESSAGE });
      }
    },
    [setState],
  );

  const reset = useCallback(() => {
    setStates({});
  }, []);

  return { states, save, reset };
}
