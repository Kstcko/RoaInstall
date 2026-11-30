(function () {
  'use strict';

  const originalFetch = window.fetch;

  function getCsrfToken() {
    const meta = document.querySelector('meta[name="csrf-token"]');
    return meta ? meta.getAttribute('content') : '';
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

  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : input.url;
    const isOldApi = typeof url === 'string' && (url.startsWith('api/users.php') || url.startsWith('api/install_reports.php') || url.startsWith('api/site_updates.php'));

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

    const response = await fetchWithCsrf(mapped.url, fetchInit);

    let result;
    try {
      result = await response.json();
    } catch (e) {
      result = { message: 'เซิร์ฟเวอร์ส่งข้อมูลไม่ถูกต้อง' };
    }

    if (!response.ok) {
      const error = new Error(result.message || 'ดำเนินการไม่สำเร็จ');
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