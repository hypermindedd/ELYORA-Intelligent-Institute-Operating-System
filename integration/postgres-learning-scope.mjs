import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { once } from "node:events";
import { createPilotServer } from "../apps/pilot/server.mjs";
import { createClerkScopeVerifier } from "../src/adapters/clerk-scope-identity.mjs";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import pg from "pg";
import { createPostgresProductOwnerHandler } from "../src/adapters/postgres-product-owner.mjs";
import { createPostgresScopeInvalidationPublisher } from "../src/adapters/postgres-scope-invalidation.mjs";
import { createPostgresScopeOutboxWorker } from "../src/adapters/postgres-scope-outbox.mjs";
import { createPostgresLearningScopeHandler } from "../src/adapters/postgres-learning-scope.mjs";

const adminUrl = new URL(process.env.EI_SCOPE_TEST_DATABASE);
const appUrl = new URL(process.env.EI_SCOPE_TEST_APP_DATABASE);
for (const url of [adminUrl, appUrl]) {
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.pathname, "/ei_scope_test");
}
assert.equal(appUrl.username, "ei_scope_test");

const admin = new pg.Pool({ connectionString: adminUrl.toString() });
const pool = new pg.Pool({ connectionString: appUrl.toString() });
const workerUrl = new URL(appUrl);
workerUrl.username = "ei_outbox_test";
workerUrl.password = "ei_outbox_test";
const workerPool = new pg.Pool({ connectionString: workerUrl.toString() });
const sinkUrl = new URL(appUrl);
sinkUrl.username = "ei_invalidation_test";
sinkUrl.password = "ei_invalidation_test";
const sinkPool = new pg.Pool({ connectionString: sinkUrl.toString() });
const ownerUrl = new URL(appUrl);
ownerUrl.username = "ei_owner_test";
ownerUrl.password = "ei_owner_test";
const ownerPool = new pg.Pool({ connectionString: ownerUrl.toString() });
const now = Date.parse("2026-11-08T08:30:00Z");
const endpoint = "https://institute.test/api/v1/learning-scopes/";

const principalByToken = new Map([
  ["teacher-a", { tenantId: "tenant-a", subject: "teacher", role: "institute_manager" }],
  ["student-a", { tenantId: "tenant-a", subject: "student", role: "teacher" }],
  ["teacher-b", { tenantId: "tenant-b", subject: "teacher" }],
  ["teacher-work", { tenantId: "tenant-work", subject: "teacher" }],
  ["teacher-other", { tenantId: "tenant-other", subject: "teacher" }],
  ["teacher-owner-tenant", { tenantId: "tenant-owner", subject: "teacher" }],
  ["student-owner-tenant", { tenantId: "tenant-owner", subject: "student" }],
  ["manager-a", { tenantId: "tenant-a", subject: "manager", role: "teacher" }],
]);
const handler = createPostgresLearningScopeHandler({
  pool,
  now: () => now,
  verifyBearer: async token => principalByToken.get(token),
});

function call(id, token, action, revision) {
  const headers = { Authorization: "Bearer " + token };
  if (revision) headers["If-Match"] = revision;
  return handler(new Request(endpoint + id + (action ? "/" + action : ""), {
    method: action ? "POST" : "GET", headers
  }));
}

async function seed(tenantId, directiveId) {
  const doc = {
    tenantId, directiveId, teacherId: "teacher", studentId: "student", version: 2, status: "proposed",
    programId: "english-a1", programVersion: "2026-a1", targetLanguageCode: "en",
    localeVariant: "en-US", instructionLocale: "fa-IR", allowedTopics: ["greetings"], excludedTopics: [],
    allowedActivityTypes: ["conversation"], maxSessionMinutes: 15,
    startsAt: "2026-11-08T08:00:00Z", expiresAt: "2026-11-08T09:00:00Z", privateNotes: "confidential",
  };
  await admin.query(
    "INSERT INTO ei_scope.directive VALUES ($1, $2, 'teacher', 'student', 'r0', $3)",
    [tenantId, directiveId, doc]
  );
}

