import { describe, expect, it } from "vitest";

import { ProviderContractError } from "./error.js";
import {
  asRecord,
  fetchProviderJson,
  readBaseUrl,
  readBoolean,
  readFiniteNumber,
  readNonEmptyString,
  readNonNegativeNumber,
  readPositiveInteger,
  readStringArray,
  requireCredential,
  stripTrailingSlashes,
} from "./helpers.js";

describe("@spiritagent/provider/helpers", () => {
  it("reads primitive and array values cleanly", () => {
    expect(asRecord({ a: 1 })).toEqual({ a: 1 });
    expect(asRecord(null)).toBeUndefined();
    expect(asRecord([])).toBeUndefined();

    expect(readNonEmptyString("  hi  ")).toBe("hi");
    expect(readNonEmptyString("   ")).toBeUndefined();
    expect(readNonEmptyString(42)).toBeUndefined();

    expect(readFiniteNumber(0)).toBe(0);
    expect(readFiniteNumber(Number.NaN)).toBeUndefined();
    expect(readPositiveInteger(42.9)).toBe(42);
    expect(readPositiveInteger(0)).toBeUndefined();
    expect(readPositiveInteger(-3)).toBeUndefined();
    expect(readNonNegativeNumber(0)).toBe(0);
    expect(readNonNegativeNumber(-1)).toBeUndefined();
    expect(readBoolean(false)).toBe(false);
    expect(readBoolean("false")).toBeUndefined();

    expect(readStringArray(["Image", " image ", "", 123, "VIDEO"], { lowercase: true })).toEqual([
      "image",
      "video",
    ]);
    expect(readStringArray(["a", "a"], { unique: false })).toEqual(["a", "a"]);
    expect(readStringArray([])).toBeUndefined();
  });

  it("normalizes base URLs and requires non-empty credentials", async () => {
    expect(stripTrailingSlashes("https://api.example.invalid/v1///")).toBe(
      "https://api.example.invalid/v1",
    );
    expect(readBaseUrl({}, "https://default.example.invalid/v1/")).toBe(
      "https://default.example.invalid/v1",
    );
    expect(
      readBaseUrl({ baseUrl: "  https://custom.example.invalid/v2// " }, "https://fallback"),
    ).toBe("https://custom.example.invalid/v2");

    const okKey = await requireCredential({
      credentials: {
        async get() {
          return "  secret-token  ";
        },
        async update() {
          return undefined;
        },
      },
    });
    expect(okKey).toBe("secret-token");

    await expect(
      requireCredential(
        {
          credentials: {
            async get() {
              return "   ";
            },
            async update() {
              return undefined;
            },
          },
        },
        "apiKey",
        "Custom key missing.",
      ),
    ).rejects.toMatchObject({
      name: "ProviderContractError",
      kind: "auth",
      retryable: false,
      message: "Custom key missing.",
    });
  });

  it("fetches provider JSON and classifies transport, HTTP, and parse failures", async () => {
    const ok = await fetchProviderJson<{ ok: boolean }>({
      fetch: async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      url: "https://api.example.invalid/models",
      signal: new AbortController().signal,
      label: "Demo models",
    });
    expect(ok).toEqual({ ok: true });

    await expect(
      fetchProviderJson({
        fetch: async () => new Response("rate limited", { status: 429 }),
        url: "https://api.example.invalid/models",
        signal: new AbortController().signal,
        label: "Demo models",
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ProviderContractError &&
        err.kind === "rate-limit" &&
        err.retryable === true &&
        err.detail?.status === 429,
    );

    await expect(
      fetchProviderJson({
        fetch: async () => new Response("not json", { status: 200 }),
        url: "https://api.example.invalid/models",
        signal: new AbortController().signal,
        label: "Demo models",
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof ProviderContractError && err.kind === "server",
    );

    const aborted = new AbortController();
    aborted.abort();
    await expect(
      fetchProviderJson({
        fetch: async () => {
          throw new Error("aborted");
        },
        url: "https://api.example.invalid/models",
        signal: aborted.signal,
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ProviderContractError && err.kind === "aborted" && err.retryable === false,
    );
  });
});
