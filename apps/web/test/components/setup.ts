import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

import "@/lib/i18n";

// Use jsdom storage even when Node exposes a localStorage global without a backing file.
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: (globalThis as typeof globalThis & { jsdom: { window: Window } }).jsdom.window
    .localStorage,
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Testing Library cannot register auto-cleanup without Vitest globals.
afterEach(cleanup);
