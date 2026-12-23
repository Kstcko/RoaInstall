(function (root) {
  'use strict';

  const DEFAULT_PROFILE_AVATAR = '/images/blank-profile.PNG';

  const pageDefinitions = {
    dashboard: { title: 'Dashboard', path: '/install' },
    jobs: { title: 'งานทั้งหมด', path: '/services' },
    report: { title: 'รายงาน', path: '/report' },
    staff: { title: 'จัดการผู้ใช้', path: '/staff' },
    profile: { title: 'โปรไฟล์', path: '/profile' },
    work: { title: 'เพิ่มงาน', path: '/install/new' }
  };

  function getPage(pathname) {
    if (pathname === '/install') return 'dashboard';
    if (pathname === '/services' || pathname === '/services.html') return 'jobs';
    if (pathname === '/report' || pathname === '/Report.html') return 'report';
    if (pathname === '/staff' || pathname === '/Staff.html') return 'staff';
    if (pathname === '/profile' || pathname === '/Profile.html') return 'profile';
    return 'work';
  }

  function getRoleLabel(role) {
    return ({
      admin: 'Admin',
      store: 'Store',
      user: 'User',
      head_technician: 'หัวหน้าช่าง',
      technician: 'ช่างเทคนิค',
      intern: 'นักศึกษาฝึกงาน'
    })[role] || '';
  }

  function setAvatar(image, avatarUrl) {
    const source = typeof avatarUrl === 'string' && avatarUrl.trim()
      ? avatarUrl
      : DEFAULT_PROFILE_AVATAR;
    let showingDefault = source === DEFAULT_PROFILE_AVATAR;

    image.hidden = false;
    image.onerror = () => {
      if (showingDefault) {
        image.onerror = null;
        image.hidden = true;
        return;
      }
      showingDefault = true;
      image.src = DEFAULT_PROFILE_AVATAR;
    };
    image.src = source;
  }

  function getNavigation(permissions) {
    const granted = permissions || {};
    return [
      { key: 'dashboard', title: pageDefinitions.dashboard.title, path: pageDefinitions.dashboard.path, permission: 'dashboard.view' },
      { key: 'jobs', title: pageDefinitions.jobs.title, path: pageDefinitions.jobs.path, permission: 'jobs.view' },
      { key: 'staff', title: pageDefinitions.staff.title, path: pageDefinitions.staff.path, permission: 'users.manage' },
      { key: 'profile', title: pageDefinitions.profile.title, path: pageDefinitions.profile.path }
    ].filter(item => !item.permission || granted[item.permission] === true);
  }

  function createLink(document, item, activePage) {
    const link = document.createElement('a');
    link.href = item.path;
    link.dataset.pageLink = item.key;
    link.className = item.key === activePage ? 'app-shell-link active' : 'app-shell-link';
    if (item.key === activePage) link.setAttribute('aria-current', 'page');

    const icon = document.createElement('i');
    icon.className = `bi ${item.icon}`;
    icon.setAttribute('aria-hidden', 'true');
    link.append(icon, document.createTextNode(item.title));
    return link;
  }

  function getBreadcrumbs(page, permissions) {
    const crumbs = [];
    if (page === 'jobs' || page === 'work' || page === 'report' || page === 'staff' || page === 'profile') {
      if (permissions['dashboard.view']) crumbs.push({ title: 'Dashboard', path: '/install' });
    }
    if (page === 'work' && permissions['jobs.view']) {
      crumbs.push({ title: 'งานทั้งหมด', path: '/services' });
    }
    return crumbs;
  }

  function showError(error) {
    const message = error instanceof Error ? error.message : 'โหลดเมนูระบบไม่สำเร็จ';
    let alert = document.getElementById('appShellError');
    if (!alert) {
      alert = document.createElement('p');
      alert.id = 'appShellError';
      alert.className = 'app-shell-error';
      alert.setAttribute('role', 'alert');
      document.body.prepend(alert);
    }
    alert.textContent = `เมนูระบบโหลดไม่สำเร็จ: ${message}`;
  }

  async function mount() {
    const response = await root.AppApi.tasks('permissions');
    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error('เซิร์ฟเวอร์ส่งข้อมูลสิทธิ์ไม่ถูกต้อง');
    }
    if (!response.ok || !result || !result.permissions || typeof result.permissions !== 'object') {
      throw new Error(result.message || 'ตรวจสอบสิทธิ์เมนูไม่สำเร็จ');
    }
    document.querySelectorAll('[data-app-permission]').forEach(element => {
      element.hidden = result.permissions[element.dataset.appPermission] !== true;
    });

    const page = getPage(root.location.pathname);
    const pageMain = document.querySelector('.s-layout > .s-main') || document.querySelector('body > main');
    if (!pageMain) throw new Error('ไม่พบพื้นที่เนื้อหาหลักของหน้า');
    if (!pageMain.id) pageMain.id = 'appPageContent';

    const pageTitle = page === 'work'
      ? document.getElementById('formTitle')?.textContent.trim() || pageDefinitions.work.title
      : pageDefinitions[page].title;
    document.title = `${pageTitle} | Install`;
    const shell = document.createElement('div');
    shell.className = 'app-shell';
    const skipLink = document.createElement('a');
    skipLink.className = 'app-shell-skip-link';
    skipLink.href = `#${pageMain.id}`;
    skipLink.textContent = 'ข้ามไปเนื้อหาหลัก';

    const sidebar = document.createElement('aside');
    sidebar.className = 'app-shell-sidebar';
    sidebar.setAttribute('aria-label', 'แถบนำทางหลัก');
    const brand = document.createElement('a');
    brand.className = 'app-shell-brand';
    brand.href = '/install';
    brand.textContent = 'Install';
    const brandCaption = document.createElement('small');
    brandCaption.textContent = 'ระบบจัดการงาน';
    brand.append(brandCaption);
    const nav = document.createElement('nav');
    nav.className = 'app-shell-nav';
    nav.setAttribute('aria-label', 'เมนูหลัก');
    const navItems = getNavigation(result.permissions);
    const activePage = page === 'work' ? 'jobs' : page;
    const icons = {
      dashboard: 'bi-speedometer2',
      jobs: 'bi-list-check',
      report: 'bi-file-earmark-text',
      staff: 'bi-people',
      profile: 'bi-person-circle'
    };
    navItems.forEach(item => {
      item.icon = icons[item.key];
      nav.append(createLink(document, item, activePage));
    });
    sidebar.append(brand, nav);

    const content = document.createElement('div');
    content.className = 'app-shell-content';
    const header = document.createElement('header');
    header.className = 'app-shell-header';
    const heading = document.createElement('div');
    const breadcrumbs = document.createElement('nav');
    breadcrumbs.className = 'app-shell-breadcrumbs';
    breadcrumbs.setAttribute('aria-label', 'เส้นทางนำทาง');
    getBreadcrumbs(page, result.permissions).forEach(item => {
      const link = document.createElement('a');
      link.href = item.path;
      link.textContent = item.title;
      breadcrumbs.append(link, document.createTextNode(' / '));
    });
    const title = document.createElement('h1');
    title.id = 'appShellTitle';
    title.textContent = pageTitle;
    heading.append(breadcrumbs, title);

    const user = root.AppAuth.getCurrentUser();
    const userLink = document.createElement('a');
    userLink.className = 'app-shell-account';
    userLink.href = '/profile';
    const accountDetails = document.createElement('span');
    const accountName = document.createElement('strong');
    accountName.className = 'notranslate';
    accountName.setAttribute('translate', 'no');
    accountName.textContent = `${user?.firstName || ''} ${user?.lastName || ''}`.trim() || 'ผู้ใช้งาน';
    const avatar = document.createElement('img');
    avatar.alt = '';
    setAvatar(avatar, user?.avatar);
    const accountRole = document.createElement('small');
    accountRole.className = 'app-shell-account-role notranslate';
    accountRole.setAttribute('translate', 'no');
    accountRole.textContent = getRoleLabel(user?.role);
    accountDetails.append(accountName, accountRole);
    userLink.append(avatar, accountDetails);
    header.append(heading, userLink);

    pageMain.classList.add('app-shell-page-content');
    pageMain.querySelectorAll('h1').forEach(element => { element.hidden = true; });
    const legacyLayout = document.querySelector('.s-layout');
    if (legacyLayout) legacyLayout.remove();
    else pageMain.remove();
    content.append(header, pageMain);
    shell.append(skipLink, sidebar, content);
    document.body.classList.add('app-shell-page');
    document.body.prepend(shell);
  }

  function setTitle(value) {
    const title = document.getElementById('appShellTitle');
    if (title && value) {
      title.textContent = value;
      document.title = `${value} | Install`;
    }
  }

  root.AppShell = { getNavigation, getRoleLabel, mount, setAvatar, setTitle, showError };
})(window);
