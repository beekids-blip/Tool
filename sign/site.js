/**
 * site.js
 * 兒童牧區智慧簽到系統 - 全站共用核心模組
 * 統一管理：
 * 1. LocalStorage / SessionStorage 設定與快取讀寫（含全站檢視學年度狀態）
 * 2. 頂部導覽列（分區整理選單：頁面導覽 / 聚會作業 / 年度與日期 / 系統管理）與連線設定彈窗
 * 3. Apps Script 資料抓取與標準化（init / history 依所選學年度自動篩選）
 * 4. 學生資料清洗、年級排序、生日格式解析、學年度週日推算
 * 5. 報表分頁（stats / times / guests / roster）標準化生命週期與 XLSX 匯出
 */

const SHARED_STORAGE = {
  API_URL: "attendance_web_api_url_v1",
  API_PIN: "attendance_web_api_pin_v1",
  CURRENT_USER: "attendance_current_user_v1",
  STUDENTS: "attendance_students_cache_v1",
  TODAY_LOGS: "attendance_today_logs_v1",
  OFFLINE_QUEUE: "attendance_offline_queue_v1",
  HISTORY_CACHE: "attendance_history_cache_v1",
  ACADEMIC_YEAR: "attendance_selected_academic_year_v1"
};

const NAV_ITEMS = [
  { href: "index.html", label: "📋 簽到台" },
  { href: "roster.html", label: "👥 各年級名單" },
  { href: "stats.html", label: "📊 出席次數表" },
  { href: "times.html", label: "🕒 出席時間表" },
  { href: "guests.html", label: "🌟 新朋友紀錄" }
];

const GRADE_ORDER = [
  "幼幼", "幼小", "幼中", "幼大",
  "一年級", "二年級", "三年級", "四年級", "五年級", "六年級",
  "新朋友"
];

function clearHistoryCache() {
  try {
    sessionStorage.removeItem(SHARED_STORAGE.HISTORY_CACHE);
    localStorage.removeItem(SHARED_STORAGE.HISTORY_CACHE);
  } catch (e) {}
}

function getDefaultAcademicYear(refDate = new Date()) {
  const y = refDate.getFullYear();
  const m = refDate.getMonth() + 1;
  const startYear = m >= 9 ? y : y - 1;
  return startYear - 1911;
}

function getSelectedAcademicYear() {
  const saved = Number(localStorage.getItem(SHARED_STORAGE.ACADEMIC_YEAR) || 0);
  if (Number.isFinite(saved) && saved >= 100 && saved <= 200) {
    return saved;
  }
  return getDefaultAcademicYear();
}

function setSelectedAcademicYear(rocYear) {
  const num = Number(rocYear);
  if (Number.isFinite(num) && num >= 100 && num <= 200) {
    localStorage.setItem(SHARED_STORAGE.ACADEMIC_YEAR, String(num));
  }
}

function getAcademicYearDateRange(rocYear) {
  const startYear = Number(rocYear) + 1911;
  return {
    startStr: `${startYear}/09/01`,
    endStr: `${startYear + 1}/08/31`
  };
}

function isDateInAcademicYear(dateStr, rocYear) {
  const norm = String(dateStr || "").trim().replace(/-/g, "/");
  if (!/^\d{4}\/\d{2}\/\d{2}$/.test(norm)) return false;
  const { startStr, endStr } = getAcademicYearDateRange(rocYear);
  return norm >= startStr && norm <= endStr;
}

function buildAcademicYearOptionsHtml(selectedYear) {
  const currentDefault = getDefaultAcademicYear();
  const years = [];
  const minYear = Math.min(113, currentDefault - 2, selectedYear);
  const maxYear = Math.max(currentDefault, selectedYear);
  for (let y = maxYear; y >= minYear; y--) {
    years.push(y);
  }
  return years.map(y => {
    const label = y === currentDefault ? `${y} 學年度（本學年）` : `${y} 學年度`;
    return `<option value="${y}" ${y === selectedYear ? "selected" : ""}>${label}</option>`;
  }).join("");
}

