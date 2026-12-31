// app/voiceflow-analytics.server.ts
// Voiceflow Platform API analytics (v1/stable), authenticated with the secret key.
//
// - Interaction count supports an hour/day interval, so one call covers the range.
// - Function usage only returns totals per function for the requested window (no
//   interval), so the time series is built with one call per hour/day bucket.
import {
  getVoiceflowEnvironmentAlias,
  voiceflowPlatformFetch,
} from "./voiceflow.server";

export type Granularity = "hour" | "day";

export interface InteractionItem {
  period: string; // ISO start of the bucket (UTC)
  count: number;
}

export interface FunctionUsageItem {
  period: string; // ISO start of the bucket (UTC)
  functionID: string;
  count: number;
}

export interface VoiceflowAnalyticsResult {
  interactionItems: InteractionItem[] | null; // null = the call failed
  functionItems: FunctionUsageItem[] | null; // null = every bucket failed
  failedFunctionBuckets: number;
  totalFunctionBuckets: number;
}

const FUNCTION_USAGE_LIMIT = 20; // API maximum
const FUNCTION_CONCURRENCY = 4;
const CACHE_TTL_MS = 60_000;

const cache = new Map<string, { expires: number; rows: any[] }>();

async function queryAnalytics(
  secretKey: string,
  projectId: string,
  operation: "interaction-count" | "function-usage",
  body: Record<string, unknown>
): Promise<any[]> {
  const alias = getVoiceflowEnvironmentAlias();
  const payload = { ...body, ...(alias ? { environmentAlias: alias } : {}) };

  const cacheKey = `${projectId}:${operation}:${JSON.stringify(payload)}`;
  const hit = cache.get(cacheKey);
  if (hit && hit.expires > Date.now()) return hit.rows;

  const response = await voiceflowPlatformFetch(
    `/v1/stable/analytics/query/${operation}/project/${projectId}`,
    secretKey,
    { method: "POST", body: payload }
  );

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`${operation} failed: HTTP ${response.status} ${detail.slice(0, 200)}`);
  }

  const data = await response.json();
  const rows = Array.isArray(data?.rows) ? data.rows : [];

  cache.set(cacheKey, { expires: Date.now() + CACHE_TTL_MS, rows });
  if (cache.size > 200) {
    for (const [key, value] of cache) {
      if (value.expires <= Date.now()) cache.delete(key);
    }
  }
  return rows;
}

// UTC hour/day buckets covering [start, end], each clipped to the range.
function buildBuckets(start: Date, end: Date, granularity: Granularity) {
  const step = granularity === "hour" ? 3_600_000 : 86_400_000;
  const buckets: { period: string; start: Date; end: Date }[] = [];

  for (let t = Math.floor(start.getTime() / step) * step; t < end.getTime(); t += step) {
    buckets.push({
      period: new Date(t).toISOString(),
      start: new Date(Math.max(t, start.getTime())),
      // -1ms so a boundary instant is never counted in two buckets
      end: new Date(Math.min(t + step - 1, end.getTime())),
    });
  }
  return buckets;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;

  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  });

  await Promise.all(workers);
  return results;
}

export async function fetchVoiceflowAnalytics(params: {
  secretKey: string;
  projectId: string;
  start: Date;
  end: Date;
  granularity: Granularity;
}): Promise<VoiceflowAnalyticsResult> {
  const { secretKey, projectId, start, end, granularity } = params;
  const buckets = buildBuckets(start, end, granularity);

  const interactionsPromise = queryAnalytics(secretKey, projectId, "interaction-count", {
    startDate: start.toISOString(),
    endDate: end.toISOString(),
    interval: granularity,
    timezone: "UTC",
  })
    .then((rows): InteractionItem[] =>
      rows.map((row) => ({ period: row.intervalStartDate, count: row.count || 0 }))
    )
    .catch((error) => {
      console.error("[Voiceflow Analytics] interaction-count error:", error.message);
      return null;
    });

  const functionsPromise = mapWithConcurrency(buckets, FUNCTION_CONCURRENCY, async (bucket) => {
    try {
      const rows = await queryAnalytics(secretKey, projectId, "function-usage", {
        startDate: bucket.start.toISOString(),
        endDate: bucket.end.toISOString(),
        limit: FUNCTION_USAGE_LIMIT,
        orderBy: "count",
        orderDirection: "DESC",
      });

      if (rows.length >= FUNCTION_USAGE_LIMIT) {
        console.warn(
          `[Voiceflow Analytics] function-usage returned ${rows.length} rows for ${bucket.period}; the ${FUNCTION_USAGE_LIMIT}-row limit may be hiding functions`
        );
      }

      return rows.map((row): FunctionUsageItem => ({
        period: bucket.period,
        functionID: row.functionID,
        count: row.count || 0,
      }));
    } catch (error: any) {
      console.error(`[Voiceflow Analytics] function-usage error for ${bucket.period}:`, error.message);
      return null;
    }
  });

  const [interactionItems, functionBuckets] = await Promise.all([
    interactionsPromise,
    functionsPromise,
  ]);

  const failedFunctionBuckets = functionBuckets.filter((b) => b === null).length;
  const functionItems =
    buckets.length > 0 && failedFunctionBuckets === buckets.length
      ? null
      : functionBuckets.flatMap((b) => b ?? []);

  return {
    interactionItems,
    functionItems,
    failedFunctionBuckets,
    totalFunctionBuckets: buckets.length,
  };
}
