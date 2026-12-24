// เตรียมหน้าพนักงาน ตรวจสิทธิ์ และผูกการจัดการบัญชี/Role
document.addEventListener('DOMContentLoaded', async () => {
  if (!await AppAuth.requireProtectedPage()) return;
  try {
    await AppShell.mount();
  } catch (error) {
    AppShell.showError(error);
  }

  const staffList = document.getElementById('staffList');
  const staffCount = document.getElementById('staffCount');
  const staffStatus = document.getElementById('staffStatus');
  const staffMessage = document.getElementById('staffMessage');
  const searchInput = document.getElementById('staffSearch');
  const roleFilter = document.getElementById('roleFilter');
  const roleLabels = Object.fromEntries(
    [...roleFilter.options]
      .filter(option => option.value)
      .map(option => [option.value, option.textContent.trim()])
  );
  const editableRoles = [...roleFilter.options].map(option => option.value).filter(Boolean);
  const permissionRole = document.getElementById('permissionRole');
  const permissionNote = document.getElementById('permissionNote');
  const savePermissionsButton = document.getElementById('savePermissionsButton');
  const addEmployeeButton = document.getElementById('openAddEmployee');
  const addEmployeeDialog = document.getElementById('addEmployeeDialog');
  const addEmployeeForm = document.getElementById('addEmployeeForm');
  const addEmployeeError = document.getElementById('addEmployeeError');
  const cancelAddEmployee = document.getElementById('cancelAddEmployee');
  const resetPasswordDialog = document.getElementById('resetEmployeePasswordDialog');
  const resetPasswordForm = document.getElementById('resetEmployeePasswordForm');
  const resetPasswordEmail = document.getElementById('resetEmployeePasswordEmail');
  const resetPasswordError = document.getElementById('resetEmployeePasswordError');
  const cancelResetPassword = document.getElementById('cancelResetEmployeePassword');
  const permissionPanel = document.getElementById('permissionPanel');
  const siteUpdatePanel = document.getElementById('siteUpdatePanel');
  const siteUpdateForm = document.getElementById('siteUpdateForm');
  const siteUpdateMessage = document.getElementById('siteUpdateMessage');
  const publishSiteUpdateButton = document.getElementById('publishSiteUpdate');
  savePermissionsButton.disabled = true;
  const permissionInputs = [...document.querySelectorAll('[data-permission]')];
  const currentUser = AppAuth.getCurrentUser();
  const canManageRoles = currentUser?.role === 'admin';
  const canManageRoleAssignments = currentUser?.role === 'admin';
  const canManageEmployees = currentUser?.role === 'admin';
  let users = [];
  let permissionsByRole = {};
  addEmployeeButton.hidden = !canManageEmployees;
  permissionPanel.hidden = !canManageRoles;
  siteUpdatePanel.hidden = currentUser?.role !== 'admin';
  addEmployeeForm.elements.role.value = 'store';

  // ส่งคำขอไป Users API และแนบข้อมูลข้อผิดพลาดจาก server
  const request = async (action, data = {}) => {
    const response = await AppApi.users(action, data);
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(result.message || 'ดำเนินการไม่สำเร็จ');
      error.status = response.status;
      throw error;
    }
    return result;
  };

  // แสดงวันที่สร้างบัญชีในรูปแบบภาษาไทย
  const formatDate = value => {
    if (!value) return 'ไม่ระบุ';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'ไม่ระบุ' : date.toLocaleDateString('th-TH');
  };

  // เพิ่มแถวข้อมูลรายละเอียดพนักงานลงใน container
  const addDetail = (container, label, value) => {
    const detail = document.createElement('div');
    detail.className = 'staff-detail';
    const heading = document.createElement('span');
    heading.textContent = label;
    detail.append(heading, document.createTextNode(value || 'ไม่ระบุ'));
    container.append(detail);
  };

  // สร้างตัวเลือก Role ตามสิทธิ์ของผู้ดูแลและผู้ใช้เป้าหมาย
  const createRoleControl = user => {
    const control = document.createElement('div');
    control.className = 'staff-role-control';
    const label = document.createElement('label');
    label.textContent = 'กำหนด Role';
    const select = document.createElement('select');
    select.setAttribute('aria-label', `กำหนด Role ของ ${user.email}`);

    const roles = editableRoles;
    const isCurrentUser = user.userId === currentUser?.userId;
    roles.forEach(role => {
      const option = document.createElement('option');
      option.value = role;
      option.textContent = roleLabels[role];
      select.append(option);
    });
    if (!roles.includes(user.role)) {
      const option = document.createElement('option');
      option.value = user.role;
      option.textContent = roleLabels[user.role] || 'ยังไม่ได้กำหนด';
      select.prepend(option);
    }
    select.value = user.role;
    select.disabled = isCurrentUser;
    label.append(select);

    const saveButton = document.createElement('button');
    saveButton.className = 'btn btn-primary';
    saveButton.type = 'button';
    saveButton.textContent = 'บันทึก';
    saveButton.disabled = isCurrentUser;

    const initialRole = user.role;
    select.addEventListener('change', () => {
      saveButton.disabled = isCurrentUser || select.value === initialRole;
    });
    saveButton.addEventListener('click', async () => {
      if (select.value === initialRole) return;
      if (!await AppDialogs.confirm(`ยืนยันเปลี่ยน Role ของ ${user.email} เป็น ${roleLabels[select.value]} หรือไม่?`, {
        title: 'ยืนยันแก้ไข Role',
        confirmText: 'บันทึก Role'
      })) {
        select.value = initialRole;
        saveButton.disabled = true;
        return;
      }
      saveButton.disabled = true;
      staffMessage.textContent = `กำลังบันทึก Role ของ ${user.email}...`;
      try {
        const result = await request('updateRole', { userId: user.userId, role: select.value });
        staffMessage.textContent = result.message;
        await loadUsers();
      } catch (error) {
        staffMessage.textContent = error.message;
        saveButton.disabled = isCurrentUser || select.value === initialRole;
        if (error.status === 401) {
          AppAuth.logout();
          window.location.replace(`Login.html?returnTo=${encodeURIComponent('Staff.html')}`);
        }
      }
    });

    control.append(label, saveButton);
    if (isCurrentUser) {
      const note = document.createElement('p');
      note.className = 'staff-self-note';
      note.textContent = 'ไม่สามารถเปลี่ยน Role ของบัญชีตัวเองได้';
      control.append(note);
    }
    return control;
  };

  // วาดรายชื่อพนักงานตามคำค้นและตัวกรอง Role
  const renderUsers = () => {
    const query = searchInput.value.trim().toLocaleLowerCase();
    const selectedRole = roleFilter.value;
    const filteredUsers = users.filter(user => {
      const searchable = [
        user.firstName,
        user.lastName,
        user.username,
        user.email,
      ].join(' ').toLocaleLowerCase();
      return (!query || searchable.includes(query)) && (!selectedRole || user.role === selectedRole);
    });

    staffList.replaceChildren();
    staffCount.textContent = String(filteredUsers.length);
    staffStatus.textContent = filteredUsers.length === users.length
      ? `จากทั้งหมด ${users.length} บัญชี`
      : `แสดงจากทั้งหมด ${users.length} บัญชี`;

    if (filteredUsers.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'staff-empty';
      empty.textContent = 'ไม่พบพนักงานตามเงื่อนไขที่เลือก';
      staffList.append(empty);
      return;
    }

    filteredUsers.forEach(user => {
      const isActive = Number(user.active) === 1;
      const card = document.createElement('article');
      card.className = 'staff-card';

      const header = document.createElement('div');
      header.className = 'staff-card-header';
      const identity = document.createElement('div');
      identity.className = 'staff-identity';
      const name = document.createElement('h2');
      name.textContent = `${user.firstName} ${user.lastName}`.trim() || 'ผู้ใช้งาน';
      const email = document.createElement('span');
      email.className = 'staff-email';
      email.textContent = user.email || 'ไม่ระบุอีเมล';
      identity.append(name, email);

      const badge = document.createElement('span');
      badge.className = 'staff-role-badge';
      badge.textContent = roleLabels[user.role] || 'ยังไม่ได้กำหนด';
      header.append(identity, badge);

      const details = document.createElement('div');
      details.className = 'staff-details';
      addDetail(details, 'ชื่อผู้ใช้', user.username);
      addDetail(details, 'วันที่สมัคร', formatDate(user.createdAt));
      addDetail(details, 'สถานะบัญชี', isActive ? 'ใช้งาน' : 'ปิดใช้งาน');

      card.append(header, details);
      if (canManageRoleAssignments && user.userId !== currentUser?.userId) {
        card.append(createRoleControl(user));
      }
      if ((canManageEmployees || canManageRoles) && user.userId !== currentUser?.userId) {
        const actions = document.createElement('div');
        actions.className = 'staff-card-actions';
        if (canManageRoles) {
          const resetButton = document.createElement('button');
          resetButton.className = 'staff-reset-password-button';
          resetButton.type = 'button';
          resetButton.setAttribute('aria-label', `ตั้งรหัสผ่านใหม่ให้ ${user.email}`);
          resetButton.innerHTML = '<i class="bi bi-key" aria-hidden="true"></i><span>ตั้งรหัสผ่านใหม่</span>';
          resetButton.addEventListener('click', () => {
            resetPasswordForm.reset();
            resetPasswordError.textContent = '';
            resetPasswordForm.dataset.userId = user.userId;
            resetPasswordEmail.textContent = user.email;
            resetPasswordDialog.hidden = false;
            resetPasswordForm.querySelector('[type="submit"]').focus();
          });
          actions.append(resetButton);
        }
        if (!canManageEmployees) {
          card.append(actions);
          staffList.append(card);
          return;
        }
        const statusButton = document.createElement('button');
        statusButton.className = isActive ? 'staff-delete-button' : 'staff-reactivate-button';
        statusButton.type = 'button';
        statusButton.setAttribute('aria-label', `${isActive ? 'ปิดบัญชี' : 'เปิดใช้งานบัญชี'} ${user.email}`);
        statusButton.innerHTML = isActive
          ? '<i class="bi bi-person-lock" aria-hidden="true"></i><span>ปิดบัญชี</span>'
          : '<i class="bi bi-person-check" aria-hidden="true"></i><span>เปิดใช้งานบัญชี</span>';
        statusButton.addEventListener('click', async () => {
          const action = isActive ? 'deleteEmployee' : 'reactivateEmployee';
          const actionLabel = isActive ? 'ปิดบัญชี' : 'เปิดใช้งานบัญชี';
          if (!await AppDialogs.confirm(
            `ต้องการ${actionLabel} ${user.firstName} ${user.lastName} (${user.email}) หรือไม่?`,
            {
              title: `ยืนยัน${actionLabel}พนักงาน`,
              ...(isActive ? { tone: 'danger' } : {}),
              confirmText: actionLabel
            }
          )) return;

          statusButton.disabled = true;
          staffMessage.textContent = `กำลัง${actionLabel} ${user.email}...`;
          try {
            const result = await request(action, { userId: user.userId });
            await loadUsers();
            staffMessage.textContent = result.message;
          } catch (error) {
            staffMessage.textContent = error.message;
            statusButton.disabled = false;
            if (error.status === 401) {
              AppAuth.logout();
              window.location.replace(`Login.html?returnTo=${encodeURIComponent('Staff.html')}`);
            }
          }
        });
        actions.append(statusButton);
        card.append(actions);
      }
      staffList.append(card);
    });
  };

  // แสดง checkbox สิทธิ์ของ Role ที่กำลังเลือก
  const renderPermissionEditor = () => {
    const role = permissionRole.value;
    const permissions = permissionsByRole[role];
    if (!permissions) return;

    const lockedRole = role === 'admin';
    permissionInputs.forEach(input => {
      const code = input.dataset.permission;
      const restricted = (code === 'users.manage' && role !== 'admin')
        || (code === 'jobs.assign_supervisor' && !['head_technician', 'technician'].includes(role));
      input.checked = !restricted && permissions[code] === true;
      input.disabled = lockedRole || restricted;
    });
    savePermissionsButton.disabled = lockedRole;
    permissionNote.textContent = lockedRole
      ? 'สิทธิ์ Admin ถูกกำหนดโดยระบบและไม่สามารถแก้ไขได้'
      : role === 'head_technician'
        ? 'สิทธิ์จัดการบัญชีสงวนไว้สำหรับ Admin และการมอบหมายช่างสงวนไว้สำหรับ Head Technician และ Technician'
        : 'สิทธิ์จัดการบัญชีสงวนไว้สำหรับ Admin และการมอบหมายช่างสงวนไว้สำหรับ Head Technician และ Technician';
  };

  // โหลดรายการ Role และสิทธิ์จาก API
  const loadRolePermissions = async () => {
    permissionNote.textContent = 'กำลังโหลดสิทธิ์...';
    try {
      const result = await request('listRolePermissions');
      if (!result.permissions || typeof result.permissions !== 'object') {
        throw new Error('รูปแบบข้อมูลสิทธิ์ไม่ถูกต้อง');
      }
      permissionsByRole = result.permissions;
      renderPermissionEditor();
    } catch (error) {
      permissionNote.textContent = error.message;
      savePermissionsButton.disabled = true;
      if (error.status === 401) {
        AppAuth.logout();
        window.location.replace(`Login.html?returnTo=${encodeURIComponent('Staff.html')}`);
      }
    }
  };

  // บันทึกสิทธิ์ที่ผู้ดูแลแก้ไข
  const saveRolePermissions = async () => {
    const role = permissionRole.value;
    if (role === 'admin') return;

    const permissions = Object.fromEntries(permissionInputs.map(input => [
      input.dataset.permission,
      input.checked
    ]));
    if (!await AppDialogs.confirm(`ยืนยันบันทึกการเปลี่ยนแปลงสิทธิ์ของ Role ${roleLabels[role]} หรือไม่?`, {
      title: 'ยืนยันบันทึกสิทธิ์',
      confirmText: 'บันทึกสิทธิ์'
    })) {
      renderPermissionEditor();
      permissionNote.textContent = 'ยกเลิกการบันทึกสิทธิ์แล้ว';
      return;
    }
    savePermissionsButton.disabled = true;
    permissionNote.textContent = 'กำลังบันทึกสิทธิ์...';
    try {
      const result = await request('updateRolePermissions', { role, permissions });
      permissionsByRole[role] = permissions;
      permissionNote.textContent = result.message;
    } catch (error) {
      permissionNote.textContent = error.message;
      if (error.status === 401) {
        AppAuth.logout();
        window.location.replace(`Login.html?returnTo=${encodeURIComponent('Staff.html')}`);
      }
    } finally {
      savePermissionsButton.disabled = role === 'admin';
    }
  };

  // โหลดรายชื่อพนักงานใหม่และอัปเดตผลบนหน้า
  const loadUsers = async () => {
    staffMessage.textContent = 'กำลังโหลดข้อมูลพนักงาน...';
    staffList.setAttribute('aria-busy', 'true');
    try {
      const result = await request('listUsers');
      if (!Array.isArray(result.users)) {
        throw new Error('รูปแบบข้อมูลพนักงานไม่ถูกต้อง');
      }
      users = result.users;
      renderUsers();
      staffMessage.textContent = '';
    } catch (error) {
      staffList.replaceChildren();
      staffCount.textContent = '0';
      staffStatus.textContent = '';
      staffMessage.textContent = error.message;
      if (error.status === 401) {
        AppAuth.logout();
        window.location.replace(`Login.html?returnTo=${encodeURIComponent('Staff.html')}`);
      }
    } finally {
      staffList.removeAttribute('aria-busy');
    }
  };

  // ปิดฟอร์มสร้างพนักงานและคืนสถานะปุ่ม
  const closeAddEmployeeDialog = () => {
    addEmployeeDialog.hidden = true;
    addEmployeeForm.reset();
    addEmployeeError.textContent = '';
  };

  addEmployeeButton.addEventListener('click', () => {
    addEmployeeError.textContent = '';
    addEmployeeDialog.hidden = false;
    addEmployeeForm.elements.firstName.focus();
  });
  cancelAddEmployee.addEventListener('click', closeAddEmployeeDialog);
  addEmployeeDialog.addEventListener('click', event => {
    if (event.target === addEmployeeDialog) closeAddEmployeeDialog();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !addEmployeeDialog.hidden) closeAddEmployeeDialog();
  });
  // ปิดฟอร์มตั้งรหัสผ่านพนักงานและล้างข้อมูลชั่วคราว
  const closeResetPasswordDialog = () => {
    resetPasswordDialog.hidden = true;
    resetPasswordForm.reset();
    delete resetPasswordForm.dataset.userId;
    resetPasswordError.textContent = '';
  };
  cancelResetPassword.addEventListener('click', closeResetPasswordDialog);
  resetPasswordDialog.addEventListener('click', event => {
    if (event.target === resetPasswordDialog) closeResetPasswordDialog();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !resetPasswordDialog.hidden) closeResetPasswordDialog();
  });
  resetPasswordForm.addEventListener('submit', async event => {
    event.preventDefault();
    resetPasswordError.textContent = '';
    const submitButton = resetPasswordForm.querySelector('[type="submit"]');
    submitButton.disabled = true;
    try {
      const result = await request('adminResetPassword', {
        userId: resetPasswordForm.dataset.userId
      });
      closeResetPasswordDialog();
      staffMessage.textContent = result.message;
    } catch (error) {
      resetPasswordError.textContent = error.message || 'ตั้งรหัสผ่านใหม่ไม่สำเร็จ';
      if (error.status === 401) {
        AppAuth.logout();
        window.location.replace(`Login.html?returnTo=${encodeURIComponent('Staff.html')}`);
      }
    } finally {
      submitButton.disabled = false;
    }
  });
  addEmployeeForm.addEventListener('submit', async event => {
    event.preventDefault();
    addEmployeeError.textContent = '';
    const submitButton = addEmployeeForm.querySelector('[type="submit"]');
    const data = new FormData(addEmployeeForm);
    const password = data.get('password');
    const confirmation = data.get('confirmPassword');
    if (typeof password !== 'string' || password.length < 8 || password.length > 16) {
      addEmployeeError.textContent = 'รหัสผ่านต้องมีความยาว 8–16 ตัวอักษร';
      return;
    }
    if (password !== confirmation) {
      addEmployeeError.textContent = 'รหัสผ่านทั้งสองช่องไม่ตรงกัน';
      return;
    }
    submitButton.disabled = true;
    try {
      const result = await request('createEmployee', {
        firstName: data.get('firstName'),
        lastName: data.get('lastName'),
        username: data.get('username'),
        displayName: `${String(data.get('firstName') || '').trim()} ${String(data.get('lastName') || '').trim()}`.trim(),
        email: data.get('email'),
        role: data.get('role'),
        password
      });
      closeAddEmployeeDialog();
      staffMessage.textContent = result.message;
      await loadUsers();
    } catch (error) {
      addEmployeeError.textContent = error.message || 'เพิ่มพนักงานไม่สำเร็จ';
      if (error.status === 401) {
        AppAuth.logout();
        window.location.replace(`Login.html?returnTo=${encodeURIComponent('Staff.html')}`);
      }
    } finally {
      submitButton.disabled = false;
    }
  });

  searchInput.addEventListener('input', renderUsers);
  roleFilter.addEventListener('change', renderUsers);
  permissionRole.addEventListener('change', renderPermissionEditor);
  savePermissionsButton.addEventListener('click', saveRolePermissions);
  siteUpdateForm.addEventListener('submit', async event => {
    event.preventDefault();
    siteUpdateMessage.textContent = '';
    if (!await AppDialogs.confirm(
      'เมื่อเผยแพร่แล้ว ผู้ใช้งานจะเห็นประกาศนี้ในกระดิ่งแจ้งเตือน',
      { title: 'ยืนยันเผยแพร่ประกาศ', confirmText: 'เผยแพร่ประกาศ' }
    )) return;

    publishSiteUpdateButton.disabled = true;
    try {
      const data = new FormData(siteUpdateForm);
      const result = await SiteUpdates.publish({
        title: data.get('title'),
        summary: data.get('summary')
      });
      siteUpdateForm.reset();
      siteUpdateMessage.textContent = result.message;
    } catch (error) {
      siteUpdateMessage.textContent = error.message || 'เผยแพร่ประกาศไม่สำเร็จ';
      if (error.status === 401) {
        AppAuth.logout();
        window.location.replace(`Login.html?returnTo=${encodeURIComponent('Staff.html')}`);
      }
    } finally {
      publishSiteUpdateButton.disabled = false;
    }
  });
  await Promise.all([
    loadUsers(),
    canManageRoles ? loadRolePermissions() : Promise.resolve()
  ]);
});
