-- ให้งานติดตั้งสร้างได้โดยไม่ต้องมีหัวหน้าช่างก่อน (มอบหมายทีหลังก็ได้)
-- ตรวจสอบ schema ของ TiDB และสำรองข้อมูลก่อน apply ทุกครั้ง
-- เปลี่ยน supervisor_user_id จาก NOT NULL เป็น NULL โดยคง foreign key ไว้
ALTER TABLE install_jobs MODIFY COLUMN supervisor_user_id CHAR(36) NULL;