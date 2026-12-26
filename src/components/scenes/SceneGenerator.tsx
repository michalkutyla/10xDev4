import React, { useState } from "react";
import { ChevronDown, CircleAlert, ImageOff, Sparkles, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ServerError } from "@/components/auth/ServerError";
import { inputClass } from "@/components/ui/input";
import { useElapsedSeconds } from "@/components/hooks/useElapsedSeconds";
import { MAX_ATTEMPTS_PER_SCENE, MAX_SCENE_PROMPT_LENGTH } from "@/lib/scenes-constants";
import { cn } from "@/lib/utils";
import type { CharacterOption, GeneratedSceneResult } from "@/types";

/**
 * From this many seconds on, the progress region explains that a retry may be running.
 * A single generate+judge attempt typically takes about 19 s, so 45 s means we are likely past the first one.
 */
const SLOW_THRESHOLD_SECONDS = 45;

const NETWORK_ERROR_MESSAGE = "Could not reach the server. Check your connection and try again.";
const UNEXPECTED_ERROR_MESSAGE = "Something went wrong. Please try again.";

interface Props {
  characters: CharacterOption[];
}

interface FieldErrors {
  characterId?: string;
  scenePrompt?: string;
}

interface ApiErrorBody {
  error?: { kind?: string; message?: string };
}

function FieldError({ message }: { message: string }) {
  return (
    <p className="text-destructive mt-1 flex items-center gap-1 text-xs font-medium">
      <CircleAlert className="size-3" />
      {message}
    </p>
  );
}

