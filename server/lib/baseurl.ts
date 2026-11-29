/**
 * Where this deployment answers, and where a company answers.
 *
 * **Why this is a lib and not a route file.** `companyBaseUrl` used to live in `server/routes/co/index.ts`,
 * and v1.20.0 exported it from there so the Campaign routes could build a webhook address with it. That
 * made `campaigns.ts` import `./index` while `index.ts` imports `./campaigns` — a cycle. It happened to
 * work when Express boots the whole tree in order, and fell over the moment anything loaded `campaigns.ts`
 * on its own: `Router.use() requires a middleware function`, because half of `index.ts` did not exist yet.
 *
 * A shared helper that two route files need belongs below both of them, not inside one of them. Anything
 * else makes the two files un-loadable apart, and un-loadable apart means un-testable apart.
 */
import { Company } from "../models";
import { tenantUrls } from "./tenant";

/** The host this request arrived on — the deployment's own address, and the fallback for everything below. */
export const baseUrl = (req: any) =>
  process.env.APP_BASE_URL || `${req.headers["x-forwarded-proto"] || "https"}://${req.headers.host}`;

/**
 * The address a connector's URLs are handed out on — the company's own, not the platform's.
 *
 * A QR code printed at a camp, or a form URL pasted into a campaign, is seen by the public and lives for
 * months on a poster. It has to read as the company's own address (its custom domain, else its subdomain of
 * the platform's base domain), not as the deployment host the platform happens to run on today. Both
 * addresses reach the same application, so this changes what is shown and copied, never where it goes —
 * and a URL already printed keeps working.
 *
 * Cached for a minute per company: the list endpoint would otherwise re-read the same two fields for every
 * connector on the page, and a slug or custom domain changes about once in the life of a company.
 */
const urlCache = new Map<string, { at: number; url: string }>();
export async function companyBaseUrl(req: any): Promise<string> {
  const id = String(req.auth?.companyId || "");
  const fallback = baseUrl(req);
  if (!id) return fallback;
  const hit = urlCache.get(id);
  if (hit && Date.now() - hit.at < 60_000) return hit.url;
  const c = await Company.findById(id).select("slug customDomain").lean<any>().catch(() => null);
  const urls = c ? tenantUrls(c) : {};
  const url = (urls as any).customUrl || (urls as any).platformUrl || fallback;
  urlCache.set(id, { at: Date.now(), url });
  return url;
}
