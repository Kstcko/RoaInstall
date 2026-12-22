document.addEventListener('DOMContentLoaded', async () => {
  if (!await AppAuth.requireProtectedPage()) return;
  try {
    await AppShell.mount();
  } catch (error) {
    AppShell.showError(error);
  }

  const form = document.getElementById('installReportForm');
  const taskSelect = document.getElementById('reportTask');
  const taskDetails = document.getElementById('reportTaskDetails');
  const technicianInput = document.getElementById('assignedTechnician');
  const formUrlInput = document.getElementById('formUrl');
  const message = document.getElementById('reportFormMessage');
  const submitButton = document.getElementById('submitReport');
  const successPanel = document.getElementById('reportSuccess');
  const successMessage = document.getElementById('reportSuccessMessage');
  const confirmSection = document.getElementById('reportConfirmSection');
  const confirmButton = document.getElementById('confirmReport');
  const confirmMessage = document.getElementById('reportConfirmMessage');
  const responseReferenceInput = document.getElementById('responseReference');
  const sessionsList = document.getElementById('reportSessions');
  let items = [];
  let activeItemId = '';
  let isAdmin = false;
  let isIntern = false;

  const request = async (action, data = {}) => {
    let response;
    try {
      response = await AppApi.installReports(action, data);
    } catch (error) {
      throw new Error(error.message || 'เชื่อมต่อระบบ Report ไม่ได้ กรุณาลองใหม่');
    }

    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error('เซิร์ฟเวอร์ส่งข้อมูล Report ไม่ถูกต้อง');
    }
    if (!response.ok) {
      const error = new Error(result.message || result.error || 'ดำเนินการ Report ไม่สำเร็จ');
      error.status = response.status;
      throw error;
    }
    return result;
  };

  const updateSelectedItem = () => {
    const item = items.find(value => String(value.id) === taskSelect.value);
    technicianInput.value = item?.technician || '';
    taskDetails.textContent = item
      ? `${item.jobNumber} • ${item.serialNumber} • ${item.itemName}`
      : '';
    if (item?.formUrl) formUrlInput.value = item.formUrl;
  };

  const renderSessions = reports => {
    sessionsList.replaceChildren();
    reports.forEach(report => {
      const item = document.createElement('li');
      const state = report.status === 'submitted' ? 'ยืนยันแล้ว' : 'รอตรวจสอบการส่ง';
      item.textContent = `${report.jobNumber || 'ไม่พบ SO'} • ${report.serialNumber || 'ไม่พบ S/N'} • ${state}`;
      sessionsList.append(item);
    });
  };

  taskSelect.addEventListener('change', updateSelectedItem);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (isIntern) {
      message.textContent = 'Intern สามารถดูรายงานได้อย่างเดียว';
      submitButton.disabled = true;
      form.hidden = true;
      return;
    }
    message.textContent = '';
    if (!form.reportValidity()) return;

    const itemId = taskSelect.value;
    const formUrl = formUrlInput.value.trim();
    submitButton.disabled = true;
    message.textContent = 'กำลังบันทึก Report session...';
    const popup = window.open('about:blank', '_blank');
    try {
      const result = await request('open', { itemId, formUrl });
      activeItemId = result.itemId;
      if (popup) {
        popup.opener = null;
        popup.location = result.formUrl;
      }
      successMessage.textContent = `S/N ${result.serialNumber} มีสถานะ “รอตรวจสอบการส่ง” การเปิดฟอร์มไม่ใช่หลักฐานว่าส่งสำเร็จ`;
      successPanel.hidden = false;
      confirmSection.hidden = false;
      confirmButton.hidden = !isAdmin;
      confirmMessage.textContent = isAdmin
        ? 'กรอก Reference หลังตรวจสอบคำตอบใน Microsoft Forms แล้วเท่านั้น'
        : 'รอผู้ดูแลตรวจสอบและยืนยันผลหลังได้รับ Reference';
      message.textContent = popup ? '' : 'บันทึก session แล้ว แต่เบราว์เซอร์บล็อกหน้าต่างใหม่ กรุณาอนุญาต popup แล้วลองอีกครั้ง';
    } catch (error) {
      popup?.close();
      message.textContent = error.message || 'เปิด Microsoft Forms ไม่สำเร็จ';
    } finally {
      submitButton.disabled = false;
    }
  });

  confirmButton.addEventListener('click', async () => {
    confirmMessage.textContent = '';
    if (isIntern) {
      confirmMessage.textContent = 'Intern สามารถดูรายงานได้อย่างเดียว';
      return;
    }
    const responseReference = responseReferenceInput.value.trim();
    if (!responseReference || responseReference.length > 255) {
      confirmMessage.textContent = 'กรุณาระบุ Reference ที่ตรวจสอบแล้ว';
      return;
    }
    confirmButton.disabled = true;
    try {
      await request('confirm', { itemId: activeItemId, responseReference });
      confirmMessage.textContent = 'ผู้ดูแลยืนยัน Reference แล้ว และเปลี่ยนสถานะเป็นส่งแล้ว';
      confirmButton.hidden = true;
      responseReferenceInput.value = '';
    } catch (error) {
      confirmMessage.textContent = error.message || 'ยืนยัน Report ไม่สำเร็จ';
    } finally {
      confirmButton.disabled = false;
    }
  });

  form.hidden = true;
  submitButton.disabled = true;
  try {
    const [result, reportList, session] = await Promise.all([
      request('eligible'),
      request('list'),
      AppAuth.getServerSession(),
    ]);
    if (!Array.isArray(result.items) || !Array.isArray(reportList.reports)) {
      throw new Error('ข้อมูลรายการ S/N สำหรับ Report ไม่ถูกต้อง');
    }
    items = result.items;
    isAdmin = session.user?.role === 'admin';
    isIntern = session.user?.role === 'intern';
    form.hidden = isIntern;
    successPanel.hidden = true;
    confirmSection.hidden = isIntern;
    renderSessions(reportList.reports);
    taskSelect.replaceChildren(new Option('เลือกรายการ S/N ที่ติดตั้งเสร็จแล้ว', ''));
    items.forEach(item => {
      taskSelect.add(new Option(`${item.jobNumber} • ${item.serialNumber} • ${item.itemName}`, item.id));
    });

    const params = new URLSearchParams(window.location.search);
    const requestedId = params.get('itemId') || params.get('taskId') || '';
    const requestedItem = items.find(item => String(item.id) === requestedId) ||
      items.find(item => String(item.jobId) === requestedId);
    if (requestedItem) taskSelect.value = requestedItem.id;
    taskSelect.disabled = items.length === 0;
    submitButton.disabled = isIntern || items.length === 0;
    if (!items.length) message.textContent = 'ไม่มี S/N ที่ติดตั้งเสร็จและรอจัดการ Report';
    updateSelectedItem();
  } catch (error) {
    taskSelect.replaceChildren(new Option('โหลดรายการ S/N ไม่สำเร็จ', ''));
    taskSelect.disabled = true;
    message.textContent = error.message || 'โหลดรายการ Report ไม่สำเร็จ';
  }
});
