import { describe, expect, it } from "vitest";

import { AUTH_UNAVAILABLE_MESSAGE, authErrorMessage } from "@/lib/auth-errors";

describe("authErrorMessage", () => {
  it("passes real auth messages through", () => {
    expect(authErrorMessage({ message: "Invalid login credentials", status: 400 })).toBe("Invalid login credentials");
    expect(authErrorMessage({ message: "User already registered", status: 422 })).toBe("User already registered");
  });

  it("replaces the placeholder a paused Supabase project produces", () => {
    expect(authErrorMessage({ message: "<none>", status: 400 })).toBe(AUTH_UNAVAILABLE_MESSAGE);
    expect(authErrorMessage({ message: "  ", status: 400 })).toBe(AUTH_UNAVAILABLE_MESSAGE);
    expect(authErrorMessage({ message: "{}", status: 400 })).toBe(AUTH_UNAVAILABLE_MESSAGE);
  });

  it("hides server and network failures behind the fallback", () => {
    expect(authErrorMessage({ message: "Internal Server Error", status: 500 })).toBe(AUTH_UNAVAILABLE_MESSAGE);
    expect(authErrorMessage({ message: "fetch failed", status: 0 })).toBe(AUTH_UNAVAILABLE_MESSAGE);
    expect(authErrorMessage({ message: "something odd" })).toBe(AUTH_UNAVAILABLE_MESSAGE);
  });
});
