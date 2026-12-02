import { randomUUID } from "node:crypto";

export function scopeEvent(directive, revision, actorId, occurredAt) {
  const eventId = randomUUID();
  return {
    eventId, eventType: "institute.learning_scope." + directive.status,
    schemaVersion: 1, occurredAt, tenantId: directive.tenantId, actorId,
    subjectId: directive.studentId, correlationId: eventId, classification: "student_private",
    payload: { directiveId: directive.directiveId, directiveVersion: directive.version, revision },
  };
}
