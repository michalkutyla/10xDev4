// Scene form limits shared by the server (validation) and the client form.
// Keep this module free of server-only imports so it can be bundled for the browser.

/** Maximum scene prompt length (mirrors `scenes_prompt_check`). */
export const MAX_SCENE_PROMPT_LENGTH = 1000;
