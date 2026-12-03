// Frontend Application Logic for MessMate

let state = {
  menu: null,
  settings: null,
  logs: [],
  groups: [],
  waStatus: null,
  activePreviewMeal: 'lunch',
  menuView: 'monthly' // 'monthly' | 'weekly'
};

const daysOfWeek = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

// --- WebSocket Connection ---
let ws;
function initWebSocket() {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${protocol}//${window.location.host}`;
  
  ws = new WebSocket(wsUrl);

  ws.onopen = () => {
    console.log('[WS] Connected to server.');
  };

  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      handleWsMessage(msg);
    } catch (e) {
      console.error('[WS] Parse error:', e);
    }
  };

  ws.onclose = () => {
    console.log('[WS] Disconnected, reconnecting in 3s...');
    setTimeout(initWebSocket, 3000);
  };
}

function handleWsMessage(msg) {
  const { type, payload } = msg;

  if (type === 'initial_state') {
    state.waStatus = payload.waStatus;
    state.settings = payload.settings;
    updateWhatsAppUI(payload.waStatus);
    updateNextTriggerUI(payload.nextTriggers);
    applySettingsToUI(payload.settings);
  } else if (type === 'wa_qr') {
    state.waStatus = {
      ...(state.waStatus || {}),
      status: 'qr_ready',
      qrDataUrl: payload.qrDataUrl,
      statusMessage: 'Scan QR code with WhatsApp'
    };
    updateStatusPill('qr_ready');
    updateQrCode(payload.qrDataUrl);
  } else if (type === 'wa_status_change') {
    state.waStatus = {
      ...(state.waStatus || {}),
      status: payload.status,
      statusMessage: payload.statusMessage || state.waStatus?.statusMessage
    };
    updateStatusPill(payload.status);
    if (payload.status === 'connected') {
      fetchStatus();
    } else if (payload.status !== 'qr_ready') {
      updateWhatsAppUI(state.waStatus);
    }
  } else if (type === 'wa_connected') {
    state.waStatus = {
      status: 'connected',
      userInfo: payload.userInfo,
      groupsCount: payload.groups?.length || 0
    };
    updateWhatsAppUI(state.waStatus);
    if (payload.groups) {
      state.groups = payload.groups;
      const modal = document.getElementById('groupModal');
      if (modal && !modal.classList.contains('hidden')) {
        renderModalGroupList(payload.groups);
      }
      updateTargetGroupsDisplay();
    }
    showToast('WhatsApp connected successfully!', 'success');
  } else if (type === 'new_log') {
    state.logs.unshift(payload);
    renderLogs();
    showToast(`Sent ${payload.mealTitle} to ${payload.groupName}`, payload.status === 'success' ? 'success' : 'error');
  } else if (type === 'settings_updated') {
    state.settings = payload;
    applySettingsToUI(payload);
  }
}

// --- Initial Data Load ---
async function init() {
  initWebSocket();
  setupDropZone();
  await Promise.all([
    fetchStatus(),
    fetchMenu(),
    fetchSettings(),
    fetchLogs()
  ]);
  startCountdownTimer();
  updateTodayHeader();
}

// --- Fetch Functions ---
async function fetchStatus() {
  try {
    const res = await fetch('/api/status');
    const data = await res.json();
    state.waStatus = data.whatsapp;
    state.settings = data.settings;
    updateWhatsAppUI(data.whatsapp);
    updateNextTriggerUI(data.nextTriggers);
    if (data.whatsapp?.status === 'connected') {
      loadGroups();
    }
  } catch (err) {
    console.error('Failed to fetch status:', err);
  }
}

async function fetchMenu() {
  try {
    const res = await fetch('/api/menu');
    const data = await res.json();
    state.menu = data;
    renderMenuTable();
    updateTodayMealPreviews();
    loadMealPreview(state.activePreviewMeal);
  } catch (err) {
    console.error('Failed to fetch menu:', err);
  }
}

async function fetchSettings() {
  try {
    const res = await fetch('/api/settings');
    const data = await res.json();
    state.settings = data;
    applySettingsToUI(data);
  } catch (err) {
    console.error('Failed to fetch settings:', err);
  }
}

async function fetchLogs() {
  try {
    const res = await fetch('/api/logs');
    const data = await res.json();
    state.logs = data;
    renderLogs();
  } catch (err) {
    console.error('Failed to fetch logs:', err);
  }
}

async function loadGroups() {
  try {
    const res = await fetch('/api/groups');
    const data = await res.json();
    if (data.success && data.groups) {
      state.groups = data.groups;
      const modal = document.getElementById('groupModal');
      if (modal && !modal.classList.contains('hidden')) {
        renderModalGroupList(data.groups);
      }
      updateTargetGroupsDisplay();
    }
  } catch (err) {
    console.error('Failed to load groups:', err);
  }
}

