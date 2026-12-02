import { validateLanguageScopedDirective } from "../domain/language-scoped-activity.mjs";

export const commandIdentifier = /^[A-Za-z0-9_-]{1,128}$/;

function timeValue(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

export function scopeCommand(input) {
  if (!input || typeof input !== "object" || Object.keys(input).length !== 5) return null;
  const { studentId, exerciseId, startsAt, expiresAt, minutes } = input;
  if (![studentId, exerciseId].every(value => typeof value === "string" && commandIdentifier.test(value)) ||
      !timeValue(startsAt) || !timeValue(expiresAt) || Date.parse(expiresAt) <= Date.parse(startsAt) ||
      !Number.isSafeInteger(minutes) || minutes < 1) return null;
  return { studentId, exerciseId, startsAt, expiresAt, minutes };
}

export function proposedScope({ actor, command, exercise, directiveId, now }) {
  const remaining = Date.parse(command.expiresAt) - Math.max(now, Date.parse(command.startsAt));
  if (!exercise || command.minutes > exercise.maxMinutes || command.minutes * 60_000 > remaining) return null;
  const { programId, programVersion, targetLanguageCode, localeVariant, instructionLocale, topicId, activityType } = exercise;
  return {
    directiveId, tenantId: actor.tenantId, studentId: command.studentId, teacherId: actor.actorId,
    programId, programVersion, targetLanguageCode, localeVariant, instructionLocale, version: 2,
    allowedTopics: [topicId], excludedTopics: [], allowedActivityTypes: [activityType],
    maxSessionMinutes: command.minutes, startsAt: command.startsAt, expiresAt: command.expiresAt, status: "proposed",
  };
}

export function pilotExercises(items) {
  if (!Array.isArray(items) || items.length === 0) throw Error("A pilot exercise catalog is required");
  const exercises = new Map();
  for (const { id, label, labelFa, maxMinutes, programId, programVersion, targetLanguageCode,
                localeVariant, instructionLocale, topicId, activityType } of items) {
    const exercise = { id, label, labelFa, maxMinutes, programId, programVersion, targetLanguageCode,
      localeVariant, instructionLocale, topicId, activityType };
    const directive = proposedScope({
      actor: { tenantId: "catalog", actorId: "catalog" }, directiveId: "catalog", exercise, now: 0,
      command: { studentId: "catalog", minutes: 1, startsAt: "2000-01-01T00:00:00.000Z",
        expiresAt: "2000-01-01T00:01:00.000Z" },
    });
    if (typeof id !== "string" || !commandIdentifier.test(id) || exercises.has(id) ||
        ![label, labelFa].every(value => typeof value === "string" && value.trim()) ||
        !Number.isSafeInteger(maxMinutes) || maxMinutes < 1 || !instructionLocale ||
        !validateLanguageScopedDirective(directive).allowed) throw Error("Invalid pilot exercise catalog");
    exercises.set(id, Object.freeze(exercise));
  }
  return exercises;
}