before(async () => {
  for (const migration of ["001_learning_scope.sql", "002_learning_scope_outbox_delivery.sql", "003_product_owner_membership.sql", "004_owner_assignment_revocation.sql"]) {
    await admin.query(readFileSync(new URL("../db/migrations/" + migration, import.meta.url), "utf8"));
  }
  await admin.query(`
    INSERT INTO ei_scope.membership (tenant_id, actor_id, role, active) VALUES
      ('tenant-a', 'teacher', 'teacher', true), ('tenant-a', 'student', 'student', true),
      ('tenant-a', 'manager', 'institute_manager', true),
      ('tenant-b', 'teacher', 'teacher', true), ('tenant-b', 'student', 'student', true),
      ('tenant-work', 'teacher', 'teacher', true), ('tenant-work', 'student', 'student', true),
      ('tenant-other', 'teacher', 'teacher', true), ('tenant-other', 'student', 'student', true),
      ('tenant-owner', 'teacher', 'teacher', true), ('tenant-owner', 'student', 'student', true),
      ('tenant-owner', 'teacher-new', 'teacher', true), ('tenant-owner', 'teacher-fail', 'teacher', true);
    INSERT INTO ei_scope.assignment VALUES
      ('tenant-a', 'teacher', 'student', 'a0', 'active'),
      ('tenant-b', 'teacher', 'student', 'b0', 'active'),
      ('tenant-work', 'teacher', 'student', 'w0', 'active'),
      ('tenant-other', 'teacher', 'student', 'o0', 'active'),
      ('tenant-owner', 'teacher', 'student', 'own0', 'active');

    CREATE FUNCTION ei_scope.reject_fixture_event() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.envelope->'payload'->>'directiveId' = 'scope-fail' THEN
        RAISE EXCEPTION 'injected outbox failure';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER reject_fixture_event BEFORE INSERT ON ei_scope.outbox
    FOR EACH ROW EXECUTE FUNCTION ei_scope.reject_fixture_event();
    CREATE FUNCTION ei_scope.reject_fixture_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.tenant_id = 'tenant-owner' AND NEW.actor_id = 'student' THEN
        RAISE EXCEPTION 'injected audit failure';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER reject_fixture_audit BEFORE INSERT ON ei_scope.membership_audit
    FOR EACH ROW EXECUTE FUNCTION ei_scope.reject_fixture_audit();
  `);
  await seed("tenant-a", "scope-shared");
  await seed("tenant-b", "scope-shared");
  await seed("tenant-a", "scope-only-a");
  await seed("tenant-a", "scope-fail");
  await seed("tenant-b", "scope-revoked");
  for (const id of ["scope-delivery", "scope-retry", "scope-stale", "scope-dead", "scope-expired-last"]) {
    await seed("tenant-work", id);
  }
  await seed("tenant-other", "scope-delivery");
  await seed("tenant-owner", "scope-owner");
  await admin.query(readFileSync(new URL("../db/migrations/005_owner_assignment_grant.sql", import.meta.url), "utf8"));
  await admin.query(readFileSync(new URL("../db/migrations/006_learning_scope_creation.sql", import.meta.url), "utf8"));
  for (const file of ["001_runtime_groups.sql", "002_scope_grants.sql", "003_scope_creation_grants.sql"]) {
    await admin.query(readFileSync(new URL("../db/access/" + file, import.meta.url), "utf8"));
  }
  await admin.query(`
    CREATE ROLE ei_scope_test LOGIN PASSWORD 'ei_scope_test' IN ROLE ei_scope_api;
    CREATE ROLE ei_outbox_test LOGIN PASSWORD 'ei_outbox_test' IN ROLE ei_scope_delivery;
    CREATE ROLE ei_invalidation_test LOGIN PASSWORD 'ei_invalidation_test' IN ROLE ei_scope_projection;
    CREATE ROLE ei_owner_test LOGIN PASSWORD 'ei_owner_test' IN ROLE ei_scope_governance;

    CREATE FUNCTION ei_scope.reject_fixture_grant_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.teacher_id = 'teacher-fail' THEN
        RAISE EXCEPTION 'injected grant audit failure';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER reject_fixture_grant_audit BEFORE INSERT ON ei_scope.assignment_grant_audit
    FOR EACH ROW EXECUTE FUNCTION ei_scope.reject_fixture_grant_audit();
  `);
});

after(async () => { await Promise.all([admin.end(), pool.end(), workerPool.end(), sinkPool.end(), ownerPool.end()]); });

test("tenant keys, row policies, and role-specific API views isolate the same directive ID", async () => {
  assert.equal((await pool.query("SELECT * FROM ei_scope.directive")).rowCount, 0);
  assert.equal((await call("scope-only-a", "teacher-b")).status, 404);
  assert.equal((await call("scope-shared", "manager-a")).status, 404);
  assert.equal((await call("scope-shared", "student-a", "approval", '"r0"')).status, 404);

  const teacher = await call("scope-shared", "teacher-a");
  assert.equal(teacher.status, 200);
  assert.equal(teacher.headers.get("ETag"), '"r0"');
  assert.equal((await call("scope-shared", "teacher-a", "approval", '"r0"')).status, 204);
  const student = await call("scope-shared", "student-a");
  assert.equal(student.status, 200);
  const view = await student.json();
  assert.deepEqual(view.allowedTopics, ["greetings"]);
  assert.equal(Object.hasOwn(view, "privateNotes"), false);
  assert.equal((await (await call("scope-shared", "teacher-b")).json()).status, "proposed");

  const reader = await pool.connect();
  try {
    await reader.query("BEGIN");
    await reader.query("SELECT set_config('ei_os.tenant_id', 'tenant-a', true)");
    assert.equal((await reader.query("SELECT * FROM ei_scope.directive WHERE tenant_id = 'tenant-b'")).rowCount, 0);
    const delivery = await workerPool.connect();
    try {
      await delivery.query("BEGIN");
      await delivery.query("SELECT set_config('ei_os.tenant_id', 'tenant-a', true)");
      assert.equal((await delivery.query("SELECT * FROM ei_scope.outbox")).rowCount, 1);
    } finally {
      await delivery.query("ROLLBACK");
      delivery.release();
    }
    await reader.query("ROLLBACK");
    assert.equal((await reader.query("SELECT * FROM ei_scope.directive")).rowCount, 0);
  } finally {
    reader.release();
  }
  const approved = await call("scope-shared", "teacher-a");
  assert.equal((await call("scope-shared", "teacher-a", "revocation", approved.headers.get("ETag"))).status, 204);
  assert.equal((await call("scope-shared", "student-a")).status, 404);
});