// --- UI Updaters ---
function updateWhatsAppUI(wa) {
  if (!wa) return;
  updateStatusPill(wa.status);

  const qrBox = document.getElementById('waQrBox');
  const connectedBox = document.getElementById('waConnectedBox');
  const loadingText = document.getElementById('qrLoadingText');

  if (loadingText) {
    loadingText.innerText = wa.statusMessage || 'Generating QR...';
  }

  if (wa.status === 'connected') {
    qrBox.classList.add('hidden');
    connectedBox.classList.remove('hidden');

    const name = wa.userInfo?.name || 'WhatsApp User';
    const phone = wa.userInfo?.phone || wa.userInfo?.id || 'Connected';

    document.getElementById('waUserName').innerText = name;
    document.getElementById('waUserPhone').innerText = phone;
  } else {
    connectedBox.classList.add('hidden');
    qrBox.classList.remove('hidden');

    if (wa.qrDataUrl) {
      updateQrCode(wa.qrDataUrl);
    } else {
      updateQrCode(null);
    }

    const pairingBox = document.getElementById('pairingCodeBox');
    const pairingText = document.getElementById('pairingCodeText');
    if (pairingBox && pairingText) {
      if (wa.pairingCode) {
        pairingText.innerText = wa.pairingCode;
        pairingBox.classList.remove('hidden');
      } else {
        pairingBox.classList.add('hidden');
      }
    }
  }
}

function updateStatusPill(status) {
  const pill = document.getElementById('waStatusPill');
  const text = document.getElementById('waStatusText');

  if (status === 'connected') {
    pill.className = 'flex items-center gap-2 px-3.5 py-1.5 rounded-full border text-xs font-semibold bg-emerald-500/10 border-emerald-500/30 text-emerald-400';
    pill.innerHTML = '<span class="w-2 h-2 rounded-full bg-emerald-400"></span><span>Connected</span>';
  } else if (status === 'qr_ready') {
    pill.className = 'flex items-center gap-2 px-3.5 py-1.5 rounded-full border text-xs font-semibold bg-sky-500/10 border-sky-500/30 text-sky-400';
    pill.innerHTML = '<span class="w-2 h-2 rounded-full bg-sky-400 animate-pulse"></span><span>Scan QR Code</span>';
  } else {
    pill.className = 'flex items-center gap-2 px-3.5 py-1.5 rounded-full border text-xs font-semibold bg-amber-500/10 border-amber-500/30 text-amber-400';
    pill.innerHTML = '<span class="w-2 h-2 rounded-full bg-amber-400 animate-pulse"></span><span>Connecting...</span>';
  }
}

function updateQrCode(qrDataUrl) {
  const img = document.getElementById('qrImg');
  const loading = document.getElementById('qrLoading');
  if (qrDataUrl) {
    img.src = qrDataUrl;
    img.classList.remove('hidden');
    loading.classList.add('hidden');
  } else {
    img.classList.add('hidden');
    loading.classList.remove('hidden');
  }
}

function getSelectedGroupIds() {
  const current = state.settings?.targetGroups || [];
  if (Array.isArray(current) && current.length > 0) {
    return current.map(g => g.id);
  }
  if (state.settings?.targetGroupId) {
    return [state.settings.targetGroupId];
  }
  return [];
}

// Modal Handlers for Multiple Target Groups
function openGroupModal() {
  const modal = document.getElementById('groupModal');
  if (!modal) return;
  modal.classList.remove('hidden');
  renderModalGroupList(state.groups || []);
}

function closeGroupModal() {
  const modal = document.getElementById('groupModal');
  if (modal) modal.classList.add('hidden');
}

function renderModalGroupList(groups) {
  const list = document.getElementById('modalGroupList');
  if (!list) return;

  if (!groups || groups.length === 0) {
    list.innerHTML = `
      <div class="text-center py-8 px-4 space-y-3">
        <div class="w-12 h-12 mx-auto rounded-full bg-emerald-500/10 text-emerald-400 flex items-center justify-center text-xl">
          <i class="fa-brands fa-whatsapp"></i>
        </div>
        <p class="text-slate-200 font-semibold text-xs">No WhatsApp groups loaded yet</p>
        <p class="text-slate-400 text-[11px] max-w-xs mx-auto">Make sure WhatsApp is connected on the dashboard. Once linked, your WhatsApp groups will appear here.</p>
        <button type="button" onclick="loadGroups()" class="px-3.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-emerald-400 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition">
          <i class="fa-solid fa-arrows-rotate"></i> Refresh Groups Now
        </button>
      </div>
    `;
    updateModalSelectionCount();
    return;
  }

  const selectedIds = getSelectedGroupIds();

  list.innerHTML = groups.map(g => {
    const isChecked = selectedIds.includes(g.id);
    return `
      <label class="modal-group-item flex items-center justify-between p-2.5 rounded-xl hover:bg-slate-800/80 cursor-pointer transition select-none" data-name="${g.name.toLowerCase()}">
        <div class="flex items-center gap-3 overflow-hidden">
          <input type="checkbox" value="${g.id}" data-name="${encodeURIComponent(g.name)}" ${isChecked ? 'checked' : ''} onchange="updateModalSelectionCount()" class="modal-group-cb w-4 h-4 rounded border-slate-700 bg-slate-950 text-emerald-500 focus:ring-0 cursor-pointer" />
          <span class="text-xs font-semibold text-slate-200 truncate">${g.name}</span>
        </div>
        <span class="text-[10px] text-slate-400 shrink-0 font-mono bg-slate-950 px-2 py-0.5 rounded-md border border-slate-800">${g.participantsCount} members</span>
      </label>
    `;
  }).join('');

  updateModalSelectionCount();
}

