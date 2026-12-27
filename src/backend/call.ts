import { invoke } from "@tauri-apps/api/core";
import type { AppError } from "@bindings/AppError";

export const isDesktop = () => "__TAURI_INTERNALS__" in window;

export function isAppError(error: unknown): error is AppError {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    "message" in error &&
    typeof error.message === "string" &&
    "retryable" in error &&
    typeof error.retryable === "boolean"
  );
}

export function toAppError(error: unknown): AppError {
  return isAppError(error) ? error : { code: "E_INTERNAL", message: String(error), retryable: false };
}

/** Sent to the window when the backend refuses something the free plan doesn’t include. */
export const LICENCE_EVENT = "fp-licence-required";

export async function call<T>(command: string, req?: unknown): Promise<T> {
  try {
    return await invoke<T>(command, req === undefined ? {} : { req });
  } catch (error) {
    const failure = toAppError(error);
    if (failure.code === "E_LICENCE_REQUIRED") {
      const why = (failure.details as { reason?: string } | undefined)?.reason === "fileSize" ? "fileSize" : "delete";
      window.dispatchEvent(new CustomEvent(LICENCE_EVENT, { detail: why }));
    }
    throw failure;
  }
}