test("competing requests produce one committed transition and one outbox fact", async () => {
  const results = await Promise.all([
    call("scope-only-a", "teacher-a", "approval", '"r0"'),
    call("scope-only-a", "teacher-a", "approval", '"r0"'),
  ]);
  assert.deepEqual(results.map(result => result.status).sort(), [204, 412]);
  const { rows } = await admin.query(`
    SELECT envelope FROM ei_scope.outbox
    WHERE tenant_id = 'tenant-a' AND envelope->'payload'->>'directiveId' = 'scope-only-a'`);
  assert.equal(rows.length, 1);
  assert.deepEqual(Object.keys(rows[0].envelope.payload).sort(), ["directiveId", "directiveVersion", "revision"]);
});

test("a database outbox error rolls back the prior update", async () => {
  assert.equal((await call("scope-fail", "teacher-a", "approval", '"r0"')).status, 503);
  const current = await call("scope-fail", "teacher-a");
  assert.equal(current.headers.get("ETag"), '"r0"');
  assert.equal((await current.json()).status, "proposed");
  const result = await admin.query("SELECT 1 FROM ei_scope.outbox WHERE envelope->'payload'->>'directiveId' = 'scope-fail'");
  assert.equal(result.rowCount, 0);
});

test("revoking a teacher assignment or membership prevents later writes", async () => {
  await admin.query("UPDATE ei_scope.assignment SET status = 'revoked', revision = 'b1' WHERE tenant_id = 'tenant-b'");
  assert.equal((await call("scope-revoked", "teacher-b", "approval", '"r0"')).status, 404);
  await admin.query("UPDATE ei_scope.membership SET active = false WHERE tenant_id = 'tenant-b' AND actor_id = 'teacher'");
  assert.equal((await call("scope-revoked", "teacher-b")).status, 401);
});

async function emit(id, token = "teacher-work") {
  assert.equal((await call(id, token, "approval", '"r0"')).status, 204);
}

test("the private worker leases a fact once under competition and stays within its tenant", async () => {
  await emit("scope-delivery");
  await emit("scope-delivery", "teacher-other");
  await assert.rejects(workerPool.query("SELECT * FROM ei_scope.directive"), { code: "42501" });
  await assert.rejects(pool.query("UPDATE ei_scope.outbox SET attempt_count = 4"), { code: "42501" });

  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const delivered = [];
  const worker = createPostgresScopeOutboxWorker({ pool: workerPool, publish: async item => {
    delivered.push(item);
    entered.resolve();
    await release.promise;
  } });
  const first = worker("tenant-work");
  await Promise.race([entered.promise, first]);
  try {
    assert.deepEqual(await worker("tenant-work"), { status: "IDLE" });
  } finally {
    release.resolve();
  }
  const result = await first;
  assert.equal(result.status, "DELIVERED");
  assert.deepEqual(delivered.map(item => [item.tenantId, item.envelope.tenantId, item.eventId]),
    [["tenant-work", "tenant-work", result.eventId]]);
  assert.equal((await admin.query("SELECT 1 FROM ei_scope.outbox WHERE tenant_id = 'tenant-other' AND delivered_at IS NULL")).rowCount, 1);
});

test("known failures wait before retrying and retain the event ID", async () => {
  await emit("scope-retry");
  const failed = createPostgresScopeOutboxWorker({ pool: workerPool, publish: async () => { throw Error("private failure"); } });
  const result = await failed("tenant-work");
  assert.equal(result.status, "RETRY_SCHEDULED");
  assert.deepEqual(await failed("tenant-work"), { status: "IDLE" });
  await admin.query("UPDATE ei_scope.outbox SET available_at = clock_timestamp() - interval '1 second' WHERE event_id = $1", [result.eventId]);

  const seen = [];
  const recovered = createPostgresScopeOutboxWorker({ pool: workerPool, publish: async item => { seen.push(item.eventId); } });
  assert.deepEqual(await recovered("tenant-work"), { status: "DELIVERED", eventId: result.eventId });
  assert.deepEqual(seen, [result.eventId]);
});