function filterModalGroups() {
  const query = (document.getElementById('modalGroupSearch')?.value || '').toLowerCase().trim();
  const items = document.querySelectorAll('.modal-group-item');
  items.forEach(item => {
    const name = item.getAttribute('data-name') || '';
    if (!query || name.includes(query)) {
      item.classList.remove('hidden');
    } else {
      item.classList.add('hidden');
    }
  });
}

function selectAllModalGroups(selectAll) {
  const cbs = document.querySelectorAll('.modal-group-cb');
  cbs.forEach(cb => {
    // Only affect visible items
    const parent = cb.closest('.modal-group-item');
    if (!parent || !parent.classList.contains('hidden')) {
      cb.checked = selectAll;
    }
  });
  updateModalSelectionCount();
}

function updateModalSelectionCount() {
  const countSpan = document.getElementById('modalSelectionCount');
  const checked = document.querySelectorAll('.modal-group-cb:checked').length;
  if (countSpan) {
    countSpan.textContent = `${checked} group${checked === 1 ? '' : 's'} selected`;
  }
}

async function saveModalGroups() {
  const checkboxes = document.querySelectorAll('.modal-group-cb:checked');
  const targetGroups = Array.from(checkboxes).map(cb => ({
    id: cb.value,
    name: decodeURIComponent(cb.getAttribute('data-name') || cb.value)
  }));

  if (targetGroups.length === 0) {
    showToast('Please check at least one WhatsApp group!', 'error');
    return;
  }

  const currentSettings = state.settings || {};
  currentSettings.targetGroups = targetGroups;
  currentSettings.targetGroupId = targetGroups[0].id;
  currentSettings.targetGroupName = targetGroups.map(g => g.name).join(', ');

  try {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(currentSettings)
    });

    const data = await res.json();
    if (data.success) {
      state.settings = data.settings;
      updateTargetGroupsDisplay();
      closeGroupModal();
      showToast(`Saved ${targetGroups.length} target WhatsApp group(s)!`, 'success');
    }
  } catch (err) {
    showToast('Failed to save groups: ' + err.message, 'error');
  }
}

function removeTargetGroup(id) {
  const currentGroups = state.settings?.targetGroups || [];
  const updatedGroups = currentGroups.filter(g => g.id !== id);

  if (updatedGroups.length === 0) {
    showToast('At least one group should remain selected.', 'info');
    return;
  }

  const currentSettings = state.settings || {};
  currentSettings.targetGroups = updatedGroups;
  currentSettings.targetGroupId = updatedGroups[0].id;
  currentSettings.targetGroupName = updatedGroups.map(g => g.name).join(', ');

  fetch('/api/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(currentSettings)
  }).then(r => r.json()).then(data => {
    if (data.success) {
      state.settings = data.settings;
      updateTargetGroupsDisplay();
      showToast('Removed group.', 'info');
    }
  });
}

function updateTargetGroupsDisplay() {
  const header = document.getElementById('targetGroupNameHeader');
  const badge = document.getElementById('selectedCountBadge');
  const heroBadge = document.getElementById('heroTargetCountBadge');
  const btnText = document.getElementById('openModalBtnText');
  const pillsContainer = document.getElementById('selectedGroupsPills');
  const tab2Pills = document.getElementById('tab2GroupsPills');

  const groups = state.settings?.targetGroups || [];

  if (Array.isArray(groups) && groups.length > 0) {
    const count = groups.length;
    if (badge) badge.textContent = `${count} selected`;
    if (heroBadge) heroBadge.textContent = `${count} selected`;
    if (btnText) btnText.textContent = `${count} Group${count > 1 ? 's' : ''} Selected`;
    if (header) {
      header.textContent = count === 1 ? groups[0].name : `${count} Groups (${groups[0].name}, +${count - 1} more)`;
    }

    const pillsHtml = groups.map(g => `
      <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-950/80 text-emerald-300 border border-emerald-500/30 text-[11px] font-medium shadow-sm">
        <i class="fa-solid fa-users text-[10px] text-emerald-400"></i>
        <span class="truncate max-w-[140px]">${g.name}</span>
        <button type="button" onclick="removeTargetGroup('${g.id}')" title="Remove" class="text-slate-400 hover:text-white ml-0.5">&times;</button>
      </span>
    `).join('');

    if (pillsContainer) pillsContainer.innerHTML = pillsHtml;
    if (tab2Pills) tab2Pills.innerHTML = pillsHtml;
  } else if (state.settings?.targetGroupName && state.settings.targetGroupName !== 'Not Selected') {
    if (badge) badge.textContent = '1 selected';
    if (heroBadge) heroBadge.textContent = '1 selected';
    if (btnText) btnText.textContent = '1 Group Selected';
    if (header) header.textContent = state.settings.targetGroupName;
    const singleHtml = `
      <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-950/80 text-emerald-300 border border-emerald-500/30 text-[11px] font-medium">
        <i class="fa-solid fa-users text-[10px] text-emerald-400"></i>
        <span class="truncate max-w-[140px]">${state.settings.targetGroupName}</span>
      </span>
    `;
    if (pillsContainer) pillsContainer.innerHTML = singleHtml;
    if (tab2Pills) tab2Pills.innerHTML = singleHtml;
  } else {
    if (badge) badge.textContent = '0 selected';
    if (heroBadge) heroBadge.textContent = 'Select Groups';
    if (btnText) btnText.textContent = 'Select Target Groups';
    if (header) header.textContent = 'None Selected';
    if (pillsContainer) {
      pillsContainer.innerHTML = '<span class="text-[11px] text-slate-500 italic">No groups selected yet. Click button above to choose groups.</span>';
    }
    if (tab2Pills) {
      tab2Pills.innerHTML = '<span class="text-[11px] text-slate-500 italic">No groups selected yet. Click button above to choose groups.</span>';
    }
  }
}

