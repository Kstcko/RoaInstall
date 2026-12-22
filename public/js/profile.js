// โหลดโปรไฟล์และผูกการแก้ไขข้อมูลเมื่อหน้าเว็บพร้อม
document.addEventListener('DOMContentLoaded', async () => {
  const roleLabels = {
    admin: 'Admin',
    store: 'Store',
    user: 'User',
    head_technician: 'หัวหน้าช่าง',
    technician: 'ช่าง',
    intern: 'นักศึกษาฝึกงาน',
  };
  const profileInfo = document.getElementById('profileInfo');
  const profileMessage = document.getElementById('profileMessage');
  const loginButton = document.getElementById('loginButton');
  const logoutButton = document.getElementById('logoutButton');
  const profileForm = document.getElementById('profileForm');
  const passwordForm = document.getElementById('profilePasswordForm');
  const editProfileButton = document.getElementById('editProfileButton');
  const profilePhotoControl = document.getElementById('profilePhotoControl');
  const imageInput = document.getElementById('profileImageInput');
  const staffManagementLink = document.getElementById('staffManagementLink');
  let currentUser = null;

  // ส่งคำขอเกี่ยวกับบัญชีผู้ใช้ไปยัง Users API
  const request = async (action, data = {}) => {
    const response = await AppApi.users(action, data);
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(result.message || result.error || 'ดำเนินการไม่สำเร็จ');
      error.status = response.status;
      throw error;
    }
    return result;
  };

  // แสดงหน้าสถานะเมื่อไม่มี session ที่ใช้งานได้
  const showSignedOut = message => {
    profileMessage.textContent = message;
    profileMessage.classList.add('p-login');
    profileInfo.hidden = true;
    profilePhotoControl.hidden = true;
    imageInput.hidden = true;
    loginButton.hidden = false;
    logoutButton.hidden = true;
    staffManagementLink.hidden = true;
  };

  const showSessionError = message => {
    profileMessage.textContent = message;
    profileMessage.classList.remove('p-login');
    profileInfo.hidden = true;
    profilePhotoControl.hidden = true;
    imageInput.hidden = true;
    loginButton.hidden = true;
    logoutButton.hidden = true;
    staffManagementLink.hidden = true;
  };

  // ปรับรูปแบบกรอบภาพโปรไฟล์ตามค่าที่บันทึกไว้
  const updateAvatarStyle = style => {
    const photoControl = document.getElementById('profilePhotoControl');
    photoControl.classList.remove('p-round', 'p-frame');
    if (style === 'rounded') photoControl.classList.add('p-round');
    if (style === 'frame') photoControl.classList.add('p-frame');
  };

  // เติมข้อมูลผู้ใช้ลงหน้าและปรับปุ่มตาม Role
  const displayUser = user => {
    currentUser = user;
    AppAuth.setCurrentUser(user);
    const isIntern = user.role === 'intern';

    const fullName = `${user.firstName || ''} ${user.lastName || ''}`.trim() || 'ผู้ใช้งาน';
    document.getElementById('profileName').textContent = fullName;
    document.getElementById('profileEmail').textContent = user.email || '-';
    document.getElementById('profilePhone').textContent = user.phone || '-';
    document.getElementById('profileRole').textContent = roleLabels[user.role] || 'ยังไม่ได้กำหนด';
    document.getElementById('profileImage').src = user.avatar || 'https://i.pravatar.cc/128?img=12';
    document.getElementById('profileImage').alt = `รูปโปรไฟล์ของ ${fullName}`;
    updateAvatarStyle(user.avatarStyle || 'circle');

    profileMessage.textContent = '';
    profileMessage.classList.remove('p-login');
    profileInfo.hidden = false;
    profilePhotoControl.hidden = false;
    imageInput.hidden = false;
    loginButton.hidden = true;
    logoutButton.hidden = false;
    editProfileButton.hidden = isIntern;
    profilePhotoControl.hidden = isIntern;
    imageInput.hidden = isIntern;
    profileForm.hidden = true;
    passwordForm.hidden = isIntern;
    staffManagementLink.hidden = user.role !== 'admin';
  };

  // เติมช่องแก้ไขด้วยชื่อปัจจุบันก่อนเปิดฟอร์ม
  const setProfileFormValues = () => {
    document.getElementById('displayNameInput').value = currentUser.displayName || currentUser.firstName || '';
    document.getElementById('emailInput').value = currentUser.email || '';
    document.getElementById('phoneInput').value = currentUser.phone || '';
    document.getElementById('currentProfilePasswordInput').value = '';
  };

  try {
    const session = await AppAuth.getServerSession();
    if (!session.user) {
      showSignedOut('กรุณาเข้าสู่ระบบเพื่อดูโปรไฟล์');
      return;
    }
    displayUser(session.user);
    try {
      await AppShell.mount();
    } catch (error) {
      AppShell.showError(error);
    }
  } catch (error) {
    if (error && error.status === 401) {
      AppAuth.logout();
      showSignedOut('กรุณาเข้าสู่ระบบเพื่อดูโปรไฟล์');
      return;
    }
    showSessionError(error && error.status
      ? error.message || 'ตรวจสอบ session ไม่สำเร็จ กรุณาลองใหม่'
      : 'ไม่สามารถเชื่อมต่อเพื่อตรวจสอบ session ได้ กรุณาตรวจสอบเครือข่ายแล้วลองใหม่');
    return;
  }

  editProfileButton.addEventListener('click', () => {
    if (currentUser?.role === 'intern') return;
    setProfileFormValues();
    profileForm.hidden = false;
    editProfileButton.hidden = true;
    document.getElementById('displayNameInput').focus();
  });

  document.getElementById('cancelProfileButton').addEventListener('click', () => {
    profileForm.hidden = true;
    editProfileButton.hidden = false;
    document.getElementById('currentProfilePasswordInput').value = '';
  });

  profileForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (currentUser?.role === 'intern') {
      profileMessage.textContent = 'Intern สามารถดูข้อมูลโปรไฟล์ได้อย่างเดียว';
      return;
    }
    if (!profileForm.reportValidity()) return;
    if (!await AppDialogs.confirm('ยืนยันบันทึกข้อมูลโปรไฟล์หรือไม่?', {
      title: 'บันทึกข้อมูลโปรไฟล์',
      confirmText: 'บันทึก'
    })) return;

    const submitButton = document.getElementById('saveProfileButton');
    submitButton.disabled = true;
    profileMessage.textContent = 'กำลังบันทึกข้อมูลโปรไฟล์...';
    try {
      const result = await request('updateProfile', {
        displayName: document.getElementById('displayNameInput').value,
        email: document.getElementById('emailInput').value,
        phone: document.getElementById('phoneInput').value,
        currentPassword: document.getElementById('currentProfilePasswordInput').value
      });
      displayUser(result.user);
      profileForm.hidden = true;
      profileMessage.textContent = result.message;
      document.getElementById('currentProfilePasswordInput').value = '';
    } catch (error) {
      profileMessage.textContent = error.message;
    } finally {
      submitButton.disabled = false;
    }
  });

  passwordForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (currentUser?.role === 'intern') {
      profileMessage.textContent = 'Intern สามารถดูข้อมูลโปรไฟล์ได้อย่างเดียว';
      return;
    }
    const newPassword = document.getElementById('newPasswordInput').value;
    if (newPassword && (newPassword.length < 8 || newPassword.length > 16)) {
      profileMessage.textContent = 'รหัสผ่านต้องมีความยาว 8–16 ตัวอักษร';
      return;
    }
    if (!passwordForm.reportValidity()) return;

    const currentPassword = document.getElementById('currentPasswordInput').value;
    const confirmPassword = document.getElementById('confirmPasswordInput').value;
    if (newPassword !== confirmPassword) {
      profileMessage.textContent = 'รหัสผ่านใหม่และการยืนยันไม่ตรงกัน';
      return;
    }
    if (!await AppDialogs.confirm('เมื่อเปลี่ยนรหัสผ่านแล้ว ระบบจะออกจากระบบทุกอุปกรณ์ ต้องการดำเนินการหรือไม่?', {
      title: 'ยืนยันเปลี่ยนรหัสผ่าน',
      confirmText: 'เปลี่ยนรหัสผ่าน'
    })) return;

    const submitButton = document.getElementById('changePasswordButton');
    submitButton.disabled = true;
    profileMessage.textContent = 'กำลังเปลี่ยนรหัสผ่าน...';
    try {
      await request('changePassword', { currentPassword, newPassword });
      passwordForm.reset();
      AppAuth.logout();
      showSignedOut('เปลี่ยนรหัสผ่านสำเร็จ กรุณาเข้าสู่ระบบใหม่ด้วยรหัสผ่านใหม่');
    } catch (error) {
      profileMessage.textContent = error.message;
    } finally {
      submitButton.disabled = false;
    }
  });

  // ส่งภาพ avatar ใหม่ไปบันทึกแล้วอัปเดตโปรไฟล์
  const saveAvatar = async avatar => {
    const result = await request('updateAvatar', { avatar });
    displayUser(result.user);
    profileMessage.textContent = result.message;
  };

  document.getElementById('profileImageInput').addEventListener('change', async event => {
    if (currentUser?.role === 'intern') {
      event.target.value = '';
      return;
    }
    const file = event.target.files[0];
    if (!file) return;

    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
      profileMessage.textContent = 'รองรับไฟล์ PNG, JPG, WEBP หรือ GIF';
      event.target.value = '';
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      profileMessage.textContent = 'รูปภาพต้องมีขนาดไม่เกิน 2 MiB (2,097,152 bytes)';
      event.target.value = '';
      return;
    }
    if (!await AppDialogs.confirm('ยืนยันเปลี่ยนรูปโปรไฟล์หรือไม่?', {
      title: 'เปลี่ยนรูปโปรไฟล์',
      confirmText: 'เปลี่ยนรูป'
    })) {
      event.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.addEventListener('error', () => {
      profileMessage.textContent = 'อ่านไฟล์รูปภาพไม่สำเร็จ';
    });
    reader.addEventListener('load', async () => {
      profileMessage.textContent = 'กำลังบันทึกรูป...';
      try {
        await saveAvatar(String(reader.result));
      } catch (error) {
        profileMessage.textContent = error.message;
      }
    });
    reader.readAsDataURL(file);
    event.target.value = '';
  });

  logoutButton.addEventListener('click', async () => {
    logoutButton.disabled = true;
    try {
      await request('logout');
      AppAuth.logout();
      window.location.reload();
    } catch (error) {
      profileMessage.textContent = error.message;
      logoutButton.disabled = false;
    }
  });
});