/* =========================================================
 * 0. 學年度狀態管理（全站共用，9 月～隔年 8 月為一學年度）
 * ========================================================= */

function getDefaultAcademicYear(refDate = new Date()) {
  const y = refDate.getFullYear();
  const m = refDate.getMonth() + 1;
  const startYear = m >= 9 ? y : y - 1;
  return startYear - 1911;
}

function getSelectedAcademicYear() {
  const saved = Number(localStorage.getItem(SHARED_STORAGE.ACADEMIC_YEAR) || 0);
  if (Number.isFinite(saved) && saved >= 100 && saved <= 200) {
    return saved;
  }
  return getDefaultAcademicYear();
}

function setSelectedAcademicYear(rocYear) {
  const num = Number(rocYear);
  if (Number.isFinite(num) && num >= 100 && num <= 200) {
    localStorage.setItem(SHARED_STORAGE.ACADEMIC_YEAR, String(num));
  }
}

function getAcademicYearDateRange(rocYear) {
  const startYear = Number(rocYear) + 1911;
  return {
    startStr: `${startYear}/09/01`,
    endStr: `${startYear + 1}/08/31`
  };
}

function isDateInAcademicYear(dateStr, rocYear) {
  const norm = String(dateStr || "").trim().replace(/-/g, "/");
  if (!/^\d{4}\/\d{2}\/\d{2}$/.test(norm)) return false;
  const { startStr, endStr } = getAcademicYearDateRange(rocYear);
  return norm >= startStr && norm <= endStr;
}

function buildAcademicYearOptionsHtml(selectedYear) {
  const currentDefault = getDefaultAcademicYear();
  const years = [];
  // 預設提供從 113 學年度到當前學年度（若已選其他年度也一併納入）
  const minYear = Math.min(113, currentDefault - 2, selectedYear);
  const maxYear = Math.max(currentDefault, selectedYear);
  for (let y = maxYear; y >= minYear; y--) {
    years.push(y);
  }
  return years.map(y => {
    const label = y === currentDefault ? `${y} 學年度（本學年）` : `${y} 學年度`;
    return `<option value="${y}" ${y === selectedYear ? "selected" : ""}>${label}</option>`;
  }).join("");
}

/* =========================================================
 * 1. 全站共用 UI 自動注入（分區重構 Header 選單 + 連線設定 Modal）
 * ========================================================= */

function getCurrentPageFile() {
  const path = window.location.pathname.split("/").pop();
  return path && path.endsWith(".html") ? path : "index.html";
}

