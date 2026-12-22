import {
  useLayoutEffect,
  useState,
  type CSSProperties,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { flushSync } from "react-dom";

import {
  EXTENSION_PAGE_RESULT,
  EXTENSION_WINDOW_OVERLAY_REVOKED,
  type ExtensionPageIdentity,
} from "@/lib/extension-page-frame";

type Grant = {
  id: string;
  frame: HTMLIFrameElement;
  identity: ExtensionPageIdentity;
  navigation?: string | number;
  revoke(): void;
};
const owners = new WeakMap<Document, Grant>();
const loadedFrames = new WeakSet<HTMLIFrameElement>();

export function hasActiveFrameGesture(frame: HTMLIFrameElement): boolean {
  return document.activeElement === frame && navigator.userActivation?.isActive === true;
}

function canPresent(frame: HTMLIFrameElement) {
  if (
    !frame.isConnected ||
    document.hidden ||
    !document.hasFocus() ||
    !hasActiveFrameGesture(frame)
  )
    return false;
  if (frame.closest("[inert], [aria-hidden=true]")) return false;
  if (frame.checkVisibility) {
    if (!frame.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const { left, top, right, bottom } = frame.getBoundingClientRect();
    if (right <= 0 || bottom <= 0 || left >= innerWidth || top >= innerHeight) return false;
  }
  return true;
}

// Any surface may be inside a transformed or clipped shell. The top layer escapes
// those ancestors without detaching the iframe or replacing its browsing context.
export const windowOverlayFrameStyle: CSSProperties = {
  position: "fixed",
  inset: 0,
  margin: 0,
  padding: 0,
  width: "100dvw",
  height: "100dvh",
  maxWidth: "none",
  maxHeight: "none",
  background: "transparent",
};

export function useExtensionWindowOverlay(
  frameRef: RefObject<HTMLIFrameElement | null>,
  identity: ExtensionPageIdentity | null,
  {
    enabled,
    navigation,
    onDocumentReplaced,
  }: {
    enabled: boolean;
    navigation?: string | number;
    onDocumentReplaced(): void;
  },
) {
  const [held, setHeld] = useState<Grant | null>(null);
  const expanded =
    enabled && held !== null && held.identity === identity && held.navigation === navigation;

  if (held && !expanded) setHeld(null);

  // Revoke after React restores the iframe's normal dimensions, even on blur.
  useLayoutEffect(() => held?.revoke, [held]);

  function acquire(frame: HTMLIFrameElement) {
    const doc = frame.ownerDocument;
    if (!enabled || !identity || owners.has(doc) || !canPresent(frame)) return null;
    if (!frame.showPopover) return null;
    frame.popover = "manual";
    try {
      frame.showPopover();
    } catch {
      frame.removeAttribute("popover");
      return null;
    }
    const id = crypto.getRandomValues(new Uint32Array(4)).join("-");
    const events = new AbortController();
    const grant = {
      id,
      frame,
      identity,
      navigation,
      revoke() {
        if (owners.get(doc) !== grant) return;
        owners.delete(doc);
        events.abort();
        if (frame.isConnected) frame.hidePopover();
        frame.removeAttribute("popover");
        // The runtime may measure the embedded View as soon as it hears the revocation.
        frame.getBoundingClientRect();
        frame.contentWindow?.postMessage(
          { type: EXTENSION_WINDOW_OVERLAY_REVOKED, ...identity, id },
          "*",
        );
      },
    };
    owners.set(doc, grant);
    const options = { signal: events.signal };
    const release = () => setHeld((current) => (current === grant ? null : current));
    frame.addEventListener("blur", release, options);
    window.addEventListener("blur", release, options);
    doc.addEventListener("visibilitychange", release, options);
    setHeld(grant);
    return id;
  }

  // Called only after the surface has verified the sender and its full identity.
  function handleOverlayRequest(requestId: string, method: unknown, params: unknown) {
    if (method !== "host.requestWindowOverlay" && method !== "host.releaseWindowOverlay")
      return false;
    const frame = frameRef.current;
    if (!identity || !frame) return true;
    // The extension may start drawing immediately upon receipt of the reply.
    const result = flushSync(() => {
      if (method === "host.requestWindowOverlay") return acquire(frame);
      if (held?.frame === frame && held.id === (params as { id?: unknown } | null)?.id)
        setHeld(null);
    });
    // A React commit alone does not update the embedded document's viewport.
    // Resolve layout before returning control to either presentation.
    if (result) frame.getBoundingClientRect();
    frame.contentWindow?.postMessage(
      { type: EXTENSION_PAGE_RESULT, ...identity, requestId, method, ok: true, result },
      "*",
    );
    return true;
  }

  function onFrameLoad(event: SyntheticEvent<HTMLIFrameElement>) {
    // A mounted document can request an overlay before its initial load finishes.
    // A second load reuses the WindowProxy but must not inherit the live channel.
    const frame = event.currentTarget;
    if (loadedFrames.has(frame)) {
      flushSync(onDocumentReplaced);
    } else {
      loadedFrames.add(frame);
    }
  }

  return { expanded, handleOverlayRequest, onFrameLoad };
}
