const TaskDetailsUI = (() => {
  const statusNames = {
    waiting: 'รอดำเนินการ',
    progress: 'กำลังดำเนินการ',
    done: 'เสร็จแล้ว'
  };
  const itemStatusTransitions = {
    waiting: ['waiting', 'progress'],
    progress: ['progress', 'done'],
    done: ['done']
  };
  const reportFormUrl = 'https://forms.office.com/Pages/ResponsePage.aspx?id=2uUTEl7hvEuifzF4LivwD51sBwGMfQNOgirdMyiL2txUQ1FYSDBOSFA4VzY1SlU4TTM3TUhWQVZUTC4u&origin=QRCode';

  const configureStatusConfirmation = form => {
    const reauthFields = document.getElementById('statusReauthFields');
    if (!reauthFields) return false;
    const requiresReauthentication = Boolean(
      form?.dataset.jobId && form.dataset.itemId && form.dataset.newStatus === 'done'
    );
    reauthFields.hidden = !requiresReauthentication;
    reauthFields.querySelectorAll('input').forEach(input => {
      input.value = '';
      input.required = requiresReauthentication;
      input.disabled = !requiresReauthentication;
    });
    return requiresReauthentication;
  };

  const getStatusCredentials = form => {
    if (!form?.dataset.jobId || !form.dataset.itemId || form.dataset.newStatus !== 'done') return {};
    return {
      username: document.getElementById('statusUsername')?.value || '',
      password: document.getElementById('statusPassword')?.value || ''
    };
  };

  const escapeText = value => String(value ?? '').replace(/[&<>'"]/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;'
  }[character]));

  const renderAction = task => TaskStore.hasPermission('jobs.view')
    ? `<button class="s-task-details-button" type="button" data-view-task="${escapeText(task.id)}" aria-label="ดูรายละเอียด SO ${escapeText(task.taskId || task.id)}">รายละเอียด</button>`
    : '';

  const renderItem = (task, item, canViewProgress, renderItemActions, canOpenReportForm) => {
    const serial = item.serialNumber || '-';
    const status = statusNames[item.status] || 'ไม่ทราบสถานะ';
    const assignmentControls = typeof renderItemActions === 'function'
      ? renderItemActions(task, item)
      : null;
    const canEditStatus = typeof TaskStore.canManageItem === 'function'
      && TaskStore.canManageItem(item, 'tasks.change_status', AppAuth.getCurrentUser());
    const itemStatusOptions = itemStatusTransitions[item.status] || [];
    const itemStatusControl = canEditStatus
      ? `<select class="s-task-details-status-select" data-item-status-id="${escapeText(item.id)}" data-job-id="${escapeText(task.id)}" data-current-status="${escapeText(item.status || '')}" aria-label="เปลี่ยนสถานะ ${escapeText(serial)}" aria-describedby="item-status-feedback-${escapeText(item.id)}" ${itemStatusOptions.length === 1 ? 'disabled' : ''}>
          ${itemStatusOptions.map(value => `<option value="${value}"${item.status === value ? ' selected' : ''}>${escapeText(statusNames[value])}</option>`).join('')}
        </select>
        <span id="item-status-feedback-${escapeText(item.id)}" class="s-task-details-status-feedback" role="status" aria-live="polite"></span>`
      : `<span class="s-job-status status-${escapeText(item.status || 'waiting')}">${escapeText(status)}</span>`;
    const progressAction = canViewProgress
      ? `<button class="s-progress-view" type="button" data-item-progress="${escapeText(item.id)}" data-job-id="${escapeText(task.id)}" data-serial-number="${escapeText(serial)}" data-item-status="${escapeText(item.status || '')}" data-item-assigned-user-id="${escapeText(item.assignedUserId || '')}" data-item-assistant-user-id="${escapeText(item.assistantUserId || '')}" aria-label="ดู Progress ของ ${escapeText(serial)}">ดู Progress</button>`
      : '';
    const inAppReportAction = task.status === 'done' && item.status === 'done'
      ? `<a class="s-report-link" href="/report?itemId=${encodeURIComponent(item.id)}" aria-label="เปิดรายงานของ ${escapeText(serial)}">Report Computer Install</a>`
      : '';
    const reportFormAction = canOpenReportForm(task, item)
      ? `<a class="s-report-link s-task-details-report-link" href="${escapeText(reportFormUrl)}" target="_blank" rel="noopener noreferrer" aria-label="เปิด Report Form สำหรับ ${escapeText(serial)}">Report</a>`
      : '<span class="s-task-details-report-unavailable">-</span>';
    const mainAssignee = item.assignedUser || item.assignedUserId || 'ยังไม่มอบหมาย';
    const assistantAssignee = item.assistant || item.assistantUserId || 'ยังไม่มอบหมาย';
    return `
      <tr class="s-task-details-item">
        <td>${escapeText(task.taskId || task.id)}</td>
        <td>
          <div class="s-task-details-serial">
            <strong>${escapeText(serial)}</strong>
            ${item.itemName ? `<span>${escapeText(item.itemName)}</span>` : ''}
            ${item.department ? `<small>${escapeText(item.department)}</small>` : ''}
            <div class="s-task-details-item-actions">${inAppReportAction}</div>
          </div>
        </td>
        <td>${assignmentControls?.main || `<span class="s-task-details-assignee">${escapeText(mainAssignee)}</span>`}</td>
        <td>${assignmentControls?.assistant || `<span class="s-task-details-assignee">${escapeText(assistantAssignee)}</span>`}</td>
        <td>${itemStatusControl}</td>
        <td class="s-task-details-report-cell">${reportFormAction}</td>
        <td class="s-task-details-progress-cell">${progressAction}</td>
      </tr>
    `;
  };

  const renderDetails = (task, renderItemActions, canOpenReportForm = () => false) => {
    const canEdit = TaskStore.hasPermission('tasks.edit');
    const canViewProgress = TaskStore.hasPermission('progress.view');
    const items = Array.isArray(task.items) ? task.items : [];
    return `
      <section class="s-task-history-panel" aria-label="ประวัติสถานะ SO">
        <div>
          <h3>ประวัติสถานะ</h3>
          <p>ตรวจสอบการเปลี่ยนแปลงสถานะของ SO นี้</p>
        </div>
        <button class="s-history-button" type="button" data-job-history="${escapeText(task.id)}">ดูประวัติสถานะ</button>
      </section>
      <dl class="s-task-details-grid">
        <div><dt>เลขที่ SO</dt><dd>${escapeText(task.taskId || task.id)}</dd></div>
        <div><dt>ชื่อลูกค้า</dt><dd>${escapeText(task.customerName || '-')}</dd></div>
        <div><dt>ผู้ที่แจ้ง</dt><dd>${escapeText(task.department || '-')}</dd></div>
        <div><dt>วันที่แจ้ง</dt><dd>${escapeText(task.date || '-')}</dd></div>
        <div><dt>วันที่จัดส่ง</dt><dd>${escapeText(task.dueAt || '-')}</dd></div>
        <div><dt>ช่างผู้รับผิดชอบหลัก</dt><dd>${escapeText(task.technician || 'รอมอบหมาย')}</dd></div>
        <div><dt>ช่างช่วยเหลือ</dt><dd>${escapeText(task.installationAssistant || '-')}</dd></div>
        <div><dt>สถานะ SO</dt><dd>${escapeText(statusNames[task.status] || 'ไม่ทราบสถานะ')}</dd></div>
      </dl>
      <section class="s-task-details-description">
        <h3>รายละเอียดงาน</h3>
        <p>${escapeText(task.detail || 'ไม่มีรายละเอียด')}</p>
      </section>
      <section class="s-task-details-serials">
        <h3>รายการ S/N</h3>
        <div class="s-task-details-table-wrap" role="region" aria-label="รายการ S/N ของ SO ${escapeText(task.taskId || task.id)}" tabindex="0">
          <table class="s-task-details-table">
            <thead>
              <tr>
                <th scope="col">เลขที่งาน</th>
                <th scope="col">ซีเรียล</th>
                <th scope="col">ช่างผู้รับผิดชอบ (Main Technician)</th>
                <th scope="col">ช่างช่วยเหลือ (Assistant)</th>
                <th scope="col">สถานะ</th>
                <th scope="col">Report</th>
                <th scope="col">Progress</th>
              </tr>
            </thead>
            <tbody>
              ${items.length
                ? items.map(item => renderItem(task, item, canViewProgress, renderItemActions, canOpenReportForm)).join('')
                : '<tr><td class="s-task-details-empty" colspan="7">ยังไม่มีรายการ S/N</td></tr>'}
            </tbody>
          </table>
        </div>
      </section>
      ${canEdit ? `<div class="s-status-actions"><a class="btn btn-primary" href="/install/new?edit=${encodeURIComponent(task.id)}">แก้ไข SO</a></div>` : ''}
    `;
  };

  const setup = ({ getTask, renderItemActions, canOpenReportForm, onItemStatusUpdated } = {}) => {
    const dialog = document.getElementById('taskDetailsDialog');
    const title = document.getElementById('taskDetailsTitle');
    const message = document.getElementById('taskDetailsMessage');
    const content = document.getElementById('taskDetailsContent');
    const closeButton = document.getElementById('closeTaskDetails');
    if (!dialog || !title || !message || !content || !closeButton || typeof getTask !== 'function') return;

    let returnFocus;
    let activeTaskId;
    const renderActiveTask = () => {
      if (!activeTaskId) return;
      const task = getTask(activeTaskId);
      if (!task) {
        title.textContent = 'รายละเอียด SO';
        message.textContent = 'ไม่พบ SO นี้ในรายการที่โหลด';
        content.replaceChildren();
        return;
      }
      title.textContent = `รายละเอียด SO ${task.taskId || task.id}`;
      message.textContent = '';
      content.innerHTML = renderDetails(
        task,
        renderItemActions,
        typeof canOpenReportForm === 'function' ? canOpenReportForm : () => false,
      );
    };

    const closeDialog = () => {
      dialog.hidden = true;
      returnFocus?.focus();
      returnFocus = null;
    };

    closeButton.addEventListener('click', closeDialog);
    content.addEventListener('change', async event => {
      const select = event.target.closest('[data-item-status-id]');
      if (!select || select.disabled || select.dataset.saving === 'true') return;

      const task = getTask(select.dataset.jobId);
      const item = task?.items?.find(record => String(record.id) === String(select.dataset.itemStatusId));
      const previousStatus = select.dataset.currentStatus;
      const status = select.value;
      if (!task || !item || !previousStatus || status === previousStatus) return;

      if (status === 'done') {
        select.value = previousStatus;
        const statusDialog = document.getElementById('statusDialog');
        const statusForm = document.getElementById('statusForm');
        if (!statusDialog || !statusForm) {
          const feedback = select.nextElementSibling;
          if (feedback) {
            feedback.textContent = 'ไม่พบแบบฟอร์มยืนยันการเปลี่ยนสถานะ';
            feedback.setAttribute('role', 'alert');
          }
          return;
        }
        statusForm.dataset.jobId = task.id;
        statusForm.dataset.itemId = item.id;
        statusForm.dataset.oldStatus = previousStatus;
        statusForm.dataset.newStatus = status;
        configureStatusConfirmation(statusForm);
        statusDialog.hidden = false;
        document.getElementById('statusUsername')?.focus();
        return;
      }

      const feedback = select.nextElementSibling;
      select.dataset.saving = 'true';
      select.disabled = true;
      select.setAttribute('aria-busy', 'true');
      if (feedback) {
        feedback.textContent = 'กำลังบันทึก...';
        feedback.setAttribute('role', 'status');
      }
      try {
        const result = await TaskStore.updateItemStatus(task.id, item.id, status);
        if (result?.status !== status) throw new Error('เซิร์ฟเวอร์ยืนยันสถานะล่าสุดไม่ถูกต้อง');
        item.status = result.status;
        select.dataset.currentStatus = result.status;
      } catch (error) {
        select.value = previousStatus;
        if (feedback) {
          feedback.textContent = error?.message || 'เปลี่ยนสถานะไม่สำเร็จ กรุณาลองใหม่';
          feedback.setAttribute('role', 'alert');
        }
        return;
      } finally {
        select.dataset.saving = 'false';
        select.removeAttribute('aria-busy');
        if (select.isConnected) select.disabled = itemStatusTransitions[item.status]?.length === 1;
      }
      if (typeof onItemStatusUpdated === 'function') {
        await onItemStatusUpdated();
      } else {
        renderActiveTask();
      }
    });
    dialog.addEventListener('click', event => {
      if (event.target === dialog) closeDialog();
    });
    document.addEventListener('keydown', event => {
      const visibleDialogs = [...document.querySelectorAll('.s-status-dialog:not([hidden])')];
      if (event.key === 'Escape' && visibleDialogs[visibleDialogs.length - 1] === dialog) closeDialog();
    });
    document.addEventListener('task-details-refresh', renderActiveTask);
    document.addEventListener('click', event => {
      const button = event.target.closest('[data-view-task]');
      if (!button || !TaskStore.hasPermission('jobs.view')) return;
      activeTaskId = button.dataset.viewTask;
      dialog.hidden = false;
      returnFocus = button;
      closeButton.focus();
      renderActiveTask();
    });
  };

  return {
    renderAction,
    renderDetails,
    setup,
    configureStatusConfirmation,
    getStatusCredentials
  };
})();

window.TaskDetailsUI = TaskDetailsUI;
