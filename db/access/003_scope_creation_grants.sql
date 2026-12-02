BEGIN;

GRANT INSERT (tenant_id, directive_id, teacher_id, student_id, revision, document,
  assignment_generation, creation_key, creation_hash) ON ei_scope.directive TO ei_scope_api;

COMMIT;
