import { Response } from 'express';
import { ConflictError } from './stateMachine.js';

/**
 * Shared helper to acquire a PostgreSQL row lock on a Donation.
 * Uses SELECT ... FOR NO KEY UPDATE to serialize concurrent lifecycle transactions
 * while allowing foreign-key share locks.
 */
export async function acquireDonationLock(
  tx: any,
  donationId: string
): Promise<{ id: string }> {
  // Parameterized via Prisma tagged template literal (translates to $1 in PostgreSQL)
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Donation" WHERE id = ${donationId} FOR NO KEY UPDATE
  `;

  if (!rows || rows.length === 0) {
    const err = new Error('Donation listing not found.');
    (err as any).statusCode = 404;
    throw err;
  }

  return rows[0];
}

/**
 * Configure bounded lock timeout for the current transaction.
 * Protects against indefinite lock waits; re-throws errors so callers
 * never proceed silently without lock timeout protection.
 */
export async function setLockTimeout(tx: any, timeoutMs = 5000): Promise<void> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`Invalid lock timeout value: ${timeoutMs}`);
  }
  const safeMs = Math.max(100, Math.min(30000, Math.trunc(timeoutMs)));
  const timeoutValue = `${safeMs}ms`;
  // set_config(..., true) is transaction-local and supports parameterized binding
  await tx.$queryRaw`SELECT set_config('lock_timeout', ${timeoutValue}, true)`;
}

/**
 * Shared centralized concurrency and transaction error mapper.
 * Maps known database concurrency and lifecycle errors to sanitized HTTP responses.
 * Never exposes raw database errors, SQL queries, or internal stack traces.
 */
export function mapConcurrencyError(
  error: any,
  res: Response,
  fallbackMessage = 'Internal server error.',
  context = 'TRANSACTION'
): void {
  if (res.headersSent) {
    return;
  }

  // 1. Explicit application status codes (e.g. 400 validation, 403 authorization, 404 not found)
  if (error && typeof error.statusCode === 'number') {
    res.status(error.statusCode).json({
      success: false,
      message: error.message || 'Request failed.',
    });
    return;
  }

  // 2. Extract error identification fields
  const code = error?.code || '';
  const metaCode = error?.meta?.code || error?.meta?.database_error_code || '';
  const message = typeof error?.message === 'string' ? error.message : '';
  const isConflictError = error instanceof ConflictError || error?.name === 'ConflictError';

  // PostgreSQL SQLSTATE detection across Prisma error structures
  const isDeadlock = code === '40P01' || metaCode === '40P01' || message.includes('40P01');
  const isSerialization = code === '40001' || metaCode === '40001' || message.includes('40001');
  const isLockNotAvailable = code === '55P03' || metaCode === '55P03' || message.includes('55P03');

  // Diagnostic logging without logging sensitive domain payloads
  console.error(
    `[${context}] Transaction Error [code=${code}, metaCode=${metaCode}]:`,
    isConflictError
      ? error.message
      : isDeadlock
      ? 'Deadlock detected (40P01)'
      : isLockNotAvailable
      ? 'Lock timeout (55P03)'
      : isSerialization
      ? 'Serialization failure (40001)'
      : 'Error handled'
  );

  // 3. Map conflicts / deadlocks to 409 Conflict
  if (isConflictError || code === 'P2034' || isDeadlock || isSerialization) {
    const responseMessage =
      isConflictError && error.message
        ? error.message
        : 'A concurrency conflict occurred. Please retry your request.';
    res.status(409).json({
      success: false,
      message: responseMessage,
    });
    return;
  }

  // 4. Map timeouts and connection pool exhaustion to 503 Service Unavailable
  if (code === 'P2024' || code === 'P2028' || isLockNotAvailable) {
    res.status(503).json({
      success: false,
      message: 'Service temporarily unavailable due to high concurrency. Please retry shortly.',
    });
    return;
  }

  // 5. Catch-all sanitized 500 without leaking database internals or stack traces
  res.status(500).json({
    success: false,
    message: fallbackMessage,
  });
}