function renderSharedHeader({
  title = "兒童牧區智慧簽到系統",
  refreshLabel = "🔄 同步資料",
  showDownloadXlsx = false,
  showAcademicYearControl = true,
  showAdminDateControl = false,
  extraMenuButtonsHtml = "",
  extraRightHtml = "",
  onAcademicYearChanged = null
} = {}) {
  const mount = document.getElementById("appHeader");
  if (!mount) return;

  const currentFile = getCurrentPageFile();

  const navLinksHtml = NAV_ITEMS.map(item => {
    const isActive = item.href === currentFile;
    const cls = isActive
      ? "px-3 py-1.5 rounded-lg bg-emerald-700 text-white shadow-2xs transition"
      : "px-3 py-1.5 rounded-lg text-stone-600 hover:text-stone-900 hover:bg-stone-100 transition";
    return `<a href="${item.href}" class="${cls}">${item.label}</a>`;
  }).join("");

  const compactExtraBtnHtml = extraMenuButtonsHtml
    ? extraMenuButtonsHtml
        .replace(/col-span-2/g, "")
        .replace(/py-2/g, "py-1.5")
    : "";

  mount.className = "app-header";
  mount.innerHTML = `
    <div class="flex items-center gap-3">
      <div class="app-logo overflow-hidden bg-transparent p-0">
        <img src="../純LOGO_透明.png" alt="${escapeHtml(title)} Logo" class="h-full w-full object-contain" />
      </div>
      <div>
        <h1 class="text-base font-bold tracking-tight text-stone-900">${escapeHtml(title)}</h1>
      </div>
    </div>

    <div class="flex items-center gap-3">
      ${extraRightHtml}
      <details class="header-menu relative">
        <summary class="header-menu-btn">☰ 選單</summary>
        <div class="absolute right-0 top-full mt-2 w-64 rounded-2xl border border-stone-200 bg-white p-2.5 shadow-xl z-40 space-y-2">
          <nav class="grid grid-cols-1 gap-1 text-xs font-semibold">
            ${navLinksHtml}
            ${compactExtraBtnHtml}
          </nav>

          <div class="border-t border-stone-200 pt-2 flex items-center justify-between gap-2 px-1 text-xs">
            <span id="statusBadge" class="status-badge status-badge--idle">讀取中...</span>
            <span id="currentUserLabel" class="font-semibold text-stone-700 truncate">${escapeHtml(getCurrentUserLabel())}</span>
          </div>

          <div class="grid grid-cols-2 gap-1.5">
            <button id="openDataProcessBtn" type="button"
              class="col-span-2 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-200 transition">
              📂 資料處理
            </button>
            <button id="openSettingsBtn" type="button"
              class="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-stone-800 hover:bg-stone-700 text-white transition">
              ⚙️ 連線設定
            </button>
            <button id="logoutClearBtn" type="button"
              class="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-stone-800 hover:bg-stone-700 text-white transition">
              🚪 登出／清除
            </button>
          </div>
        </div>
      </details>
    </div>
  `;

  ensureDataProcessModal({
    refreshLabel,
    showDownloadXlsx,
    showAcademicYearControl,
    showAdminDateControl,
    onAcademicYearChanged
  });

  bindHeaderMenuBehavior();
}

function ensureDataProcessModal({
  refreshLabel = "🔄 同步資料",
  showDownloadXlsx = false,
  showAcademicYearControl = true,
  showAdminDateControl = false,
  onAcademicYearChanged = null
} = {}) {
  document.getElementById("dataProcessModal")?.remove();

  const selectedYear = getSelectedAcademicYear();
  const hasRangeBlock = showAcademicYearControl || showAdminDateControl;

  const modal = document.createElement("div");
  modal.id = "dataProcessModal";
  modal.className = "hidden fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 z-50";
  modal.innerHTML = `
    <div class="bg-white rounded-2xl max-w-sm w-full p-5 shadow-xl border border-stone-200 space-y-4">
      <div class="flex items-center justify-between">
        <h3 class="text-base font-bold text-stone-900">📂 資料處理</h3>
        <button id="closeDataProcessBtn" type="button" class="text-stone-400 hover:text-stone-700 text-xl leading-none">&times;</button>
      </div>

      <div class="grid ${showDownloadXlsx ? "grid-cols-2" : "grid-cols-1"} gap-2">
        <button id="refreshBtn" type="button"
          class="px-3 py-2.5 rounded-xl text-xs font-semibold bg-stone-100 hover:bg-stone-200 text-stone-800 border border-stone-300 transition">
          ${escapeHtml(refreshLabel)}
        </button>
        ${showDownloadXlsx ? `
          <button id="downloadXlsxBtn" type="button"
            class="px-3 py-2.5 rounded-xl text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white shadow-2xs transition">
            📥 下載 XLSX
          </button>
        ` : ""}
      </div>

      ${hasRangeBlock ? `
        <div class="rounded-xl bg-stone-50 border border-stone-200 p-3 space-y-2.5">
          <div class="text-[11px] font-bold tracking-wider text-stone-400">年度與日期範圍</div>

          ${showAcademicYearControl ? `
            <div class="flex items-center justify-between gap-2">
              <label for="academicYearSelect" class="text-xs font-semibold text-stone-700 whitespace-nowrap">檢視學年度</label>
              <select id="academicYearSelect"
                class="h-8 px-2.5 rounded-lg border border-stone-300 bg-white text-xs font-semibold text-stone-800 focus:border-emerald-600 focus:outline-none">
                ${buildAcademicYearOptionsHtml(selectedYear)}
              </select>
            </div>
          ` : ""}

          ${showAdminDateControl ? `
            <div id="adminDateControl" class="hidden space-y-2">
              <div class="flex items-center justify-between gap-2">
                <label for="attendDateInput" class="text-xs font-semibold text-stone-700 whitespace-nowrap">指定出席日</label>
                <input id="attendDateInput" type="date"
                  class="h-8 px-2.5 rounded-lg border border-stone-300 bg-white font-mono text-xs text-stone-800 focus:border-emerald-600 focus:outline-none" />
              </div>
              <button id="resetDateBtn" type="button"
                class="hidden w-full h-8 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-semibold transition">
                ↩ 回到本週預設日期
              </button>
            </div>
          ` : ""}
        </div>
      ` : ""}
    </div>
  `;
  document.body.appendChild(modal);

  const openModal = () => {
    const menu = document.querySelector(".header-menu");
    if (menu) menu.open = false;
    modal.classList.remove("hidden");
  };
  const closeModal = () => modal.classList.add("hidden");

  document.getElementById("openDataProcessBtn")?.addEventListener("click", openModal);
  document.getElementById("closeDataProcessBtn")?.addEventListener("click", closeModal);
  modal.addEventListener("click", e => {
    if (e.target === modal) closeModal();
  });

  document.getElementById("refreshBtn")?.addEventListener("click", closeModal);
  document.getElementById("downloadXlsxBtn")?.addEventListener("click", closeModal);
  document.getElementById("attendDateInput")?.addEventListener("change", closeModal);
  document.getElementById("resetDateBtn")?.addEventListener("click", closeModal);
  document.getElementById("academicYearSelect")?.addEventListener("change", e => {
    const newYear = Number(e.target.value);
    setSelectedAcademicYear(newYear);
    closeModal();
    if (typeof onAcademicYearChanged === "function") {
      onAcademicYearChanged(newYear);
    }
  });

  return { openDataProcessModal: openModal, closeDataProcessModal: closeModal };
}

