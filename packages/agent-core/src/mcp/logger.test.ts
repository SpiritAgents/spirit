import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_MCP_LOGGER, NOOP_MCP_LOGGER, resolveMcpLogger } from "./logger.js";

describe("resolveMcpLogger", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("defaults to console warn/error logging when no logger is provided", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const logger = resolveMcpLogger();
    expect(logger).toBe(DEFAULT_MCP_LOGGER);

    logger.debug("ignored debug");
    logger.info("ignored info");
    logger.warn("warn message", { server: "alpha" });
    logger.error("error message");

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith("warn message", { server: "alpha" });
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith("error message");
  });

  it("preserves explicit NOOP_MCP_LOGGER and fills omitted partial logger methods with no-op", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const silent = resolveMcpLogger(NOOP_MCP_LOGGER);
    silent.warn("silent warn");
    silent.error("silent error");
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();

    const capturedErrors: Array<{ message: string; data?: Record<string, unknown> }> = [];
    const partial = resolveMcpLogger({
      error: (message, data) => {
        capturedErrors.push(data ? { message, data } : { message });
      },
    });
    partial.warn("not forwarded to console");
    partial.error("captured error", { code: 500 });

    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(capturedErrors).toEqual([{ message: "captured error", data: { code: 500 } }]);
  });
});
