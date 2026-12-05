import { assertLocalUrls, isLocalUrl } from "../localOnly";

describe("isLocalUrl", () => {
  it("accepts only 127.0.0.1 and localhost", () => {
    expect(isLocalUrl("http://127.0.0.1:54321")).toBe(true);
    expect(isLocalUrl("http://localhost:3001")).toBe(true);
    expect(isLocalUrl("https://abcd.supabase.co")).toBe(false);
    expect(isLocalUrl("http://localhost.example.com")).toBe(false);
    expect(isLocalUrl("")).toBe(false);
  });
});

describe("assertLocalUrls", () => {
  it("passes local URLs and unset optional ones", () => {
    expect(() =>
      assertLocalUrls(
        { VITE_SUPABASE_URL: "http://127.0.0.1:54321", VITE_API_URL: undefined },
        { required: ["VITE_SUPABASE_URL"], context: "vite" },
      ),
    ).not.toThrow();
  });

  it("names a remote URL and a missing required one", () => {
    expect(() =>
      assertLocalUrls(
        { VITE_SUPABASE_URL: undefined, VITE_API_URL: "https://api.example.com" },
        { required: ["VITE_SUPABASE_URL"], context: "vite" },
      ),
    ).toThrow("Refusing to start vite: VITE_SUPABASE_URL isn't set; VITE_API_URL is https://api.example.com.");
  });
});
