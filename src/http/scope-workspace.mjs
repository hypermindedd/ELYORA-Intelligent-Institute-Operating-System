import { scopeCommand } from "../application/scope-workspace.mjs";

const codes = { NOT_FOUND: 404, IDEMPOTENCY_CONFLICT: 409, INVALID_DIRECTIVE: 422 };
const keyPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function reply(status, data, headers = {}) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

async function parseCommand(request) {
  if (!request.body || !/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type") ?? "")) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let json = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return scopeCommand(JSON.parse(json + decoder.decode()));
      bytes += value.byteLength;
      if (bytes > 4096) {
        void reader.cancel().catch(() => {});
        return null;
      }
      json += decoder.decode(value, { stream: true });
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export function createScopeWorkspaceHandler({ authenticateBearer, workspace }) {
  return async request => {
    const { pathname, search } = new URL(request.url);
    if (pathname !== "/api/v1/scope-workspace") return reply(404, { code: "NOT_FOUND" });
    if (!["GET", "POST"].includes(request.method)) return reply(405, { code: "METHOD_NOT_ALLOWED" }, { Allow: "GET, POST" });
    if (search) return reply(400, { code: "INVALID_REQUEST" });
    const token = /^Bearer ([A-Za-z0-9._~+\/-]+=*)$/i.exec(request.headers.get("Authorization") ?? "")?.[1];
    try {
      const actor = token && await authenticateBearer(token);
      if (!actor?.serverAuthenticated || !actor.tenantId || !actor.actorId) {
        return reply(401, { code: "UNAUTHENTICATED" }, { "WWW-Authenticate": "Bearer" });
      }
      if (!["teacher", "student"].includes(actor.role) || (request.method === "POST" && actor.role !== "teacher")) {
        return reply(404, { code: "NOT_FOUND" });
      }
      if (request.method === "GET") return reply(200, await workspace.read(actor));
      const key = request.headers.get("Idempotency-Key") ?? "";
      const command = keyPattern.test(key) && await parseCommand(request);
      if (!command) return reply(400, { code: "INVALID_REQUEST" });
      const result = await workspace.create(actor, command, key.toLowerCase());
      if (result?.code) return reply(codes[result.code], { code: result.code });
      if (!result) return reply(503, { code: "SCOPE_UNAVAILABLE" });
      return reply(result.created ? 201 : 200, result.directive,
        { Location: "/api/v1/learning-scopes/" + result.directive.directiveId });
    } catch {
      return reply(503, { code: "SCOPE_UNAVAILABLE" });
    }
  };
}
