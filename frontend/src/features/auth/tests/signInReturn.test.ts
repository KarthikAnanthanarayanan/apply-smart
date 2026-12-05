import { afterEach, describe, expect, it } from "vitest";
import { STORAGE_KEYS } from "../../../lib/storage";
import { blankDraft } from "../../profile/draft";
import { forgetSignInReturn, saveSignInReturn, takeSignInReturn } from "../signInReturn";

const draft = { ...blankDraft, roles: ["Electrician"], institution: "TAFE NSW" };

afterEach(() => window.sessionStorage.clear());

describe("signInReturn", () => {
  it("gives back the page, draft and pending work once", async () => {
    await saveSignInReturn({ view: "profile", draft, pending: "basics", returning: false }, null);
    expect(takeSignInReturn()).toEqual({ view: "profile", draft, pending: "basics", returning: false });
    expect(takeSignInReturn()).toBeNull();
  });

  it("drops a resume it couldn't keep, so the visitor is asked for it again rather than waiting for it", async () => {
    // jsdom has no IndexedDB, like a browser that refuses it
    await saveSignInReturn({ view: "profile", draft, pending: "file", returning: false }, new File(["%PDF"], "cv.pdf"));
    expect(takeSignInReturn()?.pending).toBeNull();
  });

  it("ignores a return saved more than half an hour ago", async () => {
    await saveSignInReturn({ view: "how", draft, pending: null, returning: true }, null);
    expect(takeSignInReturn(Date.now() + 31 * 60 * 1000)).toBeNull();
  });

  it("ignores what it can't read, and an unknown page becomes Jobs", () => {
    window.sessionStorage.setItem(STORAGE_KEYS.signInReturn, "{not json");
    expect(takeSignInReturn()).toBeNull();
    window.sessionStorage.setItem(STORAGE_KEYS.signInReturn, JSON.stringify({ view: "admin", draft, pending: "x", at: Date.now() }));
    expect(takeSignInReturn()).toEqual({ view: "jobs", draft, pending: null, returning: false });
  });

  it("forgets a saved return", async () => {
    await saveSignInReturn({ view: "jobs", draft, pending: null, returning: true }, null);
    forgetSignInReturn();
    expect(takeSignInReturn()).toBeNull();
  });
});
