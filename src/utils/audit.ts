import { prisma } from "../config/database.js";
import type { Prisma } from "../generated/prisma/client.js";

interface AuditLogParams {
  userId?: string | null;
  action: string;
  entityName: string;
  entityId: string;
  oldValues?: unknown;
  newValues?: unknown;
  ipAddress?: string | null;
  tx?: Prisma.TransactionClient;
}

const SENSITIVE_KEYS = new Set([
  "password",
  "passwordHash",
  "password_hash",
  "token",
  "tokenHash",
  "token_hash",
  "refreshToken",
  "accessToken",
  "secret",
]);

/**
 * Recursively strips sensitive fields from an object before writing to audit logs.
 */
function sanitizeAuditPayload(rawObj: unknown): unknown {
  if (rawObj === null || rawObj === undefined) {
    return rawObj;
  }

  // Pre-serialize via JSON to cleanly convert Decimal, Date, and class instances into plain JSON primitives
  let obj = rawObj;
  try {
    obj = JSON.parse(
      JSON.stringify(rawObj, (_key, value) => {
        if (typeof value === "bigint") return value.toString();
        return value;
      })
    );
  } catch {
    // If serialization fails, fallback to rawObj
    obj = rawObj;
  }

  if (typeof obj !== "object" || obj === null) {
    return obj;
  }

  if (Array.isArray(obj)) {
    return obj.map(sanitizeAuditPayload);
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    if (SENSITIVE_KEYS.has(key)) {
      sanitized[key] = "[REDACTED]";
    } else if (typeof value === "object" && value !== null) {
      sanitized[key] = sanitizeAuditPayload(value);
    } else {
      sanitized[key] = value;
    }
  }

  return sanitized;
}

/**
 * Creates an immutable audit log entry.
 * Can be executed within an existing Prisma transaction or standalone.
 */
export async function createAuditLog(params: AuditLogParams): Promise<void> {
  const client = params.tx || prisma;

  const sanitizedOld = params.oldValues
    ? (sanitizeAuditPayload(params.oldValues) as any)
    : undefined;

  const sanitizedNew = params.newValues
    ? (sanitizeAuditPayload(params.newValues) as any)
    : undefined;

  await client.auditLog.create({
    data: {
      userId: params.userId ?? null,
      action: params.action,
      entityName: params.entityName,
      entityId: params.entityId,
      oldValues: sanitizedOld,
      newValues: sanitizedNew,
      ipAddress: params.ipAddress ?? null,
    },
  });
}