export default function SceneGenerator({ characters }: Props) {
  const [characterId, setCharacterId] = useState(characters[0]?.id ?? "");
  const [scenePrompt, setScenePrompt] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [pending, setPending] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [scene, setScene] = useState<GeneratedSceneResult | null>(null);
  const elapsed = useElapsedSeconds(pending);

  const promptLength = scenePrompt.trim().length;

  // Mirrors `generateSceneSchema` (a selected character; scene trimmed, non-empty, max length).
  function validate() {
    const next: FieldErrors = {};

    if (!characterId) {
      next.characterId = "Select at least one character";
    }

    if (promptLength === 0) {
      next.scenePrompt = "Scene description is required";
    } else if (promptLength > MAX_SCENE_PROMPT_LENGTH) {
      next.scenePrompt = `Scene description must be at most ${MAX_SCENE_PROMPT_LENGTH} characters`;
    }

    setErrors(next);
    return Object.keys(next).length === 0;
  }

  async function handleSubmit(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending || !validate()) return;

    setPending(true);
    setServerError(null);
    // Drop the previous scene so a failed request never leaves an earlier image next to its error.
    setScene(null);

    try {
      const response = await fetch("/api/scenes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ characterIds: [characterId], scenePrompt }),
      });

      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        // Non-JSON response (e.g. a proxy error page); handled below.
      }

      if (response.ok && body && typeof body === "object" && "scene" in body) {
        setScene((body as { scene: GeneratedSceneResult }).scene);
      } else {
        setServerError((body as ApiErrorBody | null)?.error?.message ?? UNEXPECTED_ERROR_MESSAGE);
      }
    } catch {
      setServerError(NETWORK_ERROR_MESSAGE);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-6">
      <form className="space-y-4" onSubmit={handleSubmit} noValidate>
        <div>
          <label htmlFor="characterId" className="text-foreground mb-1 block text-sm font-medium">
            Character
          </label>
          <div className="relative">
            <span className="text-muted-foreground absolute inset-y-0 left-3 flex items-center">
              <User className="size-4" />
            </span>
            <select
              id="characterId"
              name="characterId"
              value={characterId}
              disabled={pending}
              onChange={(e) => {
                setCharacterId(e.target.value);
                if (errors.characterId) setErrors((prev) => ({ ...prev, characterId: undefined }));
              }}
              // Same look as `FormField` (which only renders an <input>).
              className={cn(inputClass(Boolean(errors.characterId)), "appearance-none pr-10 pl-10")}
            >
              {characters.map((character) => (
                <option key={character.id} value={character.id} className="bg-card text-foreground">
                  {character.name}
                </option>
              ))}
            </select>
            <span className="text-muted-foreground pointer-events-none absolute inset-y-0 right-3 flex items-center">
              <ChevronDown className="size-4" />
            </span>
          </div>
          {errors.characterId ? <FieldError message={errors.characterId} /> : null}
        </div>

        <div>
          <label htmlFor="scenePrompt" className="text-foreground mb-1 block text-sm font-medium">
            Scene
          </label>
          <textarea
            id="scenePrompt"
            name="scenePrompt"
            rows={5}
            value={scenePrompt}
            disabled={pending}
            onChange={(e) => {
              setScenePrompt(e.target.value);
              if (errors.scenePrompt) setErrors((prev) => ({ ...prev, scenePrompt: undefined }));
            }}
            placeholder="e.g. Baking cookies in a cozy kitchen on a snowy evening"
            className={cn(inputClass(Boolean(errors.scenePrompt)), "resize-y")}
          />
          {errors.scenePrompt ? (
            <FieldError message={errors.scenePrompt} />
          ) : (
            <p
              className={cn(
                "mt-1 text-xs",
                promptLength > MAX_SCENE_PROMPT_LENGTH ? "text-destructive font-medium" : "text-muted-foreground",
              )}
            >
              {promptLength}/{MAX_SCENE_PROMPT_LENGTH} characters
            </p>
          )}
        </div>

        <ServerError message={serverError} />

        {/* Mirrors `SubmitButton`, which relies on `useFormStatus` and only tracks native form actions. */}
        <Button type="submit" size="lg" disabled={pending} className="w-full">
          {pending ? (
            <span className="flex items-center gap-2">
              <span className="border-primary-foreground/30 border-t-primary-foreground size-4 animate-spin rounded-full border-2" />
              Generating...
            </span>
          ) : (
            <span className="flex items-center gap-2">
              <Sparkles className="size-4" />
              Generate scene
            </span>
          )}
        </Button>
      </form>

      <div aria-live="polite" role="status">
        {pending ? (
          <div className="border-border bg-muted flex items-start gap-3 rounded-xl border-2 border-dashed p-4 text-sm">
            <span className="border-primary/30 border-t-primary mt-0.5 size-5 shrink-0 animate-spin rounded-full border-2" />
            <div className="space-y-1">
              <p className="text-foreground">
                Generating and checking your scene…{" "}
                <span className="inline-block min-w-[3ch] font-semibold tabular-nums">{elapsed}</span>s
              </p>
              {elapsed >= SLOW_THRESHOLD_SECONDS ? (
                <p className="text-muted-foreground">
                  Still working — if the first image didn&apos;t match your character, we&apos;re trying again (up to{" "}
                  {MAX_ATTEMPTS_PER_SCENE} times). Please keep this tab open.
                </p>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      {scene && !pending ? (
        <figure className="sketch-border marker-shadow bg-card space-y-3 p-4">
          {scene.imageUrl ? (
            <img
              src={scene.imageUrl}
              alt={`${scene.characterNames.join(", ")}: ${scene.prompt}`}
              className="border-border w-full rounded-md border-2 object-contain"
            />
          ) : (
            <div
              className="border-border bg-muted text-muted-foreground flex aspect-square w-full flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed px-4 text-center text-sm"
              role="img"
              aria-label={`${scene.characterNames.join(", ")} (preview unavailable)`}
            >
              <ImageOff className="size-6" />
              Scene saved, but the preview could not be loaded.
            </div>
          )}
          <figcaption className="space-y-1 text-sm">
            <p className="font-hand text-foreground text-lg">{scene.characterNames.join(", ")}</p>
            <p className="text-foreground break-words whitespace-pre-line">{scene.prompt}</p>
          </figcaption>
        </figure>
      ) : null}
    </div>
  );
}
