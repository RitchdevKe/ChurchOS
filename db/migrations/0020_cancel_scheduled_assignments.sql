-- Equal endpoints encode cancellation before the scheduled start. Grants use [from, to).
ALTER TABLE role_assignments
  DROP CONSTRAINT role_assignments_check,
  ADD CONSTRAINT role_assignments_valid_window CHECK (valid_to IS NULL OR valid_to >= valid_from);
