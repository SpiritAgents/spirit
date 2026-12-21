import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

type LongConversationListDemoModule = typeof import("@/lib/long-conversation-list-demo");

let demoModulePromise: Promise<LongConversationListDemoModule> | null = null;
function loadLongConversationListDemoModule(): Promise<LongConversationListDemoModule> {
  demoModulePromise ??= import("@/lib/long-conversation-list-demo").catch((error: unknown) => {
    demoModulePromise = null;
    throw error;
  });
  return demoModulePromise;
}

export function useLongConversationListDemo() {
  const [active, setActive] = useState(false);
  const [messages, setMessages] = useState<ConversationMessageSnapshot[]>([]);
  const [demoModule, setDemoModule] = useState<LongConversationListDemoModule | null>(null);
  const runIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runIdRef.current += 1;
    };
  }, []);

  const start = useCallback(() => {
    const runId = ++runIdRef.current;
    if (demoModule) {
      setMessages(demoModule.buildLongConversationListDemoMessages());
      setActive(true);
      return;
    }
    void loadLongConversationListDemoModule()
      .then((mod) => {
        if (!mountedRef.current || runIdRef.current !== runId) {
          return;
        }
        setDemoModule(mod);
        setMessages(mod.buildLongConversationListDemoMessages());
        setActive(true);
      })
      .catch((error: unknown) => {
        console.error("[LongConversationListDemo] Failed to load demo fixture:", error);
      });
  }, [demoModule]);

  const stop = useCallback(() => {
    runIdRef.current += 1;
    setActive(false);
    setMessages([]);
  }, []);

  const stats = useMemo(
    () => (active && demoModule ? demoModule.longConversationListDemoStats(messages) : null),
    [active, demoModule, messages],
  );

  return {
    active,
    messages,
    stats,
    start,
    stop,
  };
}
