/// <reference types="vite/client" />

import type { SpiritDesktopApi } from "@spiritagent/api/desktop-bridge";

declare global {
  interface Window {
    spiritDesktop?: SpiritDesktopApi;
  }
}
