import { createPublicKey } from "node:crypto";
import { verifyToken } from "@clerk/backend";

export function createClerkScopeVerifier({ jwtKey, issuer, origin, organizations }) {
  createPublicKey(jwtKey);
  const tenantByOrganization = new Map(Object.entries(organizations));
  if (!tenantByOrganization.size || new Set(tenantByOrganization.values()).size !== tenantByOrganization.size ||
      [...tenantByOrganization].some(([org, tenant]) => !/^org_[A-Za-z0-9]+$/.test(org) ||
        typeof tenant !== "string" || !tenant.trim())) throw Error("Invalid Clerk organization mapping");

  return async token => {
    try {
      const session = await verifyToken(token, { jwtKey, issuer, authorizedParties: [origin], clockSkewInMs: 0 });
      if (session?.iss !== issuer || session.azp !== origin || session.v !== 2 ||
          !/^sess_[A-Za-z0-9]+$/.test(session.sid ?? "") || !/^user_[A-Za-z0-9]+$/.test(session.sub ?? "") ||
          session.act || (session.sts !== undefined && session.sts !== "active")) return null;
      const tenantId = tenantByOrganization.get(session.o?.id);
      return tenantId ? { subject: session.sub, tenantId } : null;
    } catch {
      return null;
    }
  };
}
