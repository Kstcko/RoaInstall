/* =====================================================
   NEXORA — UI Interactions (Vanilla JS)
   ===================================================== */

const buildBulkUpdateSummary = results => {
  const succeeded = results.filter(item => item.ok);
  const failed = results.filter(item => !item.ok);
  const partiallySucceeded = succeeded.length > 0 && failed.length > 0;
  return {
    message: failed.length
      ? `${partiallySucceeded ? 'บันทึกบางส่วนสำเร็จ' : 'บันทึกไม่สำเร็จ'}: ${succeeded.length} งานสำเร็จ, ${failed.length} งานล้มเหลว\nรายการที่ล้มเหลว:\n${failed.map(item => `${item.taskId}: ${item.error}`).join('\n')}`
      : `บันทึกสำเร็จทั้งหมด: ${succeeded.length} งาน`,
    title: partiallySucceeded ? 'บันทึกบางส่วน' : failed.length ? 'บันทึกไม่สำเร็จ' : 'บันทึกเรียบร้อย',
    tone: partiallySucceeded ? 'warning' : failed.length ? 'danger' : 'primary'
  };
};

function translateUiValue(value, translations) {
  return Object.keys(translations)
    .sort((first, second) => second.length - first.length)
    .reduce((text, key) => {
      if (key === 'min') {
        return text.replace(/(^|[^A-Za-z0-9_])min(?=$|[^A-Za-z0-9_])/g, (_match, prefix) => `${prefix}${translations[key]}`);
      }
      return text.split(key).join(translations[key]);
    }, String(value));
}