test("a recovered lease fences the stale worker and the consumer deduplicates publication", async () => {
  await emit("scope-stale");
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const publish = createPostgresScopeInvalidationPublisher({ pool: sinkPool });
  const stalled = createPostgresScopeOutboxWorker({ pool: workerPool, publish: async item => {
    await publish(item);
    entered.resolve(item.eventId);
    await release.promise;
  } });
  const first = stalled("tenant-work");
  const eventId = await Promise.race([entered.promise, first]);
  try {
    await admin.query("UPDATE ei_scope.outbox SET lease_until = clock_timestamp() - interval '1 second' WHERE event_id = $1", [eventId]);
    const recovered = createPostgresScopeOutboxWorker({ pool: workerPool, publish });
    assert.deepEqual(await recovered("tenant-work"), { status: "DELIVERED", eventId });
  } finally {
    release.resolve();
  }
  assert.deepEqual(await first, { status: "LEASE_LOST", eventId });
  const { rows } = await admin.query(
    "SELECT tenant_id, event_id, directive_id FROM ei_scope.scope_invalidation WHERE event_id = $1", [eventId]);
  assert.deepEqual(rows, [{ tenant_id: "tenant-work", event_id: eventId, directive_id: "scope-stale" }]);
});

test("known failures and expired final leases become terminal", async () => {
  await emit("scope-dead");
  await emit("scope-expired-last");
  await admin.query(`
    UPDATE ei_scope.outbox SET attempt_count = 4
    WHERE tenant_id = 'tenant-work' AND envelope->'payload'->>'directiveId' = 'scope-dead';
    UPDATE ei_scope.outbox SET attempt_count = 5, lease_token = event_id,
      lease_until = clock_timestamp() - interval '1 second'
    WHERE tenant_id = 'tenant-work' AND envelope->'payload'->>'directiveId' = 'scope-expired-last';
  `);
  const worker = createPostgresScopeOutboxWorker({ pool: workerPool, publish: async () => { throw Error("private failure"); } });
  assert.equal((await worker("tenant-work")).status, "DEAD_LETTERED");
  assert.deepEqual(await worker("tenant-work"), { status: "IDLE" });
  const { rows } = await admin.query(`
    SELECT dead_lettered_at, lease_token FROM ei_scope.outbox
    WHERE tenant_id = 'tenant-work' AND envelope->'payload'->>'directiveId' IN ('scope-dead', 'scope-expired-last')`);
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => row.dead_lettered_at && row.lease_token === null));
});

const ownerHandler = createPostgresProductOwnerHandler({
  pool: ownerPool, ownerSubject: "verified-owner",
  verifyBearer: async token => {
    if (token === "owner" || token === "old-session") return {
      subject: "verified-owner", stepUpVerified: token === "owner"
    };
    if (token === "manager") return { subject: "manager", stepUpVerified: true, role: "product_owner" };
    return null;
  },
});

function ownerCall({ tenant = "tenant-owner", actorId = "teacher", token = "owner", revision, policy } = {}) {
  const headers = { Authorization: "Bearer " + token, "X-Role": "product_owner", "X-Owner": "verified-owner" };
  if (revision) headers["If-Match"] = revision;
  if (policy) headers["Content-Type"] = "application/json";
  return ownerHandler(new Request(endpoint.replace("learning-scopes/", "owner/tenants/") + tenant + "/memberships/" + actorId, {
    method: policy ? "PUT" : "GET", headers, body: policy ? JSON.stringify(policy) : undefined
  }));
}

test("only the bound and stepped-up owner may change policy, with atomic audit and immediate scope restriction", async () => {
  assert.equal((await ownerCall({ token: "manager" })).status, 404);
  assert.equal((await ownerCall({ token: "old-session" })).status, 403);
  assert.equal((await ownerCall({ token: "unknown" })).status, 401);
  assert.equal((await ownerCall({ tenant: "missing" })).status, 404);
  assert.equal((await call("scope-owner", "teacher-owner-tenant", "approval", '"r0"')).status, 204);
  assert.equal((await call("scope-owner", "student-owner-tenant")).status, 200);
  const current = await ownerCall();
  assert.equal(current.status, 200);
  const revision = current.headers.get("ETag");
  assert.equal((await ownerCall({ policy: { role: "teacher", active: false } })).status, 428);
  assert.equal((await ownerCall({ revision, policy: { role: "product_owner", active: true } })).status, 400);
  assert.equal((await ownerCall({ revision, policy: { role: "teacher", active: true, subject: "forged" } })).status, 400);

  const suspended = await ownerCall({ revision, policy: { role: "teacher", active: false } });
  assert.equal(suspended.status, 200);
  const result = await suspended.json();
  assert.deepEqual(result.membership, { tenantId: "tenant-owner", actorId: "teacher", role: "teacher", active: false });
  assert.equal(result.requestId, suspended.headers.get("X-Request-Id"));
  assert.equal((await call("scope-owner", "student-owner-tenant")).status, 404);
  assert.equal((await call("scope-owner", "teacher-owner-tenant")).status, 401);
  assert.equal((await ownerCall({ revision, policy: { role: "teacher", active: true } })).status, 412);

  const changed = await ownerCall({ revision: suspended.headers.get("ETag"), policy: { role: "institute_manager", active: true } });
  assert.equal(changed.status, 200);
  assert.equal((await call("scope-owner", "student-owner-tenant")).status, 404);
  assert.equal((await call("scope-owner", "teacher-owner-tenant")).status, 404);
  const restored = await ownerCall({ revision: changed.headers.get("ETag"), policy: { role: "teacher", active: true } });
  assert.equal(restored.status, 200);
  assert.equal((await call("scope-owner", "student-owner-tenant")).status, 200);

  const audit = await admin.query(`
    SELECT owner_subject, actor_id, old_role, old_active, new_role, new_active
    FROM ei_scope.membership_audit WHERE tenant_id = 'tenant-owner' AND request_id = $1`, [result.requestId]);
  assert.deepEqual(audit.rows, [{ owner_subject: "verified-owner", actor_id: "teacher",
    old_role: "teacher", old_active: true, new_role: "teacher", new_active: false }]);
  assert.equal((await ownerCall({ tenant: "tenant-other" })).status, 200);
  assert.equal((await call("scope-delivery", "teacher-other")).status, 200);
  await assert.rejects(ownerPool.query("SELECT * FROM ei_scope.directive"), { code: "42501" });
  await assert.rejects(ownerPool.query("DELETE FROM ei_scope.membership_audit"), { code: "42501" });
});

