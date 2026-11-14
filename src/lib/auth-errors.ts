export const AUTH_UNAVAILABLE_MESSAGE = "Sign-in is unavailable right now. Please try again later.";

// Messages the Supabase client produces when the auth server gave no real reason
// (e.g. a paused project answers with an empty body and the message becomes "<none>").
const PLACEHOLDER_MESSAGES = new Set(["", "<none>", "{}", "undefined", "null"]);

/**
 * Turns a Supabase auth error into text that is safe to show on the sign-in / sign-up page.
 * Only client errors (4xx, e.g. "Invalid login credentials") with a real message pass through;
 * server/network failures (5xx, status 0 or missing) and placeholder messages get a generic fallback.
 */
export function authErrorMessage(error: { message?: string | null; status?: number | null }): string {
  const message = (error.message ?? "").trim();
  const status = error.status ?? 0;
  const isClientError = status >= 400 && status < 500;
  if (!isClientError || PLACEHOLDER_MESSAGES.has(message)) return AUTH_UNAVAILABLE_MESSAGE;
  return message;
}