function applySettingsToUI(settings) {
  if (!settings) return;

  if (settings.messName) {
    document.getElementById('inputMessName').value = settings.messName;
  }
  updateTargetGroupsDisplay();
  if (settings.template) {
    document.getElementById('templateTextarea').value = settings.template;
  }

  // Meal Timings
  const timings = settings.timings || {};
  if (timings.breakfast) {
    document.getElementById('timeBreakfast').value = timings.breakfast.time || '07:30';
    document.getElementById('servingBreakfast').value = timings.breakfast.servingTime || '';
    document.getElementById('enableBreakfast').checked = timings.breakfast.enabled !== false;
    document.getElementById('timeBadgeBreakfast').innerText = timings.breakfast.time || '07:30';
  }
  if (timings.lunch) {
    document.getElementById('timeLunch').value = timings.lunch.time || '12:30';
    document.getElementById('servingLunch').value = timings.lunch.servingTime || '';
    document.getElementById('enableLunch').checked = timings.lunch.enabled !== false;
    document.getElementById('timeBadgeLunch').innerText = timings.lunch.time || '12:30';
  }
  if (timings.snacks) {
    document.getElementById('timeSnacks').value = timings.snacks.time || '16:30';
    document.getElementById('servingSnacks').value = timings.snacks.servingTime || '4:30 PM - 6:00 PM';
    document.getElementById('enableSnacks').checked = timings.snacks.enabled !== false;
    document.getElementById('timeBadgeSnacks').innerText = timings.snacks.time || '16:30';
  }
  if (timings.dinner) {
    document.getElementById('timeDinner').value = timings.dinner.time || '19:30';
    document.getElementById('servingDinner').value = timings.dinner.servingTime || '7:30 PM - 9:30 PM';
    document.getElementById('enableDinner').checked = timings.dinner.enabled !== false;
    document.getElementById('timeBadgeDinner').innerText = timings.dinner.time || '19:30';
  }
}

function updateTodayHeader() {
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const now = new Date();
  const dayName = days[now.getDay()];
  const dateStr = now.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });

  document.getElementById('todayDayBadge').innerText = dayName;
  document.getElementById('todayDateStr').innerText = dateStr;
}

function updateTodayMealPreviews() {
  if (!state.menu || !state.menu.weekly) return;

  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const now = new Date();
  const todayDay = days[now.getDay()];
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const isoDate = `${yyyy}-${mm}-${dd}`;

  const specialToday = state.menu.specialDates?.[isoDate] || {};
  const weeklyToday = state.menu.weekly[todayDay] || {};

  document.getElementById('todayBreakfastPreview').innerText = specialToday.breakfast || weeklyToday.breakfast || 'Not set';
  document.getElementById('todayLunchPreview').innerText = specialToday.lunch || weeklyToday.lunch || 'Not set';
  document.getElementById('todaySnacksPreview').innerText = specialToday.snacks || weeklyToday.snacks || 'Not set';
  document.getElementById('todayDinnerPreview').innerText = specialToday.dinner || weeklyToday.dinner || 'Not set';
}

function updateNextTriggerUI(triggers) {
  const badge = document.getElementById('nextAlertBadge');
  const text = document.getElementById('nextAlertText');

  if (!triggers || triggers.length === 0) {
    text.innerText = 'All meals disabled';
    return;
  }

  const next = triggers[0];
  const triggerTime = new Date(next.triggerDate);
  const diffMinutes = Math.max(0, Math.floor((triggerTime - new Date()) / 60000));
  const hours = Math.floor(diffMinutes / 60);
  const mins = diffMinutes % 60;

  const hoursStr = hours > 0 ? `${hours}h ` : '';
  text.innerText = `${next.emoji} ${next.title} in ${hoursStr}${mins}m (${next.time})`;
}

let statusPollTick = 0;
function startCountdownTimer() {
  // Poll every 3 seconds while waiting for QR/login so UI never gets stuck on "Generating QR..."
  setInterval(async () => {
    statusPollTick++;
    const isConnected = state.waStatus?.status === 'connected';
    // When already connected, only refresh every 30s (every 10 ticks)
    if (isConnected && statusPollTick % 10 !== 0) return;

    try {
      const res = await fetch('/api/status');
      const data = await res.json();
      const prevStatus = state.waStatus?.status;
      state.waStatus = data.whatsapp;
      updateWhatsAppUI(data.whatsapp);
      updateNextTriggerUI(data.nextTriggers);
      if (prevStatus !== 'connected' && data.whatsapp?.status === 'connected') {
        loadGroups();
      }
    } catch (e) {}
  }, 3000);
}