test("owner policy update rolls back when the audit insert fails", async () => {
  const current = await ownerCall({ actorId: "student" });
  const revision = current.headers.get("ETag");
  const failed = await ownerCall({ actorId: "student", revision, policy: { role: "student", active: false } });
  assert.equal(failed.status, 503);
  assert.equal((await failed.json()).code, "OWNER_CONTROL_UNAVAILABLE");
  const after = await ownerCall({ actorId: "student" });
  assert.equal(after.headers.get("ETag"), revision);
  assert.equal((await after.json()).membership.active, true);
});

test("permanent assignment revocation is audited once and survives membership restoration", async () => {
  const target = "https://institute.test/api/v1/owner/tenants/tenant-owner/assignments/teacher/student";
  const headers = { Authorization: "Bearer owner" };
  const assignment = await ownerHandler(new Request(target, { headers }));
  assert.equal(assignment.status, 200);
  assert.equal((await assignment.json()).assignment.status, "active");
  const originalRevision = assignment.headers.get("ETag");
  const revoke = tag => ownerHandler(new Request(target + "/revocation", {
    method: "POST", headers: { ...headers, "If-Match": tag }
  }));

  const result = await revoke(originalRevision);
  assert.equal(result.status, 200);
  const revokedRevision = result.headers.get("ETag");
  assert.notEqual(revokedRevision, originalRevision);
  const response = await result.json();
  assert.equal(response.assignment.status, "revoked");
  assert.equal((await revoke(originalRevision)).status, 412);
  assert.equal((await revoke(revokedRevision)).status, 200);
  const audit = await admin.query(`
    SELECT request_id, owner_subject, teacher_id, student_id FROM ei_scope.assignment_revocation_audit
    WHERE tenant_id = 'tenant-owner'`);
  assert.deepEqual(audit.rows, [{ request_id: response.requestId, owner_subject: "verified-owner",
    teacher_id: "teacher", student_id: "student" }]);

  const member = await ownerCall();
  const off = await ownerCall({ revision: member.headers.get("ETag"), policy: { role: "teacher", active: false } });
  assert.equal(off.status, 200);
  assert.equal((await ownerCall({ revision: off.headers.get("ETag"), policy: { role: "teacher", active: true } })).status, 200);
  assert.equal((await call("scope-owner", "student-owner-tenant")).status, 404);
  assert.equal((await call("scope-owner", "teacher-owner-tenant")).status, 404);
  assert.equal((await call("scope-delivery", "teacher-other")).status, 200);
});

function assignmentCall(teacherId, { tenant = "tenant-owner", token = "owner", action, ifMatch, createOnly } = {}) {
  const target = `https://institute.test/api/v1/owner/tenants/${tenant}/assignments/${teacherId}/student`;
  const headers = { Authorization: "Bearer " + token };
  if (ifMatch) headers["If-Match"] = ifMatch;
  if (createOnly) headers["If-None-Match"] = "*";
  return ownerHandler(new Request(target + (action ? "/" + action : ""), {
    method: action ? "POST" : "GET", headers,
  }));
}

test("grant is conditional and atomic, and rejects invalid participants", async () => {
  const action = "grant";
  const createOnly = true;
  assert.equal((await assignmentCall("teacher-new", { action })).status, 428);
  assert.equal((await assignmentCall("teacher-new", { action, createOnly, token: "manager" })).status, 404);
  assert.equal((await assignmentCall("teacher-new", { tenant: "tenant-other", action, createOnly })).status, 409);
  assert.equal((await assignmentCall("student", { action, createOnly })).status, 409);

  const attempts = await Promise.all([
    assignmentCall("teacher-new", { action, createOnly }),
    assignmentCall("teacher-new", { action, createOnly }),
  ]);
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 412]);
  const granted = attempts.find(r => r.status === 200);
  assert.equal((await granted.json()).assignment.status, "active");
  assert.equal((await assignmentCall("teacher-new")).headers.get("ETag"), granted.headers.get("ETag"));
  assert.equal((await admin.query(
    "SELECT 1 FROM ei_scope.assignment_grant_audit WHERE tenant_id = 'tenant-owner' AND teacher_id = 'teacher-new'"
  )).rowCount, 1);

  assert.equal((await assignmentCall("teacher-fail", { action, createOnly })).status, 503);
  assert.equal((await assignmentCall("teacher-fail")).status, 404);
});

