import { Prisma } from "@/generated/prisma/client";

export const TX_CONFLICT_MESSAGE = "Another change was in progress, please retry";

// Postgres: 40P01 = deadlock_detected, 40001 = serialization_failure. Prisma's own code for a
// transaction aborted by a write conflict or deadlock is P2034.
const TX_CONFLICT_SQLSTATES = new Set(["40P01", "40001"]);

// True when the error means "Postgres rolled this transaction back because it conflicted with
// another one" -- always safe to retry. Where the SQLSTATE lands depends on the driver adapter
// (pg vs Neon) and Prisma version (a plain code, meta, or a nested driver-adapter cause), so
// this walks the error's own code / cause / meta tree a few levels instead of trusting one path.
export const isTransactionConflict = (error: unknown, depth = 0): boolean => {
  if (depth > 5 || typeof error !== "object" || error === null) return false;
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") return true;
  const record = error as Record<string, unknown>;
  for (const field of ["code", "originalCode"]) {
    const value = record[field];
    if (typeof value === "string" && TX_CONFLICT_SQLSTATES.has(value)) return true;
  }
  if (typeof record.message === "string" && /deadlock detected/i.test(record.message)) return true;
  return ["cause", "meta", "driverAdapterError"].some((field) => isTransactionConflict(record[field], depth + 1));
};