// --- Menu Table Rendering & Editing ---
function switchMenuView(view) {
  state.menuView = view;
  renderMenuTable();
}

function renderMessVariantBar() {
  const bar = document.getElementById('messVariantBar');
  if (!bar) return;
  const variants = state.menu?.variants || {};
  const keys = Object.keys(variants);
  if (keys.length <= 1) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }

  bar.classList.remove('hidden');
  const active = state.menu?.activeVariant || keys[0];
  bar.innerHTML = keys.map(k => {
    const isActive = k === active;
    const cls = isActive
      ? 'bg-sky-600 text-white'
      : 'text-slate-400 hover:text-white';
    return `<button type="button" onclick="switchMessVariant('${k.replace(/'/g, "\\'")}')" class="px-2.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer">${k}</button>`
      .replace('class="px-2.5', `class="${cls} px-2.5`);
  }).join('');
}

async function switchMessVariant(variantName) {
  try {
    const res = await fetch('/api/menu/variant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ variant: variantName })
    });
    const data = await res.json();
    if (data.success && data.menu) {
      state.menu = data.menu;
      renderMenuTable();
      updateTodayMealPreviews();
      loadMealPreview(state.activePreviewMeal);
      showToast(`Switched active menu to "${variantName}"!`, 'success');
    } else {
      showToast('Could not switch mess variant: ' + (data.error || 'Error'), 'error');
    }
  } catch (err) {
    showToast('Failed to switch variant: ' + err.message, 'error');
  }
}

