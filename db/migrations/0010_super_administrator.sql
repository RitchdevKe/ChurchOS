-- 0010 Diocesan Super Administrator: a role holding every permission (tracking and personal data included).
-- Maker-checker rules are enforced by the database and still apply to this role.
-- The migrator grants any permission added later to this role on every run.
INSERT INTO roles (tenant_id, code, name, description, requires_mfa, is_system)
SELECT t.id, 'super_administrator', 'Diocesan Super Administrator',
       'Every permission in the diocese, including live tracking and personal data. Maker-checker rules still apply: nobody approves their own records.',
       true, true
  FROM tenants t
ON CONFLICT (tenant_id, code) DO NOTHING;

INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code FROM roles r CROSS JOIN permissions p
 WHERE r.code = 'super_administrator'
ON CONFLICT DO NOTHING;
