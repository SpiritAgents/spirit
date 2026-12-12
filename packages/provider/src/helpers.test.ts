import { afterEach, describe, expect, it, vi } from "vitest";

import { ProviderContractError } from "./error.js";
import {
  asRecord,
  encodeMultipartFileFormData,
  fetchProviderJson,
  pollWithBackoff,
  readBaseUrl,
  readBoolean,
  readCatalogArray,
  readCatalogArrayField,
  readCatalogArrayOrField,
  readFiniteNumber,
  readNonEmptyString,
  readNonNegativeNumber,
  readPositiveInteger,
  readStringArray,
  requireCredential,
  sleepWithAbort,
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

  describe("sleepWithAbort and pollWithBackoff", () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it("resolves sleepWithAbort on timer completion and removes the abort listener", async () => {
      vi.useFakeTimers();
      const controller = new AbortController();
      const addSpy = vi.spyOn(controller.signal, "addEventListener");
      const removeSpy = vi.spyOn(controller.signal, "removeEventListener");

      const sleepPromise = sleepWithAbort(250, controller.signal, "Custom abort.");
      expect(addSpy).toHaveBeenCalledTimes(1);
      expect(removeSpy).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(250);
      await expect(sleepPromise).resolves.toBeUndefined();
      expect(removeSpy).toHaveBeenCalledTimes(1);
      expect(removeSpy.mock.calls[0]?.[0]).toBe("abort");
      expect(removeSpy.mock.calls[0]?.[1]).toBe(addSpy.mock.calls[0]?.[1]);
    });

    it("rejects immediately when sleepWithAbort receives an already-aborted signal without attaching listeners", async () => {
      const controller = new AbortController();
      controller.abort();
      const addSpy = vi.spyOn(controller.signal, "addEventListener");

      await expect(
        sleepWithAbort(5_000, controller.signal, "Already cancelled."),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof ProviderContractError &&
          err.kind === "aborted" &&
          err.retryable === false &&
          err.message === "Already cancelled.",
      );
      expect(addSpy).not.toHaveBeenCalled();
    });

    it("rejects mid-sleep on abort, clears the timer, and removes the abort listener", async () => {
      vi.useFakeTimers();
      const controller = new AbortController();
      const addSpy = vi.spyOn(controller.signal, "addEventListener");
      const removeSpy = vi.spyOn(controller.signal, "removeEventListener");

      const sleepPromise = sleepWithAbort(10_000, controller.signal, "Cancelled mid-sleep.");
      expect(vi.getTimerCount()).toBe(1);
      controller.abort();

      await expect(sleepPromise).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof ProviderContractError &&
          err.kind === "aborted" &&
          err.retryable === false &&
          err.message === "Cancelled mid-sleep.",
      );
      expect(vi.getTimerCount()).toBe(0);
      expect(removeSpy).toHaveBeenCalledTimes(1);
      expect(removeSpy.mock.calls[0]?.[1]).toBe(addSpy.mock.calls[0]?.[1]);
    });

    it("completes immediately when pollWithBackoff returns a value on the first attempt", async () => {
      let calls = 0;
      const result = await pollWithBackoff(async () => {
        calls += 1;
        return { ok: true };
      });
      expect(result).toEqual({ ok: true });
      expect(calls).toBe(1);
    });

    it("retries with exponential backoff capped at maxDelayMs and cleans up listeners", async () => {
      vi.useFakeTimers();
      const controller = new AbortController();
      const addSpy = vi.spyOn(controller.signal, "addEventListener");
      const removeSpy = vi.spyOn(controller.signal, "removeEventListener");
      const timestamps: number[] = [];

      const pollPromise = pollWithBackoff(
        async () => {
          timestamps.push(Date.now());
          if (timestamps.length < 5) {
            return undefined;
          }
          return "done";
        },
        {
          initialDelayMs: 100,
          maxDelayMs: 200,
          backoffFactor: 1.5,
          timeoutMs: 10_000,
          signal: controller.signal,
        },
      );

      // Expected delays: 100 -> 150 -> 200 (capped from 225) -> 200
      await vi.advanceTimersByTimeAsync(100 + 150 + 200 + 200);
      await expect(pollPromise).resolves.toBe("done");

      const gaps = timestamps.slice(1).map((ts, index) => ts - timestamps[index]!);
      expect(gaps).toEqual([100, 150, 200, 200]);
      expect(addSpy).toHaveBeenCalledTimes(4);
      expect(removeSpy).toHaveBeenCalledTimes(4);
    });

    it("keeps the default 15s maxDelayMs ceiling when initialDelayMs exceeds it", async () => {
      vi.useFakeTimers();
      const timestamps: number[] = [];

      const pollPromise = pollWithBackoff(
        async () => {
          timestamps.push(Date.now());
          if (timestamps.length < 3) {
            return undefined;
          }
          return "ready";
        },
        {
          initialDelayMs: 20_000,
          timeoutMs: 60_000,
        },
      );

      // First sleep uses caller's 20_000ms initialDelayMs; subsequent sleeps cap at default 15_000ms.
      await vi.advanceTimersByTimeAsync(20_000 + 15_000);
      await expect(pollPromise).resolves.toBe("ready");

      const gaps = timestamps.slice(1).map((ts, index) => ts - timestamps[index]!);
      expect(gaps).toEqual([20_000, 15_000]);
    });

    it("throws a retryable network ProviderContractError when timeoutMs elapses", async () => {
      vi.useFakeTimers();
      const timestamps: number[] = [];

      const pollPromise = pollWithBackoff(
        async () => {
          timestamps.push(Date.now());
          return undefined;
        },
        {
          initialDelayMs: 100,
          maxDelayMs: 500,
          backoffFactor: 2,
          timeoutMs: 250,
          timeoutMessage: "Job timed out.",
        },
      );
      // Attach rejection handler before advancing timers so Node does not flag an unhandled rejection.
      const assertion = expect(pollPromise).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof ProviderContractError &&
          err.kind === "network" &&
          err.retryable === true &&
          err.message === "Job timed out.",
      );

      await vi.advanceTimersByTimeAsync(250);
      await assertion;

      // Second sleep is clamped from 200ms to remaining 150ms so timeout fires on schedule.
      const gaps = timestamps.slice(1).map((ts, index) => ts - timestamps[index]!);
      expect(gaps).toEqual([100, 150]);
    });

    it("aborts before first poll, during poll, and mid-sleep without leaking listeners", async () => {
      // Pre-aborted signal never invokes poll()
      const preAborted = new AbortController();
      preAborted.abort();
      let preCalls = 0;
      await expect(
        pollWithBackoff(
          async () => {
            preCalls += 1;
            return "never";
          },
          { signal: preAborted.signal, abortMessage: "Pre-aborted poll." },
        ),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof ProviderContractError &&
          err.kind === "aborted" &&
          err.retryable === false &&
          err.message === "Pre-aborted poll.",
      );
      expect(preCalls).toBe(0);

      // Signal aborted while poll() runs returns aborted instead of timeout/sleep
      const midPoll = new AbortController();
      await expect(
        pollWithBackoff(
          async () => {
            midPoll.abort();
            return undefined;
          },
          {
            initialDelayMs: 1_000,
            timeoutMs: 0,
            signal: midPoll.signal,
            abortMessage: "Aborted during poll.",
          },
        ),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof ProviderContractError &&
          err.kind === "aborted" &&
          err.retryable === false &&
          err.message === "Aborted during poll.",
      );

      // Signal aborted during backoff sleep cleans up timer & listener
      vi.useFakeTimers();
      const midSleep = new AbortController();
      const addSpy = vi.spyOn(midSleep.signal, "addEventListener");
      const removeSpy = vi.spyOn(midSleep.signal, "removeEventListener");

      const sleepPollPromise = pollWithBackoff(async () => undefined, {
        initialDelayMs: 5_000,
        timeoutMs: 60_000,
        signal: midSleep.signal,
        abortMessage: "Aborted mid-sleep.",
      });
      const assertion = expect(sleepPollPromise).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof ProviderContractError &&
          err.kind === "aborted" &&
          err.retryable === false &&
          err.message === "Aborted mid-sleep.",
      );

      // Flush microtask so poll() completes and enters sleepWithAbort
      await Promise.resolve();
      expect(vi.getTimerCount()).toBe(1);
      midSleep.abort();
      await assertion;

      expect(vi.getTimerCount()).toBe(0);
      expect(addSpy).toHaveBeenCalledTimes(1);
      expect(removeSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe("encodeMultipartFileFormData", () => {
    it("encodes text fields, binary bytes, and RFC 7578 boundary framing accurately", () => {
      const backing = new Uint8Array([0xaa, 0x00, 0x80, 0xff, 0x0d, 0x0a, 0xbb]);
      const binarySlice = backing.subarray(1, 6);

      const encoded = encodeMultipartFileFormData({
        boundary: "----spirit-test-1234",
        fields: { purpose: "user_data", tag: "clip-1" },
        filename: "sample.bin",
        mimeType: "application/octet-stream",
        bytes: binarySlice,
      });

      const prefix = new TextEncoder().encode(
        "------spirit-test-1234\r\n" +
          'Content-Disposition: form-data; name="purpose"\r\n\r\n' +
          "user_data\r\n" +
          "------spirit-test-1234\r\n" +
          'Content-Disposition: form-data; name="tag"\r\n\r\n' +
          "clip-1\r\n" +
          "------spirit-test-1234\r\n" +
          'Content-Disposition: form-data; name="file"; filename="sample.bin"\r\n' +
          "Content-Type: application/octet-stream\r\n\r\n",
      );
      const suffix = new TextEncoder().encode("\r\n------spirit-test-1234--\r\n");

      expect(encoded.byteLength).toBe(
        prefix.byteLength + binarySlice.byteLength + suffix.byteLength,
      );
      expect(encoded.subarray(0, prefix.byteLength)).toEqual(prefix);
      expect(
        encoded.subarray(prefix.byteLength, prefix.byteLength + binarySlice.byteLength),
      ).toEqual(new Uint8Array([0x00, 0x80, 0xff, 0x0d, 0x0a]));
      expect(encoded.subarray(prefix.byteLength + binarySlice.byteLength)).toEqual(suffix);
    });

    it("supports omitted fields, custom fileFieldName, and empty payloads", () => {
      const encoded = encodeMultipartFileFormData({
        boundary: "bound-empty",
        fileFieldName: "upload",
        filename: "empty.txt",
        mimeType: "text/plain",
        bytes: new Uint8Array(0),
      });

      expect(new TextDecoder().decode(encoded)).toBe(
        "--bound-empty\r\n" +
          'Content-Disposition: form-data; name="upload"; filename="empty.txt"\r\n' +
          "Content-Type: text/plain\r\n\r\n" +
          "\r\n--bound-empty--\r\n",
      );
    });

    it("sanitizes filenames, field names, and MIME types against header and quote injection", () => {
      const encoded = encodeMultipartFileFormData({
        boundary: "safe-bound-1",
        fields: { 'bad"\r\n\\key': "value" },
        fileFieldName: 'file"\r\n\\name',
        filename: 'evil"\r\nInjected: yes\\',
        mimeType: " \r\n ",
        bytes: new TextEncoder().encode("ok"),
      });

      expect(new TextDecoder().decode(encoded)).toBe(
        "--safe-bound-1\r\n" +
          'Content-Disposition: form-data; name="bad____key"\r\n\r\n' +
          "value\r\n" +
          "--safe-bound-1\r\n" +
          'Content-Disposition: form-data; name="file____name"; filename="evil___Injected: yes_"\r\n' +
          "Content-Type: application/octet-stream\r\n\r\n" +
          "ok\r\n" +
          "--safe-bound-1--\r\n",
      );
    });

    it("rejects malformed boundaries upfront without mutating them", () => {
      const invalidBoundaries = [
        "",
        "\r\n",
        "safe\r\n-bound",
        "has space",
        "has;semi",
        'has"quote',
        "has\\slash",
        "non-ascii-\u00e9",
        "a".repeat(71),
      ];

      for (const boundary of invalidBoundaries) {
        let caught: unknown;
        try {
          encodeMultipartFileFormData({
            boundary,
            filename: "a.bin",
            mimeType: "application/octet-stream",
            bytes: new Uint8Array([1]),
          });
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(ProviderContractError);
        expect((caught as ProviderContractError).kind).toBe("invalid-request");
        expect((caught as ProviderContractError).retryable).toBe(false);
      }

      // Maximum RFC 2046 boundary length (70 chars) is accepted verbatim.
      const maxBoundary = "b".repeat(70);
      const encoded = encodeMultipartFileFormData({
        boundary: maxBoundary,
        filename: "a.bin",
        mimeType: "application/octet-stream",
        bytes: new Uint8Array([1]),
      });
      expect(new TextDecoder().decode(encoded)).toContain(`--${maxBoundary}--\r\n`);
    });
  });

  describe("catalog payload readers", () => {
    it("readCatalogArrayField returns array entries including valid empty arrays and rejects malformed envelopes", () => {
      expect(readCatalogArrayField({ data: [] }, "data")).toEqual([]);
      expect(readCatalogArrayField({ data: [{ id: "m1" }] }, "data")).toEqual([{ id: "m1" }]);
      expect(
        readCatalogArrayField({}, "models", "Proto catalog", {
          allowOmittedWhenKeysIn: ["nextPageToken"],
        }),
      ).toEqual([]);
      expect(
        readCatalogArrayField({ nextPageToken: "" }, "models", "Proto catalog", {
          allowOmittedWhenKeysIn: ["nextPageToken"],
        }),
      ).toEqual([]);

      for (const bad of [null, undefined, "bad", 42, [], {}, { data: null }, { data: "oops" }]) {
        expect(() => readCatalogArrayField(bad, "data")).toThrow(ProviderContractError);
      }
      expect(() =>
        readCatalogArrayField({ error: { message: "bad" } }, "models", "Proto catalog", {
          allowOmittedWhenKeysIn: ["nextPageToken"],
        }),
      ).toThrow(ProviderContractError);
    });

    it("readCatalogArrayOrField accepts bare arrays or wrapped array fields and rejects malformed shapes", () => {
      expect(readCatalogArrayOrField([], "data")).toEqual([]);
      expect(readCatalogArrayOrField([{ id: "m1" }], "data")).toEqual([{ id: "m1" }]);
      expect(readCatalogArrayOrField({ data: [] }, "data")).toEqual([]);
      for (const bad of [null, "bad", {}, { data: "nope" }]) {
        expect(() => readCatalogArrayOrField(bad, "data")).toThrow(ProviderContractError);
      }
    });

    it("readCatalogArray accepts only top-level arrays", () => {
      expect(readCatalogArray([])).toEqual([]);
      expect(readCatalogArray([{ id: "a" }])).toEqual([{ id: "a" }]);
      for (const bad of [null, {}, "bad", 123]) {
        expect(() => readCatalogArray(bad)).toThrow(ProviderContractError);
      }
    });
  });
});
