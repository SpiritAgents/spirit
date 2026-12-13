import { useCallback, useEffect, useRef, useState } from "react";

import { createHostApi, type HostApi } from "@/host-api";

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

export function useHostApi() {
  const [api, setApi] = useState<HostApi | null>(null);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);

  const connect = useCallback(() => {
    const seq = ++requestSeqRef.current;

    createHostApi()
      .then((nextApi) => {
        if (!mountedRef.current || seq !== requestSeqRef.current) {
          return;
        }

        setApi(nextApi);
        setReady(true);
        setError("");
        setRetrying(false);
      })
      .catch((err) => {
        if (!mountedRef.current || seq !== requestSeqRef.current) {
          return;
        }

        setApi(null);
        setReady(false);
        setError(describeError(err));
        setRetrying(false);
      });
  }, []);

  const retry = useCallback(() => {
    setRetrying(true);
    connect();
  }, [connect]);

  useEffect(() => {
    mountedRef.current = true;
    connect();

    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
    };
  }, [connect]);

  return {
    api,
    ready,
    retrying,
    error,
    kind: api?.kind ?? null,
    retry,
  };
}
