const TaskDetailsUI = (() => {
  const statusNames = {
    waiting: 'รอดำเนินการ',
    progress: 'กำลังดำเนินการ',
    done: 'เสร็จแล้ว'
  };
  const reportFormUrl = 'https://forms.office.com/Pages/ResponsePage.aspx?id=2uUTEl7hvEuifzF4LivwD51sBwGMfQNOgirdMyiL2txUQ1FYSDBOSFA4VzY1SlU4TTM3TUhWQVZUTC4u&origin=QRCode';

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
            <div class="s-task-details-item-actions">${progressAction}${inAppReportAction}</div>
          </div>
        </td>
        <td>${assignmentControls?.main || `<span class="s-task-details-assignee">${escapeText(mainAssignee)}</span>`}</td>
        <td>${assignmentControls?.assistant || `<span class="s-task-details-assignee">${escapeText(assistantAssignee)}</span>`}</td>
        <td><span class="s-job-status status-${escapeText(item.status || 'waiting')}">${escapeText(status)}</span></td>
        <td class="s-task-details-report-cell">${reportFormAction}</td>
      </tr>
    `;
  };

  const renderDetails = (task, additionalActions = '', renderItemActions, canOpenReportForm = () => false) => {
    const canEdit = TaskStore.hasPermission('tasks.edit');
    const canViewProgress = TaskStore.hasPermission('progress.view');
    const items = Array.isArray(task.items) ? task.items : [];
    return `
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
              </tr>
            </thead>
            <tbody>
              ${items.length
                ? items.map(item => renderItem(task, item, canViewProgress, renderItemActions, canOpenReportForm)).join('')
                : '<tr><td class="s-task-details-empty" colspan="6">ยังไม่มีรายการ S/N</td></tr>'}
            </tbody>
          </table>
        </div>
      </section>
      <div class="s-status-actions">
        <button class="s-history-button" type="button" data-job-history="${escapeText(task.id)}">ประวัติสถานะ</button>
        ${canEdit ? `<a class="btn btn-primary" href="/install/new?edit=${encodeURIComponent(task.id)}">แก้ไข SO</a>` : ''}
        ${additionalActions}
      </div>
    `;
  };

  const setup = ({ getTask, renderActions, renderItemActions, canOpenReportForm } = {}) => {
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
        typeof renderActions === 'function' ? renderActions(task) : '',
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

  return { renderAction, renderDetails, setup };
})();

window.TaskDetailsUI = TaskDetailsUI;
