import { describe, expect, it } from "vitest";
import { isRemoteWebHostClient, isWebHostAuthError } from "../../src/hooks/desktop-runtime/helpers";

describe("isRemoteWebHostClient & isWebHostAuthError", () => {
  it("classifies explicit web and electron api kinds without sniffing", () => {
    expect(isRemoteWebHostClient("web")).toBe(true);
    expect(isRemoteWebHostClient("electron")).toBe(false);
  });

  it("detects TOKEN_REQUIRED and HTTP 401 auth errors", () => {
    expect(isWebHostAuthError(Object.assign(new Error("auth"), { code: "TOKEN_REQUIRED" }))).toBe(
      true,
    );
    expect(isWebHostAuthError(Object.assign(new Error("unauth"), { status: 401 }))).toBe(true);
    expect(isWebHostAuthError(Object.assign(new Error("other"), { status: 500 }))).toBe(false);
    expect(isWebHostAuthError(new Error("network"))).toBe(false);
  });
});
