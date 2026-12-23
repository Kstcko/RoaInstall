(function (root) {
  'use strict';

  const statusLabels = {
    waiting: 'รอดำเนินการ',
    progress: 'กำลังดำเนินการ',
    done: 'เสร็จแล้ว'
  };
  const statusColors = {
    waiting: '#d99a18',
    progress: '#2870c7',
    done: '#25805a'
  };

  const getUserId = user => String(user && (user.userId || user.id) || '');
  const isAssignedTo = (item, userId) => Boolean(userId)
    && [item.assignedUserId, item.assistantUserId].some(id => String(id || '') === userId);

  function getNavigation(role, permissions) {
    const granted = permissions || {};
    const canViewJobs = granted['jobs.view'] === true;
    return {
      jobs: canViewJobs,
      create: granted['tasks.create'] === true || granted['jobs.create'] === true,
      staff: role === 'admin' && granted['users.manage'] === true,
      trash: granted['trash.view'] === true,
      created: canViewJobs && role === 'store',
      unassigned: canViewJobs && role === 'head_technician',
      assigned: canViewJobs && (role === 'technician' || role === 'intern')
    };
  }

  function applyPageMode(document, pathname) {
    const page = pathname === '/install' ? 'dashboard' : 'jobs';
    document.title = page === 'dashboard' ? 'Dashboard | Install' : 'งานทั้งหมด | Install';
    document.querySelectorAll('[data-page-section]').forEach(section => {
      if (section.matches('.s-menu a')) {
        section.classList.toggle('s-page-section-hidden', section.dataset.pageSection !== page);
      } else {
        section.hidden = section.dataset.pageSection !== page;
      }
    });
    document.querySelectorAll('[data-page-link]').forEach(link => {
      const isActive = link.dataset.pageLink === page;
      link.classList.toggle('active', isActive);
      if (isActive) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    return page;
  }

  function matchesTaskFilter(task, filter, user) {
    const userId = getUserId(user);
    if (filter === 'waiting' || filter === 'progress' || filter === 'done') {
      return task.status === filter;
    }
    if (filter === 'created') return String(task.createdById || '') === userId;
    const items = Array.isArray(task.items) ? task.items : [];
    if (filter === 'assigned') return items.some(item => isAssignedTo(item, userId));
    if (filter === 'unassigned') return items.some(item => !item.assignedUserId);
    return true;
  }

  function getDashboardTasks(tasks, user) {
    if (!Array.isArray(tasks)) return null;
    const roleFilters = {
      store: 'created',
      head_technician: 'unassigned',
      technician: 'assigned',
      intern: 'assigned'
    };
    const filter = roleFilters[user && user.role];
    return filter ? tasks.filter(task => matchesTaskFilter(task, filter, user)) : [...tasks];
  }

  function getStatusOptions(currentStatus) {
    const nextStatus = currentStatus === 'waiting'
      ? 'progress'
      : currentStatus === 'progress'
        ? 'done'
        : null;
    if (!nextStatus) return '';
    const label = statusLabels[nextStatus];
    if (!label) return '';
    return `<option value="${nextStatus}" selected>${label}</option>`;
  }

  function getStatusSummary(tasks) {
    if (!Array.isArray(tasks) ||
      tasks.some(task => !task || !Object.prototype.hasOwnProperty.call(statusLabels, task.status))) {
      return null;
    }

    const counts = Object.fromEntries(
      Object.keys(statusLabels).map(status => [status, tasks.filter(task => task.status === status).length]),
    );
    return { total: tasks.length, counts };
  }

  function getRecentTasks(tasks, limit = 5) {
    if (!Array.isArray(tasks)) return null;
    if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('Dashboard task limit must be a non-negative integer');

    return tasks
      .map((task, index) => {
        const date = Date.parse(String(task.createdAt || task.date || ''));
        return { task, index, timestamp: Number.isFinite(date) ? date : 0 };
      })
      .sort((first, second) => second.timestamp - first.timestamp || first.index - second.index)
      .slice(0, limit)
      .map(entry => entry.task);
  }

  function renderSummaryCards(container, tasks) {
    const message = container.querySelector('#dashboardSummaryMessage');
    const cards = container.querySelector('#dashboardSummaryCards');
    if (!message || !cards) throw new Error('Dashboard summary is missing required elements');

    const summary = getStatusSummary(tasks);
    if (!summary) {
      renderSummaryError(container, 'ข้อมูล SO ไม่ครบหรือไม่รู้จัก จึงไม่สามารถสรุปจำนวนได้');
      return null;
    }

    const values = {
      total: summary.total,
      waiting: summary.counts.waiting,
      progress: summary.counts.progress,
      done: summary.counts.done,
    };
    Object.entries(values).forEach(([key, value]) => {
      const target = container.querySelector(`[data-dashboard-count="${key}"]`);
      if (!target) throw new Error(`Dashboard summary is missing ${key} count`);
      target.textContent = String(value);
    });

    cards.hidden = false;
    message.hidden = summary.total > 0;
    message.dataset.state = summary.total > 0 ? 'ready' : 'empty';
    message.textContent = summary.total > 0 ? '' : 'ยังไม่มีข้อมูล SO';
    container.setAttribute('aria-busy', 'false');
    return summary;
  }

  function renderSummaryError(container, text) {
    const message = container.querySelector('#dashboardSummaryMessage');
    const cards = container.querySelector('#dashboardSummaryCards');
    if (!message || !cards) throw new Error('Dashboard summary is missing required elements');
    message.textContent = text;
    message.dataset.state = 'error';
    message.hidden = false;
    cards.hidden = true;
    container.setAttribute('aria-busy', 'false');
  }

  function renderStatusChart(container, tasks) {
    const document = container.ownerDocument;
    const message = container.querySelector('#statusChartMessage');
    const visual = container.querySelector('#statusChartVisual');
    const pie = container.querySelector('#statusChartPie');
    const totalLabel = container.querySelector('#statusChartTotal');
    const legend = container.querySelector('#statusChartLegend');
    const values = Array.isArray(tasks) ? tasks : null;

    if (!message || !visual || !pie || !totalLabel || !legend) {
      throw new Error('Dashboard status chart is missing required elements');
    }

    const showMessage = (text, state) => {
      message.textContent = text;
      message.dataset.state = state;
      message.hidden = false;
      visual.hidden = true;
    };

    if (!values) {
      showMessage('ข้อมูลรายการ SO ไม่ถูกต้อง จึงไม่สามารถคำนวณสัดส่วนได้', 'error');
      return null;
    }
    if (values.some(task => !task || !Object.prototype.hasOwnProperty.call(statusLabels, task.status))) {
      showMessage('ข้อมูลสถานะ SO ไม่ครบหรือไม่รู้จัก จึงไม่แสดงสัดส่วนที่คลาดเคลื่อน', 'error');
      return null;
    }
    if (values.length === 0) {
      const counts = Object.fromEntries(Object.keys(statusLabels).map(status => [status, 0]));
      totalLabel.textContent = '0';
      pie.hidden = true;
      pie.style.background = '';
      pie.removeAttribute('aria-label');
      legend.replaceChildren();
      legend.hidden = true;
      visual.dataset.state = 'empty';
      visual.hidden = false;
      message.textContent = 'ยังไม่มีข้อมูลงาน';
      message.dataset.state = 'empty';
      message.hidden = false;
      return { total: 0, counts };
    }

    const counts = Object.fromEntries(
      Object.keys(statusLabels).map(status => [status, values.filter(task => task.status === status).length]),
    );
    pie.hidden = false;
    legend.hidden = false;
    visual.dataset.state = 'ready';
    const total = values.length;
    let start = 0;
    const segments = Object.keys(statusLabels).map(status => {
      const end = start + (counts[status] / total) * 360;
      const segment = `${statusColors[status]} ${start}deg ${end}deg`;
      start = end;
      return segment;
    });

    pie.style.background = `conic-gradient(${segments.join(', ')})`;
    pie.setAttribute(
      'aria-label',
      Object.keys(statusLabels)
        .map(status => `${statusLabels[status]} ${counts[status]} รายการ`)
        .join(', '),
    );
    totalLabel.textContent = String(total);
    legend.replaceChildren(...Object.keys(statusLabels).map(status => {
      const item = document.createElement('li');
      item.className = 'status-chart-legend-item';
      item.dataset.status = status;
      const marker = document.createElement('span');
      marker.className = 'status-chart-marker';
      marker.style.backgroundColor = statusColors[status];
      marker.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'status-chart-label';
      label.textContent = statusLabels[status];
      const amount = document.createElement('strong');
      amount.textContent = String(counts[status]);
      const percentage = document.createElement('small');
      percentage.textContent = `${((counts[status] / total) * 100).toFixed(1)}%`;
      item.append(marker, label, amount, percentage);
      return item;
    }));
    message.hidden = true;
    visual.hidden = false;
    return { total, counts };
  }

  function renderStatusChartError(container, message) {
    const statusMessage = container.querySelector('#statusChartMessage');
    const visual = container.querySelector('#statusChartVisual');
    if (!statusMessage || !visual) throw new Error('Dashboard status chart is missing required elements');
    statusMessage.textContent = message;
    statusMessage.dataset.state = 'error';
    statusMessage.hidden = false;
    visual.hidden = true;
  }

  root.AppDashboard = {
    getNavigation,
    applyPageMode,
    matchesTaskFilter,
    getDashboardTasks,
    getStatusOptions,
    getStatusSummary,
    getRecentTasks,
    renderSummaryCards,
    renderSummaryError,
    renderStatusChart,
    renderStatusChartError
  };
})(window);
