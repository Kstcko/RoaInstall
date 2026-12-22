// ตรวจ token ใน URL แล้วผูกฟอร์มตั้งรหัสผ่านใหม่
document.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('resetPasswordForm');
  const message = document.getElementById('resetPasswordMessage');
  const token = new URLSearchParams(window.location.search).get('token') || '';
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    message.textContent = 'ลิงก์ตั้งรหัสผ่านไม่ถูกต้องหรือหมดอายุแล้ว';
    message.classList.add('show');
    form.querySelector('[type="submit"]').disabled = true;
    return;
  }

  // ตรวจรหัสผ่านสองช่องก่อนส่ง token และรหัสผ่านไปยัง API
  form.addEventListener('submit', async event => {
    event.preventDefault();
    message.textContent = '';
    message.classList.remove('show');
    const password = document.getElementById('newPassword').value;
    const confirmation = document.getElementById('confirmPassword').value;
    if (password.length < 8 || password.length > 16) {
      message.textContent = 'รหัสผ่านต้องมีความยาว 8–16 ตัวอักษร';
      message.classList.add('show');
      return;
    }
    if (password !== confirmation) {
      message.textContent = 'รหัสผ่านทั้งสองช่องไม่ตรงกัน';
      message.classList.add('show');
      return;
    }

    const submitButton = form.querySelector('[type="submit"]');
    submitButton.disabled = true;
    try {
      const response = await AppApi.users('resetPassword', { token, password });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || result.error || 'ตั้งรหัสผ่านใหม่ไม่สำเร็จ');
      window.location.replace(`Login.html?passwordReset=success`);
    } catch (error) {
      message.textContent = error.message || 'เชื่อมต่อระบบไม่ได้ กรุณาลองใหม่';
      message.classList.add('show');
      submitButton.disabled = false;
    }
  });
});
