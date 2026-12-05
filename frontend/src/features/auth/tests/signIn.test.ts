import { afterEach, describe, expect, it, vi } from "vitest";
import { readCallback } from "../../../lib/auth";
import { supabase } from "../../../lib/supabase";
import { callbackProblem, CANCELLED, FAILED, NEEDS_ADMIN, NO_EMAIL, startSignIn, tidyAddress } from "../signIn";

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("readCallback", () => {
  it("finds nothing on an ordinary page, whatever its fragment", () => {
    expect(readCallback("http://localhost:5173/#profile")).toEqual({ kind: "none" });
  });

  it("finds a provider's code in the query", () => {
    expect(readCallback("http://localhost:5173/?code=abc#profile")).toEqual({ kind: "code" });
  });

  it("finds an error in the query or the fragment, the query first", () => {
    expect(readCallback("http://localhost:5173/#error=access_denied&error_description=Nope")).toEqual({
      kind: "error",
      error: "access_denied",
      description: "Nope",
    });
    expect(readCallback("http://localhost:5173/?error=server_error&error_description=A#error=access_denied")).toEqual({
      kind: "error",
      error: "server_error",
      description: "A",
    });
  });
});

describe("callbackProblem", () => {
  const error = (code: string, description = "") => ({ kind: "error" as const, error: code, description });

  it("says nothing when the page wasn't a return, or the sign-in worked", () => {
    expect(callbackProblem({ kind: "none" }, false)).toBeNull();
    expect(callbackProblem({ kind: "code" }, true)).toBeNull();
  });

  it("calls a declined sign-in cancelled, at Google or Microsoft", () => {
    expect(callbackProblem(error("access_denied"), false)).toBe(CANCELLED);
    expect(callbackProblem(error("access_denied", "AADSTS65004: User declined to consent to access the app."), false)).toBe(CANCELLED);
  });

  it("says a university or workplace has to approve the app when Microsoft needs an admin's consent", () => {
    for (const description of [
      "AADSTS90094: An administrator of Contoso University has set a policy that prevents you from granting ApplyAhead the permissions it is requesting.",
      "AADSTS65001: The user or administrator has not consented to use the application.",
      "Need admin approval",
    ])
      expect(callbackProblem(error("access_denied", description), false)).toBe(NEEDS_ADMIN);
    expect(NEEDS_ADMIN).toContain("Continue with Google, or use a personal Microsoft account.");
  });

  it("asks for another account when the provider gave no confirmed email address", () => {
    expect(
      callbackProblem(error("access_denied", "Unverified email with azure. A confirmation email has been sent to your azure email"), false),
    ).toBe(NO_EMAIL);
    expect(callbackProblem(error("server_error", "Error getting user email from external provider"), false)).toBe(NO_EMAIL);
  });

  it("says sign-in didn't work for anything else, or a code that never became a session", () => {
    expect(callbackProblem(error("server_error", "Unexpected failure"), false)).toBe(FAILED);
    expect(callbackProblem({ kind: "code" }, false)).toBe(FAILED);
  });
});

describe("tidyAddress", () => {
  it("takes the code and error off the address and keeps the page", () => {
    window.history.replaceState(null, "", "/?code=abc&error=x&error_description=y&sb=#profile");
    tidyAddress();
    expect(window.location.search).toBe("");
    expect(window.location.hash).toBe("#profile");
  });
});

describe("startSignIn", () => {
  it("comes back to this page, and asks Microsoft for the email address and name", async () => {
    const signIn = vi.spyOn(supabase.auth, "signInWithOAuth").mockResolvedValue({ data: { provider: "azure", url: "" }, error: null });
    window.history.replaceState(null, "", "/#profile");
    expect(await startSignIn("azure")).toBeNull();
    expect(signIn).toHaveBeenCalledWith({
      provider: "azure",
      options: { redirectTo: "http://localhost:3000/#profile", scopes: "email profile" },
    });
    await startSignIn("google");
    expect(signIn).toHaveBeenLastCalledWith({ provider: "google", options: { redirectTo: "http://localhost:3000/#profile" } });
  });
});