function bindHeaderMenuBehavior() {
  const menu = document.querySelector(".header-menu");
  if (!menu) return;

  const closeMenu = () => {
    if (menu.tagName === "DETAILS") menu.open = false;
  };

  document.addEventListener("click", e => {
    if (!menu.contains(e.target)) closeMenu();
  });

  document.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      closeMenu();
      document.getElementById("dataProcessModal")?.classList.add("hidden");
    }
  });

  menu.querySelectorAll("a").forEach(link => {
    link.addEventListener("click", closeMenu);
  });
}

function ensureSettingsModal({
  helperText = "",
  saveButtonText = "儲存並重新載入",
  onSavedCallback = null,
  onClosedCallback = null
} = {}) {
  let modal = document.getElementById("settingsModal");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "settingsModal";
    modal.className = "hidden fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 z-50";
    modal.innerHTML = `
      <div class="bg-white rounded-2xl max-w-lg w-full p-6 shadow-xl border border-stone-200">
        <div class="flex items-center justify-between mb-4">
          <h3 class="text-lg font-bold text-stone-900">⚙️ 連線設定</h3>
          <button id="closeSettingsBtn" type="button" class="text-stone-400 hover:text-stone-700 text-xl">&times;</button>
        </div>
        <div class="space-y-4 text-sm">
          <div>
            <label class="block font-semibold text-stone-700 mb-1">Apps Script 網頁應用程式網址（/exec）</label>
            <input id="apiUrlInput" type="url" placeholder="https://script.google.com/macros/s/...../exec"
              class="w-full px-3 py-2.5 rounded-lg border border-stone-300 font-mono text-xs focus:border-emerald-600 focus:outline-none" />
            ${helperText ? `<p class="text-xs text-stone-500 mt-1">${escapeHtml(helperText)}</p>` : ""}
          </div>
          <div>
            <label class="block font-semibold text-stone-700 mb-1">個人／公用帳通行 PIN 碼</label>
            <input id="apiPinInput" type="password" placeholder="請輸入至少 6 碼通行 PIN 碼" autocomplete="off"
              class="w-full px-3 py-2.5 rounded-lg border border-stone-300 font-mono text-sm focus:border-emerald-600 focus:outline-none" />
          </div>
        </div>
        <div class="mt-6 flex justify-end gap-2">
          <button id="cancelSettingsBtn" type="button"
            class="px-4 py-2 rounded-lg border border-stone-300 text-sm text-stone-700 hover:bg-stone-100">取消</button>
          <button id="saveSettingsBtn" type="button"
            class="px-5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-semibold">${escapeHtml(saveButtonText)}</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
  }

  const openFn = () => {
    document.getElementById("apiUrlInput").value = localStorage.getItem(SHARED_STORAGE.API_URL) || "";
    document.getElementById("apiPinInput").value = localStorage.getItem(SHARED_STORAGE.API_PIN) || "";
    modal.classList.remove("hidden");
  };

  const closeFn = () => {
    modal.classList.add("hidden");
    if (typeof onClosedCallback === "function") onClosedCallback();
  };

  document.getElementById("openSettingsBtn")?.addEventListener("click", openFn);
  document.getElementById("closeSettingsBtn")?.addEventListener("click", closeFn);
  document.getElementById("cancelSettingsBtn")?.addEventListener("click", closeFn);
  document.getElementById("logoutClearBtn")?.addEventListener("click", logoutAndClearCache);

  document.getElementById("saveSettingsBtn")?.addEventListener("click", () => {
    const url = document.getElementById("apiUrlInput").value.trim();
    const pin = document.getElementById("apiPinInput").value.trim();
    if (!url) {
      alert("請輸入 Apps Script 部署的 /exec 網址");
      return;
    }
    if (!isValidAppsScriptUrl(url)) {
      alert("API 網址格式無效！\n請確認為 https://script.google.com/macros/s/.../exec 開頭與結尾的正式部署網址。");
      return;
    }
    if (!pin) {
      alert("請輸入通行 PIN 碼");
      return;
    }
    localStorage.setItem(SHARED_STORAGE.API_URL, url);
    localStorage.setItem(SHARED_STORAGE.API_PIN, pin);
    clearHistoryCache();
    localStorage.removeItem(SHARED_STORAGE.CURRENT_USER);
    updateCurrentUserDisplay();
    closeFn();
    if (typeof onSavedCallback === "function") onSavedCallback();
  });

  return { openSettingsModal: openFn, closeSettingsModal: closeFn };
}

/* =========================================================
 * 1.5. 網址驗證、登入者狀態與 POST API 小工具
 * ========================================================= */

function isValidAppsScriptUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    return (
      u.protocol === "https:" &&
      u.hostname === "script.google.com" &&
      /^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(u.pathname) &&
      !u.search &&
      !u.hash
    );
  } catch (e) {
    return false;
  }
}

function getSavedApiConfig() {
  return {
    apiUrl: (localStorage.getItem(SHARED_STORAGE.API_URL) || "").trim(),
    apiPin: (localStorage.getItem(SHARED_STORAGE.API_PIN) || "").trim()
  };
}

function getSavedCurrentUser() {
  try {
    return JSON.parse(localStorage.getItem(SHARED_STORAGE.CURRENT_USER) || "null");
  } catch (e) {
    return null;
  }
}

function getCurrentUserLabel() {
  const user = getSavedCurrentUser();
  if (!user || !user.name) return "尚未登入";
  const roleLabel = user.roleLabel || ((user.role === "管理員" || user.role === "admin") ? "管理員" : "公用帳");
  return `${user.name}（${roleLabel}）`;
}

function updateCurrentUserDisplay() {
  setText("currentUserLabel", getCurrentUserLabel());
}

function logoutAndClearCache() {
  let pendingCount = 0;
  try {
    const q = JSON.parse(localStorage.getItem(SHARED_STORAGE.OFFLINE_QUEUE) || "[]");
    pendingCount = Array.isArray(q) ? q.length : 0;
  } catch (e) {}

  const msg = pendingCount > 0
    ? `確定要登出並清除本機的 PIN 碼與學生快取嗎？\n（注意：尚有 ${pendingCount} 筆離線刷卡待補送，將為您保留以免遺失）`
    : "確定要登出並清除本機的 PIN 碼與學生資料快取嗎？\n（將保留 API 網址，方便下一位同工直接輸入 PIN 登入）";
  if (!confirm(msg)) return;

  localStorage.removeItem(SHARED_STORAGE.API_PIN);
  localStorage.removeItem(SHARED_STORAGE.CURRENT_USER);
  localStorage.removeItem(SHARED_STORAGE.STUDENTS);
  localStorage.removeItem(SHARED_STORAGE.TODAY_LOGS);
  clearHistoryCache();
  window.location.reload();
}

async function postApi(apiUrl, payload) {
  if (!isValidAppsScriptUrl(apiUrl)) {
    throw new Error("API 網址格式無效，請確認為有效的 Apps Script /exec 網址");
  }
  const res = await fetch(apiUrl, {
    method: "POST",
    redirect: "follow",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (data && data.ok && data.user) {
    try {
      localStorage.setItem(SHARED_STORAGE.CURRENT_USER, JSON.stringify(data.user));
    } catch (e) {}
    updateCurrentUserDisplay();
  }
  return data;
}

/* =========================================================
 * 2. 狀態顯示與 DOM 小工具
 * ========================================================= */

function setStatusBadge(text, state = "idle") {
  const badge = document.getElementById("statusBadge");
  if (!badge) return;
  badge.textContent = text;
  badge.className = `status-badge status-badge--${state}`;
}

function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* =========================================================
 * 3. 資料標準化、學生欄位解析與學年度日期運算
 * ========================================================= */

function getStudentId(student, fallbackId = "") {
  return String(student?.id ?? student?.studentId ?? student?.編號 ?? fallbackId).trim();
}

function getStudentName(student) {
  return String(student?.name ?? student?.studentName ?? student?.姓名 ?? "").trim();
}

function getStudentGrade(student) {
  return String(student?.grade ?? student?.年級 ?? "").trim();
}

function isValidStudentRecord(student) {
  if (!student || student.isGuest) return false;
  const id = getStudentId(student);
  const name = getStudentName(student);
  const grade = getStudentGrade(student);
  return Boolean(id && name) &&
    id !== "編號" &&
    id !== "1000" &&
    name !== "姓名" &&
    grade !== "年級" &&
    grade !== "全年級" &&
    grade !== "已畢業";
}

function sortGradesList(grades) {
  return [...grades].sort((a, b) => {
    const ai = GRADE_ORDER.indexOf(a);
    const bi = GRADE_ORDER.indexOf(b);
    if (ai !== -1 || bi !== -1) return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
    return a.localeCompare(b, "zh-Hant");
  });
}

function populateGradeSelect(selectId, studentsMap, { includeGroupOptions = true, allLabel = "全部年級" } = {}) {
  const select = document.getElementById(selectId);
  if (!select) return;

  const currentVal = select.value;
  const gradeSet = new Set();
  Object.values(studentsMap || {})
    .filter(isValidStudentRecord)
    .forEach(s => {
      const g = getStudentGrade(s);
      if (g) gradeSet.add(g);
    });

  const sortedGrades = sortGradesList([...gradeSet]);
  const groupHtml = includeGroupOptions
    ? `
      <option value="toddler">幼兒部（幼幼～幼大）</option>
      <option value="elementary">小學部（一年級～六年級）</option>
    `
    : "";

  select.innerHTML = `
    <option value="all">${allLabel}</option>
    ${groupHtml}
    ${sortedGrades.map(g => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`).join("")}
  `;

  if ([...select.options].some(o => o.value === currentVal)) {
    select.value = currentVal;
  }
}

function matchesGradeFilter(grade, filterValue) {
  if (!filterValue || filterValue === "all") return true;
  if (filterValue === "toddler") return Boolean(grade && grade.startsWith("幼"));
  if (filterValue === "elementary") {
    return ["一年級", "二年級", "三年級", "四年級", "五年級", "六年級"].includes(grade);
  }
  return grade === filterValue;
}

/**
 * 依據所選學年度（或參考日期）推算該學年度（9月～隔年8月）的所有主日
 */
function getAcademicSundays(refDateOrRocYear) {
  let academicYear = getSelectedAcademicYear();

  if (typeof refDateOrRocYear === "number" && refDateOrRocYear >= 100 && refDateOrRocYear <= 200) {
    academicYear = refDateOrRocYear;
  } else if (typeof refDateOrRocYear === "string" && refDateOrRocYear) {
    const m = refDateOrRocYear.match(/(\d{4})[\/\-](\d{1,2})/);
    if (m && !localStorage.getItem(SHARED_STORAGE.ACADEMIC_YEAR)) {
      const baseYear = Number(m[1]);
      const baseMonth = Number(m[2]);
      const startYear = baseMonth >= 9 ? baseYear : baseYear - 1;
      academicYear = startYear - 1911;
    }
  }

  const startYear = academicYear + 1911;
  const startDate = new Date(startYear, 8, 1);
  const endDate = new Date(startYear + 1, 7, 31);

  const firstSunday = new Date(startDate);
  const diff = (7 - firstSunday.getDay()) % 7;
  firstSunday.setDate(firstSunday.getDate() + diff);

  const sundays = [];
  const cursor = new Date(firstSunday);
  while (cursor <= endDate) {
    const y = cursor.getFullYear();
    const mm = String(cursor.getMonth() + 1).padStart(2, "0");
    const dd = String(cursor.getDate()).padStart(2, "0");
    sundays.push({
      full: `${y}/${mm}/${dd}`,
      monthLabel: `${cursor.getMonth() + 1}月`,
      shortLabel: `${cursor.getMonth() + 1}/${cursor.getDate()}`
    });
    cursor.setDate(cursor.getDate() + 7);
  }
  return {
    academicYear,
    sundays
  };
}

function formatMonthDayDisplay(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})T/);
  if (iso) {
    const d = new Date(text);
    if (!isNaN(d.getTime())) {
      const taipei = new Date(d.getTime() + 8 * 60 * 60 * 1000);
      return `${String(taipei.getUTCMonth() + 1).padStart(2, "0")}/${String(taipei.getUTCDate()).padStart(2, "0")}`;
    }
  }
  const m = text.match(/(\d{1,2})[\/\-月](\d{1,2})/);
  if (m) return `${m[1].padStart(2, "0")}/${m[2].padStart(2, "0")}`;
  return text;
}

