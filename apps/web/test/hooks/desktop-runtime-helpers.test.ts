import { afterEach, describe, expect, it } from "vitest";
import { setWebClientViewingSessionId } from "../../src/adapters/web";
import {
  isRemoteWebHostClient,
  isWebHostAuthError,
  webPollRequestForSnapshot,
} from "../../src/hooks/desktop-runtime/helpers";
import type { DesktopSnapshot } from "@spiritagent/api/types";

function makeSnapshot(sessionId: string): DesktopSnapshot {
  return {
    activeSession: { sessionId },
  } as unknown as DesktopSnapshot;
}

describe("webPollRequestForSnapshot", () => {
  afterEach(() => {
    setWebClientViewingSessionId("");
  });

  it("returns undefined for electron clients", () => {
    setWebClientViewingSessionId("web-session");
    expect(webPollRequestForSnapshot("electron", makeSnapshot("snap-session"), "explicit")).toBe(
      undefined,
    );
  });

  it("falls back past empty viewingSessionId and empty adapter state to snapshot.activeSession.sessionId", () => {
    setWebClientViewingSessionId("");
    expect(webPollRequestForSnapshot("web", makeSnapshot("snap-session"), "")).toEqual({
      sessionId: "snap-session",
    });
    expect(webPollRequestForSnapshot("web", makeSnapshot("snap-session"), "   ")).toEqual({
      sessionId: "snap-session",
    });
  });

  it("falls back from empty viewingSessionId to web adapter viewing session before snapshot", () => {
    setWebClientViewingSessionId("adapter-session");
    expect(webPollRequestForSnapshot("web", makeSnapshot("snap-session"), "   ")).toEqual({
      sessionId: "adapter-session",
    });
  });

  it("prefers explicit viewingSessionId when non-empty", () => {
    setWebClientViewingSessionId("adapter-session");
    expect(webPollRequestForSnapshot("web", makeSnapshot("snap-session"), " explicit-id ")).toEqual(
      {
        sessionId: "explicit-id",
      },
    );
  });

  it("returns undefined when all session sources are empty", () => {
    setWebClientViewingSessionId("   ");
    expect(webPollRequestForSnapshot("web", makeSnapshot("   "), "")).toBe(undefined);
  });
});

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
