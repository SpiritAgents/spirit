import { useSyncExternalStore } from "react";

import { createHostApi, type HostApi } from "@/host-api";

export interface HostApiState {
  api: HostApi | null;
  ready: boolean;
  error: string;
  kind: HostApi["kind"] | null;
}

const INITIAL_STATE: HostApiState = {
  api: null,
  ready: false,
  error: "",
  kind: null,
};

let currentState: HostApiState = INITIAL_STATE;
let loadPromise: Promise<void> | null = null;
let storeEpoch = 0;
const listeners = new Set<() => void>();

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function ensureHostApiLoaded(): void {
  if (loadPromise) {
    return;
  }

  const epoch = storeEpoch;
  let promise: Promise<HostApi>;
  try {
    promise = createHostApi();
  } catch (err) {
    currentState = {
      api: null,
      ready: false,
      error: describeError(err),
      kind: null,
    };
    loadPromise = Promise.resolve();
    queueMicrotask(() => {
      if (epoch !== storeEpoch) {
        return;
      }
      emitChange();
    });
    return;
  }

  loadPromise = promise
    .then((nextApi) => {
      if (epoch !== storeEpoch) {
        return;
      }
      currentState = {
        api: nextApi,
        ready: true,
        error: "",
        kind: nextApi.kind,
      };
      emitChange();
    })
    .catch((err) => {
      if (epoch !== storeEpoch) {
        return;
      }
      currentState = {
        api: null,
        ready: false,
        error: describeError(err),
        kind: null,
      };
      emitChange();
    });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  ensureHostApiLoaded();
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): HostApiState {
  return currentState;
}

function getServerSnapshot(): HostApiState {
  return INITIAL_STATE;
}

/** Test-only reset for isolating singleton HostApi state between tests. */
export function resetHostApiStoreForTests(): void {
  storeEpoch += 1;
  currentState = INITIAL_STATE;
  loadPromise = null;
  listeners.clear();
}

export function useHostApi(): HostApiState {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