/* =========================================================
 * 4. API 資料讀取與報表分頁統一初始化器
 * ========================================================= */

function normalizeHistoryData(data) {
  const candidates = [data?.logs, data?.history, data?.allLogs, data?.todayLogs];
  const rawLogs = candidates.find(value => Array.isArray(value) && value.length > 0) || [];
  const selectedYear = getSelectedAcademicYear();

  const filteredLogs = Array.isArray(rawLogs)
    ? rawLogs.filter(item => isDateInAcademicYear(item.attendDate, selectedYear))
    : [];

  return {
    ...data,
    selectedAcademicYear: selectedYear,
    students: data?.students || {},
    allRawLogs: Array.isArray(rawLogs) ? rawLogs : [],
    logs: filteredLogs
  };
}

async function fetchHistoryData(forceRefresh = false) {
  const { apiUrl, apiPin } = getSavedApiConfig();
  if (!apiUrl || !apiPin) {
    throw new Error("尚未設定 API 連線網址或 PIN 碼，請點擊右上角「☰ 選單 → ⚙️ 連線設定」");
  }

  const savedUser = getSavedCurrentUser();
  const isSavedAdmin = Boolean(savedUser && (savedUser.role === "管理員" || savedUser.roleLabel === "管理員" || savedUser.role === "admin"));
  if (!forceRefresh && isSavedAdmin) {
    try {
      const cached = JSON.parse(sessionStorage.getItem(SHARED_STORAGE.HISTORY_CACHE) || localStorage.getItem(SHARED_STORAGE.HISTORY_CACHE) || "null");
      if (cached && cached.timestamp && (Date.now() - cached.timestamp < 900000)) {
        return normalizeHistoryData(cached.data);
      }
    } catch (e) {}
  }

  const data = await postApi(apiUrl, { action: "history", pin: apiPin });
  if (!data.ok) {
    if (/未授權|權限不足|PIN/i.test(data.error || "")) {
      clearHistoryCache();
    }
    throw new Error(data.error || "API 讀取失敗");
  }

  try {
    const payloadStr = JSON.stringify({ timestamp: Date.now(), data });
    sessionStorage.setItem(SHARED_STORAGE.HISTORY_CACHE, payloadStr);
    localStorage.setItem(SHARED_STORAGE.HISTORY_CACHE, payloadStr);
  } catch (e) {}

  return normalizeHistoryData(data);
}