function formatLocalDateInput(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

document.addEventListener('DOMContentLoaded', async function () {

  window.AppDashboard?.applyPageMode(document, window.location.pathname);
  if (!await AppAuth.requireProtectedPage()) return;
  try {
    await AppShell.mount();
  } catch (error) {
    AppShell.showError(error);
  }

  // ผูกส่วนบัญชีผู้ใช้กับข้อมูลจาก session และปุ่มหน้าเว็บ
  const setupAccount = () => {
    const accountName = document.getElementById('accountName');
    const accountRole = document.getElementById('accountRole');
    const accountImage = document.getElementById('accountImage');
    const user = AppAuth.getCurrentUser();
    if (!user || !accountName || !accountRole || !accountImage) return;

    const name = `${user.firstName || ''} ${user.lastName || ''}`.trim() || 'ผู้ใช้งาน';
    accountName.textContent = name;
    accountRole.textContent = AppShell.getRoleLabel(user.role) || 'ดูโปรไฟล์';
    accountRole.classList.add('notranslate');
    accountRole.setAttribute('translate', 'no');
    AppShell.setAvatar(accountImage, user.avatar);
    accountImage.alt = `รูปโปรไฟล์ของ ${name}`;
  };

  const dashboardUser = AppAuth.getCurrentUser();
  const dashboardApi = window.AppDashboard;
  if (window.location.pathname === '/install' && window.location.hash === '#trash') {
    window.location.replace('/services#trash');
    return;
  }
  const updateDashboardNavigation = () => {
    if (!dashboardApi) return;
    const currentPage = window.location.pathname === '/install' ? 'dashboard' : 'jobs';
    const navigation = dashboardApi.getNavigation(dashboardUser?.role, {
      'jobs.view': TaskStore.hasPermission('jobs.view'),
      'tasks.create': TaskStore.hasPermission('tasks.create'),
      'users.manage': TaskStore.hasPermission('users.manage'),
      'trash.view': TaskStore.hasPermission('trash.view')
    });
    document.querySelectorAll('[data-dashboard-menu]').forEach(link => {
      const roleNames = (link.dataset.dashboardRole || '').split(',').filter(Boolean);
      const roleAllowed = roleNames.length === 0 || roleNames.includes(dashboardUser?.role);
      const pageAllowed = !link.dataset.pageSection || link.dataset.pageSection === currentPage;
      link.hidden = !pageAllowed || !roleAllowed || navigation[link.dataset.dashboardMenu] !== true;
    });
    document.querySelectorAll('[data-role-filter]').forEach(option => {
      const roles = option.dataset.roleFilter.split(',');
      option.hidden = !TaskStore.hasPermission('jobs.view') || !roles.includes(dashboardUser?.role);
    });
    const addTaskButton = document.querySelector('.s-tools .s-add');
    if (addTaskButton) addTaskButton.hidden = !navigation.create;
  };

  const renderDashboard = tasks => {
    const chart = document.getElementById('statusChart');
    if (!chart || !dashboardApi) return;
    const summarySection = document.getElementById('dashboardSummary');
    const recentTasks = document.getElementById('dashboardRecentTaskList');
    const summary = summarySection ? dashboardApi.renderSummaryCards(summarySection, tasks) : null;
    if (recentTasks) {
      if (!summary) {
        recentTasks.innerHTML = '<tr><td colspan="4" class="s-table-empty" role="alert">ไม่สามารถสรุปรายการ SO ได้</td></tr>';
      } else {
        const latestTasks = dashboardApi.getRecentTasks(tasks, 5);
        recentTasks.innerHTML = latestTasks.length ? latestTasks.map(task => `
          <tr data-task-row="${escapeText(task.id)}">
            <td><button class="s-job-number" type="button" data-view-task="${escapeText(task.id)}" aria-label="เปิดรายละเอียด SO ${escapeText(task.taskId || task.id)}">${escapeText(task.taskId || task.id)}</button></td>
            <td>${escapeText(task.date || '-')}</td>
            <td>${escapeText(task.dueAt || '-')}</td>
            <td><span class="s-job-status status-${escapeText(task.status)}">${escapeText(statusNames[task.status])}</span></td>
          </tr>
        `).join('') : '<tr><td colspan="4" class="s-table-empty">ยังไม่มี SO</td></tr>';
      }
    }
    dashboardApi.renderStatusChart(chart, tasks);
    chart.setAttribute('aria-busy', 'false');
  };

  const showDashboardError = (message = 'โหลดข้อมูล SO ไม่สำเร็จ จึงไม่สามารถคำนวณสัดส่วนได้') => {
    const chart = document.getElementById('statusChart');
    if (chart) {
      if (dashboardApi) {
        dashboardApi.renderStatusChartError(chart, message);
      } else {
        const message = chart.querySelector('#statusChartMessage');
        if (message) message.textContent = 'Dashboard ไม่สามารถโหลดข้อมูลได้ กรุณาลองใหม่';
      }
      chart.setAttribute('aria-busy', 'false');
    }
    const summary = document.getElementById('dashboardSummary');
    if (summary && dashboardApi) dashboardApi.renderSummaryError(summary, message);
    const recentTasks = document.getElementById('dashboardRecentTaskList');
    if (recentTasks) {
      recentTasks.innerHTML = `<tr><td colspan="4" class="s-table-empty" role="alert">${escapeText(message)}</td></tr>`;
    }
  };

  document.documentElement.lang = 'th';
  if (!document.body.classList.contains('s-page') && !document.body.classList.contains('work-page')) {
    document.title = 'Rayong OA | ระบบจัดการงานและบริการ';
  }
  const description = document.querySelector('meta[name="description"]');
  if (description) description.content = 'Rayong OA and Service ระบบจัดการงานและบริการสำหรับองค์กร';

  const thaiTranslations = {
    'Get Started': 'เริ่มต้นใช้งาน', 'Home': 'หน้าแรก', 'About Us': 'เกี่ยวกับเรา',
    'About': 'เกี่ยวกับเรา', 'Services': 'บริการ', 'Portfolio': 'ผลงาน', 'Blog': 'บทความ',
    'Pricing': 'ราคา', 'Contact Us': 'ติดต่อเรา', 'Contact': 'ติดต่อเรา',
    'Learn more': 'เรียนรู้เพิ่มเติม', 'Start a Project': 'เริ่มโครงการ',
    'Explore Services': 'ดูบริการทั้งหมด', 'View all services': 'ดูบริการทั้งหมด',
    'More About Us': 'เกี่ยวกับเราเพิ่มเติม', 'Book a Call': 'นัดหมายการพูดคุย',
    'Send Message': 'ส่งข้อความ', 'Subscribe': 'สมัครรับข่าวสาร', 'Search': 'ค้นหา',
    'Product Strategy': 'กลยุทธ์ผลิตภัณฑ์', 'UI/UX Design': 'การออกแบบ UI/UX',
    'Web Development': 'การพัฒนาเว็บไซต์', 'Cloud & DevOps': 'คลาวด์และ DevOps',
    'Growth Marketing': 'การตลาดเพื่อการเติบโต', 'Design': 'ออกแบบ', 'Development': 'การพัฒนา',
    'Engineering': 'วิศวกรรม', 'Branding': 'การสร้างแบรนด์', 'Strategy': 'กลยุทธ์',
    'Growth': 'การเติบโต', 'Company': 'บริษัท', 'Careers': 'ร่วมงานกับเรา',
    'Trusted by 480+ growing companies': 'ได้รับความไว้วางใจจากบริษัทที่กำลังเติบโตกว่า 480 แห่ง',
    'What we do': 'สิ่งที่เราทำ', 'Why Nexora': 'ทำไมต้อง Nexora', 'How we work': 'วิธีการทำงานของเรา',
    'Our Services': 'บริการของเรา', 'Our Portfolio': 'ผลงานของเรา', 'Our story': 'เรื่องราวของเรา',
    'Leadership': 'ทีมผู้นำ', 'Client feedback': 'เสียงจากลูกค้า', 'Selected work': 'ผลงานที่คัดสรร',
    'View full portfolio': 'ดูผลงานทั้งหมด', 'Client Success Lead': 'หัวหน้าฝ่ายดูแลความสำเร็จลูกค้า',
    'Head of Design': 'หัวหน้าฝ่ายออกแบบ', 'Head of Engineering': 'หัวหน้าฝ่ายวิศวกรรม',
    'Get In Touch': 'ติดต่อเรา', 'Send a message': 'ส่งข้อความ', 'Tell us about your project': 'เล่าเกี่ยวกับโครงการของคุณ',
    'Full Name': 'ชื่อ-นามสกุล', 'Work Email': 'อีเมลสำหรับทำงาน', 'Estimated Budget': 'งบประมาณโดยประมาณ',
    'Select a range': 'เลือกช่วงงบประมาณ', 'Service Needed': 'บริการที่ต้องการ', 'Select a service': 'เลือกบริการ',
    'Something else': 'อื่น ๆ', 'Project Details': 'รายละเอียดโครงการ', 'Office Hours': 'เวลาทำการ',
    'Categories': 'หมวดหมู่', 'Popular Tags': 'แท็กยอดนิยม', 'Subscribe to our newsletter': 'สมัครรับจดหมายข่าว',
    'Stay in the loop': 'ติดตามข่าวสาร', 'Privacy Policy': 'นโยบายความเป็นส่วนตัว',
    'Terms of Service': 'ข้อกำหนดการให้บริการ', 'Previous': 'ก่อนหน้า', 'Next': 'ถัดไป',
    'Most Popular': 'ยอดนิยม', 'Monthly': 'รายเดือน', 'Yearly': 'รายปี', 'Save 15%': 'ประหยัด 15%',
    'Starter': 'เริ่มต้น', 'Enterprise': 'องค์กร', 'Compare plans': 'เปรียบเทียบแพ็กเกจ',
    'Feature': 'คุณสมบัติ', 'Frequently asked questions': 'คำถามที่พบบ่อย', 'Pricing FAQs': 'คำถามที่พบบ่อยเรื่องราคา',
    'The challenge': 'โจทย์ที่พบ', 'Our approach': 'แนวทางของเรา', 'The result': 'ผลลัพธ์',
    'Results at a glance': 'ผลลัพธ์โดยสรุป', 'Tech & Tools': 'เทคโนโลยีและเครื่องมือ',
    'Live': 'กำลังทำงาน', 'Conversions': 'อัตราเปลี่ยนเป็นลูกค้า', 'Active Users': 'ผู้ใช้งานที่ใช้งานอยู่',
    'Project Delivered': 'ส่งมอบโครงการแล้ว', 'On time, every time': 'ตรงเวลาทุกครั้ง',
    'Search articles...': 'ค้นหาบทความ...', 'Your email': 'อีเมลของคุณ', 'Sending...': 'กำลังส่ง...',
    'Message sent ✓': 'ส่งข้อความแล้ว ✓', 'Toggle navigation': 'เปิดหรือปิดเมนูนำทาง', 'Back to top': 'กลับไปด้านบน',
    'Company News': 'ข่าวบริษัท', 'min read': 'นาทีในการอ่าน', 'min': 'นาที'
  };

  const translate = value => translateUiValue(value, thaiTranslations);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode);
  textNodes.forEach(node => {
    if (!node.parentElement?.closest('[translate="no"], .notranslate')) {
      node.nodeValue = translate(node.nodeValue);
    }
  });
  document.querySelectorAll('[placeholder], [aria-label], [alt], [title]').forEach(element => {
    ['placeholder', 'aria-label', 'alt', 'title'].forEach(attribute => {
      if (element.hasAttribute(attribute)) element.setAttribute(attribute, translate(element.getAttribute(attribute)));
    });
  });

  /* แถบนำทางติดด้านบนเมื่อเลื่อนหน้า */
  const navbar = document.querySelector('.i-top');
  const handleScroll = () => {
    if (window.scrollY > 40) {
      navbar?.classList.add('scrolled');
    } else {
      navbar?.classList.remove('scrolled');
    }
  };
  window.addEventListener('scroll', handleScroll);
  handleScroll();

  /* เปิดและปิดเมนูบนหน้าจอมือถือ */
  const toggler = document.querySelector('.i-menu');
  const navCollapse = document.getElementById('mainNav');

  if (toggler && navCollapse) {
    navCollapse.addEventListener('show.bs.collapse', () => toggler.classList.add('active'));
    navCollapse.addEventListener('hide.bs.collapse', () => toggler.classList.remove('active'));

    // ปิดเมนูหลังจากเลือกเมนูบนมือถือ
    navCollapse.querySelectorAll('.nav-link').forEach(link => {
      link.addEventListener('click', () => {
        if (navCollapse.classList.contains('show')) {
          bootstrap.Collapse.getOrCreateInstance(navCollapse).hide();
        }
      });
    });
  }

  /* เลื่อนหน้าแบบนุ่มนวลเมื่อกดลิงก์ภายในหน้า */
  document.querySelectorAll('a[href^="#"]').forEach(anchor => {
    anchor.addEventListener('click', function (e) {
      const targetId = this.getAttribute('href');
      if (targetId.length > 1) {
        const target = document.querySelector(targetId);
        if (target) {
          e.preventDefault();
          const offset = 90;
          const top = target.getBoundingClientRect().top + window.pageYOffset - offset;
          window.scrollTo({ top, behavior: 'smooth' });
        }
      }
    });
  });

  /* แสดงเนื้อหาเมื่อเลื่อนมาถึงส่วนที่กำหนด */
  const revealEls = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window && revealEls.length) {
    const observer = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });

    revealEls.forEach((el, i) => {
      el.style.transitionDelay = `${(i % 4) * 0.08}s`;
      observer.observe(el);
    });
  } else {
    revealEls.forEach(el => el.classList.add('is-visible'));
  }

  /* ปุ่มเลื่อนกลับไปด้านบน */
  const backToTop = document.querySelector('.top-button');
  if (backToTop) {
    window.addEventListener('scroll', () => {
      backToTop.classList.toggle('show', window.scrollY > 400);
    });
    backToTop.addEventListener('click', () => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  /* ตรวจสอบข้อมูลในฟอร์ม */
  document.querySelectorAll('.needs-validation').forEach(form => {
    form.addEventListener('submit', function (e) {
      if (!form.checkValidity()) {
        e.preventDefault();
        e.stopPropagation();
      } else {
        e.preventDefault();
        const btn = form.querySelector('button[type="submit"]');
        if (btn) {
          const original = btn.innerHTML;
          btn.innerHTML = 'กำลังส่ง...';
          btn.disabled = true;
          setTimeout(() => {
            btn.innerHTML = 'ส่งข้อความแล้ว ✓';
            setTimeout(() => {
              btn.innerHTML = original;
              btn.disabled = false;
              form.reset();
              form.classList.remove('was-validated');
            }, 2200);
          }, 1000);
        }
      }
      form.classList.add('was-validated');
    }, false);
  });

  /* ทำเครื่องหมายเมนูของหน้าปัจจุบัน */
  const currentPage = window.location.pathname.split('/').pop() || 'login';
  document.querySelectorAll('.i-top .nav-link').forEach(link => {
    const href = link.getAttribute('href');
    if (href === currentPage) {
      link.classList.add('active');
    }
  });

  /* จัดการข้อมูลงานผ่าน TaskStore */
  let tasksCache = [];
  // โหลดงานใหม่จาก API แล้วแทนที่ค่า cache
  const refreshTasks = async () => {
    try {
      tasksCache = await TaskStore.getAll();
      return tasksCache;
    } catch (error) {
      tasksCache = [];
      throw error;
    }
  };

  // แสดงข้อผิดพลาดในตารางหรือกล่องข้อความของหน้า
  const showTaskError = error => {
    const taskList = document.getElementById('taskList');
    if (taskList) {
      taskList.innerHTML = `<tr><td colspan="4" class="text-danger" role="alert">${escapeText(error.message || 'โหลดรายการงานไม่สำเร็จ')}</td></tr>`;
    } else {
      AppDialogs.alert(error.message || 'ดำเนินการกับรายการงานไม่สำเร็จ', {
        title: 'ดำเนินการไม่สำเร็จ',
        tone: 'danger'
      });
    }
  };

  // เข้ารหัสอักขระพิเศษก่อนใส่ข้อความลง HTML
  const escapeText = value => String(value).replace(/[&<>'"]/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;'
  }[character]));

  const statusNames = {
    waiting: 'รอดำเนินการ',
    progress: 'กำลังดำเนินการ',
    done: 'เสร็จแล้ว'
  };

  // สร้างตัวเลือกสถานะตาม transition ที่ API อนุญาตเท่านั้น
  const statusOptions = currentStatus => dashboardApi?.getStatusOptions(currentStatus) || '';

  // แปลงเวลาของการแจ้งเตือนให้อ่านง่ายตาม locale ไทย
  const notificationDate = value => {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? ''
      : date.toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' });
  };

  let loadingNotifications = false;
  // โหลดการแจ้งเตือนจากงานและประกาศเว็บไซต์
  const loadNotifications = async () => {
    const list = document.getElementById('notificationList');
    const badge = document.getElementById('notificationBadge');
    if (!list || loadingNotifications) return;

    loadingNotifications = true;
    try {
      const [result, siteUpdateResult] = await Promise.all([
        TaskStore.getNotifications(),
        SiteUpdates.getAll()
      ]);
      if (badge) {
        const unreadCount = result.unreadCount + siteUpdateResult.unreadCount;
        badge.hidden = unreadCount === 0;
        badge.textContent = unreadCount > 99 ? '99+' : String(unreadCount);
      }
      list.replaceChildren();
      const notifications = [
        ...result.notifications.map(notification => ({ ...notification, source: 'task' })),
        ...siteUpdateResult.updates.map(update => ({
          id: update.id,
          source: 'site-update',
          title: update.title,
          message: update.summary,
          changes: update.changes,
          isRead: update.isRead,
          createdAt: update.createdAt
        }))
      ].sort((first, second) => new Date(second.createdAt).getTime() - new Date(first.createdAt).getTime());
      if (notifications.length === 0) {
        const empty = document.createElement('p');
        empty.className = 's-notify-empty';
        empty.textContent = 'ยังไม่มีการแจ้งเตือน';
        list.append(empty);
        return;
      }

      notifications.forEach(notification => {
        const item = document.createElement('button');
        item.className = 's-notify-item';
        item.type = 'button';
        item.classList.toggle('unread', !notification.isRead);
        if (notification.source === 'site-update') {
          item.dataset.siteUpdateId = notification.id;
        } else {
          item.dataset.notificationId = notification.id;
        }
        const title = document.createElement('strong');
        title.textContent = notification.title;
        const message = document.createElement('span');
        message.textContent = notification.message;
        const createdAt = document.createElement('small');
        createdAt.textContent = notificationDate(notification.createdAt);
        item.append(title, message, createdAt);
        if (notification.source === 'site-update' && notification.changes.length > 0) {
          const actionLabels = { added: 'เพิ่ม', updated: 'ปรับปรุง', removed: 'นำออก' };
          const changes = document.createElement('span');
          changes.className = 's-notify-changes';
          changes.textContent = `ส่วนที่เปลี่ยน: ${notification.changes.map(change => {
            const action = actionLabels[change.action] || 'เปลี่ยนแปลง';
            const count = Number(change.count) > 1 ? ` ${change.count} ไฟล์` : '';
            return `${action} ${change.area}${count}`;
          }).join(' · ')}`;
          item.insertBefore(changes, createdAt);
        }
        list.append(item);
      });
    } catch (error) {
      const message = document.createElement('p');
      message.className = 's-notify-error';
      message.textContent = error.message || 'โหลดการแจ้งเตือนไม่สำเร็จ';
      list.replaceChildren(message);
    } finally {
      loadingNotifications = false;
    }
  };

  // คืนวันที่ใช้อ้างอิงเมื่องานไม่มีวันที่แจ้ง ให้ใช้ createdAt แทน
  const getTaskDate = task => task.date ? new Date(`${task.date}T00:00:00`) : new Date(task.createdAt || Date.now());

  let taskFilter = 'all';
  const taskFilterHashes = {
    waiting: '#today',
    progress: '#in-progress',
    done: '#done',
    created: '#created',
    unassigned: '#unassigned',
    assigned: '#assigned'
  };
  let taskSearchQuery = '';
  let sortOrder = 'newest';
  let taskPage = 1;
  const tasksPerPage = 10;
  let techniciansCache;
  let assistantsCache;
  let selectionMode = false;
  const selectedTaskIds = new Set();

  const updateSelectionModeButton = () => {
    const button = document.getElementById('toggleTaskSelection');
    if (!button) return;
    button.textContent = selectionMode ? 'ยกเลิกเลือกงาน' : 'เลือกหลายรายการ';
    button.setAttribute('aria-pressed', String(selectionMode));
  };

  const toggleTaskSelection = id => {
    if (selectedTaskIds.has(id)) {
      selectedTaskIds.delete(id);
    } else if (selectedTaskIds.size >= 100) {
      AppDialogs.alert('เลือกจัดการได้ครั้งละไม่เกิน 100 งาน', {
        title: 'เลือกงานครบจำนวนสูงสุดแล้ว',
        tone: 'warning'
      });
      return;
    } else {
      selectedTaskIds.add(id);
    }
    showTasks();
  };

  const setupTaskRowInteractions = () => {
    const selectionModeButton = document.getElementById('toggleTaskSelection');
    selectionModeButton?.addEventListener('click', () => {
      selectionMode = !selectionMode;
      if (!selectionMode) selectedTaskIds.clear();
      updateSelectionModeButton();
      showTasks();
    });

    ['taskList', 'dashboardRecentTaskList'].forEach(id => {
      const taskList = document.getElementById(id);
      if (!taskList) return;
      taskList.addEventListener('click', event => {
        const target = event.target;
        const row = target.closest('[data-task-row]');
        if (!row) return;
        if (id === 'taskList' && selectionMode) {
          event.preventDefault();
          event.stopPropagation();
          toggleTaskSelection(row.dataset.taskRow);
          return;
        }
        if (target.closest('button, input, select, textarea, a')) return;
        row.querySelector('[data-view-task]')?.click();
      });
    });
  };

  // โหลดและ cache รายชื่อช่างผู้รับผิดชอบ
  const getTechnicians = async () => {
    if (!techniciansCache) techniciansCache = await TaskStore.getTechnicians();
    return techniciansCache;
  };

  // โหลดและ cache รายชื่อช่างผู้ช่วย
  const getAssistants = async () => {
    if (!assistantsCache) assistantsCache = await TaskStore.getAssistants();
    return assistantsCache;
  };

  // ผูกการเลือกงานหลายรายการ การแก้ไขแบบกลุ่ม และการลบ
  const setupBulkEdit = () => {
    const dialog = document.getElementById('bulkEditDialog');
    const form = document.getElementById('bulkEditForm');
    const rows = document.getElementById('bulkEditRows');
    const errorMessage = document.getElementById('bulkEditError');
    const selectionActions = document.getElementById('selectionActions');
    const openButton = document.getElementById('openBulkEdit');
    const deleteButton = document.getElementById('deleteSelectedTasks');
    const clearButton = document.getElementById('clearTaskSelection');
    const cancelButton = document.getElementById('cancelBulkEdit');
    const closeButton = document.getElementById('closeBulkEdit');
    if (!dialog || !form || !rows || !errorMessage || !selectionActions || !openButton
      || !deleteButton || !clearButton || !cancelButton || !closeButton) return;

    // ปิดหน้าต่างแก้ไขกลุ่ม ล้างสถานะ และวาดรายการใหม่
    const closeDialog = () => {
      dialog.hidden = true;
      rows.replaceChildren();
      errorMessage.textContent = '';
      form.querySelector('[type="submit"]').disabled = false;
      showTasks();
    };

    // สร้างตัวเลือกช่างและรักษาชื่อเดิมที่ไม่มีบัญชีแล้ว
    const assignmentOptions = (users, currentName, currentId, allowEmpty = true) => {
      const nameMatches = users.filter(user => user.name === currentName);
      const selected = currentId
        ? users.find(user => user.id === currentId)
        : nameMatches.length === 1 ? nameMatches[0] : null;
      const options = [`<option value="" ${allowEmpty ? '' : 'disabled'}>ไม่ระบุ</option>`];
      if (currentName && !selected) {
        options.push(`<option value="legacy" selected>${escapeText(currentName)} (เดิม)</option>`);
      }
      options.push(...users.map(user => {
        const roleLabel = user.role === 'head_technician'
          ? ' (หัวหน้าช่าง)'
          : user.role === 'intern' ? ' (Intern)' : ' (ช่างเทคนิค)';
        return `<option value="${escapeText(user.id)}" ${selected?.id === user.id ? 'selected' : ''}>${escapeText(user.name)}${roleLabel}</option>`;
      }));
      return options.join('');
    };

    const canAssign = TaskStore.hasPermission('tasks.assign');

    // โหลดข้อมูลประกอบและแสดงงานที่เลือกในหน้าต่างแก้ไขกลุ่ม
    const openDialog = async () => {
      if (!selectedTaskIds.size) return;

      openButton.disabled = true;
      errorMessage.textContent = '';
      try {
        const [technicians, assistants] = await Promise.all([
          canAssign ? getTechnicians() : Promise.resolve([]),
          canAssign ? getAssistants() : Promise.resolve([])
        ]);
        const selectedTasks = tasksCache.filter(task => selectedTaskIds.has(String(task.id)));
        if (selectedTasks.length !== selectedTaskIds.size) {
          throw new Error('โหลดข้อมูลงานที่เลือกไม่ครบ กรุณาลองใหม่');
        }
        rows.innerHTML = selectedTasks.map(task => {
          const currentDepartment = String(task.department || '');
          return `
            <tr data-bulk-task-id="${escapeText(task.id)}">
              <td>
                ${escapeText(task.taskId || task.id)}
                ${window.TaskDetailsUI?.renderAction(task) || ''}
              </td>
              <td>${escapeText(currentDepartment || '-')}</td>
              <td><textarea data-bulk-field="detail" maxlength="65535" required aria-label="รายละเอียดงาน ${escapeText(task.taskId || task.id)}">${escapeText(task.detail || '')}</textarea></td>
              <td><textarea data-bulk-field="assetIdentifiers" aria-label="Serial Number ${escapeText(task.taskId || task.id)}">${escapeText(Array.isArray(task.items) && task.items.length
                ? task.items.map(item => item.serialNumber || '').filter(Boolean).join('\n')
                : task.assetIdentifier || '')}</textarea></td>
              <td><input data-bulk-field="date" type="date" value="${escapeText(task.date || '')}" required aria-label="วันที่แจ้งงาน ${escapeText(task.taskId || task.id)}"></td>
              <td><input data-bulk-field="dueAt" type="date" min="${escapeText(task.date || '')}" value="${escapeText(task.dueAt || '')}" aria-label="วันที่จัดส่งงาน ${escapeText(task.taskId || task.id)}"></td>
              <td>${canAssign ? `<select data-bulk-field="technicianId" aria-label="ช่างผู้รับผิดชอบ ${escapeText(task.taskId || task.id)}">
                ${assignmentOptions(technicians, task.technician || '', task.technicianId, false)}
              </select>` : escapeText(task.technician || 'รอมอบหมายช่างผู้รับผิดชอบหลัก')}</td>
              <td>${canAssign ? `<select data-bulk-field="assistantId" aria-label="ช่างช่วยเหลือ ${escapeText(task.taskId || task.id)}">
                ${assignmentOptions(assistants, task.installationAssistant || '')}
              </select>` : escapeText(task.installationAssistant || '-')}</td>
              <td>${escapeText(statusNames[task.status] || statusNames.waiting)}</td>
            </tr>
          `;
        }).join('');
        rows.querySelectorAll('[data-bulk-field="date"]').forEach(openedAtInput => {
          openedAtInput.addEventListener('change', () => {
            const dueAtInput = openedAtInput.closest('tr').querySelector('[data-bulk-field="dueAt"]');
            dueAtInput.min = openedAtInput.value;
          });
        });
        document.getElementById('bulkEditDescription').textContent =
          `เลือกไว้ ${selectedTasks.length} งาน แก้แต่ละแถวได้ แล้วบันทึกทีละรายการ`;
        dialog.hidden = false;
        rows.querySelector('[data-bulk-field="detail"]')?.focus();
      } catch (error) {
        errorMessage.textContent = error.message || 'เปิดรายการแก้ไขไม่สำเร็จ';
        dialog.hidden = false;
      } finally {
        openButton.disabled = selectedTaskIds.size === 0;
      }
    };

    openButton.addEventListener('click', openDialog);
    deleteButton.addEventListener('click', async () => {
      const ids = [...selectedTaskIds];
      if (!ids.length) return;
      if (!await AppDialogs.confirm(`ยืนยันย้ายงานที่เลือก ${ids.length} รายการไปถังขยะหรือไม่? กู้คืนได้ภายใน 30 วัน`, {
        title: 'ย้ายงานไปถังขยะ',
        confirmText: `ย้าย ${ids.length} งาน`,
        tone: 'danger'
      })) return;

      deleteButton.disabled = true;
      try {
        await TaskStore.bulkDelete(ids);
        selectedTaskIds.clear();
        selectionMode = false;
        updateSelectionModeButton();
        await showTasks();
        await loadNotifications();
      } catch (error) {
        await AppDialogs.alert(error.message || 'ลบงานที่เลือกไม่สำเร็จ', {
          title: 'ลบงานไม่สำเร็จ',
          tone: 'danger'
        });
      } finally {
        deleteButton.disabled = false;
      }
    });
    clearButton.addEventListener('click', () => {
      selectedTaskIds.clear();
      selectionMode = false;
      updateSelectionModeButton();
      showTasks();
    });
    cancelButton.addEventListener('click', closeDialog);
    closeButton.addEventListener('click', closeDialog);
    dialog.addEventListener('click', event => {
      if (event.target === dialog) closeDialog();
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !dialog.hidden) closeDialog();
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      errorMessage.textContent = '';
      if (!form.reportValidity()) return;
      const updates = [...rows.querySelectorAll('[data-bulk-task-id]')].map(row => {
        const value = field => row.querySelector(`[data-bulk-field="${field}"]`).value;
        const technicianId = canAssign ? value('technicianId') : '';
        const assistantId = canAssign ? value('assistantId') : '';
        const assetIdentifiers = value('assetIdentifiers').split(/\r?\n/).map(identifier => identifier.trim()).filter(Boolean);
        return {
          id: row.dataset.bulkTaskId,
          taskId: tasksCache.find(task => String(task.id) === row.dataset.bulkTaskId)?.taskId || row.dataset.bulkTaskId,
          detail: value('detail'),
          assetIdentifier: assetIdentifiers[0] || '',
          assetIdentifiers,
          date: value('date'),
          dueAt: value('dueAt'),
          ...(canAssign ? {
            ...(technicianId === 'legacy' || !technicianId ? {} : { technicianId }),
            ...(assistantId === 'legacy' ? {} : { assistantId })
          } : {}),
        };
      });
      if (!await AppDialogs.confirm(`ยืนยันบันทึกการแก้ไข ${updates.length} งานหรือไม่? ระบบบันทึกทีละงาน หากเกิดข้อผิดพลาด งานก่อนหน้าอาจบันทึกแล้ว`, {
        title: 'ยืนยันแก้ไขหลายงาน',
        confirmText: 'เริ่มบันทึก'
      })) return;

      const submitButton = form.querySelector('[type="submit"]');
      submitButton.disabled = true;
      let result;
      try {
        result = await TaskStore.bulkUpdate(updates);
      } catch (error) {
        errorMessage.textContent = `${error.message || 'บันทึกงานไม่สำเร็จ กรุณาตรวจสอบข้อมูล'} งานก่อนหน้าบางรายการอาจบันทึกแล้ว`;
        submitButton.disabled = false;
        return;
      }

      const summary = buildBulkUpdateSummary(result.results);
      const hasFailures = result.results.some(item => !item.ok);
      selectedTaskIds.clear();
      selectionMode = false;
      updateSelectionModeButton();
      dialog.hidden = true;
      rows.replaceChildren();
      submitButton.disabled = false;
      try {
        await showTasks();
        await loadNotifications();
      } catch (error) {
        await AppDialogs.alert(`${summary.message}\n\nโหลดข้อมูลล่าสุดไม่สำเร็จ: ${error.message || 'กรุณาโหลดหน้าใหม่'}`, {
          title: hasFailures ? summary.title : 'บันทึกสำเร็จ แต่โหลดข้อมูลไม่สำเร็จ',
          tone: hasFailures ? summary.tone : 'danger'
        });
        return;
      }
      await AppDialogs.alert(summary.message, {
        title: summary.title,
        tone: summary.tone
      });
    });
  };

  // ผูกตัวค้นหา ตัวเรียง การแจ้งเตือน และปุ่มส่งออกรายงาน
  const setupInstallControls = () => {
    const alertButton = document.getElementById('alertButton');
    const alertPanel = document.getElementById('alertPanel');
    const exportButton = document.getElementById('exportReport');
    const markAllButton = document.getElementById('markAllNotificationsRead');
    const searchForm = document.getElementById('taskSearchForm');
    const searchInput = document.getElementById('taskSearchInput');
    searchForm?.addEventListener('submit', event => {
      event.preventDefault();
      taskSearchQuery = searchInput.value.trim().toLocaleLowerCase();
      taskPage = 1;
      showTasks();
    });
    document.getElementById('sortFilter')?.addEventListener('change', event => {
      sortOrder = event.target.value;
      taskPage = 1;
      showTasks();
    });
    alertButton?.addEventListener('click', () => {
      if (alertPanel) {
        alertPanel.hidden = !alertPanel.hidden;
        if (!alertPanel.hidden) loadNotifications();
      }
    });
    markAllButton?.addEventListener('click', async () => {
      markAllButton.disabled = true;
      try {
        await Promise.all([
          TaskStore.markNotificationsRead(),
          SiteUpdates.markAllRead()
        ]);
        await loadNotifications();
      } catch (error) {
        showTaskError(error);
      } finally {
        markAllButton.disabled = false;
      }
    });
    document.getElementById('notificationList')?.addEventListener('click', async event => {
      const item = event.target.closest('[data-notification-id], [data-site-update-id]');
      if (!item || item.classList.contains('unread') === false) return;
      item.disabled = true;
      try {
        if (item.dataset.siteUpdateId) {
          await SiteUpdates.markRead(item.dataset.siteUpdateId);
        } else {
          await TaskStore.markNotificationsRead(item.dataset.notificationId);
        }
        await loadNotifications();
      } catch (error) {
        showTaskError(error);
        item.disabled = false;
      }
    });
    exportButton?.addEventListener('click', exportReport);

  };

  // สร้างไฟล์รายงานงานติดตั้งและเริ่มดาวน์โหลดให้ผู้ใช้
  const exportReport = async () => {
    let tasks;
    try {
      tasks = await refreshTasks();
    } catch (error) {
      showTaskError(error);
      return;
    }
    const headers = ['เลขที่งาน', 'Serial Number', 'ผู้ที่แจ้ง', 'รายละเอียดงาน', 'วันที่แจ้ง', 'วันที่จัดส่ง', 'ช่างที่รับผิดชอบ', 'ช่างที่ช่วยเหลือ', 'สถานะ'];
    const rows = tasks.map(task => [
      task.taskId || task.id,
      task.assetIdentifier || '',
      task.department,
      task.detail,
      task.date,
      task.dueAt || '',
      task.technician || '',
      task.installationAssistant || '',
      statusNames[task.status] || ''
    ]);
    const reportHtml = `<!DOCTYPE html>
      <html lang="th">
      <head>
        <meta charset="UTF-8">
        <style>
          body { font-family: Tahoma, Arial, sans-serif; color: #243247; }
          table { width: 100%; border-collapse: collapse; }
          th, td { border: 1px solid #d5deeb; padding: 8px; vertical-align: top; mso-number-format: "\\@"; }
          .report-title { color: #ffffff; background: #174ea6; font-size: 16pt; font-weight: bold; text-align: left; }
          .report-meta { color: #52647a; background: #eef4fc; font-size: 10pt; }
          .column-header th { color: #ffffff; background: #2866b2; font-weight: bold; text-align: center; }
          .column-0 { width: 110px; white-space: nowrap; }
          .column-1 { width: 130px; }
          .column-2 { width: 150px; }
          .column-3 { width: 320px; white-space: normal; }
          .column-4, .column-5 { width: 110px; text-align: center; }
          .column-6, .column-7 { width: 160px; }
          .column-8 { width: 120px; text-align: center; }
          .data-row:nth-child(even) td { background: #f3f7fc; }
          .empty-report { color: #667085; font-style: italic; }
        </style>
      </head>
      <body>
        <table>
          <tr><th class="report-title" colspan="${headers.length}">รายงานสรุปงานติดตั้ง</th></tr>
          <tr><td class="report-meta" colspan="${headers.length}">ส่งออกเมื่อ ${escapeText(new Date().toLocaleString('th-TH'))} • ทั้งหมด ${tasks.length} งาน</td></tr>
          <tr class="column-header">${headers.map((header, index) => `<th class="column-${index}">${escapeText(header)}</th>`).join('')}</tr>
          ${rows.length
            ? rows.map((row, rowIndex) => `<tr class="data-row">${row.map((value, index) => `<td class="column-${index}" style="background-color: ${rowIndex % 2 ? '#f3f7fc' : '#ffffff'};">${escapeText(value ?? '')}</td>`).join('')}</tr>`).join('')
            : `<tr><td class="empty-report" colspan="${headers.length}">ยังไม่มีข้อมูลงาน</td></tr>`}
        </table>
      </body>
      </html>`;
    const blob = new Blob([`\uFEFF${reportHtml}`], { type: 'application/vnd.ms-excel;charset=utf-8;' });
    const link = document.createElement('a');
    const reportUrl = URL.createObjectURL(blob);
    link.href = reportUrl;
    link.download = `install-report-${new Date().toISOString().slice(0, 10)}.xls`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(reportUrl), 1000);
  };

  // สลับการแสดงผลระหว่างรายการงานและถังขยะ
  const setTaskView = showTrash => {
    const activeView = document.getElementById('activeTasksView');
    const trashView = document.getElementById('trashView');
    const searchForm = document.getElementById('taskSearchForm');
    const trashLink = document.getElementById('trashLink');
    if (activeView) activeView.hidden = showTrash;
    if (trashView) trashView.hidden = !showTrash;
    if (searchForm) searchForm.hidden = showTrash;
    if (trashLink) trashLink.classList.toggle('active', showTrash);
    AppShell.setTitle(showTrash ? 'ถังขยะ' : 'งานทั้งหมด');
  };

  // จัดรูปแบบวันเวลาของงานที่อยู่ในถังขยะ
  const formatTrashDate = value => {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? '-'
      : date.toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' });
  };

  // โหลดและแสดงงานในถังขยะพร้อมวันหมดอายุและปุ่มกู้คืน
  const loadTrash = async () => {
    const list = document.getElementById('trashTaskList');
    const summary = document.getElementById('trashSummary');
    const count = document.getElementById('trashCount');
    if (!list) return;

    try {
      const tasks = await TaskStore.getTrash();
      list.innerHTML = tasks.length
        ? tasks.map(task => `
            <tr>
              <td>${escapeText(task.taskId || task.id)}</td>
              <td>${escapeText(task.department || '-')}</td>
              <td>${escapeText(task.detail || '-')}</td>
              <td>${escapeText(formatTrashDate(task.deletedAt))}</td>
              <td>${escapeText(formatTrashDate(task.expiresAt))}</td>
              <td>
                <button class="s-restore" type="button" data-restore-task="${escapeText(task.id)}"><i class="bi bi-arrow-counterclockwise"></i> กู้คืน</button>
                ${TaskStore.hasPermission('trash.permanent_delete') && task.permanentDeleteAllowed
                  ? `<button class="s-restore" type="button" data-permanent-delete-task="${escapeText(task.id)}"><i class="bi bi-trash3"></i> ลบถาวร</button>`
                  : ''}
              </td>
            </tr>
          `).join('')
        : '<tr><td colspan="6" class="s-trash-empty">ไม่มีงานในถังขยะ</td></tr>';
      if (summary) summary.textContent = `มีงานในถังขยะ ${tasks.length} รายการ • ลบถาวรได้หลังครบ 30 วัน`;
      if (count) {
        count.textContent = String(tasks.length);
        count.hidden = tasks.length === 0;
      }
    } catch (error) {
      list.innerHTML = `<tr><td colspan="6" class="text-danger">${escapeText(error.message || 'โหลดถังขยะไม่สำเร็จ')}</td></tr>`;
      if (summary) summary.textContent = error.message || 'โหลดถังขยะไม่สำเร็จ';
    }
  };

  // ผูกลิงก์เปิดถังขยะ ปุ่มย้อนกลับ และปุ่มกู้คืนงาน
  const setupTrashView = () => {
    const trashLink = document.getElementById('trashLink');
    const backButton = document.getElementById('backToTasks');
    const trashList = document.getElementById('trashTaskList');
    if (!trashLink || !backButton || !trashList) return;

    trashLink.addEventListener('click', event => {
      event.preventDefault();
      selectedTaskIds.clear();
      history.replaceState(null, '', '/services#trash');
      setTaskView(true);
      loadTrash();
    });
    backButton.addEventListener('click', () => {
      history.replaceState(null, '', `/services${taskFilterHashes[taskFilter] || ''}`);
      setTaskView(false);
      showTasks();
    });
    trashList.addEventListener('click', async event => {
      const permanentDeleteButton = event.target.closest('[data-permanent-delete-task]');
      if (permanentDeleteButton) {
        const jobId = permanentDeleteButton.dataset.permanentDeleteTask;
        if (!await AppDialogs.confirm('การลบถาวรไม่สามารถกู้คืนได้ ต้องการดำเนินการหรือไม่?', {
          title: 'ยืนยันลบงานถาวร',
          tone: 'danger',
          confirmText: 'ลบถาวร'
        })) return;
        permanentDeleteButton.disabled = true;
        try {
          await TaskStore.permanentDelete(jobId);
          await loadTrash();
        } catch (error) {
          await AppDialogs.alert(error.message || 'ลบงานถาวรไม่สำเร็จ', {
            title: 'ลบงานถาวรไม่สำเร็จ',
            tone: 'danger'
          });
          permanentDeleteButton.disabled = false;
        }
        return;
      }
      const button = event.target.closest('[data-restore-task]');
      if (!button) return;
      button.disabled = true;
      try {
        await TaskStore.restore(button.dataset.restoreTask);
        await Promise.all([loadTrash(), showTasks(), loadNotifications()]);
      } catch (error) {
        await AppDialogs.alert(error.message || 'กู้คืนงานไม่สำเร็จ', {
          title: 'กู้คืนงานไม่สำเร็จ',
          tone: 'danger'
        });
        button.disabled = false;
      }
    });
    if (window.location.hash === '#trash') {
      setTaskView(true);
      loadTrash();
    }
  };

  // ผูกตัวกรองตามสถานะและอ่านค่า filter จาก URL fragment
  const setupTaskMenu = () => {
    const filterSelect = document.getElementById('taskFilterSelect');
    if (!filterSelect) return;

    const hashFilters = {
      '#today': 'waiting',
      '#in-progress': 'progress',
      '#done': 'done',
      '#created': 'created',
      '#unassigned': 'unassigned',
      '#assigned': 'assigned'
    };
    taskFilter = hashFilters[window.location.hash] || 'all';
    filterSelect.value = taskFilter;
    if (window.location.hash === '#trash') setTaskView(true);

    filterSelect.addEventListener('change', () => {
      taskFilter = filterSelect.value;
      taskPage = 1;
      const hash = taskFilterHashes[taskFilter] || '';
      history.replaceState(null, '', `/services${hash}`);
      setTaskView(false);
      showTasks();
    });
  };

  // โหลดข้อมูล SO แล้ววาด Dashboard หรือรายการงานตาม Route
  const showTasks = async () => {
    const taskList = document.getElementById('taskList');
    if (!taskList) return;

    const isDashboard = window.location.pathname === '/install';
    let tasks;
    try {
      if (isDashboard) {
        await TaskStore.getPermissions();
        updateDashboardNavigation();
        if (!TaskStore.hasPermission('dashboard.view')) {
          showDashboardError('บัญชีนี้ไม่มีสิทธิ์ดู Dashboard');
          return;
        }
      }
      tasks = await refreshTasks();
      if (TaskStore.hasPermission('tasks.assign')) {
        await Promise.all([getTechnicians(), getAssistants()]);
      }
    } catch (error) {
      showTaskError(error);
      const errorCell = taskList.querySelector('td');
      if (errorCell) {
        errorCell.setAttribute('role', 'alert');
        const retryButton = document.createElement('button');
        retryButton.type = 'button';
        retryButton.textContent = 'ลองโหลดใหม่';
        retryButton.addEventListener('click', showTasks);
        errorCell.append(document.createTextNode(' '), retryButton);
      }
      const summary = document.getElementById('taskSummary');
      if (summary) summary.textContent = 'โหลดรายการงานไม่สำเร็จ';
      if (isDashboard) showDashboardError();
      updateDashboardNavigation();
      return;
    }
    const existingTaskIds = new Set(tasks.map(task => String(task.id)));
    const trashLink = document.getElementById('trashLink');
    if (trashLink) trashLink.hidden = !TaskStore.hasPermission('trash.view');
    const exportButton = document.getElementById('exportReport');
    if (exportButton) exportButton.hidden = !TaskStore.hasPermission('jobs.view');
    updateDashboardNavigation();
    if (isDashboard) renderDashboard(tasks);
    selectedTaskIds.forEach(id => {
      if (!existingTaskIds.has(id)) selectedTaskIds.delete(id);
    });
    let visibleTasks = dashboardApi
      ? tasks.filter(task => dashboardApi.matchesTaskFilter(task, taskFilter, dashboardUser))
      : [...tasks];
    if (taskSearchQuery) {
      visibleTasks = visibleTasks.filter(task => [
        task.taskId,
        task.department,
        task.detail,
        task.assetIdentifier,
        task.technician,
        task.installationAssistant
      ].some(value => String(value || '').toLocaleLowerCase().includes(taskSearchQuery)));
    }
    const addTaskButton = document.querySelector('.s-tools .s-add');
    if (addTaskButton) addTaskButton.hidden = !TaskStore.hasPermission('tasks.create');
    if (sortOrder === 'week' || sortOrder === 'month') {
      const days = sortOrder === 'week' ? 7 : 30;
      const startDate = new Date();
      startDate.setHours(0, 0, 0, 0);
      startDate.setDate(startDate.getDate() - days);
      visibleTasks = visibleTasks.filter(task => getTaskDate(task) >= startDate);
    }

    visibleTasks.sort((first, second) => {
      if (sortOrder === 'all') return 0;
      const firstDate = getTaskDate(first).getTime();
      const secondDate = getTaskDate(second).getTime();
      return secondDate - firstDate;
    });
    const filteredTaskCount = visibleTasks.length;
    const pageCount = Math.max(1, Math.ceil(filteredTaskCount / tasksPerPage));
    taskPage = Math.min(taskPage, pageCount);
    const pageTasks = visibleTasks.slice((taskPage - 1) * tasksPerPage, taskPage * tasksPerPage);
    taskList.innerHTML = pageTasks.length ? pageTasks.map(task => {
      const isSelected = selectedTaskIds.has(String(task.id));
      const taskNumber = escapeText(task.taskId || task.id);
      const taskNumberLabel = selectionMode
        ? `${isSelected ? 'ยกเลิกเลือก' : 'เลือก'}งาน ${taskNumber}`
        : `เปิดรายละเอียด SO ${taskNumber}`;
      return `
      <tr data-task-row="${escapeText(task.id)}" class="${isSelected ? 'is-selected' : ''}">
        <td class="s-job-number-cell">
          <button class="s-job-number" type="button" data-view-task="${escapeText(task.id)}" aria-label="${taskNumberLabel}" ${selectionMode ? `aria-pressed="${isSelected}"` : ''}>${taskNumber}</button>
        </td>
        <td>${escapeText(task.customerName || '-')}</td>
        <td>${escapeText(task.date || '-')}</td>
        <td>${escapeText(task.dueAt || '-')}</td>
      </tr>
    `;
    }).join('') : `<tr><td colspan="4" class="s-table-empty">${tasks.length ? 'ไม่พบงานตามตัวกรอง' : 'ยังไม่มี SO'}</td></tr>`;
    const selectedTaskCount = document.getElementById('selectedTaskCount');
    if (selectedTaskCount) selectedTaskCount.textContent = String(selectedTaskIds.size);
    const selectionActions = document.getElementById('selectionActions');
    const openBulkEditButton = document.getElementById('openBulkEdit');
    const deleteSelectedButton = document.getElementById('deleteSelectedTasks');
    const canEditTasks = TaskStore.hasPermission('tasks.edit');
    const canDeleteTasks = TaskStore.hasPermission('tasks.delete');
    const selectionModeButton = document.getElementById('toggleTaskSelection');
    if (selectionModeButton) selectionModeButton.hidden = !canEditTasks && !canDeleteTasks;
    updateSelectionModeButton();
    if (selectionActions) selectionActions.hidden = selectedTaskIds.size === 0 || (!canEditTasks && !canDeleteTasks);
    if (openBulkEditButton) openBulkEditButton.hidden = !canEditTasks;
    if (deleteSelectedButton) deleteSelectedButton.hidden = !canDeleteTasks;

    const total = tasks.length;
    const waiting = tasks.filter(task => task.status === 'waiting').length;
    const progress = tasks.filter(task => task.status === 'progress').length;
    const done = tasks.filter(task => task.status === 'done').length;

    const counts = document.querySelectorAll('.s-menu .count');
    [total, waiting, progress, done].forEach((number, index) => {
      if (counts[index]) counts[index].textContent = number;
    });

    const summary = document.getElementById('taskSummary');
    if (summary) {
      const firstTask = filteredTaskCount ? (taskPage - 1) * tasksPerPage + 1 : 0;
      const lastTask = Math.min(taskPage * tasksPerPage, filteredTaskCount);
      summary.textContent = `แสดง ${firstTask}-${lastTask} จาก ${filteredTaskCount} รายการ`;
    }
    const pagination = document.getElementById('taskPagination');
    if (pagination) {
      pagination.hidden = pageCount <= 1;
      const firstPage = Math.max(1, Math.min(taskPage - 2, pageCount - 4));
      const lastPage = Math.min(pageCount, firstPage + 4);
      const pageButtons = [];
      pageButtons.push(`<button type="button" data-task-page="${taskPage - 1}" aria-label="หน้าก่อนหน้า" ${taskPage === 1 ? 'disabled' : ''}>‹</button>`);
      for (let page = firstPage; page <= lastPage; page++) {
        pageButtons.push(`<button type="button" data-task-page="${page}" ${page === taskPage ? 'class="active" aria-current="page"' : ''}>${page}</button>`);
      }
      pageButtons.push(`<button type="button" data-task-page="${taskPage + 1}" aria-label="หน้าถัดไป" ${taskPage === pageCount ? 'disabled' : ''}>›</button>`);
      pagination.innerHTML = pageButtons.join('');
      pagination.querySelectorAll('[data-task-page]').forEach(button => {
        button.addEventListener('click', () => {
          const requestedPage = Number(button.dataset.taskPage);
          if (requestedPage >= 1 && requestedPage <= pageCount && requestedPage !== taskPage) {
            taskPage = requestedPage;
            showTasks();
          }
        });
      });
    }
    const alertText = document.getElementById('alertText');
    if (alertText) alertText.textContent = waiting ? `มีงานรอดำเนินการ ${waiting} รายการ` : 'ยังไม่มีการแจ้งเตือนใหม่';

    document.dispatchEvent(new window.Event('task-details-refresh'));
  };

  // ผูกการยืนยัน/ยกเลิกการเปลี่ยนสถานะกับ Task API
  const prepareStatusForm = () => {
    const dialog = document.getElementById('statusDialog');
    const form = document.getElementById('statusForm');
    const cancelButton = document.getElementById('cancelStatus');
    const errorMessage = document.getElementById('statusError');
    if (!dialog || !form || !cancelButton || !errorMessage) return;

    // ปิดกล่องสถานะ ล้างค่า และโหลดรายการปัจจุบันอีกครั้ง
    const closeDialog = () => {
      dialog.hidden = true;
      form.reset();
      errorMessage.textContent = '';
      const reauthFields = document.getElementById('statusReauthFields');
      if (reauthFields) reauthFields.hidden = true;
      showTasks();
    };

    cancelButton.addEventListener('click', closeDialog);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      errorMessage.textContent = '';
      const submitButton = form.querySelector('button[type="submit"]');
      submitButton.disabled = true;

      try {
        // เก็บชื่อผู้ใช้/รหัสผ่านเฉพาะกรณีเปลี่ยนเป็น "เสร็จแล้ว"
        const credentials = form.dataset.newStatus === 'done'
          ? {
            username: document.getElementById('statusUsername')?.value || '',
            password: document.getElementById('statusPassword')?.value || ''
          }
          : {};
        await TaskStore.updateStatus(
          form.dataset.taskId,
          form.dataset.newStatus,
          credentials
        );
        closeDialog();
      } catch (error) {
        errorMessage.textContent = error.message || 'เปลี่ยนสถานะไม่สำเร็จ กรุณาลองใหม่อีกครั้ง';
      } finally {
        submitButton.disabled = false;
      }
    });
  };

  // เตรียมฟอร์มงานโดยใช้ชื่อผู้แจ้งจากโปรไฟล์
  // เตรียมฟอร์มสร้าง/แก้ไขงาน เติมผู้แจ้งและตรวจสิทธิ์ก่อนบันทึก
  const prepareTaskForm = async () => {
    const form = document.getElementById('taskForm');
    if (!form) return;

    const editId = new URLSearchParams(window.location.search).get('edit');
    const submitButton = form.querySelector('[type="submit"]');
    const requesterName = document.getElementById('department');
    const currentUser = AppAuth.getCurrentUser();
    const profileName = `${currentUser?.firstName || ''} ${currentUser?.lastName || ''}`.trim();

    if (requesterName) {
      requesterName.value = profileName;
      if (!profileName) {
        const message = document.getElementById('taskFormMessage');
        if (message) message.textContent = 'ไม่พบชื่อในโปรไฟล์ กรุณากรอกชื่อและนามสกุลในหน้าโปรไฟล์ก่อน';
        submitButton.disabled = true;
        return;
      }
    }

    try {
      const permissions = await TaskStore.getPermissions();
      const requiredPermission = editId ? 'tasks.edit' : 'tasks.create';
      if (!permissions[requiredPermission]) {
        submitButton.disabled = true;
        const message = document.getElementById('taskFormMessage');
        if (message) message.textContent = 'Role ของคุณไม่มีสิทธิ์บันทึกงานประเภทนี้';
        return;
      }
      submitButton.hidden = false;
    } catch (error) {
      showTaskError(error);
      submitButton.disabled = true;
      return;
    }

    const dateInput = document.getElementById('date');
    const dueAtInput = document.getElementById('dueAt');
    const assetIdentifiersField = document.getElementById('assetIdentifiers');
    if (assetIdentifiersField) {
      assetIdentifiersField.addEventListener('input', () => assetIdentifiersField.setCustomValidity(''));
    }
    if (dateInput && !dateInput.value) {
      dateInput.value = formatLocalDateInput(new Date());
    }
    if (dateInput && dueAtInput) {
      let deliveryDateWasChosen = Boolean(editId || dueAtInput.value);
      if (!editId && !dueAtInput.value) dueAtInput.value = dateInput.value;
      const updateDeliveryDateMinimum = () => {
        dueAtInput.min = dateInput.value;
        if (!editId && !deliveryDateWasChosen) dueAtInput.value = dateInput.value;
      };
      dueAtInput.addEventListener('input', () => { deliveryDateWasChosen = true; });
      dueAtInput.addEventListener('change', () => { deliveryDateWasChosen = true; });
      dateInput.addEventListener('change', updateDeliveryDateMinimum);
      updateDeliveryDateMinimum();
    }

    // โหลดรายชื่อหัวหน้าช่าง/ผู้ช่วยเฉพาะผู้ที่มีสิทธิ์มอบหมาย (Head Technician)
    const technicianSelect = document.getElementById('technicianId');
    const assistantSelect = document.getElementById('assistantId');
    const assignmentFields = document.getElementById('jobAssignmentFields');
    const taskNumberField = document.getElementById('taskNumberField');
    const taskNumberInput = document.getElementById('taskId');
    const customerNameInput = document.getElementById('customerName');
    const canAssign = TaskStore.hasPermission('tasks.assign');
    if (taskNumberField && !editId) taskNumberField.classList.remove('d-none');
    if (taskNumberInput && !editId) {
      taskNumberInput.readOnly = false;
      taskNumberInput.addEventListener('input', () => {
        taskNumberInput.dataset.autoGenerated = 'false';
        taskNumberInput.setCustomValidity('');
      });
    }
    let availableAssistants = [];
    if (technicianSelect && editId) technicianSelect.required = true;
    if (!canAssign || !editId) {
      if (assignmentFields) assignmentFields.hidden = true;
    } else {
      if (assignmentFields) assignmentFields.hidden = false;
      try {
        const [technicians, assistants] = await Promise.all([getTechnicians(), getAssistants()]);
        availableAssistants = assistants;
        if (technicianSelect) {
          technicianSelect.innerHTML = '<option value="">รอมอบหมายช่างผู้รับผิดชอบหลัก</option>'
            + technicians.map(user => `<option value="${escapeText(user.id)}">${escapeText(user.name)}${user.role === 'head_technician' ? ' (หัวหน้าช่าง)' : ' (ช่างเทคนิค)'}</option>`).join('');
        }
        if (assistantSelect) {
          assistantSelect.innerHTML = '<option value="">ไม่ระบุ</option>'
            + assistants.map(user => `<option value="${escapeText(user.id)}">${escapeText(user.name)}${user.role === 'head_technician' ? ' (หัวหน้าช่าง)' : user.role === 'intern' ? ' (Intern)' : ' (ช่างเทคนิค)'}</option>`).join('');
        }
      } catch (error) {
        showTaskError(error);
        submitButton.disabled = true;
        return;
      }
    }

    if (!editId && taskNumberInput) {
      taskNumberInput.disabled = true;
      submitButton.disabled = true;
      try {
        taskNumberInput.value = await TaskStore.getNextJobNumber();
        taskNumberInput.dataset.autoGenerated = 'true';
        taskNumberInput.disabled = false;
        submitButton.disabled = false;
      } catch (error) {
        taskNumberInput.disabled = false;
        showTaskError(error);
        submitButton.disabled = true;
        return;
      }
    }

    let oldTask = null;
    if (editId) {
      submitButton.disabled = true;
      refreshTasks().then(tasks => {
        oldTask = tasks.find(task => String(task.id) === editId) || null;
        if (!oldTask) {
          showTaskError(new Error('ไม่พบรายการงานที่ต้องการแก้ไข'));
          return;
        }
        document.getElementById('formTitle').textContent = 'แก้ไขงาน';
        AppShell.setTitle('แก้ไขงาน');
        document.getElementById('saveButton').textContent = 'บันทึกการแก้ไข';
        if (taskNumberField) taskNumberField.classList.remove('d-none');
        if (taskNumberInput) taskNumberInput.readOnly = true;
        document.getElementById('taskId').value = oldTask.taskId || oldTask.id;
        if (customerNameInput) customerNameInput.value = oldTask.customerName || '';
        document.getElementById('assetIdentifiers').value = Array.isArray(oldTask.items) && oldTask.items.length
          ? oldTask.items.map(item => item.serialNumber || '').filter(Boolean).join('\n')
          : oldTask.assetIdentifier || '';
        if (requesterName) requesterName.value = oldTask.department || profileName;
        document.getElementById('date').value = oldTask.date || '';
        if (dueAtInput) {
          dueAtInput.value = oldTask.dueAt || '';
          dueAtInput.min = oldTask.date || '';
        }
        document.getElementById('detail').value = oldTask.detail || '';
        if (technicianSelect) technicianSelect.value = oldTask.technicianId || '';
        if (assistantSelect) {
          const assistantMatches = availableAssistants.filter(user => user.name === oldTask.installationAssistant);
          if (oldTask.installationAssistantId) {
            assistantSelect.value = oldTask.installationAssistantId;
          } else if (assistantMatches.length === 1) {
            assistantSelect.value = assistantMatches[0].id;
          } else if (oldTask.installationAssistant) {
            const legacyOption = document.createElement('option');
            legacyOption.value = 'legacy';
            legacyOption.textContent = `${oldTask.installationAssistant} (เดิม)`;
            assistantSelect.append(legacyOption);
            assistantSelect.value = 'legacy';
          }
        }
        submitButton.disabled = false;
      }).catch(showTaskError);
    }

    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (editId && !oldTask) return;
      submitButton.disabled = true;
      const formData = new FormData(form);
      const assetIdentifiers = String(formData.get('assetIdentifiers') || '')
        .split(/\r?\n/)
        .map(identifier => identifier.trim())
        .filter(Boolean);
      const assetIdentifiersField = document.getElementById('assetIdentifiers');
      const duplicateSerial = new Set(assetIdentifiers.map(identifier => identifier.toLowerCase())).size !== assetIdentifiers.length;
      const invalidSerial = assetIdentifiers.some(identifier => identifier.length > 100);
      if (assetIdentifiersField) {
        assetIdentifiersField.setCustomValidity(
          duplicateSerial
            ? 'Serial Number ต้องไม่ซ้ำกัน'
            : invalidSerial
              ? 'Serial Number ต้องมีความยาวไม่เกิน 100 ตัวอักษร'
              : ''
        );
        if (duplicateSerial || invalidSerial) {
          assetIdentifiersField.reportValidity();
          submitButton.disabled = false;
          return;
        }
      }
      const assistantAssignment = assistantSelect
        ? assistantSelect.value === 'legacy' ? {} : { assistantId: assistantSelect.value }
        : oldTask?.installationAssistantId ? { assistantId: oldTask.installationAssistantId } : {};
      const task = {
        id: editId,
        taskId: formData.get('taskId'),
        ...(editId ? {} : {
          autoGeneratedJobNumber: taskNumberInput?.dataset.autoGenerated === 'true',
        }),
        customerName: formData.get('customerName'),
        assetIdentifier: assetIdentifiers[0] || '',
        assetIdentifiers,
        items: oldTask?.items || [],
        itemDepartment: oldTask?.itemDepartment || '',
        department: formData.get('department'),
        detail: formData.get('detail'),
        date: formData.get('date'),
        dueAt: formData.get('dueAt'),
        owner: oldTask?.owner || oldTask?.assignee || '',
        installationAssistant: oldTask?.installationAssistant || '',
        // ส่งข้อมูลมอบหมายเฉพาะเมื่อมีสิทธิ์ (Head Technician) เท่านั้น
        ...(editId && canAssign ? {
          technicianId: technicianSelect ? technicianSelect.value : (oldTask?.technicianId || ''),
          ...assistantAssignment
        } : {}),
        priority: oldTask?.priority || 'medium',
        createdAt: oldTask?.createdAt || new Date().toISOString()
      };

      if (editId && !await AppDialogs.confirm('ยืนยันบันทึกการแก้ไขงานนี้หรือไม่?', {
        title: 'ยืนยันแก้ไขงาน',
        confirmText: 'บันทึกการแก้ไข'
      })) {
        submitButton.disabled = false;
        return;
      }

      try {
        if (editId) {
          await TaskStore.update(task);
        } else {
          const created = await TaskStore.create(task);
          await AppDialogs.alert(`สร้าง SO ${created.jobNumber} เรียบร้อยแล้ว`, {
            title: 'สร้างใบงานสำเร็จ'
          });
        }
        // The legacy page uses Next rewrites and has no Next router context.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.assign('/services');
      } catch (error) {
        showTaskError(error);
        submitButton.disabled = false;
      }
    });
  };

  const setupStatusHistory = () => {
    const dialog = document.getElementById('statusHistoryDialog');
    const message = document.getElementById('statusHistoryMessage');
    const list = document.getElementById('statusHistoryList');
    const closeButton = document.getElementById('closeStatusHistory');
    const detailsDialog = document.getElementById('taskDetailsDialog');
    if (!dialog || !message || !list || !closeButton) return;

    let returnFocus;
    const closeDialog = () => {
      dialog.hidden = true;
      if (detailsDialog && returnFocus) detailsDialog.hidden = false;
      returnFocus?.focus();
      returnFocus = null;
    };
    closeButton.addEventListener('click', closeDialog);
    dialog.addEventListener('click', event => {
      if (event.target === dialog) closeDialog();
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !dialog.hidden) closeDialog();
    });
    document.addEventListener('click', async event => {
      const button = event.target.closest('[data-job-history]');
      if (!button) return;
      const jobId = button.dataset.jobHistory;
      const task = tasksCache.find(item => String(item.id) === String(jobId));
      const jobNumber = task?.taskId || jobId;
      returnFocus = button;
      if (detailsDialog && !detailsDialog.hidden) detailsDialog.hidden = true;
      dialog.hidden = false;
      document.getElementById('statusHistoryTitle').textContent = `ประวัติสถานะงาน ${jobNumber}`;
      message.textContent = 'กำลังโหลดประวัติ...';
      list.replaceChildren();
      button.disabled = true;
      try {
        const history = await TaskStore.getStatusHistory(jobId);
        if (!history.length) {
          message.textContent = 'ยังไม่มีประวัติสถานะของงานนี้';
          return;
        }
        message.textContent = '';
        list.innerHTML = history.map(entry => {
          const nextStatus = statusNames[entry.newStatus] || entry.newStatus || 'ไม่ทราบ';
          const transition = entry.oldStatus
            ? `${statusNames[entry.oldStatus] || entry.oldStatus} → ${nextStatus}`
            : `${nextStatus} (สร้างงาน)`;
          const rawChangedAt = entry.changedAt;
          const timestamp = typeof rawChangedAt === 'string' && !/[zZ]|[+-]\d{2}:\d{2}$/.test(rawChangedAt)
            ? `${rawChangedAt.replace(' ', 'T')}Z`
            : rawChangedAt;
          const changedAt = new Date(timestamp);
          const dateText = Number.isNaN(changedAt.getTime()) ? '-' : changedAt.toLocaleString('th-TH');
          return `<li><strong>${escapeText(transition)}</strong><span>${escapeText(entry.changedBy || 'ไม่ทราบผู้ใช้')} • ${escapeText(dateText)}</span>${entry.reauthenticated ? '<small>ยืนยันตัวตนแล้ว</small>' : ''}</li>`;
        }).join('');
      } catch (error) {
        message.textContent = error.message || 'โหลดประวัติสถานะไม่สำเร็จ';
      } finally {
        button.disabled = false;
      }
    });
  };

  const setupItemProgress = () => {
    if (!document.getElementById('itemProgressDialog')) return;
    if (!window.ItemProgressUI) throw new Error('ไม่สามารถโหลด UI สำหรับ Progress ได้');
    window.ItemProgressUI.setup({ onItemStatusUpdated: showTasks });
  };

  const setupTaskDetails = () => {
    const dialog = document.getElementById('taskDetailsDialog');
    const content = document.getElementById('taskDetailsContent');
    if (!dialog || !content) return;
    if (!window.TaskDetailsUI) throw new Error('ไม่สามารถโหลด UI รายละเอียด SO ได้');
    window.TaskDetailsUI.setup({
      getTask: id => tasksCache.find(task => String(task.id) === String(id)),
      renderActions: task => {
        const actions = [];

        if (TaskStore.hasPermission('tasks.assign')) {
          const technicians = techniciansCache || [];
          const assistants = assistantsCache || [];
          const technicianMatches = technicians.filter(user => user.name === task.technician);
          const currentTechnician = technicians.find(user => user.id === task.technicianId)
            || (!task.technicianId && technicianMatches.length === 1 ? technicianMatches[0] : null);
          const assistantMatches = assistants.filter(user => user.name === task.installationAssistant);
          const currentAssistant = assistantMatches.length === 1 ? assistantMatches[0] : null;
          const technicianValue = currentTechnician?.id || (task.technician ? 'legacy' : '');
          const assistantValue = currentAssistant?.id || (task.installationAssistant ? 'legacy' : '');
          actions.push(`
            <label class="s-detail-assignment">ช่างผู้รับผิดชอบหลัก
              <select class="technician-select" data-technician-id="${escapeText(task.id)}" data-previous-value="${escapeText(technicianValue)}" aria-label="เลือกช่างที่รับผิดชอบสำหรับ SO ${escapeText(task.taskId || task.id)}">
                <option value="" disabled ${!technicianValue ? 'selected' : ''}>รอมอบหมายช่างผู้รับผิดชอบหลัก</option>
                ${task.technician && !currentTechnician ? `<option value="legacy" selected>${escapeText(task.technician)} (เดิม)</option>` : ''}
                ${technicians.map(user => `<option value="${escapeText(user.id)}" ${user.id === currentTechnician?.id ? 'selected' : ''}>${escapeText(user.name)}${user.role === 'head_technician' ? ' (หัวหน้าช่าง)' : ' (ช่างเทคนิค)'}</option>`).join('')}
              </select>
            </label>
            <label class="s-detail-assignment">ช่างช่วยเหลือ
              <select class="technician-select" data-assistant-id="${escapeText(task.id)}" data-previous-value="${escapeText(assistantValue)}" aria-label="เลือกช่างช่วยเหลือสำหรับ SO ${escapeText(task.taskId || task.id)}">
                <option value="" ${!assistantValue ? 'selected' : ''}>ไม่มีช่างช่วยเหลือ</option>
                ${task.installationAssistant && !currentAssistant ? `<option value="legacy" selected>${escapeText(task.installationAssistant)} (เดิม)</option>` : ''}
                ${assistants.map(user => `<option value="${escapeText(user.id)}" ${user.id === currentAssistant?.id ? 'selected' : ''}>${escapeText(user.name)}${user.role === 'head_technician' ? ' (หัวหน้าช่าง)' : user.role === 'intern' ? ' (Intern)' : ' (ช่างเทคนิค)'}</option>`).join('')}
              </select>
            </label>
          `);
        }
        const transitions = statusOptions(task.status);
        if (TaskStore.hasPermission('tasks.change_job_status') && transitions) {
          actions.push(`
            <label class="s-detail-assignment">เปลี่ยนสถานะ
              <select class="status ${escapeText(task.status || 'waiting')}" data-status-id="${escapeText(task.id)}" aria-label="เปลี่ยนสถานะ SO ${escapeText(task.taskId || task.id)}">
                ${transitions}
              </select>
            </label>
          `);
        }
        return actions.join('');
      },
      renderItemActions: (task, item) => {
        if (!TaskStore.hasPermission('tasks.assign')) return '';
        const technicians = techniciansCache || [];
        const assistants = assistantsCache || [];
        const mainId = item.assignedUserId || '';
        const assistantId = item.assistantUserId || '';
        const mainIsListed = technicians.some(user => user.id === mainId);
        const assistantIsListed = assistants.some(user => user.id === assistantId);
        const mainOptions = technicians.map(user =>
          `<option value="${escapeText(user.id)}" ${user.id === mainId ? 'selected' : ''}>${escapeText(user.name)}${user.role === 'head_technician' ? ' (หัวหน้าช่าง)' : ' (ช่างเทคนิค)'}</option>`
        ).join('');
        const assistantOptions = assistants.map(user =>
          `<option value="${escapeText(user.id)}" ${user.id === assistantId ? 'selected' : ''}>${escapeText(user.name)}${user.role === 'head_technician' ? ' (หัวหน้าช่าง)' : user.role === 'intern' ? ' (Intern)' : ' (ช่างเทคนิค)'}</option>`
        ).join('');
        return {
          main: `
            <select class="s-task-details-assignment-select" data-item-main-assignee="${escapeText(item.id)}" data-job-id="${escapeText(task.id)}" data-previous-value="${escapeText(mainId)}" aria-label="เลือก Main Technician สำหรับ ${escapeText(item.serialNumber || item.id)}">
              <option value="">ยังไม่มอบหมาย</option>
              ${mainId && !mainIsListed ? `<option value="${escapeText(mainId)}" selected>${escapeText(item.assignedUser || mainId)} (เดิม)</option>` : ''}
              ${mainOptions}
            </select>
          `,
          assistant: `
            <select class="s-task-details-assignment-select" data-item-assistant-assignee="${escapeText(item.id)}" data-job-id="${escapeText(task.id)}" data-previous-value="${escapeText(assistantId)}" aria-label="เลือก Assistant สำหรับ ${escapeText(item.serialNumber || item.id)}" ${!mainId ? 'disabled' : ''}>
              <option value="">ยังไม่มอบหมาย</option>
              ${assistantId && !assistantIsListed ? `<option value="${escapeText(assistantId)}" selected>${escapeText(item.assistant || assistantId)} (เดิม)</option>` : ''}
              ${assistantOptions}
            </select>
          `,
        };
      },
      canOpenReportForm: (task, item) => {
        if (task.status !== 'done' || item.status !== 'done' || !dashboardUser || dashboardUser.role === 'intern') {
          return false;
        }
        if (dashboardUser.role === 'admin') return true;

        const userId = dashboardUser.id || dashboardUser.userId;
        if (typeof userId !== 'string' || !userId) return false;
        const matchesUser = value => typeof value === 'string' && value.toLowerCase() === userId.toLowerCase();
        const isAssigned = matchesUser(item.assignedUserId) || matchesUser(item.assistantUserId);
        const isSupervisor = dashboardUser.role === 'head_technician' && matchesUser(task.technicianId);
        return isAssigned || isSupervisor;
      }
    });
    content.addEventListener('change', async event => {
      const select = event.target.closest('[data-technician-id], [data-assistant-id], [data-item-main-assignee], [data-item-assistant-assignee], [data-status-id]');
      if (!select) return;

      if (select.hasAttribute('data-status-id')) {
        const task = tasksCache.find(item => String(item.id) === String(select.dataset.statusId));
        const statusDialog = document.getElementById('statusDialog');
        const form = document.getElementById('statusForm');
        if (!statusDialog || !form) throw new Error('ไม่พบแบบฟอร์มยืนยันการเปลี่ยนสถานะ');
        const reauthFields = document.getElementById('statusReauthFields');
        if (reauthFields) {
          const needsReauth = select.value === 'done';
          reauthFields.hidden = !needsReauth;
          if (needsReauth) {
            document.getElementById('statusUsername')?.focus();
          } else {
            document.getElementById('statusUsername').value = '';
            document.getElementById('statusPassword').value = '';
          }
        }
        statusDialog.hidden = false;
        form.querySelector('[type="submit"]')?.focus();
        form.dataset.taskId = select.dataset.statusId;
        form.dataset.newStatus = select.value;
        form.dataset.oldStatus = task?.status || 'waiting';
        return;
      }

      const previousValue = select.dataset.previousValue;
      const selectedId = select.value === 'legacy' ? '' : select.value;
      if (select.hasAttribute('data-item-main-assignee') || select.hasAttribute('data-item-assistant-assignee')) {
        const task = tasksCache.find(item => String(item.id) === String(select.dataset.jobId));
        const itemId = select.dataset.itemMainAssignee || select.dataset.itemAssistantAssignee;
        const changedItem = task?.items?.find(item => String(item.id) === String(itemId));
        if (!task || !changedItem) throw new Error('ไม่พบ S/N ที่ต้องการมอบหมาย');
        const isMain = select.hasAttribute('data-item-main-assignee');
        const assignmentSelects = select.closest('.s-task-details-item').querySelectorAll(
          '[data-item-main-assignee], [data-item-assistant-assignee]',
        );
        assignmentSelects.forEach(assignmentSelect => { assignmentSelect.disabled = true; });
        try {
          const items = task.items.map(item => ({
            id: item.id,
            itemName: item.itemName,
            serialNumber: item.serialNumber,
            department: item.department,
            assignedUserId: String(item.id) === String(itemId)
              ? (isMain ? selectedId || null : item.assignedUserId || null)
              : item.assignedUserId || null,
            assistantUserId: String(item.id) === String(itemId)
              ? (isMain && !selectedId
                ? null
                : isMain ? item.assistantUserId || null : selectedId || null)
              : item.assistantUserId || null,
          }));
          await TaskStore.updateItemAssignments(task.id, items);
          await showTasks();
          await loadNotifications();
        } catch (error) {
          assignmentSelects.forEach(assignmentSelect => {
            if (assignmentSelect.hasAttribute('data-item-main-assignee')) {
              assignmentSelect.value = changedItem.assignedUserId || '';
            } else {
              assignmentSelect.value = changedItem.assistantUserId || '';
            }
            assignmentSelect.disabled = !changedItem.assignedUserId && assignmentSelect.hasAttribute('data-item-assistant-assignee');
          });
          await AppDialogs.alert(error.message || 'บันทึกการมอบหมายไม่สำเร็จ', {
            title: 'บันทึกการมอบหมายไม่สำเร็จ',
            tone: 'danger'
          });
        }
        return;
      }
      const isTechnician = select.hasAttribute('data-technician-id');
      select.disabled = true;
      try {
        if (isTechnician) {
          await TaskStore.assignTechnician(select.dataset.technicianId, selectedId);
          techniciansCache = null;
        } else {
          await TaskStore.assignAssistant(select.dataset.assistantId, selectedId);
        }
        await showTasks();
        await loadNotifications();
      } catch (error) {
        select.value = previousValue;
        select.disabled = false;
        await AppDialogs.alert(error.message || 'บันทึกการมอบหมายไม่สำเร็จ', {
          title: 'บันทึกการมอบหมายไม่สำเร็จ',
          tone: 'danger'
        });
      }
    });
  };

  setupAccount();
  setupTaskMenu();
  setupTrashView();
  setupInstallControls();
  setupTaskRowInteractions();
  setupBulkEdit();
  setupStatusHistory();
  setupTaskDetails();
  setupItemProgress();
  showTasks();
  prepareTaskForm();
  prepareStatusForm();
  loadNotifications();
  window.setInterval(() => {
    if (!document.hidden) loadNotifications();
  }, 30000);

});
