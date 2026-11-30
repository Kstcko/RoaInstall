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
    } catch (e) {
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
    } catch (e) {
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
        return { url: '/api/profile', method: 'PUT', body: { firstName: data.firstName, lastName: data.lastName } };
      case 'updateAvatar':
        return { url: '/api/profile', method: 'PUT', body: { avatar: data.avatar, avatarStyle: data.avatarStyle } };
      case 'resetPassword':
        return { url: '/api/auth/password-reset/confirm', method: 'POST', body: { token: data.token, password: data.password } };
      case 'requestPasswordReset':
        return { url: '/api/auth/password-reset/request', method: 'POST', body: { email: data.email } };
      case 'listUsers':
        return { url: '/api/staff/users', method: 'GET', body: null };
      case 'createEmployee':
        return { url: '/api/staff/users', method: 'POST', body: { firstName: data.firstName, lastName: data.lastName, email: data.email, phone: data.phone, role: data.role, password: data.password } };
      case 'deleteEmployee':
        return { url: `/api/staff/users/${data.userId}`, method: 'DELETE', body: null };
      case 'updateRole':
        return { url: `/api/staff/users/${data.userId}`, method: 'PUT', body: { role: data.role } };
      case 'listRolePermissions':
        return { url: '/api/staff/permissions', method: 'GET', body: null };
      case 'updateRolePermissions':
        return { url: '/api/staff/permissions', method: 'PUT', body: { role: data.role, permissions: data.permissions } };
      case 'setDeveloperVisibility':
        return { url: '/api/staff/users/visibility', method: 'POST', body: { visible: data.visible } };
      case 'adminResetPassword':
        return { url: `/api/staff/users/${data.userId}/password-reset`, method: 'POST', body: { password: data.password } };
      default:
        return null;
    }
  }

  function mapInstallReportsAction(action, data) {
    switch (action) {
      case 'tasks':
        return { url: '/api/reports/jobs', method: 'GET', body: null };
      case 'submit':
        return { url: '/api/reports/install', method: 'POST', body: data };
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
        return { url: '/api/site-updates', method: 'POST', body: { title: data.title, summary: data.summary } };
      default:
        return null;
    }
  }

  /* =====================================================
   * ส่วนที่แปลงคำสั่ง api/tasks.php ไปใช้ Next.js API จริง
   * (หน้า services และ Work ใช้ชุดคำสั่งนี้)
   * ===================================================== */

  // แปลงสิทธิ์จาก backend (jobs.*) ไปเป็นคีย์ที่หน้าเว็บใช้ (tasks.*)
  function mapTaskPermissions(list) {
    const set = new Set(Array.isArray(list) ? list : []);
    const has = code => set.has(code) === true;
    return {
      'tasks.create': has('jobs.create'),
      'tasks.edit': has('jobs.update'),
      'tasks.delete': has('jobs.delete'),
      'tasks.change_status': has('jobs.change_status'),
      'tasks.assign': has('jobs.assign_supervisor'),
      'trash.view': has('trash.view'),
      'trash.restore': has('trash.restore'),
      'trash.permanent_delete': has('trash.permanent_delete'),
      'dashboard.view': has('dashboard.view'),
      'jobs.view': has('jobs.view'),
      'users.manage': has('users.manage')
    };
  }

  // แปลงข้อมูลงาน (job) จากฐานข้อมูลให้อยู่ในรูปแบบ task ที่หน้าเว็บเข้าใจ
  function jobToTask(job) {
    const items = Array.isArray(job.items) ? job.items : [];
    const serials = items.map(item => item.serialNumber).filter(Boolean);
    const departments = [...new Set(items.map(item => item.department).filter(Boolean))];
    return {
      id: job.id,
      taskId: job.jobNumber,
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
      status: job.status || 'waiting',
      date: job.createdDate ? String(job.createdDate).slice(0, 10) : '',
      dueAt: job.deliveryDate ? String(job.deliveryDate).slice(0, 10) : '',
      createdAt: job.createdAt,
      priority: 'medium'
    };
  }

  // เพิ่มวันที่ลบและวันหมดอายุสำหรับงานในถังขยะ
  function jobToTrashTask(job) {
    const task = jobToTask(job);
    task.deletedAt = job.deletedAt || null;
    task.expiresAt = (job.daysRemaining !== null && job.daysRemaining !== undefined)
      ? new Date(Date.now() + Number(job.daysRemaining) * 86400000).toISOString()
      : null;
    return task;
  }

  // ดึงงานทุกหน้าจาก API (หน้าเว็บแสดงครบทุกงานในตารางเดียว)
  async function fetchAllJobs() {
    const all = [];
    let page = 1;
    while (true) {
      const data = await apiJson(`/api/jobs?page=${page}`, { method: 'GET' });
      const jobs = Array.isArray(data.jobs) ? data.jobs : [];
      all.push(...jobs);
      if (page >= (data.totalPages || 1) || jobs.length === 0) break;
      page += 1;
    }
    return all;
  }

  // สร้างรายการอุปกรณ์ (items) จาก Serial Number ที่กรอกในฟอร์ม
  function buildJobItems(task) {
    const serials = Array.isArray(task.assetIdentifiers) && task.assetIdentifiers.length
      ? task.assetIdentifiers
      : [task.assetIdentifier].filter(Boolean);
    const list = serials.length ? serials : [''];
    return list.map(serial => ({
      itemName: task.detail || 'รายการงาน',
      serialNumber: serial || null,
      // ใช้แผนกจริงของอุปกรณ์ ไม่ใช้ชื่อผู้ที่แจ้ง (requester) มาเป็นแผนก
      department: task.itemDepartment || null,
      assignedUserId: null
    }));
  }

  // สร้างงานใหม่ผ่าน POST /api/jobs
  async function createJob(task) {
    const body = {
      jobNumber: task.taskId,
      jobName: task.detail || null,
      supervisorId: task.technicianId || '',
      assistantId: task.assistantId || task.installationAssistantId || null,
      createdDate: task.date,
      deliveryDate: task.dueAt,
      items: buildJobItems(task)
    };
    const result = await apiJson('/api/jobs', { method: 'POST', body: JSON.stringify(body) });
    return result.id;
  }

  // แก้ไขงานเดี่ยวผ่าน PATCH /api/jobs/:id และ PUT /api/jobs/:id/items
  async function updateJob(task) {
    const jobId = task.id;
    const patch = {
      jobNumber: task.taskId,
      jobName: task.detail || null,
      createdDate: task.date,
      deliveryDate: task.dueAt
    };
    if (task.technicianId) patch.supervisorId = task.technicianId;
    if ('assistantId' in task || 'installationAssistantId' in task) {
      patch.assistantId = task.assistantId || task.installationAssistantId || null;
    }
    await apiJson(`/api/jobs/${jobId}`, { method: 'PATCH', body: JSON.stringify(patch) });
    await apiJson(`/api/jobs/${jobId}/items`, { method: 'PUT', body: JSON.stringify({ items: buildJobItems(task) }) });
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

  // จัดการคำสั่งทั้งหมดของ api/tasks.php แล้วคืน object ผลลัพธ์
  async function handleTasksAction(action, data) {
    switch (action) {
      case 'permissions': {
        const session = await apiJson('/api/auth/session', { method: 'GET' });
        return { permissions: mapTaskPermissions(session.permissions) };
      }
      case 'list': {
        const session = await apiJson('/api/auth/session', { method: 'GET' });
        const jobs = await fetchAllJobs();
        return { tasks: jobs.map(jobToTask), permissions: mapTaskPermissions(session.permissions) };
      }
      case 'trash': {
        const result = await apiJson('/api/jobs?trash=1', { method: 'GET' });
        return { tasks: (result.jobs || []).map(jobToTrashTask) };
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
        return { id: await createJob(data) };
      case 'update':
        await updateJob(data);
        return { ok: true };
      case 'bulkUpdate': {
        const tasks = Array.isArray(data.tasks) ? data.tasks : [];
        for (const task of tasks) {
          await updateJob(task);
        }
        return { ok: true };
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
      case 'assignTechnician':
        await apiJson(`/api/jobs/${data.id}`, { method: 'PATCH', body: JSON.stringify({ supervisorId: data.technicianId }) });
        return { ok: true };
      case 'assignAssistant':
        await apiJson(`/api/jobs/${data.id}`, { method: 'PATCH', body: JSON.stringify({ assistantId: data.technicianId || null }) });
        return { ok: true };
      case 'delete':
        await apiJson(`/api/jobs/${data.id}/trash`, { method: 'POST', body: '{}' });
        return { ok: true };
      case 'updateStatus':
        await updateStatus(data);
        return { ok: true };
      case 'notifications': {
        const result = await apiJson('/api/notifications', { method: 'GET' });
        return {
          notifications: (result.notifications || []).map(item => ({
            id: item.id,
            title: item.title,
            message: item.body,
            isRead: Boolean(item.readAt),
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

  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : input.url;
    const isOldApi = typeof url === 'string' && (url.startsWith('api/users.php') || url.startsWith('api/install_reports.php') || url.startsWith('api/site_updates.php') || url.startsWith('api/tasks.php'));

    if (!isOldApi) {
      return originalFetch.apply(this, arguments);
    }

    let action = '';
    let data = {};

    if (init && init.body) {
      try {
        const parsed = JSON.parse(init.body);
        action = parsed.action || '';
        data = parsed;
      } catch (e) {
      }
    }

    // api/tasks.php ใช้หลาย endpoint ภายใน จึงแยกไปจัดการแยกต่างหาก
    if (url.startsWith('api/tasks.php')) {
      let result;
      let status = 200;
      try {
        result = await handleTasksAction(action, data);
      } catch (error) {
        status = error && error.status ? error.status : 503;
        result = { message: (error && error.message) || 'ดำเนินการกับรายการงานไม่สำเร็จ' };
      }
      return new Response(JSON.stringify(result), {
        status,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    let mapped = null;
    if (url.startsWith('api/users.php')) {
      mapped = mapUsersAction(action, data);
    } else if (url.startsWith('api/install_reports.php')) {
      mapped = mapInstallReportsAction(action, data);
    } else if (url.startsWith('api/site_updates.php')) {
      mapped = mapSiteUpdatesAction(action, data);
    }

    if (!mapped) {
      console.warn('[API Compat] Unknown action:', action, 'for', url);
      return originalFetch.apply(this, arguments);
    }

    const fetchInit = {
      method: mapped.method,
      headers: { 'Content-Type': 'application/json' },
    };

    if (mapped.body) {
      fetchInit.body = JSON.stringify(mapped.body);
    }

    // ก่อน POST/PUT/DELETE ให้เตรียม CSRF token ให้พร้อมก่อน
    if (mapped.method !== 'GET') {
      await ensureCsrfToken();
    }

    const response = await fetchWithCsrf(mapped.url, fetchInit);

    let result;
    try {
      result = await response.json();
    } catch (e) {
      result = { message: 'เซิร์ฟเวอร์ส่งข้อมูลไม่ถูกต้อง' };
    }

    if (!response.ok) {
      const error = new Error(result.message || result.error || 'ดำเนินการไม่สำเร็จ');
      error.status = response.status;
      error.response = response;
      error.result = result;
      throw error;
    }

    // Transform responses for compatibility
    if (url.startsWith('api/users.php') && action === 'login') {
      // Fetch user after successful login
      if (result.ok) {
        try {
          const userResponse = await fetchWithCsrf('/api/auth/session', { method: 'GET' });
          const userData = await userResponse.json();
          if (userData.user) {
            result = { user: userData.user };
          }
        } catch (e) {
          console.warn('[API Compat] Failed to fetch user after login:', e);
        }
      }
    }

    if (url.startsWith('api/users.php') && (action === 'updateProfile' || action === 'updateAvatar')) {
      // หลังบันทึกโปรไฟล์ ให้ดึงข้อมูลผู้ใช้ล่าสุดกลับไปให้หน้าเว็บแสดงผล
      if (result.ok) {
        try {
          const sessionResponse = await fetchWithCsrf('/api/auth/session', { method: 'GET' });
          const sessionData = await sessionResponse.json();
          result = {
            user: sessionData.user,
            message: action === 'updateAvatar' ? 'บันทึกรูปโปรไฟล์เรียบร้อยแล้ว' : 'บันทึกข้อมูลโปรไฟล์เรียบร้อยแล้ว'
          };
        } catch (e) {
          result = { user: result.user, message: 'บันทึกสำเร็จ' };
        }
      }
    }

    if (url.startsWith('api/install_reports.php') && action === 'tasks') {
      // Transform /api/reports/jobs response to expected format
      if (result.jobs) {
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
    }

    if (url.startsWith('api/site_updates.php') && action === 'pending') {
      // Transform pending updates to expected format
      if (result.updates && result.updates.length > 0) {
        result = {
          changes: result.updates.map((u) => ({ area: u.title, action: 'updated', count: 1 })),
        };
      } else {
        result = { initialized: true, message: 'ไม่พบไฟล์ที่เปลี่ยนแปลงจากประกาศครั้งล่าสุด' };
      }
    }

    if (url.startsWith('api/site_updates.php') && action === 'list') {
      // Transform site updates to include changes array
      if (result.updates) {
        result.updates = result.updates.map((u) => ({ ...u, changes: [] }));
        result.unreadCount = result.unreadCount ?? 0;
      }
    }

    if (url.startsWith('api/site_updates.php') && action === 'publish') {
      // Transform publish response to include message
      if (result.ok) {
        result = { message: 'เผยแพร่ประกาศเรียบร้อยแล้ว' };
      }
    }

    return new Response(JSON.stringify(result), {
      status: response.status,
      headers: { 'Content-Type': 'application/json' }
    });
  };
})();