test("re-grant keeps earlier scopes closed and authorizes a new directive", async () => {
  const current = await assignmentCall("teacher");
  const currentRevision = current.headers.get("ETag");
  assert.equal((await current.json()).assignment.status, "revoked");
  assert.equal((await assignmentCall("teacher", { action: "grant", createOnly: true })).status, 412);
  const granted = await assignmentCall("teacher", { action: "grant", ifMatch: currentRevision });
  assert.equal(granted.status, 200);
  assert.notEqual(granted.headers.get("ETag"), currentRevision);

  assert.equal((await call("scope-owner", "student-owner-tenant")).status, 404);
  assert.equal((await call("scope-owner", "teacher-owner-tenant")).status, 404);

  await seed("tenant-owner", "scope-after-regrant");
  assert.equal((await call("scope-after-regrant", "teacher-owner-tenant", "approval", '"r0"')).status, 204);
  assert.equal((await call("scope-after-regrant", "student-owner-tenant")).status, 200);

  const { rows } = await admin.query(`
    SELECT directive_id, assignment_generation FROM ei_scope.directive
    WHERE tenant_id = 'tenant-owner' ORDER BY directive_id`);
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].assignment_generation, rows[1].assignment_generation);
});

test("service groups isolate delivery, private records and governance history", async () => {
  await assert.rejects(pool.query("SELECT envelope FROM ei_scope.outbox"), { code: "42501" });
  await assert.rejects(pool.query("SELECT * FROM ei_scope.membership_audit"), { code: "42501" });
  await assert.rejects(sinkPool.query("SELECT * FROM ei_scope.scope_invalidation"), { code: "42501" });
  await assert.rejects(ownerPool.query("SELECT * FROM ei_scope.outbox"), { code: "42501" });
});

const pilotExercise = {
  id: "introductions", label: "Introduce yourself", labelFa: "خودت را معرفی کن",
  programId: "pilot-english-a1", programVersion: "pilot-v1", targetLanguageCode: "en", localeVariant: "en-US",
  instructionLocale: "fa-IR", topicId: "introductions", activityType: "conversation", maxMinutes: 20,
};
const requestBody = {
  studentId: "user_Student", exerciseId: pilotExercise.id,
  startsAt: "2026-11-08T08:30:00.000Z", expiresAt: "2026-11-08T09:00:00.000Z", minutes: 10,
};
const pilotFrontend = "https://clerk.example.test";
const workspacePath = "/api/v1/scope-workspace";

