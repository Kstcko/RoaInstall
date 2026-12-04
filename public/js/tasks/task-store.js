const TaskStore = (() => {
  let initialization;
  let permissions = {};
  let trashLoading;

  // ส่งคำขอ JSON ไปยัง Task API พร้อม session cookie
  async function request(action, data = {}) {
    let response;
    try {
      response = await AppApi.tasks(action, data);
    } catch {
      throw new Error('เชื่อมต่อระบบงานไม่ได้ กรุณาตรวจสอบเซิร์ฟเวอร์และลองใหม่');
    }

    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error('เซิร์ฟเวอร์ส่งข้อมูลไม่ถูกต้อง กรุณาติดต่อผู้ดูแลระบบ');
    }
    if (!response.ok) {
      throw new Error(result.message || 'ดำเนินการกับรายการงานไม่สำเร็จ');
    }
    return result;
  }

  // โหลดสิทธิ์ครั้งแรกและเก็บไว้ระหว่างใช้งานหน้า
  async function initialize() {
    if (!initialization) {
      initialization = (async () => {
        const permissionResult = await request('permissions');
        if (!permissionResult.permissions || typeof permissionResult.permissions !== 'object') {
          throw new Error('ข้อมูลสิทธิ์การใช้งานจากเซิร์ฟเวอร์ไม่ถูกต้อง');
        }
        permissions = permissionResult.permissions;
      })().catch((error) => {
        initialization = null;
        throw error;
      });
    }
    return initialization;
  }

  // โหลดงานทั้งหมดและปรับ cache สิทธิ์ตามผลจาก server
  async function getAll() {
    await initialize();
    const result = await request('list');
    if (!Array.isArray(result.tasks)) {
      throw new Error('ข้อมูลรายการงานจากเซิร์ฟเวอร์ไม่ถูกต้อง');
    }
    permissions = result.permissions || {};
    return result.tasks;
  }

  // โหลดงานในถังขยะ
  async function getTrash() {
    if (!trashLoading) {
      const pending = (async () => {
        await initialize();
        const result = await request('trash');
        if (!Array.isArray(result.tasks)) {
          throw new Error('ข้อมูลถังขยะจากเซิร์ฟเวอร์ไม่ถูกต้อง');
        }
        return result.tasks;
      })();
      trashLoading = pending;
    }

    const pending = trashLoading;
    try {
      return await pending;
    } finally {
      if (trashLoading === pending) trashLoading = null;
    }
  }

  // โหลดรายชื่อช่างที่เลือกเป็นผู้รับผิดชอบได้
  async function getTechnicians() {
    await initialize();
    const result = await request('technicians');
    if (!Array.isArray(result.technicians)) {
      throw new Error('ข้อมูลรายชื่อช่างจากเซิร์ฟเวอร์ไม่ถูกต้อง');
    }
    return result.technicians;
  }

  // โหลดรายชื่อผู้ช่วยติดตั้งที่เลือกได้
  async function getAssistants() {
    await initialize();
    const result = await request('assistants');
    if (!Array.isArray(result.assistants)) {
      throw new Error('ข้อมูลรายชื่อช่างช่วยเหลือจากเซิร์ฟเวอร์ไม่ถูกต้อง');
    }
    return result.assistants;
  }

  // โหลดรายชื่อผู้แจ้งงานที่เลือกได้
  async function getRequesters() {
    await initialize();
    const result = await request('requesters');
    if (!Array.isArray(result.requesters)) {
      throw new Error('ข้อมูลรายชื่อผู้แจ้งจากเซิร์ฟเวอร์ไม่ถูกต้อง');
    }
    return result.requesters;
  }

  // โหลดสิทธิ์ล่าสุดจาก server
  async function getPermissions() {
    await initialize();
    const result = await request('permissions');
    if (!result.permissions || typeof result.permissions !== 'object') {
      throw new Error('ข้อมูลสิทธิ์การใช้งานจากเซิร์ฟเวอร์ไม่ถูกต้อง');
    }
    permissions = result.permissions;
    return permissions;
  }

  // สร้างงานใหม่
  async function create(task) {
    await initialize();
    const result = await request('create', task);
    return result.id;
  }

  // บันทึกการแก้ไขงานเดี่ยว
  async function update(task) {
    await initialize();
    await request('update', task);
  }

  // บันทึกการแก้ไขหลายงาน
  async function bulkUpdate(tasks) {
    await initialize();
    await request('bulkUpdate', { tasks });
  }

  // ย้ายหลายงานไปถังขยะ
  async function bulkDelete(ids) {
    await initialize();
    await request('bulkDelete', { ids });
  }

  // กู้คืนงานจากถังขยะ
  async function restore(id) {
    await initialize();
    await request('restore', { id });
  }

  // ลบงานถาวรเมื่อพ้นระยะเวลากู้คืนและมีสิทธิ์ที่กำหนด
  async function permanentDelete(id) {
    await initialize();
    await request('permanentDelete', { id });
  }

  // กำหนดช่างผู้รับผิดชอบให้กับงาน
  async function assignTechnician(id, technicianId) {
    await initialize();
    await request('assignTechnician', { id, technicianId });
  }

  // กำหนดช่างผู้ช่วยให้กับงาน
  async function assignAssistant(id, technicianId) {
    await initialize();
    await request('assignAssistant', { id, technicianId });
  }

  // ย้ายงานเดี่ยวไปถังขยะ
  async function remove(id) {
    await initialize();
    await request('delete', { id });
  }

  // ขอให้ API เปลี่ยนสถานะของงาน (ถ้าเป็นเสร็จแล้วต้องส่งชื่อผู้ใช้และรหัสผ่านมายืนยัน)
  async function updateStatus(id, status, credentials = {}) {
    await initialize();
    await request('updateStatus', {
      id,
      status,
      username: credentials.username,
      password: credentials.password
    });
  }

  async function getStatusHistory(id) {
    await initialize();
    const result = await request('statusHistory', { id });
    if (!Array.isArray(result.history)) {
      throw new Error('ข้อมูลประวัติสถานะจากเซิร์ฟเวอร์ไม่ถูกต้อง');
    }
    return result.history;
  }

  // โหลดรายการแจ้งเตือนและจำนวนที่ยังไม่ได้อ่าน
  async function getNotifications() {
    await initialize();
    const result = await request('notifications');
    if (!Array.isArray(result.notifications) || !Number.isInteger(result.unreadCount)) {
      throw new Error('ข้อมูลการแจ้งเตือนจากเซิร์ฟเวอร์ไม่ถูกต้อง');
    }
    return result;
  }

  // ทำเครื่องหมายแจ้งเตือนหนึ่งรายการหรือทั้งหมดว่าอ่านแล้ว
  async function markNotificationsRead(notificationId) {
    await initialize();
    await request('markNotificationsRead', notificationId ? { notificationId } : {});
  }

  return {
    getAll,
    getTrash,
    getTechnicians,
    getAssistants,
    getRequesters,
    getPermissions,
    hasPermission: permission => permissions[permission] === true,
    getNotifications,
    markNotificationsRead,
    create,
    update,
    bulkUpdate,
    bulkDelete,
    restore,
    permanentDelete,
    assignTechnician,
    assignAssistant,
    remove,
    updateStatus,
    getStatusHistory
  };
})();
