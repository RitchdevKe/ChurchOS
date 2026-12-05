-- =============================================================================
-- Church OS - 0005 Diocesan System Administrator: view-only Fleet
--   The administrator can see the vehicle register and insurance, as it can
--   see Assets. No edits, approvals or live locations (fleet.tracking.view
--   stays with fleet roles because it shows where named people are).
-- =============================================================================
INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM roles r
  CROSS JOIN (VALUES ('fleet.vehicle.view'), ('fleet.insurance.view')) AS p(code)
 WHERE r.code = 'tenant_administrator'
ON CONFLICT DO NOTHING;