function renderMenuTable() {
  const tbody = document.getElementById('menuTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  renderMessVariantBar();

  const specialDates = state.menu?.specialDates || {};
  const dateKeys = Object.keys(specialDates).sort();
  const countBadge = document.getElementById('datedCountBadge');
  if (countBadge) countBadge.innerText = dateKeys.length;

  // Fallback to weekly if no dated entries exist yet
  const effectiveView = (state.menuView === 'monthly' && dateKeys.length > 0) ? 'monthly' : 'weekly';

  const btnMonthly = document.getElementById('viewBtn-monthly');
  const btnWeekly = document.getElementById('viewBtn-weekly');
  const headerLabel = document.getElementById('menuTableDayHeader');
  if (btnMonthly && btnWeekly) {
    if (effectiveView === 'monthly') {
      btnMonthly.className = 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white transition cursor-pointer';
      btnWeekly.className = 'px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-white transition cursor-pointer';
      if (headerLabel) headerLabel.innerText = 'Exact Date';
    } else {
      btnWeekly.className = 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white transition cursor-pointer';
      btnMonthly.className = 'px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-white transition cursor-pointer';
      if (headerLabel) headerLabel.innerText = 'Day (Fallback)';
    }
  }

  if (effectiveView === 'monthly') {
    const now = new Date();
    const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    dateKeys.forEach(iso => {
      const meal = specialDates[iso] || { breakfast: '', lunch: '', snacks: '', dinner: '' };
      const [y, m, d] = iso.split('-').map(Number);
      const dt = new Date(y, m - 1, d);
      const niceDate = dt.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
      const isToday = iso === todayIso;
      const isPast = iso < todayIso;

      const tr = document.createElement('tr');
      tr.className = isToday
        ? 'bg-emerald-950/30 border-l-2 border-emerald-400'
        : (isPast ? 'opacity-65 hover:opacity-100 hover:bg-slate-800/40 transition' : 'hover:bg-slate-800/40 transition');

      tr.innerHTML = `
        <td class="py-3 px-3 align-top">
          <div class="font-bold text-slate-100">${niceDate}</div>
          <div class="text-[10px] font-mono text-slate-400 mt-0.5">${iso}</div>
          ${isToday ? '<span class="inline-block mt-1 px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 text-[10px] font-bold uppercase">Today</span>' : ''}
        </td>
        <td class="py-2 px-2">
          <textarea data-date="${iso}" data-meal="breakfast" rows="3" class="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-xs text-slate-200 focus:outline-none focus:border-emerald-500">${meal.breakfast || ''}</textarea>
        </td>
        <td class="py-2 px-2">
          <textarea data-date="${iso}" data-meal="lunch" rows="3" class="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-xs text-slate-200 focus:outline-none focus:border-emerald-500">${meal.lunch || ''}</textarea>
        </td>
        <td class="py-2 px-2">
          <textarea data-date="${iso}" data-meal="snacks" rows="3" class="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-xs text-slate-200 focus:outline-none focus:border-emerald-500">${meal.snacks || ''}</textarea>
        </td>
        <td class="py-2 px-2">
          <textarea data-date="${iso}" data-meal="dinner" rows="3" class="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-xs text-slate-200 focus:outline-none focus:border-emerald-500">${meal.dinner || ''}</textarea>
        </td>
      `;
      tbody.appendChild(tr);
    });
    return;
  }

  const weekly = state.menu?.weekly || {};

  daysOfWeek.forEach(day => {
    const meal = weekly[day] || { breakfast: '', lunch: '', snacks: '', dinner: '' };
    const tr = document.createElement('tr');
    tr.className = 'hover:bg-slate-800/40 transition';

    tr.innerHTML = `
      <td class="py-3 px-3 font-semibold text-slate-200">${day}</td>
      <td class="py-2 px-2">
        <textarea data-day="${day}" data-meal="breakfast" rows="2" class="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-xs text-slate-200 focus:outline-none focus:border-emerald-500">${meal.breakfast || ''}</textarea>
      </td>
      <td class="py-2 px-2">
        <textarea data-day="${day}" data-meal="lunch" rows="2" class="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-xs text-slate-200 focus:outline-none focus:border-emerald-500">${meal.lunch || ''}</textarea>
      </td>
      <td class="py-2 px-2">
        <textarea data-day="${day}" data-meal="snacks" rows="2" class="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-xs text-slate-200 focus:outline-none focus:border-emerald-500">${meal.snacks || ''}</textarea>
      </td>
      <td class="py-2 px-2">
        <textarea data-day="${day}" data-meal="dinner" rows="2" class="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-xs text-slate-200 focus:outline-none focus:border-emerald-500">${meal.dinner || ''}</textarea>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

async function saveTableMenu() {
  const datedTextareas = document.querySelectorAll('#menuTableBody textarea[data-date]');
  const weeklyTextareas = document.querySelectorAll('#menuTableBody textarea[data-day]');
  const currentMenu = state.menu || { weekly: {}, specialDates: {} };

  if (datedTextareas.length > 0) {
    currentMenu.specialDates = currentMenu.specialDates || {};
    datedTextareas.forEach(ta => {
      const iso = ta.getAttribute('data-date');
      const meal = ta.getAttribute('data-meal');
      if (!currentMenu.specialDates[iso]) {
        currentMenu.specialDates[iso] = { breakfast: '', lunch: '', snacks: '', dinner: '' };
      }
      currentMenu.specialDates[iso][meal] = ta.value.trim();
    });
  } else if (weeklyTextareas.length > 0) {
    const updatedWeekly = {};
    daysOfWeek.forEach(day => {
      updatedWeekly[day] = { breakfast: '', lunch: '', snacks: '', dinner: '' };
    });
    weeklyTextareas.forEach(ta => {
      const day = ta.getAttribute('data-day');
      const meal = ta.getAttribute('data-meal');
      if (updatedWeekly[day]) {
        updatedWeekly[day][meal] = ta.value.trim();
      }
    });
    currentMenu.weekly = updatedWeekly;
  }

  try {
    const res = await fetch('/api/menu', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(currentMenu)
    });

    const data = await res.json();
    if (data.success) {
      state.menu = data.menu;
      updateTodayMealPreviews();
      loadMealPreview(state.activePreviewMeal);
      showToast('Menu schedule updated and saved!', 'success');
    }
  } catch (err) {
    showToast('Failed to save menu: ' + err.message, 'error');
  }
}

// --- Menu File Drag & Drop & Upload ---
function setupDropZone() {
  const dropZone = document.getElementById('dropZone');
  const fileInput = document.getElementById('dragDropInput');

  if (!dropZone || !fileInput) return;

  // Click anywhere on drop zone to pick file
  dropZone.addEventListener('click', () => {
    fileInput.click();
  });

  fileInput.addEventListener('change', () => {
    if (fileInput.files && fileInput.files.length > 0) {
      handleAutoUpload(fileInput.files[0]);
    }
  });

  // Drag over / enter effects
  ['dragenter', 'dragover'].forEach(eventName => {
    dropZone.addEventListener(eventName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropZone.classList.add('border-emerald-400', 'bg-emerald-950/20', 'scale-[1.01]');
    });
  });

  ['dragleave', 'drop'].forEach(eventName => {
    dropZone.addEventListener(eventName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropZone.classList.remove('border-emerald-400', 'bg-emerald-950/20', 'scale-[1.01]');
    });
  });

  // Drop event
  dropZone.addEventListener('drop', (e) => {
    const dt = e.dataTransfer;
    const files = dt.files;
    if (files && files.length > 0) {
      handleAutoUpload(files[0]);
    }
  });
}

async function handleAutoUpload(file) {
  const validExts = ['.xlsx', '.xls', '.csv', '.pdf'];
  const ext = file.name.substring(file.name.lastIndexOf('.')).toLowerCase();

  if (!validExts.includes(ext)) {
    showToast('Please drop a valid menu file (.pdf, .xlsx, .xls, or .csv)!', 'error');
    return;
  }

  const formData = new FormData();
  formData.append('menuFile', file);

  const isPdf = ext === '.pdf';
  showToast(`⚡ Extracting & importing "${file.name}" ${isPdf ? '(PDF Text)' : ''}...`, 'info');

  try {
    const res = await fetch('/api/upload-menu', {
      method: 'POST',
      body: formData
    });

    const data = await res.json();
    if (data.success) {
      state.menu = data.menu;
      renderMenuTable();
      updateTodayMealPreviews();
      loadMealPreview(state.activePreviewMeal);
      showToast(`🎉 ${data.message || 'Menu updated successfully!'}`, 'success');
    } else {
      showToast('Import error: ' + data.error, 'error');
    }
  } catch (err) {
    showToast('Failed to upload file: ' + err.message, 'error');
  }
}

// Settings & Timings Save
async function saveTimingsSettings() {
  const currentSettings = state.settings || {};

  currentSettings.messName = document.getElementById('inputMessName').value.trim() || 'Hostel Mess';

  if (!currentSettings.timings) currentSettings.timings = {};

  currentSettings.timings.breakfast = {
    title: 'Breakfast',
    emoji: '🌅',
    enabled: document.getElementById('enableBreakfast').checked,
    time: document.getElementById('timeBreakfast').value,
    servingTime: document.getElementById('servingBreakfast').value
  };

  currentSettings.timings.lunch = {
    title: 'Lunch',
    emoji: '🍛',
    enabled: document.getElementById('enableLunch').checked,
    time: document.getElementById('timeLunch').value,
    servingTime: document.getElementById('servingLunch').value
  };

  currentSettings.timings.snacks = {
    title: 'Evening Snacks',
    emoji: '☕',
    enabled: document.getElementById('enableSnacks').checked,
    time: document.getElementById('timeSnacks').value,
    servingTime: document.getElementById('servingSnacks').value
  };

  currentSettings.timings.dinner = {
    title: 'Dinner',
    emoji: '🍲',
    enabled: document.getElementById('enableDinner').checked,
    time: document.getElementById('timeDinner').value,
    servingTime: document.getElementById('servingDinner').value
  };

  try {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(currentSettings)
    });

    const data = await res.json();
    if (data.success) {
      state.settings = data.settings;
      applySettingsToUI(data.settings);
      fetchStatus();
      showToast('Alert schedule and timings saved!', 'success');
    }
  } catch (err) {
    showToast('Failed to save timings: ' + err.message, 'error');
  }
}

// Backward-compatibility alias
const saveSelectedGroups = saveModalGroups;

// --- Manual Actions ---
async function sendMealNow(mealKey) {
  if (!confirm(`Are you sure you want to send today's ${mealKey.toUpperCase()} menu to the WhatsApp group right now?`)) {
    return;
  }

  showToast(`Sending ${mealKey} notification...`, 'info');

  try {
    const res = await fetch('/api/send-now', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ meal: mealKey })
    });

    const data = await res.json();
    if (data.success) {
      showToast(`Dispatched ${mealKey} to WhatsApp group!`, 'success');
    } else {
      showToast(`Error: ${data.error}`, 'error');
    }
  } catch (err) {
    showToast(`Failed: ${err.message}`, 'error');
  }
}

