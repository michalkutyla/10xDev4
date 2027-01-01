// Scene limits shared by the server (validation, attempt caps) and the client copy.
// Keep this module free of server-only imports so it can be bundled for the browser.

/** Maximum scene prompt length (mirrors `scenes_prompt_check`). */
export const MAX_SCENE_PROMPT_LENGTH = 1000;

/** Maximum characters in one scene (S-06; the generator takes 1 to this many references). */
export const MAX_SCENE_CHARACTERS = 5;

/** Maximum generate+judge attempts for one scene request (counted in `scene_attempts`). */
export const MAX_ATTEMPTS_PER_SCENE = 2;

/** Maximum generate+judge attempts per account within the rolling daily window. */
export const DAILY_ATTEMPT_LIMIT = 60;

/** Length of the rolling window for `DAILY_ATTEMPT_LIMIT`, in hours. */
export const DAILY_ATTEMPT_WINDOW_HOURS = 24;

/** Maximum number of scenes the gallery lists (newest first). */
export const GALLERY_SCENE_LIMIT = 60;
