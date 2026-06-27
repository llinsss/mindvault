import type postgres from "postgres";
import { config } from "../config.js";
import { getLogger, getRequestId } from "../lib/logger.js";

/**
 * Slow-query logging (#306).
 *
 * Drizzle's own `logger.logQuery()` hook fires before a query is sent and
 * carries no timing, so instead we wrap the underlying postgres-js client's
 * `unsafe()` — the single method drizzle-orm/postgres-js calls to execute
 * every query it builds, parameterized or raw — to measure real elapsed
 * time around the awaited result.
 *
 * Only the query text and a redacted parameter summary are logged, never
 * parameter values: those can carry resource content, payment amounts, or
 * wallet addresses.
 */
export function instrumentSlowQueries<T extends postgres.Sql>(client: T): T {
  const threshold = config.SLOW_QUERY_THRESHOLD_MS;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rawUnsafe = client.unsafe.bind(client) as (...args: any[]) => any;

  function logIfSlow(query: string, paramCount: number, durationMs: number, failed: boolean) {
    if (durationMs < threshold) return;
    getLogger().warn(
      {
        event: "slow_query",
        durationMs: Math.round(durationMs),
        thresholdMs: threshold,
        paramCount,
        failed,
        requestId: getRequestId(),
        // Truncate to keep log lines bounded; full text isn't needed to spot
        // N+1s or missing indexes, and avoids leaking embedded literals.
        query: query.length > 300 ? `${query.slice(0, 300)}…` : query,
      },
      "slow database query",
    );
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (client as any).unsafe = (query: string, params?: unknown[], ...rest: unknown[]) => {
    const start = performance.now();
    const result = rawUnsafe(query, params, ...rest);
    const paramCount = Array.isArray(params) ? params.length : 0;
    Promise.resolve(result).then(
      () => logIfSlow(query, paramCount, performance.now() - start, false),
      () => logIfSlow(query, paramCount, performance.now() - start, true),
    );
    return result;
  };

  return client;
}