async function sendTestGroupMessage() {
  showToast('Sending test message to WhatsApp group...', 'info');

  try {
    const res = await fetch('/api/test-message', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });

    const data = await res.json();
    if (data.success) {
      showToast('Test message sent to group successfully!', 'success');
    } else {
      showToast('Error: ' + data.error, 'error');
    }
  } catch (err) {
    showToast('Failed to send test message: ' + err.message, 'error');
  }
}

async function refreshWhatsApp() {
  showToast('Refreshing WhatsApp status & groups...', 'info');
  await fetchStatus();
  if (state.waStatus?.status === 'connected') {
    await loadGroups();
  }
}

async function resetWhatsAppQr() {
  showToast('Requesting a fresh WhatsApp QR code...', 'info');
  const loadingText = document.getElementById('qrLoadingText');
  if (loadingText) loadingText.innerText = 'Generating fresh QR code...';
  updateQrCode(null);

  try {
    const res = await fetch('/api/whatsapp/reset', { method: 'POST' });
    const data = await res.json();
    if (data.success && data.whatsapp) {
      state.waStatus = data.whatsapp;
      updateWhatsAppUI(data.whatsapp);
    } else {
      showToast('Failed to reset QR: ' + (data.error || 'Unknown error'), 'error');
    }
  } catch (err) {
    showToast('Error resetting QR: ' + err.message, 'error');
  }
}

async function requestPairingCodeUI() {
  const input = document.getElementById('pairingPhoneInput');
  const rawPhone = input?.value?.trim() || '';
  const cleanPhone = rawPhone.replace(/\D/g, '');
  if (cleanPhone.length < 10) {
    showToast('Enter full phone number with country code (e.g. 919876543210)', 'error');
    return;
  }

  showToast('Requesting 8-digit WhatsApp pairing code...', 'info');
  try {
    const res = await fetch('/api/whatsapp/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: cleanPhone })
    });
    const data = await res.json();
    if (data.success && data.code) {
      state.waStatus = data.whatsapp || state.waStatus;
      if (state.waStatus) state.waStatus.pairingCode = data.code;
      updateWhatsAppUI(state.waStatus);
      showToast(`Pairing code ready: ${data.code}`, 'success');
    } else {
      showToast('Pairing code error: ' + (data.error || 'Failed'), 'error');
    }
  } catch (err) {
    showToast('Failed to request pairing code: ' + err.message, 'error');
  }
}

