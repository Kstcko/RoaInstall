-- ให้มีเพียง Head Technician เท่านั้นที่มีสิทธิ์ jobs.assign_supervisor
-- ปรับข้อมูลสิทธิ์เดิม (ไม่กระทบ migration เดิม) และไม่ลบสิทธิ์อื่นของ role ใด
-- ใช้ allowed = 1 เฉพาะ head_technician, ที่เหลือเป็น 0
UPDATE role_permissions rp
JOIN roles r ON r.id = rp.role_id
JOIN permissions p ON p.id = rp.permission_id
SET rp.allowed = IF(r.code = 'head_technician', 1, 0)
WHERE p.code = 'jobs.assign_supervisor';