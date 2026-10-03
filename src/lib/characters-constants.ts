// Character form limits shared by the server (validation) and the client form.
// Keep this module free of server-only imports so it can be bundled for the browser.

/** MIME types accepted for a character's reference image (mirrors the `images` bucket). */
export const REFERENCE_MEDIA_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

export type ReferenceMediaType = (typeof REFERENCE_MEDIA_TYPES)[number];

/** Maximum reference image size in bytes (4 MB, same as the bucket's `file_size_limit`). */
export const MAX_REFERENCE_BYTES = 4 * 1024 * 1024;

/** Maximum character name length (mirrors `characters_name_check`). */
export const MAX_NAME_LENGTH = 50;
