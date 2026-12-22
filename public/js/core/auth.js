/* กติกาการเข้าสู่ระบบของแอป */
const currentUserKey = 'install_current_user';
const protectedPages = new Set([
  '/install',
  '/services',
  '/work',
  '/install/new',
  '/report',
  '/staff',
  '/services.html',
  '/Work.html',
  '/Report.html',
  '/Staff.html'
]);

// อ่านข้อมูลผู้ใช้ที่แคชไว้ใน Browser Storage
function normalizeUser(user) {
  return user && typeof user === 'object'
    ? { ...user, userId: user.userId || user.id }
    : null;
}

function getCurrentUser() {
  const user = normalizeUser(AppStorage.readSession(currentUserKey) || AppStorage.read(currentUserKey));
  return user && user.email ? user : null;
}

// บันทึกผู้ใช้ปัจจุบันและเลือกว่าจะจำข้อมูลข้าม session หรือไม่
function setCurrentUser(user, remember = AppStorage.read(`${currentUserKey}_remember`, false)) {
  user = normalizeUser(user);
  AppStorage.removeSession(currentUserKey);
  if (remember) {
    AppStorage.write(currentUserKey, user);
    AppStorage.write(`${currentUserKey}_remember`, true);
    return;
  }

  AppStorage.remove(currentUserKey);
  AppStorage.remove(`${currentUserKey}_remember`);
  AppStorage.writeSession(currentUserKey, user);
}

// แจ้ง API ให้ออกจากระบบแล้วล้างข้อมูล session ฝั่งหน้าเว็บ
function logout() {
  AppStorage.removeSession(currentUserKey);
  AppStorage.remove(currentUserKey);
  AppStorage.remove(`${currentUserKey}_remember`);
}

// อ่าน session จาก server โดยไม่ถือว่า cache เป็นหลักฐานการเข้าสู่ระบบ
async function getServerSession() {
  const response = await fetch('/api/auth/session', { credentials: 'same-origin' });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error('เซิร์ฟเวอร์ส่งข้อมูล session ไม่ถูกต้อง');
  }

  if (response.status === 401) {
    logout();
    const error = new Error(result.error || 'กรุณาเข้าสู่ระบบใหม่');
    error.status = 401;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(result.error || 'ตรวจสอบ session ไม่สำเร็จ');
    error.status = response.status;
    throw error;
  }
  if (!result.user) logout();
  return result;
}

// ส่งผู้ใช้ที่ยังไม่เข้าสู่ระบบกลับไปหน้า Login เมื่อเปิดหน้าที่ป้องกัน
async function requireProtectedPage() {
  const pathname = window.location.pathname;
  if (!protectedPages.has(pathname)) return true;

  try {
    const result = await getServerSession();
    if (!result.user) {
      const returnTo = `${pathname}${window.location.search}${window.location.hash}`;
      window.location.replace(`/login?returnTo=${encodeURIComponent(returnTo)}`);
      return false;
    }
    setCurrentUser(result.user);
    return true;
  } catch (error) {
    if (error && error.status === 401) {
      const returnTo = `${pathname}${window.location.search}${window.location.hash}`;
      window.location.replace(`/login?returnTo=${encodeURIComponent(returnTo)}`);
      return false;
    }
    let message = document.getElementById('authError');
    if (!message) {
      message = document.createElement('p');
      message.id = 'authError';
      message.className = 'alert alert-danger';
      message.setAttribute('role', 'alert');
      document.body.prepend(message);
    }
    message.textContent = error instanceof Error ? error.message : 'ตรวจสอบ session ไม่สำเร็จ กรุณาลองใหม่';
    return false;
  }
}

// เลือกหน้าปลายทางหลังเข้าสู่ระบบจาก URL ที่ร้องขอไว้
function getLoginDestination() {
  const requestedPage = new URLSearchParams(window.location.search).get('returnTo');
  if (!requestedPage) return '/install';
  try {
    const destination = new URL(requestedPage, window.location.origin);
    if (destination.origin === window.location.origin && protectedPages.has(destination.pathname)) {
      return `${destination.pathname}${destination.search}${destination.hash}`;
    }
  } catch {
    return '/install';
  }
  return '/install';
}

const AppAuth = {
  getCurrentUser,
  getServerSession,
  setCurrentUser,
  logout,
  requireProtectedPage,
  getLoginDestination
};
window.AppAuth = AppAuth;
