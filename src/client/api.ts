import { useCallback, useEffect, useState } from "react";

type ApiEnvelope = { data?: Record<string, unknown>; error?: { message?: unknown }; requestId?: unknown };
export type LoadStatus = "idle" | "loading" | "success" | "error";

async function fetchCollection<T>(url: string, key: string, signal: AbortSignal): Promise<T[]> {
  let response: Response;
  try {
    response = await fetch(url, { headers: { Accept: "application/json" }, signal });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new Error("Could not reach the configuration service. Check that the API is running.");
  }
  let envelope: ApiEnvelope;
  try { envelope = (await response.json()) as ApiEnvelope; }
  catch { throw new Error("The configuration service returned an unreadable response."); }
  if (!response.ok) {
    const message = typeof envelope.error?.message === "string" ? envelope.error.message : `Request failed with status ${response.status}.`;
    const requestId = typeof envelope.requestId === "string" ? ` Request ID: ${envelope.requestId}` : "";
    throw new Error(`${message}${requestId}`);
  }
  const collection = envelope.data?.[key];
  if (!Array.isArray(collection)) throw new Error("The configuration service returned an unexpected response.");
  return collection as T[];
}

export function useApiCollection<T>(url: string | null, key: string) {
  const [data, setData] = useState<T[]>([]);
  const [status, setStatus] = useState<LoadStatus>(url ? "loading" : "idle");
  const [error, setError] = useState<string | null>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  useEffect(() => {
    if (!url) { setData([]); setStatus("idle"); setError(null); setLoadedUrl(null); return; }
    const controller = new AbortController();
    setData([]); setStatus("loading"); setError(null);
    void fetchCollection<T>(url, key, controller.signal).then((items) => {
      if (controller.signal.aborted) return;
      setData(items); setLoadedUrl(url); setStatus("success");
    }).catch((reason: unknown) => {
      if (controller.signal.aborted || (reason instanceof DOMException && reason.name === "AbortError")) return;
      setError(reason instanceof Error ? reason.message : "An unexpected error occurred.");
      setLoadedUrl(url); setStatus("error");
    });
    return () => controller.abort();
  }, [attempt, key, url]);
  if (url && loadedUrl !== url) return { data: [] as T[], status: "loading" as const, error: null, retry };
  return { data, status, error, retry };
}