function downloadSheetXlsx({ rows, sheetName, fileNamePrefix, colWidths = [], targetAttendDate = "" }) {
  if (typeof XLSX === "undefined") {
    alert("XLSX 下載元件尚未載入，請重新整理頁面後再試。");
    return;
  }
  if (!Array.isArray(rows) || rows.length <= 1) {
    alert("目前沒有可下載的篩選結果。");
    return;
  }

  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.aoa_to_sheet(rows);
  if (colWidths.length > 0) {
    worksheet["!cols"] = colWidths.map(w => ({ wch: w }));
  }

  XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
  const yearTag = `${getSelectedAcademicYear()}學年`;
  const dateSuffix = String(targetAttendDate || "").replace(/[\/\-]/g, "");
  XLSX.writeFile(workbook, `${fileNamePrefix}_${yearTag}_${dateSuffix || "總表"}.xlsx`);
}

/**
 * 報表分頁統一啟動器（stats.html / times.html / guests.html / roster.html 共用）
 * 切換學年度時，會直接從快取資料即時重新篩選並重繪報表（0 延遲）
 */
function initReportPage({
  title,
  refreshLabel = "🔄 同步資料",
  showDownloadXlsx = true,
  filterIds = [],
  onDataLoaded,
  onRender,
  onDownloadXlsx,
  onError
}) {
  document.addEventListener("DOMContentLoaded", () => {
    const loadFn = async (forceRefresh = false) => {
      setStatusBadge("同步中...", "idle");
      try {
        const data = await fetchHistoryData(forceRefresh);
        updateCurrentUserDisplay();
        if (typeof onDataLoaded === "function") onDataLoaded(data);
        if (typeof onRender === "function") onRender(data);
        setStatusBadge(`✅ 已同步`, "ok");
      } catch (err) {
        updateCurrentUserDisplay();
        setStatusBadge("⚠️ 連線失敗", "error");
        if (typeof onError === "function") onError(err);
      }
    };

    renderSharedHeader({
      title,
      refreshLabel,
      showDownloadXlsx,
      showAcademicYearControl: true,
      showAdminDateControl: false,
      onAcademicYearChanged: () => loadFn(false)
    });

    ensureSettingsModal({
      saveButtonText: "儲存並重新載入",
      onSavedCallback: () => loadFn(true)
    });

    document.getElementById("refreshBtn")?.addEventListener("click", () => loadFn(true));
    if (showDownloadXlsx && typeof onDownloadXlsx === "function") {
      document.getElementById("downloadXlsxBtn")?.addEventListener("click", onDownloadXlsx);
    }

    filterIds.forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      const evt = el.tagName === "INPUT" ? "input" : "change";
      el.addEventListener(evt, () => {
        if (typeof onRender === "function") onRender();
      });
    });

    loadFn(false);
  });
}
