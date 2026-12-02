import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { Pool } from "pg";
import { createClerkScopeVerifier } from "../../src/adapters/clerk-scope-identity.mjs";
import { createPostgresLearningScopeHandler, createPostgresLearningScopeStore, createScopeAuthenticator }
  from "../../src/adapters/postgres-learning-scope.mjs";
import { createPostgresScopeWorkspace } from "../../src/adapters/postgres-scope-workspace.mjs";
import { pilotExercises } from "../../src/application/scope-workspace.mjs";
import { createScopeWorkspaceHandler } from "../../src/http/scope-workspace.mjs";

const assets = new Map([
  ["/", ["./index.html", "text/html; charset=utf-8"]],
  ["/workspace.mjs", ["./workspace.mjs", "text/javascript; charset=utf-8"]],
  ["/workspace.css", ["./workspace.css", "text/css; charset=utf-8"]],
  ["/vazirmatn.woff2", ["../web/assets/fonts/vazirmatn-arabic.woff2", "font/woff2"]],
]);

export function createPilotServer({ pool, verifyBearer, exerciseCatalog, publicConfig, now }) {
  const workspace = createScopeWorkspaceHandler({
    authenticateBearer: createScopeAuthenticator(createPostgresLearningScopeStore(pool), verifyBearer),
    workspace: createPostgresScopeWorkspace({ pool, exercises: pilotExercises(exerciseCatalog), now }),
  });
  const scope = createPostgresLearningScopeHandler({ pool, verifyBearer, now });
  const sources = publicConfig.frontend;
  const csp = [
    "default-src 'none'",
    `script-src 'self' ${sources} https://challenges.cloudflare.com https://*.protect.clerk.com`,
    `connect-src 'self' ${sources} https://*.protect.clerk.com:*`,
    "frame-src 'self' https://challenges.cloudflare.com https://*.protect.clerk.com",
    "worker-src 'self' blob:", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https://img.clerk.com", "font-src 'self'", "base-uri 'none'",
    "form-action 'self'", "frame-ancestors 'none'",
  ].join("; ");
  return createServer(async (req, res) => {
    const headers = {
      "cache-control": "no-store", "Content-Security-Policy": csp,
      "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
    };
    try {
      if (!req.url?.startsWith("/") || req.url.startsWith("//")) throw Error("Invalid request URL");
      const url = new URL(publicConfig.origin + req.url);
      if (url.pathname === "/api/v1/scope-workspace" || url.pathname.startsWith("/api/v1/learning-scopes/")) {
        const method = req.method;
        const options = { method, headers: req.headers };
        if (method !== "GET" && method !== "HEAD" &&
            (req.headers["transfer-encoding"] || Number(req.headers["content-length"]) > 0)) {
          options.body = Readable.toWeb(req);
          options.duplex = "half";
        }
        const response = await (url.pathname === "/api/v1/scope-workspace" ? workspace : scope)(new Request(url, options));
        res.writeHead(response.status, { ...headers, ...Object.fromEntries(response.headers) });
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      if (req.method === "GET" && url.pathname === "/config.json") {
        res.writeHead(200, { ...headers, "Content-Type": "application/json" });
        res.end(JSON.stringify(publicConfig));
        return;
      }
      const resource = assets.get(url.pathname);
      if (resource && req.method === "GET") {
        const body = await readFile(new URL(resource[0], import.meta.url));
        res.writeHead(200, { ...headers, "Content-Type": resource[1] });
        res.end(body);
        return;
      }
      res.writeHead(404, headers).end();
    } catch {
      if (res.headersSent) res.destroy();
      else res.writeHead(503, headers).end();
    }
  });
}

function configuredOrigin(value, allowLoopback = false) {
  const url = new URL(value);
  if (value !== url.origin || (url.protocol !== "https:" &&
      !(allowLoopback && url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))) {
    throw Error("Expected an HTTPS origin or an HTTP loopback origin");
  }
  return url.origin;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = process.env;
  const publishableKey = env.CLERK_PUBLISHABLE_KEY;
  if (!/^pk_(test|live)_[A-Za-z0-9_-]+$/.test(publishableKey ?? "")) throw Error("CLERK_PUBLISHABLE_KEY is required");
  const frontendHost = Buffer.from(publishableKey.split("_").slice(2).join("_"), "base64").toString("utf8");
  if (!/^[a-z0-9.-]+\$$/.test(frontendHost)) throw Error("Invalid Clerk publishable key");
  const frontend = configuredOrigin("https://" + frontendHost.slice(0, -1));
  const origin = configuredOrigin(env.EI_PILOT_ORIGIN, true);
  const verifyBearer = createClerkScopeVerifier({
    jwtKey: env.CLERK_JWT_KEY?.replaceAll("\\n", "\n"), issuer: frontend, origin,
    organizations: JSON.parse(env.EI_CLERK_ORGANIZATIONS),
  });
  const exerciseCatalog = JSON.parse(await readFile(env.EI_PILOT_EXERCISES_PATH, "utf8"));
  if (!env.EI_SCOPE_DATABASE_URL) throw Error("EI_SCOPE_DATABASE_URL is required");
  const pool = new Pool({ connectionString: env.EI_SCOPE_DATABASE_URL });
  const publicConfig = { origin, frontend, publishableKey };
  const port = Number(env.PORT ?? 4174);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Invalid PORT");
  createPilotServer({ pool, verifyBearer, exerciseCatalog, publicConfig })
    .listen(port, "127.0.0.1", () => console.log("Institute pilot listening on loopback port " + port));
}
