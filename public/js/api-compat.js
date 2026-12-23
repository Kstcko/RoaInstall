(function () {
  'use strict';

  const originalFetch = window.fetch;

  // อ่านค่า cookie ชื่อเดียวจาก document.cookie
  function readCookie(name) {
    const parts = document.cookie ? document.cookie.split(';') : [];
    for (const part of parts) {
      const index = part.indexOf('=');
      const key = (index === -1 ? part : part.slice(0, index)).trim();
      if (key === name) {
        const value = index === -1 ? '' : part.slice(index + 1);
        return decodeURIComponent(value);
      }
    }
    return '';
  }

  // หา CSRF token จาก meta tag หรือ cookie ที่เซิร์ฟเวอร์ตั้งให้
  function getCsrfToken() {
    const meta = document.querySelector('meta[name="csrf-token"]');
    return (meta && meta.getAttribute('content')) || readCookie('csrf_token');
  }

  // ถ้ายังไม่มี CSRF cookie ให้เรียก session ก่อน แล้วเซิร์ฟเวอร์จะตั้งให้
  // หลังขอแล้วต้องมี token จริง ไม่งั้นไม่ให้ส่งคำขอที่มีผลกระทบต่อเซิร์ฟเวอร์
  async function ensureCsrfToken() {
    const existing = getCsrfToken();
    if (existing) return existing;
    try {
      await originalFetch('/api/auth/session', { method: 'GET', credentials: 'same-origin' });
    } catch {
      // เรียก session ไม่สำเร็จ ให้ตรวจสอบ token ด้านล่างต่อ
    }
    const token = getCsrfToken();
    if (!token) {
      const error = new Error('ไม่พบ CSRF token กรุณาลองใหม่อีกครั้ง');
      error.status = 403;
      throw error;
    }
    return token;
  }

  async function fetchWithCsrf(url, options = {}) {
    const headers = new Headers(options.headers || {});
    if (!headers.has('Content-Type') && options.body) {
      headers.set('Content-Type', 'application/json');
    }
    const csrf = getCsrfToken();
    if (csrf) {
      headers.set('X-CSRF-Token', csrf);
    }
    return originalFetch(url, { ...options, headers, credentials: 'same-origin' });
  }

  // ส่งคำขอแบบ JSON แล้วคืนค่า object ถ้าสำเร็จ หรือส่ง Error ที่มี status ถ้าไม่สำเร็จ
  async function apiJson(url, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    if (method !== 'GET') await ensureCsrfToken();
    const response = await fetchWithCsrf(url, options);
    let result;
    try {
      result = await response.json();
    } catch {
      result = {};
    }
    if (!response.ok) {
      const error = new Error(result.message || result.error || 'ดำเนินการไม่สำเร็จ');
      error.status = response.status;
      error.result = result;
      error.response = response;
      throw error;
    }
    return result;
  }

  function mapUsersAction(action, data) {
    switch (action) {
      case 'login':
        return { url: '/api/auth/login', method: 'POST', body: { email: data.email, password: data.password, remember: data.remember } };
      case 'logout':
        return { url: '/api/auth/logout', method: 'POST', body: {} };
      case 'currentUser':
        return { url: '/api/auth/session', method: 'GET', body: null };
      case 'updateProfile':
        return {
          url: '/api/profile',
          method: 'PUT',
          body: {
            displayName: data.displayName,
            email: data.email,
            phone: data.phone,
            currentPassword: data.currentPassword
          }
        };
      case 'updateAvatar':
        return { url: '/api/profile', method: 'PUT', body: { avatar: data.avatar } };
      case 'changePassword':
        return { url: '/api/profile', method: 'PUT', body: { currentPassword: data.currentPassword, newPassword: data.newPassword } };
      case 'resetPassword':
        return { url: '/api/auth/password-reset/confirm', method: 'POST', body: { token: data.token, password: data.password } };
      case 'requestPasswordReset':
        return { url: '/api/auth/password-reset/request', method: 'POST', body: { email: data.email } };
      case 'listUsers':
        return { url: '/api/staff/users', method: 'GET', body: null };
      case 'createEmployee':
        return { url: '/api/staff/users', method: 'POST', body: { username: data.username, displayName: data.displayName, email: data.email, role: data.role, password: data.password } };
      case 'deleteEmployee':
        return { url: `/api/staff/users/${data.userId}`, method: 'PATCH', body: { active: false } };
      case 'reactivateEmployee':
        return { url: `/api/staff/users/${data.userId}`, method: 'PATCH', body: { active: true } };
      case 'updateRole':
        return { url: `/api/staff/users/${data.userId}`, method: 'PATCH', body: { role: data.role } };
      case 'listRolePermissions':
        return { url: '/api/staff/permissions', method: 'GET', body: null };
      case 'updateRolePermissions':
        return {
          url: '/api/staff/permissions',
          method: 'PATCH',
          body: {
            roleCode: data.role,
            permissions: Object.entries(data.permissions || {}).filter(([, allowed]) => allowed === true).map(([code]) => code)
          }
        };
      case 'setDeveloperVisibility':
        return { url: '/api/staff/users/visibility', method: 'POST', body: { visible: data.visible } };
      case 'adminResetPassword':
        return { url: `/api/staff/users/${data.userId}/password-reset`, method: 'POST', body: {} };
      default:
        return null;
    }
  }

  function mapInstallReportsAction(action, data) {
    switch (action) {
      case 'tasks':
        return { url: '/api/reports/jobs', method: 'GET', body: null };
      case 'eligible':
        return { url: '/api/reports/install/eligible', method: 'GET', body: null };
      case 'list':
        return { url: '/api/reports/install', method: 'GET', body: null };
      case 'open':
      case 'submit':
        return { url: '/api/reports/install', method: 'POST', body: { itemId: data.itemId, formUrl: data.formUrl } };
      case 'confirm':
        return { url: `/api/reports/install/${data.itemId}`, method: 'PATCH', body: { responseReference: data.responseReference } };
      default:
        return null;
    }
  }

  function mapSiteUpdatesAction(action, data) {
    switch (action) {
      case 'list':
        return { url: '/api/site-updates', method: 'GET', body: null };
      case 'markRead':
        return { url: `/api/site-updates/${data.updateId}/read`, method: 'POST', body: {} };
      case 'markAllRead':
        return { url: '/api/site-updates/read-all', method: 'POST', body: {} };
      case 'pending':
        return { url: '/api/site-updates/pending', method: 'GET', body: null };
      case 'publish':
        return { url: '/api/site-updates', method: 'POST', body: { title: data.title, content: data.summary, updateType: 'announcement' } };
      default:
        return null;
    }
  }

  /* =====================================================
   * แปลงคำสั่งหน้ารายการงานไปใช้ Next.js API
   * (หน้า services และ Work ใช้ชุดคำสั่งนี้)
   * ===================================================== */

  // แปลงสิทธิ์จาก backend (jobs.*) ไปเป็นคีย์ที่หน้าเว็บใช้ (tasks.*)
  function mapTaskPermissions(list, role) {
    const set = new Set(Array.isArray(list) ? list : []);
    const has = code => set.has(code) === true;
    return {
      'tasks.create': has('jobs.create'),
      'tasks.edit': has('jobs.update'),
      'tasks.delete': has('jobs.delete'),
      'tasks.change_status': has('jobs.change_status'),
      'tasks.change_job_status': role === 'head_technician' && has('jobs.change_status'),
      'tasks.assign': role === 'head_technician' && has('jobs.assign_supervisor'),
      'trash.view': has('trash.view'),
      'trash.restore': has('trash.restore'),
      'trash.permanent_delete': has('trash.permanent_delete'),
      'dashboard.view': has('dashboard.view'),
      'jobs.view': has('jobs.view'),
      'progress.view': has('progress.view'),
      'progress.create': has('progress.create'),
      'progress.update': has('progress.update'),
      'progress.delete': has('progress.delete'),
      'progress.restore': has('progress.restore'),
      'progress.change_status': has('progress.change_status'),
      'users.manage': has('users.manage')
    };
  }

  // แปลงข้อมูลงาน (job) จากฐานข้อมูลให้อยู่ในรูปแบบ task ที่หน้าเว็บเข้าใจ
  function jobToTask(job) {
    const items = Array.isArray(job.items) ? job.items : [];
    const serials = items.map(item => item.serialNumber).filter(Boolean);
    const departments = [...new Set(items.map(item => item.department).filter(Boolean))];
    const createdDate = job.createdDate ? String(job.createdDate).slice(0, 10) : '';
    const deliveryDate = job.deliveryDate ? String(job.deliveryDate).slice(0, 10) : '';
    return {
      id: job.id,
      taskId: job.jobNumber,
      customerName: job.customerName || '',
      createdById: job.createdById || '',
      // Serial Number จริงจาก items (ถ้ามีหลายเครื่องให้คั่นด้วย , )
      assetIdentifier: serials.join(', '),
      // ผู้ที่แจ้ง (requester) = ผู้ที่สร้างงาน ตามความหมายเดิมของคอลัมน์หน้าเว็บ
      department: job.creator || '',
      // แผนกจริงของอุปกรณ์ (แยกออกจากผู้ที่แจ้ง)
      itemDepartment: departments.join(', '),
      items,
      detail: job.jobName || '',
      technician: job.supervisor || '',
      technicianId: job.supervisorId || '',
      installationAssistant: job.assistant || '',
      installationAssistantId: job.assistantId || '',
      status: job.status,
      date: createdDate,
      dueAt: deliveryDate || createdDate,
      createdAt: job.createdAt,
      priority: 'medium'
    };
  }

  // เพิ่มวันที่ลบและวันหมดอายุสำหรับงานในถังขยะ
  function jobToTrashTask(job) {
    const task = jobToTask(job);
    task.deletedAt = job.deletedAt || null;
    task.expiresAt = job.deletedAt
      ? new Date(new Date(job.deletedAt).getTime() + 30 * 86400000).toISOString()
      : null;
    task.permanentDeleteAllowed = job.permanentDeleteAllowed === true || job.permanentDeleteAllowed === 1;
    return task;
  }

  // ดึงงานทุกหน้าจาก API (หน้าเว็บแสดงครบทุกงานในตารางเดียว)
  async function fetchAllJobs() {
    const firstPage = await apiJson('/api/jobs?page=1', { method: 'GET' });
    const { total, totalPages, pageSize } = firstPage;
    if (!Number.isSafeInteger(total) || total < 0 ||
      !Number.isSafeInteger(pageSize) || pageSize < 1 ||
      !Number.isSafeInteger(totalPages) || totalPages !== Math.max(1, Math.ceil(total / pageSize)) ||
      firstPage.page !== 1 || !Array.isArray(firstPage.jobs)) {
      throw new Error('เซิร์ฟเวอร์ส่งข้อมูลรายการงานไม่ครบ กรุณาโหลดใหม่');
    }

    const jobs = [];
    const jobIds = new Set();
    for (let page = 1; page <= totalPages; page += 1) {
      const result = page === 1
        ? firstPage
        : await apiJson(`/api/jobs?page=${page}`, { method: 'GET' });
      const expectedCount = Math.min(pageSize, Math.max(0, total - (page - 1) * pageSize));
      if (result.page !== page || result.total !== total || result.totalPages !== totalPages ||
        result.pageSize !== pageSize || !Array.isArray(result.jobs) || result.jobs.length !== expectedCount) {
        throw new Error('รายการงานเปลี่ยนแปลงระหว่างโหลด กรุณาลองใหม่');
      }

      for (const job of result.jobs) {
        const id = job && job.id !== undefined && job.id !== null ? String(job.id) : '';
        if (!id || jobIds.has(id)) {
          throw new Error('เซิร์ฟเวอร์ส่งรายการงานซ้ำหรือไม่ครบ กรุณาโหลดใหม่');
        }
        jobIds.add(id);
        jobs.push(job);
      }
    }

    if (jobs.length !== total) {
      throw new Error('เซิร์ฟเวอร์ส่งข้อมูลรายการงานไม่ครบ กรุณาโหลดใหม่');
    }
    return jobs;
  }

  async function fetchAllTrashJobs() {
    const firstPage = await apiJson('/api/jobs?trash=1&page=1', { method: 'GET' });
    const { total, totalPages, pageSize } = firstPage;
    if (!Number.isSafeInteger(total) || total < 0 ||
      !Number.isSafeInteger(pageSize) || pageSize < 1 ||
      !Number.isSafeInteger(totalPages) || totalPages !== Math.max(1, Math.ceil(total / pageSize)) ||
      firstPage.page !== 1 || !Array.isArray(firstPage.jobs)) {
      throw new Error('เซิร์ฟเวอร์ส่งข้อมูลถังขยะไม่ครบ กรุณาโหลดใหม่');
    }

    const jobs = [];
    const jobIds = new Set();
    for (let page = 1; page <= totalPages; page += 1) {
      const result = page === 1
        ? firstPage
        : await apiJson(`/api/jobs?trash=1&page=${page}`, { method: 'GET' });
      const expectedCount = Math.min(pageSize, Math.max(0, total - (page - 1) * pageSize));
      if (result.page !== page || result.total !== total || result.totalPages !== totalPages ||
        result.pageSize !== pageSize || !Array.isArray(result.jobs) || result.jobs.length !== expectedCount) {
        throw new Error('รายการถังขยะเปลี่ยนแปลงระหว่างโหลด กรุณาลองใหม่');
      }

      for (const job of result.jobs) {
        const id = job && job.id !== undefined && job.id !== null ? String(job.id) : '';
        if (!id || jobIds.has(id)) {
          throw new Error('เซิร์ฟเวอร์ส่งรายการถังขยะซ้ำหรือไม่ครบ กรุณาโหลดใหม่');
        }
        jobIds.add(id);
        jobs.push(job);
      }
    }

    if (jobs.length !== total) {
      throw new Error('เซิร์ฟเวอร์ส่งข้อมูลถังขยะไม่ครบ กรุณาโหลดใหม่');
    }
    return jobs;
  }

  // สร้างรายการอุปกรณ์ (items) จาก Serial Number ที่กรอกในฟอร์ม
  function buildJobItems(task) {
    const enteredSerials = Array.isArray(task.assetIdentifiers) && task.assetIdentifiers.length
      ? task.assetIdentifiers
      : [task.assetIdentifier].filter(Boolean);
    const serials = enteredSerials.map(serial => String(serial || '').trim()).filter(Boolean);
    if (serials.some(serial => serial.length > 100)) {
      const error = new Error('Serial Number ต้องมีความยาวไม่เกิน 100 ตัวอักษร');
      error.status = 400;
      throw error;
    }
    const normalizedSerials = serials.map(serial => serial.toLowerCase());
    if (new Set(normalizedSerials).size !== normalizedSerials.length) {
      const error = new Error('Serial Number ซ้ำกัน กรุณาตรวจสอบข้อมูล');
      error.status = 400;
      throw error;
    }
    const existingItems = Array.isArray(task.items) ? task.items : [];
    const existingBySerial = new Map();
    existingItems.forEach(item => {
      const serial = String(item.serialNumber || '').trim().toLowerCase();
      if (serial && item.id && !existingBySerial.has(serial)) {
        existingBySerial.set(serial, item);
      }
    });
    const usedItemIds = new Set();
    return serials.map(serial => {
      const existing = existingBySerial.get(serial.toLowerCase());
      const existingId = existing && existing.id ? String(existing.id) : '';
      const reusableId = existingId && !usedItemIds.has(existingId) ? existingId : '';
      if (reusableId) usedItemIds.add(reusableId);
      return {
        ...(reusableId ? { id: reusableId } : {}),
        itemName: task.detail || (existing && existing.itemName) || 'รายการงาน',
        serialNumber: serial,
        // ใช้แผนกจริงของอุปกรณ์ ไม่ใช้ชื่อผู้ที่แจ้ง (requester) มาเป็นแผนก
        department: (existing && existing.department) || task.itemDepartment || null,
        assignedUserId: (existing && existing.assignedUserId) || null,
        assistantUserId: (existing && existing.assistantUserId) || null
      };
    });
  }

  // สร้างงานใหม่ผ่าน POST /api/jobs
  async function createJob(task) {
    const body = {
      jobNumber: task.autoGeneratedJobNumber ? null : task.taskId,
      jobName: task.detail || null,
      customerName: task.customerName || null,
      createdDate: task.date,
      deliveryDate: task.dueAt || task.date,
      items: buildJobItems(task)
    };
    return apiJson('/api/jobs', { method: 'POST', body: JSON.stringify(body) });
  }

  // แก้ไขข้อมูลงานและอุปกรณ์พร้อมกันภายใน transaction เดียว
  async function updateJob(task) {
    const jobId = task.id;
    const patch = {
      jobName: task.detail || null,
      customerName: task.customerName || null,
      createdDate: task.date,
      deliveryDate: task.dueAt || task.date,
      items: buildJobItems(task)
    };
    if ('technicianId' in task) {
      if (!task.technicianId) {
        const error = new Error('SO ต้องมีหัวหน้าช่างผู้รับผิดชอบ');
        error.status = 400;
        throw error;
      }
      patch.supervisorId = task.technicianId;
    }
    if ('assistantId' in task || 'installationAssistantId' in task) {
      patch.assistantId = task.assistantId || task.installationAssistantId || null;
    }
    await apiJson(`/api/jobs/${jobId}`, { method: 'PATCH', body: JSON.stringify(patch) });
  }

  // เปลี่ยนสถานะงาน ถ้าเป็นเสร็จแล้วต้องยืนยันชื่อผู้ใช้และรหัสผ่าน
  async function updateStatus(data) {
    const body = { status: data.status };
    if (data.status === 'done') {
      if (!data.username || !data.password) throw new Error('ต้องยืนยันชื่อผู้ใช้และรหัสผ่าน');
      body.username = data.username;
      body.password = data.password;
    }
    await apiJson(`/api/jobs/${data.id}/status`, { method: 'PATCH', body: JSON.stringify(body) });
  }

  // จัดการคำสั่งงานและคืนผลลัพธ์ในรูปแบบ Response
  async function handleTasksAction(action, data) {
    switch (action) {
      case 'permissions': {
        const session = await apiJson('/api/auth/session', { method: 'GET' });
        return { permissions: mapTaskPermissions(session.permissions, session.user?.role) };
      }
      case 'nextNumber':
        return apiJson('/api/jobs?nextNumber=1', { method: 'GET' });
      case 'list': {
        const session = await apiJson('/api/auth/session', { method: 'GET' });
        const jobs = await fetchAllJobs();
        return { tasks: jobs.map(jobToTask), permissions: mapTaskPermissions(session.permissions, session.user?.role) };
      }
      case 'trash': {
        const jobs = await fetchAllTrashJobs();
        return { tasks: jobs.map(jobToTrashTask) };
      }
      case 'technicians': {
        const result = await apiJson('/api/jobs/assignees', { method: 'GET' });
        return { technicians: (result.supervisors || []).map(user => ({ id: user.id, name: user.displayName, role: user.role })) };
      }
      case 'assistants': {
        const result = await apiJson('/api/jobs/assignees', { method: 'GET' });
        return { assistants: (result.assistants || []).map(user => ({ id: user.id, name: user.displayName, role: user.role })) };
      }
      case 'requesters': {
        const session = await apiJson('/api/auth/session', { method: 'GET' });
        const user = session.user;
        const requesters = user
          ? [{ id: user.id, name: `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.displayName || '', role: user.role }]
          : [];
        return { requesters };
      }
      case 'create':
        return createJob(data);
      case 'update':
        await updateJob(data);
        return { ok: true };
      case 'bulkUpdate': {
        const tasks = Array.isArray(data.tasks) ? data.tasks : [];
        const results = [];
        for (const task of tasks) {
          try {
            await updateJob(task);
            results.push({ id: task.id, taskId: task.taskId || task.id, ok: true });
          } catch (error) {
            results.push({
              id: task.id,
              taskId: task.taskId || task.id,
              ok: false,
              error: error && typeof error.message === 'string'
                ? error.message
                : 'บันทึกงานไม่สำเร็จ กรุณาตรวจสอบข้อมูล'
            });
          }
        }
        const succeeded = results.filter(result => result.ok).length;
        const failed = results.length - succeeded;
        return { ok: failed === 0, results, succeeded, failed };
      }
      case 'bulkDelete': {
        const ids = Array.isArray(data.ids) ? data.ids : [];
        for (const id of ids) {
          await apiJson(`/api/jobs/${id}/trash`, { method: 'POST', body: '{}' });
        }
        return { ok: true };
      }
      case 'restore':
        await apiJson(`/api/jobs/${data.id}/trash`, { method: 'PATCH', body: '{}' });
        return { ok: true };
      case 'permanentDelete':
        await apiJson(`/api/jobs/${data.id}/trash`, { method: 'DELETE' });
        return { ok: true };
      case 'assignTechnician':
        await apiJson(`/api/jobs/${data.id}`, { method: 'PATCH', body: JSON.stringify({ supervisorId: data.technicianId }) });
        return { ok: true };
      case 'assignAssistant':
        await apiJson(`/api/jobs/${data.id}`, { method: 'PATCH', body: JSON.stringify({ assistantId: data.technicianId || null }) });
        return { ok: true };
      case 'updateItemAssignments':
        await apiJson(`/api/jobs/${encodeURIComponent(data.jobId)}/items`, {
          method: 'PUT',
          body: JSON.stringify({ items: data.items })
        });
        return { ok: true };
      case 'delete':
        await apiJson(`/api/jobs/${data.id}/trash`, { method: 'POST', body: '{}' });
        return { ok: true };
      case 'updateStatus':
        await updateStatus(data);
        return { ok: true };
      case 'statusHistory':
        return await apiJson(`/api/jobs/${data.id}/status`, { method: 'GET' });
      case 'itemProgress':
        return await apiJson(
          `/api/jobs/${encodeURIComponent(data.jobId)}/items/${encodeURIComponent(data.itemId)}/progress`,
          { method: 'GET' }
        );
      case 'itemProgressHistory':
        return await apiJson(
          `/api/jobs/${encodeURIComponent(data.jobId)}/items/${encodeURIComponent(data.itemId)}/progress/history`,
          { method: 'GET' }
        );
      case 'createItemProgress': {
        const body = { task_name: data.taskName };
        if ('taskDescription' in data) body.task_description = data.taskDescription;
        if ('assignedUserId' in data) body.assigned_user_id = data.assignedUserId;
        return await apiJson(
          `/api/jobs/${encodeURIComponent(data.jobId)}/items/${encodeURIComponent(data.itemId)}/progress`,
          { method: 'POST', body: JSON.stringify(body) }
        );
      }
      case 'updateItemProgress': {
        const body = {};
        if ('taskName' in data) body.task_name = data.taskName;
        if ('taskDescription' in data) body.task_description = data.taskDescription;
        if ('assignedUserId' in data) body.assigned_user_id = data.assignedUserId;
        return await apiJson(
          `/api/jobs/${encodeURIComponent(data.jobId)}/items/${encodeURIComponent(data.itemId)}/progress/${encodeURIComponent(data.progressId)}`,
          { method: 'PATCH', body: JSON.stringify(body) }
        );
      }
      case 'deleteItemProgress':
        return await apiJson(
          `/api/jobs/${encodeURIComponent(data.jobId)}/items/${encodeURIComponent(data.itemId)}/progress/${encodeURIComponent(data.progressId)}`,
          { method: 'DELETE' }
        );
      case 'restoreItemProgress':
        return await apiJson(
          `/api/jobs/${encodeURIComponent(data.jobId)}/items/${encodeURIComponent(data.itemId)}/progress/${encodeURIComponent(data.progressId)}/restore`,
          { method: 'PATCH', body: '{}' }
        );
      case 'updateItemProgressStatus':
        return await apiJson(
          `/api/jobs/${encodeURIComponent(data.jobId)}/items/${encodeURIComponent(data.itemId)}/progress/${encodeURIComponent(data.progressId)}/status`,
          { method: 'PATCH', body: JSON.stringify({ status: data.status }) }
        );
      case 'updateItemStatus': {
        const body = { status: data.status };
        if (data.status === 'done') {
          body.username = data.username;
          body.password = data.password;
        }
        return await apiJson(
          `/api/jobs/${encodeURIComponent(data.jobId)}/items/${encodeURIComponent(data.itemId)}/status`,
          { method: 'PATCH', body: JSON.stringify(body) }
        );
      }
      case 'notifications': {
        const result = await apiJson('/api/notifications', { method: 'GET' });
        return {
          notifications: (result.notifications || []).map(item => ({
            id: item.id,
            title: item.title,
            message: item.message,
            isRead: Boolean(item.isRead),
            createdAt: item.createdAt
          })),
          unreadCount: Number(result.unread || 0)
        };
      }
      case 'markNotificationsRead': {
        const body = data.notificationId ? { id: data.notificationId } : { all: true };
        await apiJson('/api/notifications', { method: 'PATCH', body: JSON.stringify(body) });
        return { ok: true };
      }
      default:
        throw new Error('ไม่รู้จักคำสั่งงานนี้');
    }
  }

  async function requestMappedApi(type, action, data = {}) {
    if (type === 'tasks') {
      try {
        return new Response(JSON.stringify(await handleTasksAction(action, data)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      } catch (error) {
        return new Response(JSON.stringify({ message: error.message || 'ดำเนินการกับรายการงานไม่สำเร็จ' }), {
          status: error.status || 503,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    }

    const mapped = type === 'users'
      ? mapUsersAction(action, data)
      : type === 'reports'
        ? mapInstallReportsAction(action, data)
        : type === 'siteUpdates'
          ? mapSiteUpdatesAction(action, data)
          : null;
    if (!mapped) {
      console.warn('[Next API] Unsupported action:', action);
      return new Response(JSON.stringify({ error: 'ไม่รองรับคำสั่งนี้ใน Next.js API' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    if (mapped.method !== 'GET') await ensureCsrfToken();
    const fetchInit = { method: mapped.method, headers: { 'Content-Type': 'application/json' } };
    if (mapped.body) fetchInit.body = JSON.stringify(mapped.body);
    const response = await fetchWithCsrf(mapped.url, fetchInit);
    let result;
    try {
      result = await response.json();
    } catch {
      result = { message: 'เซิร์ฟเวอร์ส่งข้อมูลไม่ถูกต้อง' };
    }
    if (!response.ok) {
      const requestError = new Error(result.message || result.error || 'ดำเนินการไม่สำเร็จ');
      requestError.status = response.status;
      requestError.response = response;
      requestError.result = result;
      throw requestError;
    }

    if (type === 'users' && action === 'login' && result.ok) {
      const sessionResponse = await fetchWithCsrf('/api/auth/session', { method: 'GET' });
      const sessionData = await sessionResponse.json();
      if (!sessionResponse.ok || !sessionData.user) {
        const sessionError = new Error(sessionData.error || 'เข้าสู่ระบบแล้วแต่โหลดข้อมูล session ไม่สำเร็จ');
        sessionError.status = sessionResponse.status || 503;
        throw sessionError;
      }
      result = { user: mapUser(sessionData.user) };
    }
    if (type === 'users' && action === 'currentUser' && result.user) {
      result.user = mapUser(result.user);
    }
    if (type === 'users' && ['updateProfile', 'updateAvatar'].includes(action) && result.ok) {
      const sessionResponse = await fetchWithCsrf('/api/auth/session', { method: 'GET' });
      const sessionData = await sessionResponse.json();
      if (!sessionResponse.ok || !sessionData.user) {
        const sessionError = new Error(sessionData.error || 'บันทึกข้อมูลแล้วแต่โหลดข้อมูลโปรไฟล์ไม่สำเร็จ');
        sessionError.status = sessionResponse.status || 503;
        throw sessionError;
      }
      result = {
        user: mapUser(sessionData.user),
        message: action === 'updateAvatar' ? 'บันทึกรูปโปรไฟล์เรียบร้อยแล้ว' : 'บันทึกข้อมูลโปรไฟล์เรียบร้อยแล้ว'
      };
    }
    if (type === 'users' && action === 'listUsers') {
      result.users = Array.isArray(result.users) ? result.users.map(mapUser) : result.users;
    }
    if (type === 'users' && action === 'listRolePermissions') {
      const permissions = {};
      for (const role of result.roles || []) permissions[role.code] = {};
      for (const grant of result.grants || []) {
        if (permissions[grant.roleCode]) permissions[grant.roleCode][grant.permissionCode] = Boolean(grant.allowed);
      }
      result = { permissions };
    }
    if (type === 'users' && action === 'createEmployee' && result.ok) result.message = 'สร้างบัญชีพนักงานเรียบร้อยแล้ว';
    if (type === 'users' && action === 'deleteEmployee' && result.ok) result.message = 'ปิดบัญชีพนักงานเรียบร้อยแล้ว';
    if (type === 'users' && action === 'reactivateEmployee' && result.ok) result.message = 'เปิดใช้งานบัญชีพนักงานเรียบร้อยแล้ว';
    if (type === 'users' && action === 'updateRole' && result.ok) result.message = 'เปลี่ยน Role เรียบร้อยแล้ว';
    if (type === 'users' && action === 'adminResetPassword' && result.ok) result.message = 'ส่งลิงก์ตั้งรหัสผ่านใหม่ไปยังอีเมลแล้ว';
    if (type === 'users' && action === 'updateRolePermissions' && result.ok) result.message = 'บันทึกสิทธิ์เรียบร้อยแล้ว';

    if (type === 'reports' && action === 'tasks' && result.jobs) {
      result = {
        tasks: result.jobs.map((job) => ({
          id: job.id,
          taskId: job.jobNumber,
          assetIdentifier: job.serialNumbers || '',
          department: job.departments || '',
          detail: job.jobName || '',
          technician: job.supervisor || '',
        })),
      };
    }
    if (type === 'reports' && action === 'eligible' && Array.isArray(result.eligibleItems)) {
      result = {
        items: result.eligibleItems.map(item => ({
          id: item.itemId,
          jobId: item.jobId,
          jobNumber: item.jobNumber,
          jobName: item.jobName || '',
          serialNumber: item.serialNumber,
          itemName: item.itemName,
          technician: item.supervisor || '',
          reportSessionId: item.reportSessionId || null,
          formUrl: item.formUrl || '',
          status: item.reportStatus || 'pending'
        }))
      };
    }
    if (type === 'reports' && action === 'list' && Array.isArray(result.reports)) {
      result = { reports: result.reports };
    }
    if (type === 'siteUpdates' && action === 'pending') {
      result = result.updates && result.updates.length > 0
        ? { changes: result.updates.map((update) => ({ area: update.title, action: 'updated', count: 1 })) }
        : { initialized: true, message: 'ไม่พบไฟล์ที่เปลี่ยนแปลงจากประกาศครั้งล่าสุด' };
    }
    if (type === 'siteUpdates' && action === 'list' && Array.isArray(result.updates)) {
      result.updates = result.updates.map((update) => {
        const item = update && typeof update === 'object' ? update : {};
        const summary = typeof item.content === 'string'
          ? item.content
          : typeof item.summary === 'string'
            ? item.summary
            : '';
        return { ...item, summary, changes: [] };
      });
      result.unreadCount = result.unreadCount ?? 0;
    }
    if (type === 'siteUpdates' && action === 'publish' && result.ok) {
      result = { message: 'เผยแพร่ประกาศเรียบร้อยแล้ว' };
    }

    return new Response(JSON.stringify(result), {
      status: response.status,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  window.AppApi = {
    users: (action, data) => requestMappedApi('users', action, data),
    tasks: (action, data) => requestMappedApi('tasks', action, data),
    installReports: (action, data) => requestMappedApi('reports', action, data),
    siteUpdates: (action, data) => requestMappedApi('siteUpdates', action, data)
  };

  function mapUser(user) {
    if (!user || typeof user !== 'object') return user;
    return {
      ...user,
      userId: user.userId || user.id,
      firstName: user.firstName || user.displayName || '',
      lastName: user.lastName || ''
    };
  }
})();