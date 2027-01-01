import React, { useState } from "react";
import { CircleAlert, ImageOff, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ServerError } from "@/components/auth/ServerError";
import { inputClass } from "@/components/ui/input";
import { useElapsedSeconds } from "@/components/hooks/useElapsedSeconds";
import { useAttemptSave, type AttemptSaveState } from "@/components/hooks/useAttemptSave";
import { useSceneStream, type SceneStreamRoundResult } from "@/components/hooks/useSceneStream";
import { MAX_ATTEMPTS_PER_SCENE, MAX_SCENE_CHARACTERS, MAX_SCENE_PROMPT_LENGTH } from "@/lib/scenes-constants";
import { cn } from "@/lib/utils";
import type { CharacterOption, SceneRoundCharacter } from "@/types";

/**
 * From this many seconds on, the progress region explains that a retry may be running.
 * A single generate+judge attempt typically takes about 19 s, so 45 s means we are likely past the first one.
 */
const SLOW_THRESHOLD_SECONDS = 45;

/** About how much of a failed feature's evidence the round list shows. */
const EVIDENCE_MAX_LENGTH = 120;

interface Props {
  characters: CharacterOption[];
}

interface FieldErrors {
  characterIds?: string;
  scenePrompt?: string;
}

function FieldError({ message }: { message: string }) {
  return (
    <p className="text-destructive mt-1 flex items-center gap-1 text-xs font-medium">
      <CircleAlert className="size-3" />
      {message}
    </p>
  );
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** A judge reason is `"feature: evidence"`; the feature is shown in full, the evidence shortened. */
function FailedReason({ reason }: { reason: string }) {
  const separator = reason.indexOf(": ");
  if (separator === -1) return <li>{truncate(reason, EVIDENCE_MAX_LENGTH)}</li>;
  return (
    <li>
      <span className="font-medium">{reason.slice(0, separator)}</span>:{" "}
      {truncate(reason.slice(separator + 2), EVIDENCE_MAX_LENGTH)}
    </li>
  );
}

function RoundCharacter({ character }: { character: SceneRoundCharacter }) {
  return (
    <li className="space-y-0.5">
      <p className={cn("font-hand text-lg", character.accepted ? "text-foreground" : "text-destructive")}>
        <span aria-hidden="true">{character.accepted ? "✓" : "✗"}</span>{" "}
        <span className="sr-only">{character.accepted ? "Passed:" : "Didn't pass:"} </span>
        {character.name}
      </p>
      {character.reasons.length > 0 ? (
        <ul className="text-muted-foreground ml-5 list-disc space-y-0.5 text-xs break-words">
          {character.reasons.map((reason, index) => (
            <FailedReason key={index} reason={reason} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

interface AttemptSaveProps {
  saveState: AttemptSaveState | undefined;
  onSave: () => void;
}

/** "Save to gallery" for a rejected attempt; after the save, "Saved — Not verified" with a link to the gallery. */
function AttemptSave({ attempt, saveState, onSave }: AttemptSaveProps & { attempt: number }) {
  if (saveState?.status === "saved") {
    return (
      <p className="text-foreground flex flex-wrap items-center gap-x-2 text-sm">
        <span className="font-medium">Saved — Not verified</span>
        <a href="/gallery" className="text-foreground decoration-primary underline decoration-2 underline-offset-4">
          Open gallery
        </a>
      </p>
    );
  }
  const saving = saveState?.status === "saving";
  return (
    <div className="space-y-1">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={saving}
        aria-label={`Save attempt ${attempt} to gallery`}
        onClick={onSave}
      >
        {saving ? "Saving…" : "Save to gallery"}
      </Button>
      {saveState?.status === "error" ? (
        <p className="text-destructive text-xs font-medium" role="alert">
          {saveState.message}
        </p>
      ) : null}
    </div>
  );
}

/**
 * One finished round: its image, ✓ Passed / ✗ Didn't pass, the per-character verdicts and, for a rejected round
 * whose image is stored, the save control. Outside the live region, so it is not read out line by line.
 */
function AttemptItem({
  result,
  saveState,
  onSave,
}: AttemptSaveProps & {
  result: SceneStreamRoundResult;
}) {
  const passed = result.status === "accepted";
  const checked = result.characters.length > 0;
  return (
    <li className="sketch-border bg-card flex flex-col gap-3 p-3 text-sm sm:flex-row">
      {result.imageUrl ? (
        <img
          src={result.imageUrl}
          alt={`Attempt ${result.attempt} image`}
          className="border-border size-28 shrink-0 rounded-md border-2 object-cover"
        />
      ) : null}
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-foreground font-medium">
          Attempt {result.attempt}:{" "}
          {passed ? (
            <span>
              <span aria-hidden="true">✓</span> Passed
            </span>
          ) : result.status === "rejected" ? (
            <span className="text-destructive">
              <span aria-hidden="true">✗</span> Didn&apos;t pass
            </span>
          ) : (
            <span className="text-muted-foreground">Could not be checked</span>
          )}
        </p>
        {checked ? (
          <ul className="space-y-1">
            {result.characters.map((character) => (
              <RoundCharacter key={character.name} character={character} />
            ))}
          </ul>
        ) : null}
        {result.status === "rejected" && result.imageUrl ? (
          <AttemptSave attempt={result.attempt} saveState={saveState} onSave={onSave} />
        ) : null}
      </div>
    </li>
  );
}

function AttemptsList({
  attempts,
  saveStates,
  onSave,
}: {
  attempts: SceneStreamRoundResult[];
  saveStates: Readonly<Record<string, AttemptSaveState>>;
  onSave: (attemptId: string) => void;
}) {
  return (
    <section aria-labelledby="attempts-heading" className="space-y-2">
      <h2 id="attempts-heading" className="font-hand text-foreground text-xl">
        Attempts
      </h2>
      <ul className="space-y-2">
        {attempts.map((result) => (
          <AttemptItem
            key={result.attemptId}
            result={result}
            saveState={saveStates[result.attemptId]}
            onSave={() => {
              onSave(result.attemptId);
            }}
          />
        ))}
      </ul>
      <p className="text-muted-foreground text-xs">Automatic check — can be wrong.</p>
    </section>
  );
}

/** One sentence for the live region: how the last round went, without the per-character detail. */
function roundSummary(result: SceneStreamRoundResult): string {
  if (result.status === "accepted") return `Round ${result.attempt}: all characters passed.`;
  if (result.status === "failed" && result.characters.length === 0) {
    return `Round ${result.attempt} could not be checked.`;
  }
  const failed = result.characters.filter((character) => !character.accepted).length;
  return `Round ${result.attempt}: ${failed} of ${result.characters.length} characters didn't pass.`;
}

export default function SceneGenerator({ characters }: Props) {
  // The first character is checked by default, so the single-character flow needs no extra click.
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
    () => new Set(characters[0] ? [characters[0].id] : []),
  );
  const [scenePrompt, setScenePrompt] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const {
    pending,
    round,
    lastResult,
    attempts,
    request,
    scene,
    error: serverError,
    errorKind,
    generate,
  } = useSceneStream();
  const { states: saveStates, save: saveAttempt, reset: resetSaves } = useAttemptSave();
  const elapsed = useElapsedSeconds(pending);
  // Exhaustion saves nothing; the user may pick one of the stored attempts instead (S-08 Phase 5).
  const canSaveAnAttempt =
    !pending &&
    errorKind === "no_matching_result" &&
    attempts.some((result) => result.status === "rejected" && result.imageUrl !== null);

  const promptLength = scenePrompt.trim().length;
  // In list order, the order the server would sort them in anyway (by name).
  const characterIds = characters.filter((character) => selectedIds.has(character.id)).map((c) => c.id);
  const atLimit = characterIds.length >= MAX_SCENE_CHARACTERS;

  function toggleCharacter(id: string, checked: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
    if (errors.characterIds) setErrors((prev) => ({ ...prev, characterIds: undefined }));
  }

  // Mirrors `generateSceneSchema` (1 to MAX_SCENE_CHARACTERS characters; scene trimmed, non-empty, max length).
  function validate() {
    const next: FieldErrors = {};

    if (characterIds.length === 0) {
      next.characterIds = "Select at least one character";
    } else if (characterIds.length > MAX_SCENE_CHARACTERS) {
      next.characterIds = `Select at most ${MAX_SCENE_CHARACTERS} characters`;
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
    resetSaves();
    await generate({ characterIds, scenePrompt });
  }

  return (
    <div className="space-y-6">
      <form className="space-y-4" onSubmit={handleSubmit} noValidate>
        <fieldset aria-describedby="characters-hint" disabled={pending} className="min-w-0">
          <legend className="text-foreground mb-1 text-sm font-medium">Characters</legend>
          <div
            className={cn(
              "flex flex-wrap gap-2 rounded-lg border-2 border-dashed p-2",
              errors.characterIds ? "border-destructive" : "border-input",
            )}
          >
            {characters.map((character) => {
              const checked = selectedIds.has(character.id);
              const disabled = !checked && atLimit;
              return (
                <label
                  key={character.id}
                  className={cn(
                    "sketch-border bg-card text-foreground font-hand flex cursor-pointer items-center gap-2 px-3 py-1 text-lg transition-colors",
                    "has-[:focus-visible]:ring-ring/60 has-[:focus-visible]:ring-[3px]",
                    checked && "bg-accent text-accent-foreground",
                    (disabled || pending) && "cursor-not-allowed opacity-60",
                  )}
                >
                  <input
                    type="checkbox"
                    name="characterIds"
                    value={character.id}
                    checked={checked}
                    disabled={disabled}
                    onChange={(e) => {
                      toggleCharacter(character.id, e.target.checked);
                    }}
                    className="accent-primary size-4"
                  />
                  {character.name}
                </label>
              );
            })}
          </div>
          {errors.characterIds ? (
            <FieldError message={errors.characterIds} />
          ) : (
            <p
              id="characters-hint"
              className={cn("mt-1 text-xs", atLimit ? "text-foreground font-medium" : "text-muted-foreground")}
            >
              Up to {MAX_SCENE_CHARACTERS} characters
            </p>
          )}
        </fieldset>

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
        {canSaveAnAttempt ? (
          <p className="text-foreground text-sm">
            You can save one of the attempts below to your gallery. It will be marked &quot;Not verified&quot;.
          </p>
        ) : null}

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
              {round ? (
                <p className="font-hand text-foreground text-lg">
                  Round {round.attempt} of {round.maxAttempts}
                </p>
              ) : null}
              <p className="text-foreground">
                Generating and checking your scene…{" "}
                <span className="inline-block min-w-[3ch] font-semibold tabular-nums">{elapsed}</span>s
              </p>
              {lastResult ? <p className="text-foreground">{roundSummary(lastResult)}</p> : null}
              {characterIds.length > 1 ? (
                <p className="text-muted-foreground">
                  A scene with {characterIds.length} characters can take up to about a minute and a half. Please keep
                  this tab open.
                </p>
              ) : null}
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
            {scene.verified ? null : (
              <div className="border-destructive bg-destructive-soft space-y-1 rounded-lg border-2 border-dashed p-3">
                <p className="text-destructive flex items-center gap-1 font-medium">
                  <CircleAlert className="size-4" />
                  Not verified
                </p>
                {scene.failedCharacters.length > 0 ? (
                  <p className="text-foreground">Didn&apos;t pass: {scene.failedCharacters.join(", ")}</p>
                ) : null}
              </div>
            )}
          </figcaption>
        </figure>
      ) : null}

      {attempts.length > 0 ? (
        <AttemptsList
          attempts={attempts}
          saveStates={saveStates}
          onSave={(attemptId) => {
            if (request) void saveAttempt(attemptId, request);
          }}
        />
      ) : null}
    </div>
  );
}