async function disconnectWhatsApp() {
  if (!confirm('Are you sure you want to log out and disconnect WhatsApp? You will need to scan QR code again.')) {
    return;
  }

  try {
    const res = await fetch('/api/whatsapp/disconnect', { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      showToast('WhatsApp logged out. Scan new QR code.', 'info');
      fetchStatus();
    }
  } catch (err) {
    showToast('Logout error: ' + err.message, 'error');
  }
}

// --- Template & Live Preview ---
async function loadMealPreview(mealKey) {
  state.activePreviewMeal = mealKey;
  try {
    const res = await fetch(`/api/preview/${mealKey}`);
    const data = await res.json();
    if (data.success) {
      document.getElementById('livePreviewContent').textContent = data.message;
    }
  } catch (e) {
    console.error('Preview error:', e);
  }
}

function insertVar(varName) {
  const ta = document.getElementById('templateTextarea');
  const start = ta.selectionStart;
  const end = ta.selectionEnd;
  const text = ta.value;
  ta.value = text.substring(0, start) + varName + text.substring(end);
  ta.focus();
}

function resetDefaultTemplate() {
  const def = "🍽️ *{messName} • {mealUpper}* 🍽️\n📅 *{day}, {date}*\n━━━━━━━━━━━━━━━━━━━━\n{itemsList}\n━━━━━━━━━━━━━━━━━━━━\n✨ Have a wonderful meal!";
  document.getElementById('templateTextarea').value = def;
}

async function saveTemplate() {
  const currentSettings = state.settings || {};
  currentSettings.template = document.getElementById('templateTextarea').value;

  try {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(currentSettings)
    });

    const data = await res.json();
    if (data.success) {
      state.settings = data.settings;
      loadMealPreview(state.activePreviewMeal);
      showToast('Template updated and saved!', 'success');
    }
  } catch (err) {
    showToast('Failed to save template: ' + err.message, 'error');
  }
}

// --- Delivery Logs ---
function renderLogs() {
  const tbody = document.getElementById('logsTableBody');
  if (!state.logs || state.logs.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="py-6 text-center text-slate-500">No logs yet. Messages sent will appear here.</td></tr>`;
    return;
  }

  tbody.innerHTML = state.logs.map(log => {
    const isSuccess = log.status === 'success';
    const statusPill = isSuccess
      ? `<span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">Delivered</span>`
      : `<span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-rose-500/20 text-rose-400 border border-rose-500/30">Failed</span>`;

    const typePill = log.type === 'system'
      ? `<span class="text-amber-400 text-[10px] font-semibold">System</span>`
      : (log.type === 'manual'
        ? `<span class="text-slate-400 text-[10px]">Manual</span>`
        : `<span class="text-emerald-400 text-[10px]">Auto Cron</span>`);

    return `
      <tr class="hover:bg-slate-800/40 transition">
        <td class="py-2.5 px-3 font-mono text-[11px] text-slate-400">${log.displayTime || log.timestamp}</td>
        <td class="py-2.5 px-3 font-semibold text-slate-200 capitalize">${log.mealTitle || log.meal}</td>
        <td class="py-2.5 px-3">${typePill}</td>
        <td class="py-2.5 px-3 text-slate-300 font-medium">${log.groupName || log.groupId}</td>
        <td class="py-2.5 px-3">${statusPill}</td>
        <td class="py-2.5 px-3 font-mono text-[10px] text-slate-400 max-w-xs truncate">${log.error ? `<span class="text-rose-400">${log.error}</span>` : (log.preview || 'Dispatched')}</td>
      </tr>
    `;
  }).join('');
}

// --- Tab Switching ---
function switchTab(tabId) {
  document.querySelectorAll('.tab-content').forEach(el => el.classList.add('hidden'));
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.classList.remove('text-emerald-400', 'border-emerald-400');
    btn.classList.add('text-slate-400', 'border-transparent');
  });

  const activeContent = document.getElementById(tabId);
  const activeBtn = document.getElementById(`tabBtn-${tabId}`);

  if (activeContent) activeContent.classList.remove('hidden');
  if (activeBtn) {
    activeBtn.classList.remove('text-slate-400', 'border-transparent');
    activeBtn.classList.add('text-emerald-400', 'border-emerald-400');
  }

  if (tabId === 'templateTab') {
    loadMealPreview(state.activePreviewMeal);
  }
}

// --- Toast Notifications ---
function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  const toast = document.createElement('div');

  let bgClass = 'bg-slate-800 border-slate-700 text-white';
  let icon = 'fa-info-circle text-sky-400';

  if (type === 'success') {
    bgClass = 'bg-emerald-950/90 border-emerald-500/40 text-emerald-100';
    icon = 'fa-check-circle text-emerald-400';
  } else if (type === 'error') {
    bgClass = 'bg-rose-950/90 border-rose-500/40 text-rose-100';
    icon = 'fa-circle-exclamation text-rose-400';
  }

  toast.className = `toast pointer-events-auto flex items-center gap-3 px-4 py-3 rounded-xl border shadow-2xl text-xs font-medium ${bgClass}`;
  toast.innerHTML = `<i class="fa-solid ${icon} text-sm"></i><span>${message}</span>`;

  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.3s ease';
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

// Boot up
window.addEventListener('DOMContentLoaded', init);
