const TaskStore = (() => {
  let initialization;
  let permissions = {};
  let trashLoading;

  // ส่งคำขอ JSON ไปยัง Task API พร้อม session cookie
  async function request(action, data = {}) {
    let response;
    try {
      response = await AppApi.tasks(action, data);
    } catch (error) {
      if (error && typeof error.status === 'number') throw error;
      throw new Error('เชื่อมต่อระบบงานไม่ได้ กรุณาตรวจสอบเซิร์ฟเวอร์และลองใหม่');
    }

    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error('เซิร์ฟเวอร์ส่งข้อมูลไม่ถูกต้อง กรุณาติดต่อผู้ดูแลระบบ');
    }
    if (!response.ok) {
      const requestError = new Error(result.message || result.error || 'ดำเนินการกับรายการงานไม่สำเร็จ');
      requestError.status = response.status;
      throw requestError;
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

  async function getNextJobNumber() {
    await initialize();
    const result = await request('nextNumber');
    if (typeof result.jobNumber !== 'string' || !result.jobNumber) {
      throw new Error('เซิร์ฟเวอร์ไม่ได้ส่งเลข SO แนะนำกลับมา');
    }
    return result.jobNumber;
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
    if (typeof result.id !== 'string' || typeof result.jobNumber !== 'string' || !result.jobNumber) {
      throw new Error('เซิร์ฟเวอร์ไม่ได้ส่งเลข SO ที่สร้างกลับมา');
    }
    return { id: result.id, jobNumber: result.jobNumber };
  }

  // บันทึกการแก้ไขงานเดี่ยว
  async function update(task) {
    await initialize();
    await request('update', withoutAssignmentFields(task));
  }

  function withoutAssignmentFields(task) {
    if (permissions['tasks.assign'] === true) return task;
    const jobFields = { ...task };
    delete jobFields.technicianId;
    delete jobFields.assistantId;
    delete jobFields.installationAssistantId;
    return jobFields;
  }

  // บันทึกการแก้ไขหลายงาน
  async function bulkUpdate(tasks) {
    await initialize();
    const result = await request('bulkUpdate', { tasks: tasks.map(withoutAssignmentFields) });
    if (!Array.isArray(result.results) || result.results.length !== tasks.length) {
      throw new Error('เซิร์ฟเวอร์ส่งผลการบันทึกแบบกลุ่มไม่ถูกต้อง');
    }
    return result;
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

  async function updateItemAssignments(jobId, items) {
    await initialize();
    await request('updateItemAssignments', { jobId, items });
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

  async function getItemProgress(jobId, itemId) {
    await initialize();
    const result = await request('itemProgress', { jobId, itemId });
    if (!Array.isArray(result.progress)) {
      throw new Error('ข้อมูล Progress จากเซิร์ฟเวอร์ไม่ถูกต้อง');
    }
    return result.progress;
  }

  async function getItemProgressHistory(jobId, itemId) {
    await initialize();
    const result = await request('itemProgressHistory', { jobId, itemId });
    if (!Array.isArray(result.history)) {
      throw new Error('ข้อมูลประวัติ Progress จากเซิร์ฟเวอร์ไม่ถูกต้อง');
    }
    return result.history;
  }

  async function createItemProgress(jobId, itemId, taskName, taskDescription) {
    await initialize();
    return request('createItemProgress', { jobId, itemId, taskName, taskDescription });
  }

  async function updateItemProgress(jobId, itemId, progressId, taskName, taskDescription) {
    await initialize();
    return request('updateItemProgress', { jobId, itemId, progressId, taskName, taskDescription });
  }

  async function deleteItemProgress(jobId, itemId, progressId) {
    await initialize();
    return request('deleteItemProgress', { jobId, itemId, progressId });
  }

  async function restoreItemProgress(jobId, itemId, progressId) {
    await initialize();
    return request('restoreItemProgress', { jobId, itemId, progressId });
  }

  async function updateItemProgressStatus(jobId, itemId, progressId, status) {
    await initialize();
    return request('updateItemProgressStatus', { jobId, itemId, progressId, status });
  }

  async function updateItemStatus(jobId, itemId, status, credentials = {}) {
    await initialize();
    return request('updateItemStatus', {
      jobId,
      itemId,
      status,
      username: credentials.username,
      password: credentials.password
    });
  }

  function canManageItem(item, permission, user) {
    if (permissions[permission] !== true || !['head_technician', 'technician'].includes(user?.role)) return false;
    if (user.role === 'head_technician') return true;
    const userId = user.id || user.userId;
    return typeof userId === 'string' && [item?.assignedUserId, item?.assistantUserId]
      .some(assigneeId => typeof assigneeId === 'string' && assigneeId.toLowerCase() === userId.toLowerCase());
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
    getNextJobNumber,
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
    updateItemAssignments,
    remove,
    updateStatus,
    getStatusHistory,
    getItemProgress,
    getItemProgressHistory,
    createItemProgress,
    updateItemProgress,
    deleteItemProgress,
    restoreItemProgress,
    updateItemProgressStatus,
    updateItemStatus,
    canManageItem
  };
})();

if (typeof window !== 'undefined') window.TaskStore = TaskStore;
