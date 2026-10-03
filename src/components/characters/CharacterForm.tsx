import React, { useState } from "react";
import { CircleAlert, ImageUp, Sparkles, User } from "lucide-react";
import { FormField } from "@/components/auth/FormField";
import { SubmitButton } from "@/components/auth/SubmitButton";
import { ServerError } from "@/components/auth/ServerError";
import { MAX_NAME_LENGTH, MAX_REFERENCE_BYTES, REFERENCE_MEDIA_TYPES } from "@/lib/characters-constants";
import { cn } from "@/lib/utils";

const MAX_REFERENCE_MB = MAX_REFERENCE_BYTES / (1024 * 1024);

interface Props {
  serverError?: string | null;
}

export default function CharacterForm({ serverError }: Props) {
  const [name, setName] = useState("");
  const [reference, setReference] = useState<File | null>(null);
  const [errors, setErrors] = useState<{ name?: string; reference?: string }>({});

  function validate() {
    const next: typeof errors = {};

    const trimmedName = name.trim();
    if (!trimmedName) {
      next.name = "Name is required";
    } else if (trimmedName.length > MAX_NAME_LENGTH) {
      next.name = `Name must be at most ${MAX_NAME_LENGTH} characters`;
    }

    if (!reference) {
      next.reference = "Reference image is required";
    } else if (!(REFERENCE_MEDIA_TYPES as readonly string[]).includes(reference.type)) {
      next.reference = "Reference image must be a PNG, JPEG or WebP file";
    } else if (reference.size === 0) {
      next.reference = "Reference image is empty";
    } else if (reference.size > MAX_REFERENCE_BYTES) {
      next.reference = `Reference image must be at most ${MAX_REFERENCE_MB} MB`;
    }

    setErrors(next);
    return Object.keys(next).length === 0;
  }

  function clearError(field: keyof typeof errors) {
    if (errors[field]) setErrors((prev) => ({ ...prev, [field]: undefined }));
  }

  function handleSubmit(e: React.SubmitEvent<HTMLFormElement>) {
    if (!validate()) {
      e.preventDefault();
    }
  }

  return (
    <form
      method="POST"
      action="/api/characters"
      encType="multipart/form-data"
      className="space-y-4"
      onSubmit={handleSubmit}
      noValidate
    >
      <FormField
        id="name"
        label="Name"
        value={name}
        onChange={(v) => {
          setName(v);
          clearError("name");
        }}
        placeholder="e.g. Grandma Ann"
        error={errors.name}
        hint={
          <p className="mt-1 text-xs text-blue-100/50">
            {name.trim().length}/{MAX_NAME_LENGTH} characters
          </p>
        }
        icon={<User className="size-4" />}
      />

      <div>
        <label htmlFor="reference" className="mb-1 block text-sm text-blue-100/80">
          Reference image
        </label>
        <div className="relative">
          <span className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-white/40">
            <ImageUp className="size-4" />
          </span>
          <input
            id="reference"
            name="reference"
            type="file"
            accept={REFERENCE_MEDIA_TYPES.join(",")}
            onChange={(e) => {
              setReference(e.target.files?.[0] ?? null);
              clearError("reference");
            }}
            className={cn(
              "w-full rounded-lg border bg-white/10 px-3 py-2 pl-10 text-sm text-white/80 transition-colors file:mr-3 file:rounded-md file:border-0 file:bg-white/15 file:px-2 file:py-1 file:text-white focus:ring-2 focus:outline-none",
              errors.reference ? "border-red-400/60 focus:ring-red-400" : "border-white/20 focus:ring-purple-400",
            )}
          />
        </div>
        {errors.reference ? (
          <p className="mt-1 flex items-center gap-1 text-xs text-red-300">
            <CircleAlert className="size-3" />
            {errors.reference}
          </p>
        ) : (
          <p className="mt-1 text-xs text-blue-100/50">PNG, JPEG or WebP, up to {MAX_REFERENCE_MB} MB</p>
        )}
      </div>

      <ServerError message={serverError} />

      <SubmitButton pendingText="Creating character..." icon={<Sparkles className="size-4" />}>
        Create character
      </SubmitButton>
    </form>
  );
}
