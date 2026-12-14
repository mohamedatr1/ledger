export type ErrorCode =
  | "validation_error"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "rate_limited"
  | "internal_error"
  | "unbalanced_journal"
  | "duplicate"
  | "invalid_transition";

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: ErrorCode, status: number, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function fail(code: ErrorCode, status: number, message: string, details?: unknown): never {
  throw new AppError(code, status, message, details);
}

export const notFound = (what: string) => fail("not_found", 404, `${what} not found`);
export const forbidden = (message = "You do not have permission to perform this action") =>
  fail("forbidden", 403, message);
export const validation = (message: string, details?: unknown) =>
  fail("validation_error", 422, message, details);
export const conflict = (message: string, details?: unknown) =>
  fail("conflict", 409, message, details);
export const unauthorized = (message = "Authentication required") =>
  fail("unauthorized", 401, message);

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}
