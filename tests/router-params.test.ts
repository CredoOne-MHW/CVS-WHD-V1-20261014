/**
 * Every router mounted under a path parameter must inherit it.
 *
 * This exists because of a bug it would have caught on the day it was written. `mobileRoutes` and
 * `dpdpRoutes` are mounted at `/companies/:id`, and an Express sub-router does NOT inherit its mount path's
 * parameters unless created with `{ mergeParams: true }`. Without it `req.params.id` is undefined, the
 * company lookup matches nothing, and every request answers "Company not found".
 *
 * The Mobile App tab never worked because of this — it first appeared as a spinner that never stopped, then
 * (once errors were surfaced) as a 404 nobody could explain. The DPDP tab had it too and nobody had opened
 * it yet.
 *
 * Two checks: the Express behaviour itself, so the reason is on the record, and a scan of the routes so a
 * new router mounted this way cannot repeat it.
 *
 *   npx tsx tests/router-params.test.ts
 */
import express from "express";
import { readFileSync, readdirSync, statSync } from "fs";
import { join } from "path";

let fails = 0;
const check = (name: string, got: any, want: any) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`}`);
};

/* 1 — the behaviour this is all about, stated once so nobody has to rediscover it */
async function expressBehaviour() {
  return new Promise<void>((resolve) => {
  const app = express();
  const plain = express.Router();
  plain.get("/x", (req, res) => res.json({ id: (req.params as any).id ?? null }));
  app.use("/a/:id", plain);
  const merged = express.Router({ mergeParams: true });
  merged.get("/x", (req, res) => res.json({ id: (req.params as any).id ?? null }));
  app.use("/b/:id", merged);

  const server = app.listen(0, async () => {
    const port = (server.address() as any).port;
    const a = await (await fetch(`http://127.0.0.1:${port}/a/abc/x`)).json();
    const b = await (await fetch(`http://127.0.0.1:${port}/b/abc/x`)).json();
    check("a plain sub-router does NOT see its mount parameter", a.id, null);
    check("mergeParams makes it see it", b.id, "abc");
    server.close(() => resolve());
  });
  });
}

function walk(dir: string, out: string[] = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".ts")) out.push(p);
  }
  return out;
}

/* 2 — and no router in this project is mounted that way without it */
function scanRoutes() {
const files = walk("server/routes");
const sources = new Map(files.map((f) => [f, readFileSync(f, "utf8")]));

/** Routers mounted on a path containing ":param", and the factory or variable each one came from. */
const mountedWithParam: { where: string; what: string }[] = [];
for (const [file, src] of sources) {
  for (const m of src.matchAll(/\.use\(\s*["'][^"']*:[^"']*["']\s*,\s*(\w+)/g)) {
    mountedWithParam.push({ where: file, what: m[1] });
  }
}

check("there is at least one such mount to check", mountedWithParam.length > 0, true);

for (const { where, what } of mountedWithParam) {
  // the factory may live in another file, so look everywhere for its definition
  let declared = false;
  let found = false;
  for (const [, src] of sources) {
    const fn = new RegExp(`(?:export\\s+)?(?:function\\s+${what}|const\\s+${what}\\s*=)[\\s\\S]{0,1200}?Router\\((\\{[^)]*\\})?\\)`);
    const hit = fn.exec(src);
    if (hit) {
      found = true;
      declared = !!hit[1] && /mergeParams\s*:\s*true/.test(hit[1]);
      break;
    }
  }
  if (!found) {
    console.log(`SKIP  ${what} (mounted in ${where}) — could not find where its Router is created`);
    continue;
  }
  check(`${what}, mounted under a parameter in ${where}, sets mergeParams`, declared, true);
}

}

/* 3 — the route files have to be loadable one at a time */

/**
 * **Why this check lives in this file and not beside the fix it came from.**
 *
 * v1.20.0 let the Campaign routes build a webhook address with `companyBaseUrl`, which was exported from
 * `co/index.ts` — and `co/index.ts` imports `campaigns.ts` back. Express boots the tree in an order that
 * hides it. Anything that loads one file alone gets `Router.use() requires a middleware function` from the
 * half-built module, which names neither file nor the word "cycle".
 *
 * v1.20.1 fixed that by moving the helper to `server/lib/baseurl.ts`, and I first wrote this check at the
 * end of `campaigns.test.ts` — the file that imports a route module. Putting the cycle back proved the
 * check was decoration: the import crashes the process before any assertion runs. A guard has to live
 * somewhere the fault does not take down first. This file imports no route module, reads them as text, and
 * runs before `test:campaigns` in `npm test`, so a reintroduced cycle is reported by name and by path.
 *
 * The rule: route files share helpers through `server/lib`, never by importing each other's exports.
 */
function noCycles() {
  const dir = "server/routes/co";
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));
  const edges = new Map<string, string[]>();
  for (const f of files) {
    const src = readFileSync(join(dir, f), "utf8");
    const to: string[] = [];
    for (const m of src.matchAll(/^\s*import\s[\s\S]*?from\s+"\.\/([\w.-]+)"/gm)) {
      const dep = `${m[1].replace(/\.ts$/, "")}.ts`;
      if (files.includes(dep)) to.push(dep);
    }
    edges.set(f, to);
  }

  /** Depth-first, returning the loop it walked into rather than only that there is one. */
  const state = new Map<string, number>();
  const path: string[] = [];
  const walk = (f: string): string[] | null => {
    if (state.get(f) === 1) return [...path.slice(path.indexOf(f)), f];
    if (state.get(f) === 2) return null;
    state.set(f, 1);
    path.push(f);
    for (const d of edges.get(f) || []) {
      const c = walk(d);
      if (c) return c;
    }
    path.pop();
    state.set(f, 2);
    return null;
  };

  let cycle: string[] | null = null;
  for (const f of files) cycle = cycle || walk(f);
  check(`no company route file imports its way back to itself${cycle ? ` — ${cycle.join(" → ")}; shared helpers belong in server/lib` : ""}`, cycle, null);
  check("there are route files to check", files.length > 1, true);
}

expressBehaviour()
  .then(noCycles)
  .then(scanRoutes)
  .then(() => {
    console.log(fails ? `\n${fails} FAILED` : "\nall passed");
    process.exit(fails ? 1 : 0);
  });
