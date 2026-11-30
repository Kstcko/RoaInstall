-- Idempotent baseline grants for install workflow roles. Review before applying to any shared database.
INSERT IGNORE INTO role_permissions (role_id,permission_id,allowed)
SELECT r.id,p.id,TRUE
FROM roles r
CROSS JOIN permissions p
WHERE (r.code='head_technician' AND p.code IN ('jobs.view','jobs.change_status','jobs.assign_supervisor'))
   OR (r.code='store' AND p.code='jobs.assign_supervisor');
