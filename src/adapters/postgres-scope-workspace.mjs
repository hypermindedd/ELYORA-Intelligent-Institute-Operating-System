import { createHash, randomUUID } from "node:crypto";
import { readGuidedLearningScope } from "../application/guided-scope.mjs";
import { scopeEvent } from "../application/scope-event.mjs";
import { proposedScope } from "../application/scope-workspace.mjs";
import { validateLanguageScopedDirective } from "../domain/language-scoped-activity.mjs";
import { authorizeTeacherScope } from "../domain/policy.mjs";
import { enqueueScopeEvent } from "./postgres-learning-scope.mjs";
import { inPostgresTenant } from "./postgres-tenant.mjs";

const currentAssignments = `
  FROM ei_scope.assignment a
  JOIN ei_scope.membership teacher ON teacher.tenant_id = a.tenant_id AND teacher.actor_id = a.teacher_id
    AND teacher.role = 'teacher' AND teacher.active
  JOIN ei_scope.membership student ON student.tenant_id = a.tenant_id AND student.actor_id = a.student_id
    AND student.role = 'student' AND student.active`;

function labelScope(data, exercises) {
  const match = [...exercises.values()].find(exercise => exercise.programId === data.programId &&
    exercise.programVersion === data.programVersion && exercise.targetLanguageCode === data.targetLanguageCode &&
    exercise.localeVariant === data.localeVariant && exercise.instructionLocale === data.instructionLocale &&
    data.allowedTopics.length === 1 && data.allowedTopics[0] === exercise.topicId &&
    data.allowedActivityTypes.length === 1 && data.allowedActivityTypes[0] === exercise.activityType);
  return match ? { label: match.label, labelFa: match.labelFa } : {};
}

const teacherDirective = row => ({ directiveId: row.directive.directiveId, studentId: row.directive.studentId,
  status: row.directive.status, revision: row.revision, startsAt: row.directive.startsAt,
  expiresAt: row.directive.expiresAt, allowedTopics: row.directive.allowedTopics,
  targetLanguageCode: row.directive.targetLanguageCode, maxSessionMinutes: row.directive.maxSessionMinutes });

export function createPostgresScopeWorkspace({ pool, exercises, now = Date.now }) {
  async function read(actor) {
    return inPostgresTenant(pool, actor.tenantId, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", async client => {
      const teacher = actor.role === "teacher";
      const column = teacher ? "teacher_id" : "student_id";
      const params = [actor.tenantId, actor.actorId];
      const { rows } = await client.query(`
        SELECT d.document AS directive, d.revision,
          jsonb_build_object('tenantId', a.tenant_id, 'teacherId', a.teacher_id,
            'studentId', a.student_id, 'status', a.status) AS assignment
        ${currentAssignments}
        JOIN ei_scope.directive d ON d.tenant_id = a.tenant_id AND d.teacher_id = a.teacher_id AND d.student_id = a.student_id
        WHERE a.tenant_id = $1 AND a.${column} = $2 AND a.status = 'active'
          AND d.assignment_generation = a.generation
          AND d.document->>'status' IN ('approved', 'proposed')
        ORDER BY d.directive_id`, params);
      const time = now();
      if (!teacher) {
        const at = new Date(time).toISOString();
        const results = rows.map(row => readGuidedLearningScope({ actor, ...row, at }));
        return { role: "student", directives: results.filter(result => result.allowed).map(({ data }) => ({ ...data, ...labelScope(data, exercises) })) };
      }
      const students = await client.query(`
        SELECT a.student_id AS "studentId" ${currentAssignments}
        WHERE a.tenant_id = $1 AND a.teacher_id = $2 AND a.status = 'active'
        ORDER BY a.student_id`, params);
      const options = Array.from(exercises.values(), ({ id, label, labelFa, maxMinutes }) => ({ id, label, labelFa, maxMinutes }));
      return {
        role: "teacher", students: students.rows, exercises: options,
        directives: rows.filter(row => row.directive.version === 2 && Date.parse(row.directive.expiresAt) > time &&
          validateLanguageScopedDirective(row.directive).allowed)
          .map(row => ({ ...teacherDirective(row), ...labelScope(row.directive, exercises) })),
      };
    });
  }

  async function create(actor, command, key) {
    const hash = createHash("sha256").update(JSON.stringify(command)).digest("hex");
    return inPostgresTenant(pool, actor.tenantId, "BEGIN ISOLATION LEVEL READ COMMITTED", async client => {
      const { rows: [assignment] } = await client.query(`
        SELECT a.tenant_id AS "tenantId", a.teacher_id AS "teacherId", a.student_id AS "studentId",
          a.status, a.generation ${currentAssignments}
        WHERE a.tenant_id = $1 AND a.teacher_id = $2 AND a.student_id = $3 AND a.status = 'active'
        FOR SHARE OF a, teacher, student`, [actor.tenantId, actor.actorId, command.studentId]);
      if (!authorizeTeacherScope({ actor, tenantId: actor.tenantId, studentId: command.studentId, assignment }).allowed) {
        return { code: "NOT_FOUND" };
      }

      const params = [actor.tenantId, actor.actorId, key];
      const findReceipt = async () => {
        const { rows: [row] } = await client.query(`
          SELECT document AS directive, revision, creation_hash AS hash, assignment_generation AS generation
          FROM ei_scope.directive WHERE tenant_id = $1 AND teacher_id = $2 AND creation_key = $3`, params);
        if (!row) return null;
        if (row.hash !== hash || row.generation !== assignment.generation) return { code: "IDEMPOTENCY_CONFLICT" };
        return { directive: teacherDirective(row), created: false };
      };
      const prior = await findReceipt();
      if (prior) return prior;

      const time = now();
      const directive = proposedScope({ actor, command, exercise: exercises.get(command.exerciseId),
        directiveId: randomUUID(), now: time });
      if (!directive) return { code: "INVALID_DIRECTIVE" };

      const revision = randomUUID();
      const result = await client.query(`
        INSERT INTO ei_scope.directive (tenant_id, teacher_id, creation_key, creation_hash, student_id,
          directive_id, revision, document, assignment_generation)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT ON CONSTRAINT directive_creation_key_unique DO NOTHING`,
        [...params, hash, command.studentId, directive.directiveId, revision, directive, assignment.generation]);
      if (result.rowCount === 0) return findReceipt();
      await enqueueScopeEvent(client, scopeEvent(directive, revision, actor.actorId, new Date(time).toISOString()));
      return { directive: teacherDirective({ directive, revision }), created: true };
    });
  }
  return { read, create };
}
