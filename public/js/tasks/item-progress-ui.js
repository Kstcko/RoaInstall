const ItemProgressUI = (() => {
  const statusNames = {
    waiting: 'รอดำเนินการ',
    progress: 'กำลังดำเนินการ',
    done: 'เสร็จแล้ว'
  };

  const escapeText = value => String(value).replace(/[&<>'"]/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;'
  }[character]));

  const formatDate = value => {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? ''
      : date.toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' });
  };

  const nextItemStatuses = status => ({
    waiting: ['progress'],
    progress: ['done'],
    done: []
  })[status] || [];

  const setup = ({ onItemStatusUpdated } = {}) => {
    const taskList = document.getElementById('taskList');
    const dialog = document.getElementById('itemProgressDialog');
    const title = document.getElementById('itemProgressTitle');
    const message = document.getElementById('itemProgressMessage');
    const statusControls = document.getElementById('itemStatusControls');
    const createForm = document.getElementById('createItemProgressForm');
    const progressList = document.getElementById('itemProgressList');
    const historyList = document.getElementById('itemProgressHistory');
    const closeButton = document.getElementById('closeItemProgress');
    if (!taskList || !dialog || !title || !message || !statusControls || !createForm
      || !progressList || !historyList || !closeButton) return;

    let activeItem;
    let returnFocus;
    let saving = false;
    let loadRequest = 0;

    const setMessage = (text, isError = false) => {
      message.textContent = text;
      message.setAttribute('role', isError ? 'alert' : 'status');
    };
    const getErrorMessage = (error, fallback) =>
      error && typeof error.message === 'string' ? error.message : fallback;

    const renderStatusControls = () => {
      const { item } = activeItem;
      const currentUser = AppAuth.getCurrentUser();
      const allowedStatuses = nextItemStatuses(item.status);
      const canChangeStatus = TaskStore.canManageItem(item, 'tasks.change_status', currentUser);
      statusControls.innerHTML = `
        <p class="s-item-current-status"><strong>สถานะ S/N:</strong>
          <span>${escapeText(statusNames[item.status] || 'ไม่ทราบสถานะ')}</span>
        </p>
        ${canChangeStatus && allowedStatuses.length ? `
          <form data-item-status-form>
            <div class="form-group">
              <label for="itemNextStatus">เปลี่ยนสถานะ S/N</label>
              <select id="itemNextStatus" name="status" data-item-status-select required>
                ${allowedStatuses.map(status => `<option value="${status}">${statusNames[status]}</option>`).join('')}
              </select>
            </div>
            <div data-item-status-reauth hidden>
              <div class="form-group">
                <label for="itemStatusUsername">Username เพื่อยืนยัน</label>
                <input id="itemStatusUsername" name="username" maxlength="80" autocomplete="username" disabled>
              </div>
              <div class="form-group">
                <label for="itemStatusPassword">Password เพื่อยืนยัน</label>
                <input id="itemStatusPassword" name="password" type="password" maxlength="256" autocomplete="current-password" disabled>
              </div>
            </div>
            <div class="s-status-actions">
              <button class="btn btn-primary" type="submit">บันทึกสถานะ</button>
            </div>
          </form>
        ` : ''}
      `;
    };

    const renderProgress = progress => {
      const currentUser = AppAuth.getCurrentUser();
      const canUpdate = TaskStore.canManageItem(activeItem.item, 'progress.update', currentUser);
      const canChangeStatus = TaskStore.canManageItem(activeItem.item, 'progress.change_status', currentUser);
      const canDelete = TaskStore.canManageItem(activeItem.item, 'progress.delete', currentUser);
      progressList.innerHTML = progress.length
        ? progress.map(item => `
            <li data-progress-row data-progress-id="${escapeText(item.id)}">
              <strong>${escapeText(item.taskName || 'Progress')}</strong>
              <span>${escapeText(item.taskDescription || 'ไม่มีรายละเอียด')}</span>
              <small>${escapeText(statusNames[item.status] || item.status || 'ไม่ทราบสถานะ')} · ${escapeText(formatDate(item.updatedAt || item.createdAt) || '-')}</small>
              ${canUpdate ? `
                <button class="btn light-button" type="button" data-edit-progress>แก้ไข</button>
                <form data-edit-progress-form data-progress-id="${escapeText(item.id)}" hidden>
                  <div class="form-group">
                    <label>ชื่อ Progress
                      <input name="taskName" maxlength="255" value="${escapeText(item.taskName || '')}" required>
                    </label>
                  </div>
                  <div class="form-group">
                    <label>รายละเอียด
                      <textarea name="taskDescription" maxlength="16000">${escapeText(item.taskDescription || '')}</textarea>
                    </label>
                  </div>
                  <div class="s-status-actions">
                    <button class="btn light-button" type="button" data-cancel-progress-edit>ยกเลิก</button>
                    <button class="btn btn-primary" type="submit">บันทึก Progress</button>
                  </div>
                </form>
              ` : ''}
              ${(canChangeStatus || canDelete) ? `
                <div class="s-progress-actions">
                  ${canChangeStatus ? `
                    <form class="s-progress-status-form" data-progress-status-form data-progress-id="${escapeText(item.id)}">
                      <label for="progress-status-${escapeText(item.id)}">สถานะ Progress</label>
                      <select id="progress-status-${escapeText(item.id)}" name="status" required>
                        ${Object.entries(statusNames).map(([status, label]) => `
                          <option value="${status}"${item.status === status ? ' selected' : ''}>${escapeText(label)}</option>
                        `).join('')}
                      </select>
                      <button class="btn light-button" type="submit">บันทึกสถานะ Progress</button>
                    </form>
                  ` : ''}
                  ${canDelete ? `
                    <button class="btn light-button s-progress-delete" type="button"
                      data-delete-progress data-progress-id="${escapeText(item.id)}"
                      data-progress-name="${escapeText(item.taskName || 'Progress')}">ลบ Progress</button>
                  ` : ''}
                </div>
              ` : ''}
            </li>
          `).join('')
        : '<li><span>ยังไม่มีรายการ Progress</span></li>';
    };

    const renderHistory = (history, serial, activeProgress) => {
      const canRestore = TaskStore.canManageItem(
        activeItem.item,
        'progress.restore',
        AppAuth.getCurrentUser()
      );
      const activeProgressIds = new Set(activeProgress.map(item => String(item.id).toLowerCase()));
      const restoreEntryByProgressId = new Map();
      if (canRestore) {
        history.forEach(entry => {
          if (entry.action !== 'trashed' || typeof entry.progressId !== 'string') return;
          const progressId = entry.progressId.toLowerCase();
          if (!activeProgressIds.has(progressId) && !restoreEntryByProgressId.has(progressId)) {
            restoreEntryByProgressId.set(progressId, entry.id);
          }
        });
      }

      historyList.innerHTML = history.length
        ? history.map(entry => `
            <li>
              <strong>${escapeText(entry.action || 'เปลี่ยนแปลง')}</strong>
              <span>${escapeText(entry.taskNameSnapshot || 'Progress')} · ${escapeText(entry.serialNumberSnapshot || serial || '-')}</span>
              <small>${escapeText(formatDate(entry.createdAt) || '-')}</small>
              ${canRestore && typeof entry.progressId === 'string'
                && restoreEntryByProgressId.get(entry.progressId.toLowerCase()) === entry.id ? `
                  <button class="btn light-button" type="button" data-restore-progress
                    data-progress-id="${escapeText(entry.progressId)}">กู้คืน Progress</button>
                ` : ''}
            </li>
          `).join('')
        : '<li><span>ยังไม่มีประวัติ Progress</span></li>';
    };

    const loadData = async () => {
      const currentItem = activeItem;
      if (!currentItem) return;
      const requestId = ++loadRequest;
      const { jobId, itemId, serial } = currentItem;
      progressList.setAttribute('aria-busy', 'true');
      historyList.setAttribute('aria-busy', 'true');
      setMessage('กำลังโหลด Progress และประวัติ...');
      try {
        const [progress, history] = await Promise.all([
          TaskStore.getItemProgress(jobId, itemId),
          TaskStore.getItemProgressHistory(jobId, itemId)
        ]);
        if (activeItem !== currentItem || requestId !== loadRequest) return;
        renderProgress(progress);
        renderHistory(history, serial, progress);
        setMessage('');
      } finally {
        if (requestId === loadRequest) {
          progressList.setAttribute('aria-busy', 'false');
          historyList.setAttribute('aria-busy', 'false');
        }
      }
    };

    const reloadAfterSave = async successMessage => {
      try {
        await loadData();
        setMessage(successMessage);
      } catch (error) {
        setMessage(`${successMessage} แต่โหลดข้อมูลล่าสุดไม่สำเร็จ: ${getErrorMessage(error, 'กรุณาลองใหม่')}`, true);
      }
    };

    const submitMutation = async (control, operation, successMessage, afterSave) => {
      const isForm = control.tagName === 'FORM';
      if (saving || (isForm && !control.reportValidity())) return;
      const submitButton = isForm ? control.querySelector('[type="submit"]') : control;
      if (!submitButton) return;
      saving = true;
      submitButton.disabled = true;
      setMessage('กำลังบันทึก...');
      try {
        await operation();
        if (afterSave) await afterSave();
        await reloadAfterSave(successMessage);
      } catch (error) {
        let errorMessage = getErrorMessage(error, 'บันทึกข้อมูลไม่สำเร็จ');
        if (error && (error.status === 404 || error.status === 409)) {
          try {
            await loadData();
          } catch (refreshError) {
            errorMessage += ` และโหลดข้อมูลล่าสุดไม่สำเร็จ: ${getErrorMessage(refreshError, 'กรุณาลองใหม่')}`;
          }
        }
        setMessage(errorMessage, true);
      } finally {
        saving = false;
        submitButton.disabled = false;
      }
    };

    const closeDialog = () => {
      if (saving) return;
      dialog.hidden = true;
      returnFocus?.focus();
      returnFocus = null;
      activeItem = null;
      loadRequest += 1;
      createForm.reset();
    };

    closeButton.addEventListener('click', closeDialog);
    dialog.addEventListener('click', event => {
      if (event.target === dialog && !saving) closeDialog();
      const editButton = event.target.closest('[data-edit-progress]');
      if (editButton) {
        const row = editButton.closest('[data-progress-row]');
        const form = row?.querySelector('[data-edit-progress-form]');
        if (form) {
          form.hidden = false;
          editButton.hidden = true;
          form.elements.taskName.focus();
        }
      }
      if (event.target.closest('[data-cancel-progress-edit]')) {
        const row = event.target.closest('[data-progress-row]');
        const form = row?.querySelector('[data-edit-progress-form]');
        if (form) form.hidden = true;
        row?.querySelector('[data-edit-progress]')?.removeAttribute('hidden');
      }
      const deleteButton = event.target.closest('[data-delete-progress]');
      if (deleteButton) {
        if (saving) return;
        const progressName = deleteButton.dataset.progressName || 'Progress';
        if (!window.confirm(`ยืนยันลบ Progress "${progressName}" หรือไม่?`)) return;
        void submitMutation(
          deleteButton,
          () => TaskStore.deleteItemProgress(
            activeItem.jobId,
            activeItem.itemId,
            deleteButton.dataset.progressId
          ),
          'ลบ Progress สำเร็จ',
          () => progressList.focus()
        );
        return;
      }
      const restoreButton = event.target.closest('[data-restore-progress]');
      if (restoreButton) {
        if (saving) return;
        void submitMutation(
          restoreButton,
          () => TaskStore.restoreItemProgress(
            activeItem.jobId,
            activeItem.itemId,
            restoreButton.dataset.progressId
          ),
          'กู้คืน Progress สำเร็จ',
          () => progressList.focus()
        );
      }
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !dialog.hidden && !saving) closeDialog();
    });
    dialog.addEventListener('change', event => {
      const select = event.target.closest('[data-item-status-select]');
      if (!select) return;
      const reauth = dialog.querySelector('[data-item-status-reauth]');
      if (!reauth) return;
      const requiresReauth = select.value === 'done';
      reauth.hidden = !requiresReauth;
      reauth.querySelectorAll('input').forEach(input => {
        input.disabled = !requiresReauth;
        input.required = requiresReauth;
      });
    });
    dialog.addEventListener('submit', event => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;
      event.preventDefault();

      if (form === createForm) {
        void submitMutation(
          form,
          () => TaskStore.createItemProgress(
            activeItem.jobId,
            activeItem.itemId,
            form.elements.taskName.value,
            form.elements.taskDescription.value
          ),
          'สร้าง Progress สำเร็จ',
          () => createForm.reset()
        );
        return;
      }

      const editForm = form.closest('[data-edit-progress-form]');
      if (editForm) {
        void submitMutation(
          editForm,
          () => TaskStore.updateItemProgress(
            activeItem.jobId,
            activeItem.itemId,
            editForm.dataset.progressId,
            editForm.elements.taskName.value,
            editForm.elements.taskDescription.value
          ),
          'แก้ไข Progress สำเร็จ'
        );
        return;
      }

      if (form.matches('[data-progress-status-form]')) {
        void submitMutation(
          form,
          () => TaskStore.updateItemProgressStatus(
            activeItem.jobId,
            activeItem.itemId,
            form.dataset.progressId,
            form.elements.status.value
          ),
          'เปลี่ยนสถานะ Progress สำเร็จ',
          () => progressList.focus()
        );
        return;
      }

      if (form.matches('[data-item-status-form]')) {
        const status = form.elements.status.value;
        void submitMutation(
          form,
          () => TaskStore.updateItemStatus(activeItem.jobId, activeItem.itemId, status, {
            username: form.elements.username.value,
            password: form.elements.password.value
          }),
          'เปลี่ยนสถานะ S/N สำเร็จ',
          async () => {
            activeItem.item.status = status;
            renderStatusControls();
            await onItemStatusUpdated?.();
          }
        );
      }
    });

    document.addEventListener('click', async event => {
      const button = event.target.closest('[data-item-progress]');
      if (!button) return;
      const itemId = button.dataset.itemProgress;
      const jobId = button.dataset.jobId;
      if (!jobId || !itemId) return;

      const item = {
        id: itemId,
        status: button.dataset.itemStatus,
        assignedUserId: button.dataset.itemAssignedUserId || null,
        assistantUserId: button.dataset.itemAssistantUserId || null
      };
      activeItem = {
        item,
        jobId,
        itemId,
        serial: button.dataset.serialNumber || ''
      };
      title.textContent = `Progress ${activeItem.serial}`;
      progressList.replaceChildren();
      historyList.replaceChildren();
      renderStatusControls();
      createForm.hidden = !TaskStore.canManageItem(item, 'progress.create', AppAuth.getCurrentUser());
      dialog.hidden = false;
      returnFocus = button;
      closeButton.focus();
      button.disabled = true;
      try {
        await loadData();
      } catch (error) {
        if (activeItem?.itemId === itemId) {
          setMessage(getErrorMessage(error, 'โหลด Progress ไม่สำเร็จ'), true);
        }
      } finally {
        button.disabled = false;
      }
    });
  };

  return { setup, nextItemStatuses };
})();

window.ItemProgressUI = ItemProgressUI;
