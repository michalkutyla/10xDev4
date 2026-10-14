import React, { useState } from "react";
import { ChevronDown, CircleAlert, ImageOff, Sparkles, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ServerError } from "@/components/auth/ServerError";
import { useElapsedSeconds } from "@/components/hooks/useElapsedSeconds";
import { MAX_ATTEMPTS_PER_SCENE, MAX_SCENE_PROMPT_LENGTH } from "@/lib/scenes-constants";
import { cn } from "@/lib/utils";
import type { GeneratedSceneResult } from "@/types";

/**
 * From this many seconds on, the progress region explains that a retry may be running.
 * A single generate+judge attempt typically takes about 19 s, so 45 s means we are likely past the first one.
 */
const SLOW_THRESHOLD_SECONDS = 45;

const NETWORK_ERROR_MESSAGE = "Could not reach the server. Check your connection and try again.";
const UNEXPECTED_ERROR_MESSAGE = "Something went wrong. Please try again.";

// Mirrors the input styling of `FormField` (which only renders an <input>).
const fieldBase =
  "w-full rounded-lg bg-white/10 border px-3 py-2 text-white placeholder-white/40 focus:outline-none focus:ring-2 transition-colors disabled:opacity-60";

interface Props {
  characterNames: string[];
}

interface FieldErrors {
  characterName?: string;
  scenePrompt?: string;
}

interface ApiErrorBody {
  error?: { kind?: string; message?: string };
}

function FieldError({ message }: { message: string }) {
  return (
    <p className="mt-1 flex items-center gap-1 text-xs text-red-300">
      <CircleAlert className="size-3" />
      {message}
    </p>
  );
}

export default function SceneGenerator({ characterNames }: Props) {
  const [characterName, setCharacterName] = useState(characterNames[0] ?? "");
  const [scenePrompt, setScenePrompt] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [pending, setPending] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [scene, setScene] = useState<GeneratedSceneResult | null>(null);
  const elapsed = useElapsedSeconds(pending);

  const promptLength = scenePrompt.trim().length;

  // Mirrors `generateSceneSchema` (trim, non-empty, max length).
  function validate() {
    const next: FieldErrors = {};

    if (!characterName.trim()) {
      next.characterName = "Character name is required";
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
        body: JSON.stringify({ characterName, scenePrompt }),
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
          <label htmlFor="characterName" className="mb-1 block text-sm text-blue-100/80">
            Character
          </label>
          <div className="relative">
            <span className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-white/40">
              <User className="size-4" />
            </span>
            <select
              id="characterName"
              name="characterName"
              value={characterName}
              disabled={pending}
              onChange={(e) => {
                setCharacterName(e.target.value);
                if (errors.characterName) setErrors((prev) => ({ ...prev, characterName: undefined }));
              }}
              className={cn(
                fieldBase,
                "appearance-none pr-10 pl-10",
                errors.characterName ? "border-red-400/60 focus:ring-red-400" : "border-white/20 focus:ring-purple-400",
              )}
            >
              {characterNames.map((name) => (
                <option key={name} value={name} className="bg-slate-900 text-white">
                  {name}
                </option>
              ))}
            </select>
            <span className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-white/40">
              <ChevronDown className="size-4" />
            </span>
          </div>
          {errors.characterName ? <FieldError message={errors.characterName} /> : null}
        </div>

        <div>
          <label htmlFor="scenePrompt" className="mb-1 block text-sm text-blue-100/80">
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
            className={cn(
              fieldBase,
              "resize-y",
              errors.scenePrompt ? "border-red-400/60 focus:ring-red-400" : "border-white/20 focus:ring-purple-400",
            )}
          />
          {errors.scenePrompt ? (
            <FieldError message={errors.scenePrompt} />
          ) : (
            <p
              className={cn(
                "mt-1 text-xs",
                promptLength > MAX_SCENE_PROMPT_LENGTH ? "text-red-300" : "text-blue-100/50",
              )}
            >
              {promptLength}/{MAX_SCENE_PROMPT_LENGTH} characters
            </p>
          )}
        </div>

        <ServerError message={serverError} />

        {/* Mirrors `SubmitButton`, which relies on `useFormStatus` and only tracks native form actions. */}
        <Button
          type="submit"
          disabled={pending}
          className="w-full rounded-lg bg-purple-600 px-4 py-2 font-medium text-white transition-colors hover:bg-purple-500"
        >
          {pending ? (
            <span className="flex items-center gap-2">
              <span className="size-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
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
          <div className="flex items-start gap-3 rounded-xl border border-white/10 bg-white/5 p-4 text-sm">
            <span className="mt-0.5 size-5 shrink-0 animate-spin rounded-full border-2 border-white/30 border-t-white" />
            <div className="space-y-1">
              <p className="text-white">
                Generating and checking your scene…{" "}
                <span className="inline-block min-w-[3ch] tabular-nums">{elapsed}</span>s
              </p>
              {elapsed >= SLOW_THRESHOLD_SECONDS ? (
                <p className="text-blue-100/60">
                  Still working — if the first image didn&apos;t match your character, we&apos;re trying again (up to{" "}
                  {MAX_ATTEMPTS_PER_SCENE} times). Please keep this tab open.
                </p>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      {scene && !pending ? (
        <figure className="space-y-3 rounded-xl border border-white/10 bg-white/5 p-4">
          {scene.imageUrl ? (
            <img
              src={scene.imageUrl}
              alt={`${scene.characterName}: ${scene.prompt}`}
              className="w-full rounded-lg object-contain"
            />
          ) : (
            <div
              className="flex aspect-square w-full flex-col items-center justify-center gap-2 rounded-lg bg-white/10 px-4 text-center text-sm text-white/60"
              role="img"
              aria-label={`${scene.characterName} (preview unavailable)`}
            >
              <ImageOff className="size-6" />
              Scene saved, but the preview could not be loaded.
            </div>
          )}
          <figcaption className="space-y-1 text-sm">
            <p className="font-medium text-white">{scene.characterName}</p>
            <p className="break-words whitespace-pre-line text-blue-100/70">{scene.prompt}</p>
          </figcaption>
        </figure>
      ) : null}
    </div>
  );
}
