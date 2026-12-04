/**
 * Read-only balance checks for the paid providers, so a run can be sized
 * without the maintainer logging in to three dashboards. Every call here is
 * free: Pixian's Account Status, Soldgraph's /usage ("costs no request") and
 * eBay's Analytics rate-limit report. Only numbers come back; keys are never
 * printed. Network calls come in through `fetchImpl` so this can be tested.
 */

const timeout = () => AbortSignal.timeout(20_000);

/** Pixian: GET https://api.pixian.ai/api/v2/account (Basic auth: API id + secret). */
export async function pixianBalance({ id, secret, fetchImpl = fetch }) {
  if (!id || !secret) return { configured: false };
  const res = await fetchImpl("https://api.pixian.ai/api/v2/account", {
    signal: timeout(),
    headers: { Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}` },
  });
  if (!res.ok) return { configured: true, error: `HTTP ${res.status}` };
  const b = await res.json();
  return { configured: true, credits: b.credits ?? null, state: b.state ?? null, creditPack: b.creditPack ?? null, useBefore: b.useBefore ?? null };
}

/** Soldgraph: GET https://api.soldgraph.com/v1/usage (Bearer key). */
export async function soldgraphBalance({ key, fetchImpl = fetch }) {
  if (!key) return { configured: false };
  const res = await fetchImpl("https://api.soldgraph.com/v1/usage", { signal: timeout(), headers: { Authorization: `Bearer ${key}` } });
  if (!res.ok) return { configured: true, error: `HTTP ${res.status}` };
  const b = await res.json();
  const pick = ["plan", "used", "limit", "remaining", "extra_requests", "window", "rate_limit_per_minute"];
  return { configured: true, ...Object.fromEntries(pick.map((k) => [k, b[k] ?? null])) };
}

/**
 * eBay: today's Browse API allowance from the Analytics API
 * (GET /developer/analytics/v1_beta/rate_limit/?api_context=buy&api_name=browse),
 * with an application token. Two calls (token + report); neither counts
 * against the Browse quota.
 */
export async function ebayBrowseQuota({ clientId, clientSecret, fetchImpl = fetch }) {
  if (!clientId || !clientSecret) return { configured: false };
  const tok = await fetchImpl("https://api.ebay.com/identity/v1/oauth2/token", {
    method: "POST",
    signal: timeout(),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
    },
    body: new URLSearchParams({ grant_type: "client_credentials", scope: "https://api.ebay.com/oauth/api_scope" }).toString(),
  });
  if (!tok.ok) return { configured: true, error: `token HTTP ${tok.status}` };
  const token = (await tok.json()).access_token;
  const res = await fetchImpl("https://api.ebay.com/developer/analytics/v1_beta/rate_limit/?api_context=buy&api_name=browse", {
    signal: timeout(),
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  if (!res.ok) return { configured: true, error: `rate_limit HTTP ${res.status}` };
  return { configured: true, resources: browseRates(await res.json()) };
}

/** Flattens eBay's rate-limit report to [{ resource, count, limit, remaining, reset }]. */
export function browseRates(body) {
  const out = [];
  for (const api of body?.rateLimits ?? []) {
    for (const r of api.resources ?? []) {
      for (const rate of r.rates ?? []) {
        out.push({ resource: r.name ?? null, count: rate.count ?? null, limit: rate.limit ?? null, remaining: rate.remaining ?? null, reset: rate.reset ?? null });
      }
    }
  }
  return out;
}

/** All three, side by side. A failing provider doesn't hide the others. */
export async function allBalances(env, fetchImpl = fetch) {
  const safe = (p) => p.catch((err) => ({ error: err.name === "TimeoutError" ? "timed out" : "request failed" }));
  const [pixian, soldgraph, ebay] = await Promise.all([
    safe(pixianBalance({ id: env.PIXIAN_API_ID, secret: env.PIXIAN_API_SECRET, fetchImpl })),
    safe(soldgraphBalance({ key: env.SOLDGRAPH_API_KEY, fetchImpl })),
    safe(ebayBrowseQuota({ clientId: env.EBAY_CLIENT_ID, clientSecret: env.EBAY_CLIENT_SECRET, fetchImpl })),
  ]);
  return { checkedAt: new Date().toISOString(), pixian, soldgraph, ebayBrowse: ebay };
}
