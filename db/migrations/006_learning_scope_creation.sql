BEGIN;

ALTER TABLE ei_scope.directive
  ADD COLUMN creation_key uuid,
  ADD COLUMN creation_hash text,
  ADD CONSTRAINT directive_creation_key_unique UNIQUE (tenant_id, teacher_id, creation_key),
  ADD CONSTRAINT directive_creation_receipt CHECK (
    (creation_key IS NULL AND creation_hash IS NULL)
    OR (creation_key IS NOT NULL AND creation_hash IS NOT NULL AND creation_hash ~ '^[0-9a-f]{64}$')
  );
CREATE INDEX directive_student_workspace ON ei_scope.directive (tenant_id, student_id);
CREATE INDEX directive_teacher_workspace ON ei_scope.directive (tenant_id, teacher_id);

COMMIT;
