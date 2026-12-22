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
      progressList.innerHTML = progress.length
        ? progress.map(item => `
            <li data-progress-row>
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
            </li>
          `).join('')
        : '<li><span>ยังไม่มีรายการ Progress</span></li>';
    };

    const renderHistory = (history, serial) => {
      historyList.innerHTML = history.length
        ? history.map(entry => `
            <li>
              <strong>${escapeText(entry.action || 'เปลี่ยนแปลง')}</strong>
              <span>${escapeText(entry.taskNameSnapshot || 'Progress')} · ${escapeText(entry.serialNumberSnapshot || serial || '-')}</span>
              <small>${escapeText(formatDate(entry.createdAt) || '-')}</small>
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
        renderHistory(history, serial);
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

    const submitMutation = async (form, operation, successMessage, afterSave) => {
      if (saving || !form.reportValidity()) return;
      const submitButton = form.querySelector('[type="submit"]');
      if (!submitButton) return;
      saving = true;
      submitButton.disabled = true;
      setMessage('กำลังบันทึก...');
      try {
        await operation();
        if (afterSave) await afterSave();
        await reloadAfterSave(successMessage);
      } catch (error) {
        setMessage(getErrorMessage(error, 'บันทึกข้อมูลไม่สำเร็จ'), true);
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