async function pilotFixture(t, suffix = "") {
  const tenantA = "pilot-a" + suffix;
  const tenantB = "pilot-b" + suffix;
  await admin.query(`
    INSERT INTO ei_scope.membership (tenant_id, actor_id, role, active) VALUES
      ($1, 'user_Teacher', 'teacher', true), ($1, 'user_Student', 'student', true),
      ($1, 'user_Other', 'student', true), ($2, 'user_Teacher', 'teacher', true),
      ($2, 'user_Student', 'student', true)`, [tenantA, tenantB]);
  await admin.query(`
    INSERT INTO ei_scope.assignment (tenant_id, teacher_id, student_id, revision, status) VALUES
      ($1, 'user_Teacher', 'user_Student', 'p0', 'active'),
      ($2, 'user_Teacher', 'user_Student', 'p0', 'active')`, [tenantA, tenantB]);
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  let verifier;
  let pilotTime = now;
  const config = { frontend: pilotFrontend, origin: "http://127.0.0.1", publishableKey: "pk_test_fixture" };
  const server = createPilotServer({ pool, exerciseCatalog: [pilotExercise], publicConfig: config,
    verifyBearer: token => verifier(token), now: () => pilotTime });
  server.listen(0, "127.0.0.1");
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  verifier = createClerkScopeVerifier({
    jwtKey: publicKey.export({ type: "spki", format: "pem" }), issuer: pilotFrontend, origin: url,
    organizations: { org_A: tenantA, org_B: tenantB },
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  function token(sub, organization = "org_A", claims = {}) {
    const payload = {
      sub, iss: pilotFrontend, azp: url, sid: "sess_" + sub.slice(5), v: 2, iat: timestamp - 1, nbf: timestamp - 1,
      exp: timestamp + 300, o: { id: organization, rol: "admin" }, ...claims,
    };
    const input = encode({ alg: "RS256", typ: "JWT", kid: "pilot-key", cat: "cl_B7d4PD111AAA" }) + "." + encode(payload);
    return input + "." + sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url");
  }
  async function request(jwt, { path = workspacePath, method = "GET", headers, body } = {}) {
    return fetch(url + path, { method, headers: { Authorization: "Bearer " + jwt, ...headers }, body });
  }
  function create(jwt, body = requestBody, key = randomUUID()) {
    return request(jwt, { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify(body) });
  }
  return { url, token, request, create, setTime: value => { pilotTime = Date.parse(value); } };
}

test("pilot creates one private directive through HTTP and reuses the established approval boundary", async t => {
  const { token, request, create, setTime } = await pilotFixture(t);
  const teacher = token("user_Teacher");
  const student = token("user_Student");
  const peer = token("user_Other");
  const otherTenant = token("user_Student", "org_B");
  const key = randomUUID();
  const valid = await request(teacher);
  assert.equal(valid.status, 200, await valid.clone().text());
  assert.deepEqual((await valid.json()).students, [{ studentId: "user_Student" }]);
  assert.equal(valid.headers.get("Cache-Control"), "no-store");

  for (const invalid of [
    token("user_Teacher", "org_Bogus"), token("user_Teacher", "org_A", { azp: "https://other.example" }),
    token("user_Teacher", "org_A", { exp: 1 }), token("user_Teacher", "org_A", { iss: "https://other.example" }),
    token("user_Teacher", "org_A", { sts: "pending" }), teacher.slice(0, teacher.lastIndexOf(".") + 1) + "tampered",
  ]) {
    assert.equal((await request(invalid)).status, 401);
  }
  assert.equal((await create(student)).status, 404);
  assert.equal((await create(teacher, { ...requestBody, studentId: "user_Other" })).status, 404);
  assert.equal((await create(teacher, { ...requestBody, tenantId: "pilot-b" })).status, 400);
  assert.equal((await create(teacher, { ...requestBody, teacherId: "user_Other" })).status, 400);
  assert.equal((await create(teacher, { ...requestBody, status: "approved" })).status, 400);
  assert.equal((await create(teacher, { ...requestBody, expiresAt: "2026-11-08T08:31:00.000Z" })).status, 422);
  assert.equal((await create(teacher, { ...requestBody, startsAt: "2026-02-31T08:30:00.000Z" })).status, 400);
  assert.equal((await create(teacher, { ...requestBody, exerciseId: "unknown" })).status, 422);
  const responses = await Promise.all([create(teacher, requestBody, key), create(teacher, requestBody, key)]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 201]);
  const [first, second] = await Promise.all(responses.map(response => response.json()));
  assert.deepEqual(first, second);
  assert.equal((await create(teacher, { ...requestBody, minutes: 11 }, key)).status, 409);
  const path = "/api/v1/learning-scopes/" + first.directiveId;
  assert.equal((await request(student, { path })).status, 404);
  assert.equal((await request(token("user_Teacher", "org_B"), { path })).status, 404);
  assert.deepEqual((await (await request(student)).json()).directives, []);

  const rollbackKey = randomUUID();
  await admin.query(`
    CREATE FUNCTION ei_scope.reject_pilot_proposal() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.tenant_id = 'pilot-a' AND NEW.envelope->>'eventType' = 'institute.learning_scope.proposed' THEN
        RAISE EXCEPTION 'injected proposal failure';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER reject_pilot_proposal BEFORE INSERT ON ei_scope.outbox
    FOR EACH ROW EXECUTE FUNCTION ei_scope.reject_pilot_proposal();
  `);
  try {
    assert.equal((await create(teacher, requestBody, rollbackKey)).status, 503);
    assert.equal((await admin.query("SELECT 1 FROM ei_scope.directive WHERE creation_key = $1", [rollbackKey])).rowCount, 0);
  } finally {
    await admin.query("DROP TRIGGER reject_pilot_proposal ON ei_scope.outbox");
  }

  const createdFacts = await admin.query(`SELECT envelope FROM ei_scope.outbox WHERE tenant_id = 'pilot-a'
    AND envelope->>'eventType' = 'institute.learning_scope.proposed'`);
  assert.equal(createdFacts.rowCount, 1);
  const proposalFact = createdFacts.rows[0].envelope;
  assert.deepEqual(proposalFact.payload, { directiveId: first.directiveId, directiveVersion: 2, revision: first.revision });
  await createPostgresScopeInvalidationPublisher({ pool: sinkPool })({
    tenantId: "pilot-a", eventId: proposalFact.eventId, envelope: proposalFact,
  });
  assert.equal((await admin.query("SELECT 1 FROM ei_scope.scope_invalidation WHERE event_id = $1", [proposalFact.eventId])).rowCount, 0);

  const approve = await request(teacher, { method: "POST", path: path + "/approval", headers: { "If-Match": '"' + first.revision + '"' } });
  assert.equal(approve.status, 204);
  const studentData = (await (await request(student)).json()).directives;
  assert.deepEqual(studentData.map(directive => directive.directiveId), [first.directiveId]);
  assert.equal(studentData[0].labelFa, pilotExercise.labelFa);
  assert.ok(!("teacherId" in studentData[0]) && !("revision" in studentData[0]));
  for (const denied of [peer, otherTenant]) {
    assert.deepEqual((await (await request(denied)).json()).directives, []);
    assert.equal((await request(denied, { path })).status, 404);
  }

  setTime(requestBody.expiresAt);
  assert.deepEqual((await (await request(student)).json()).directives, []);
  assert.equal((await request(student, { path })).status, 404);
  assert.equal((await create(teacher, requestBody, key)).status, 200);
  setTime(requestBody.startsAt);
  const state = await request(teacher, { path });
  assert.equal((await request(teacher, { method: "POST", path: path + "/revocation",
    headers: { "If-Match": state.headers.get("ETag") } })).status, 204);
  assert.deepEqual((await (await request(student)).json()).directives, []);
  assert.equal((await request(student, { path })).status, 404);

  await admin.query("UPDATE ei_scope.assignment SET status = 'revoked' WHERE tenant_id = 'pilot-a'");
  assert.equal((await create(teacher, requestBody, key)).status, 404);
  assert.deepEqual((await (await request(teacher)).json()).students, []);
  await admin.query("UPDATE ei_scope.assignment SET status = 'active', generation = gen_random_uuid() WHERE tenant_id = 'pilot-a'");
  assert.equal((await create(teacher, requestBody, key)).status, 409);
  assert.equal((await create(teacher, requestBody, rollbackKey)).status, 201);
  await admin.query("UPDATE ei_scope.membership SET active = false WHERE tenant_id = 'pilot-b' AND actor_id = 'user_Teacher'");
  assert.equal((await request(token("user_Teacher", "org_B"))).status, 401);
});

test("teacher and student browser sessions see the lifecycle through the pilot entry point",
  { skip: !process.env.EI_SCOPE_BROWSER }, async t => {
    const { chromium } = await import("playwright");
    const { url, token } = await pilotFixture(t, "-browser");
    const browser = await chromium.launch({ executablePath: process.env.EI_SCOPE_BROWSER_EXECUTABLE || undefined });
    t.after(() => browser.close());
    async function openUser(actor, viewport) {
      const session = await browser.newContext({ viewport, timezoneId: "UTC" });
      await session.route(pilotFrontend + "/npm/**", async route => {
        const fixture = route.request().url().includes("clerk.browser.js") ? `
          window.Clerk = {
            session: { id: 'sess_' + ${JSON.stringify(actor.slice(5))}, getToken: async () => ${JSON.stringify(token(actor))} },
            organization: { id: 'org_A' }, load: async () => {}, addListener() {},
            mountOrganizationSwitcher(el) { el.textContent = 'Pilot A'; }
          };
        ` : "";
        await route.fulfill({ contentType: "application/javascript", headers: { "Access-Control-Allow-Origin": url }, body: fixture });
      });
      const page = await session.newPage();
      await page.goto(url);
      await page.locator("#directives").waitFor();
      return page;
    }
    const teacher = await openUser("user_Teacher", { width: 1200, height: 900 });
    const student = await openUser("user_Student", { width: 390, height: 844 });
    assert.equal(await student.locator("html").getAttribute("dir"), "rtl");
    await teacher.locator("#locale").click();
    assert.equal(await teacher.locator("html").getAttribute("dir"), "ltr");
    await teacher.locator('[name="studentId"]').selectOption("user_Student");
    await teacher.locator('[name="exerciseId"]').selectOption(pilotExercise.id);
    // Browser context defaults to UTC below and form values are converted to UTC by the UI.
    await teacher.locator('[name="startsAt"]').fill("2026-11-08T08:30");
    await teacher.locator('[name="expiresAt"]').fill("2026-11-08T09:00");
    let droppedKey;
    await teacher.route("**" + workspacePath, async route => {
      if (route.request().method() !== "POST") return route.continue();
      droppedKey = route.request().headers()["idempotency-key"];
      assert.equal((await route.fetch()).status(), 201);
      await route.abort();
    }, { times: 1 });
    await teacher.locator("#create-button").click();
    await teacher.getByRole("button", { name: "Retry saving" }).waitFor();
    const retry = teacher.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith(workspacePath));
    await teacher.getByRole("button", { name: "Retry saving" }).click();
    const recovered = await retry;
    assert.equal(recovered.request().headers()["idempotency-key"], droppedKey);
    assert.equal(recovered.status(), 200);
    await teacher.getByText("Draft saved.", { exact: true }).waitFor();
    assert.equal(await teacher.getByRole("button", { name: "Approve and assign" }).count(), 1);
    await student.locator("#refresh").click();
    await student.getByText("تمرین مجازی برای این بازه وجود ندارد.", { exact: true }).waitFor();
    assert.equal(await student.getByText("خودت را معرفی کن", { exact: true }).count(), 0);

    const draft = teacher.locator("#directive-list li").filter({ hasText: "Introduce yourself" });
    await draft.getByRole("button", { name: "Approve and assign" }).click();
    await teacher.getByText("Practice assigned.", { exact: true }).waitFor();
    await student.locator("#refresh").click();
    await student.getByText("خودت را معرفی کن", { exact: true }).waitFor();
    assert.ok(await student.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

    await teacher.getByRole("button", { name: "Revoke access" }).click();
    await teacher.getByText("Practice access revoked.", { exact: true }).waitFor();
    await student.locator("#refresh").click();
    await student.getByText("خودت را معرفی کن", { exact: true }).waitFor({ state: "hidden" });
  });
