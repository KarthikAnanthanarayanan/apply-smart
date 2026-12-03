import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SiteFooter } from "./SiteFooter";

describe("SiteFooter", () => {
  it("links the privacy policy and terms of use", () => {
    render(<SiteFooter />);
    const legal = screen.getByRole("navigation", { name: "Legal" });
    expect(legal.querySelector('a[href="/privacy.html"]')).toHaveTextContent("Privacy Policy");
    expect(legal.querySelector('a[href="/terms.html"]')).toHaveTextContent("Terms of Use");
  });
});
