export class HttpError extends Error {
  public statusCode: number;
  public code: string;
  public details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "HttpError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class UnauthorizedError extends HttpError {
  constructor(message = "Authentication required", code = "UNAUTHORIZED") {
    super(401, code, message);
  }
}

export class ForbiddenError extends HttpError {
  constructor(message = "Access forbidden", code = "FORBIDDEN") {
    super(403, code, message);
  }
}

export class NotFoundError extends HttpError {
  constructor(message = "Resource not found", code = "NOT_FOUND") {
    super(404, code, message);
  }
}

export class ConflictError extends HttpError {
  constructor(message = "Resource conflict", code = "CONFLICT") {
    super(409, code, message);
  }
}

export class UnprocessableEntityError extends HttpError {
  constructor(message = "Unprocessable entity", code = "UNPROCESSABLE_ENTITY", details?: unknown) {
    super(422, code, message, details);
  }
}

export class ValidationError extends HttpError {
  constructor(message = "Validation failed", detailsOrCode?: unknown, explicitCode?: string) {
    let code = explicitCode || "VALIDATION_ERROR";
    let details = detailsOrCode;
    if (!explicitCode && typeof detailsOrCode === "string" && /^[A-Z][A-Z0-9_]+$/.test(detailsOrCode)) {
      code = detailsOrCode;
      details = undefined;
    }
    super(400, code, message, details);
  }
}

