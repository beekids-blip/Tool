/**
 * script.js
 * 兒童牧區獨立簽到簽退前端邏輯（已整合 site.js、新朋友雙軌嚴格隔離、當時年級快照與主日回報四步驟引導精靈）
 */

let currentMode = "auto"; // "auto" | "in" | "out" | "guest"
let currentLogFilter = "all"; // "all" | "簽到" | "簽退"
let currentDashboard = "logs";
let selectedGrade = "";
let studentsMap = {};
let todayLogs = [];
let targetAttendDate = "";
let defaultAttendDate = ""; // 後端回傳的當週預設日期（yyyy/MM/dd）
let customAttendDate = "";  // 管理員手動指定的日期（僅存記憶體，重新整理即回到當週）
let isServerTestMode = false;
let modalController = null;

// 主日聚會回報精靈狀態
const CLOSING_CHECKLIST_ITEMS = [
  "收回小孩名牌",
  "收回老師名牌",
  "擺回扭蛋機",
  "收回A3公告",
  "還麥克風",
  "確認行政區沒有遺留物品"
];
let currentReportStep = 1;
let checklistState = new Array(CLOSING_CHECKLIST_ITEMS.length).fill(false);

// DOM 元素
const studentInput = document.getElementById("studentInput");
const scanForm = document.getElementById("scanForm");
const feedbackCard = document.getElementById("feedbackCard");
const feedbackBadge = document.getElementById("feedbackBadge");
const feedbackTitle = document.getElementById("feedbackTitle");
const feedbackSub = document.getElementById("feedbackSub");
const feedbackNotice = document.getElementById("feedbackNotice");
const feedbackActions = document.getElementById("feedbackActions");
const recentLogsList = document.getElementById("recentLogsList");

document.addEventListener("DOMContentLoaded", () => {
  renderSharedHeader({
    title: "Bee Kids｜簽到台",
    refreshLabel: "🔄 同步資料",
    showDownloadXlsx: false,
    showAcademicYearControl: true,
    showAdminDateControl: true,
    extraMenuButtonsHtml: `
      <button id="openSundayReportBtn" type="button"
        class="col-span-2 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-200 transition">
        📋 主日聚會回報
      </button>
      <button id="openGuideBtn" type="button"
        class="col-span-2 px-3 py-1.5 rounded-lg text-xs font-semibold bg-stone-100 hover:bg-stone-200 text-stone-800 border border-stone-200 transition">
        📖 使用說明
      </button>
    `
  });

  setStatusBadge("未連線", "idle");

  modalController = ensureSettingsModal({
    helperText: "請先貼上副本試算表部署後的網址測試；確認穩定後再換成正式試算表網址。",
    saveButtonText: "儲存並連線測試",
    onSavedCallback: () => {
      customAttendDate = "";
      updateDateControlUI();
      syncFromServer(false);
    },
    onClosedCallback: () => {
      if (studentInput) studentInput.focus();
    }
  });

  loadLocalCache();
  bindEvents();
  bindSundayReportModal();
  bindGuideModal();
  updateDateControlUI();
  renderStatsAndLogs();
  updateOfflineBanner();

  const { apiUrl: savedUrl, apiPin: savedPin } = getSavedApiConfig();
  if (savedUrl && savedPin) {
    syncFromServer(true);
  } else {
    modalController.openSettingsModal();
  }

  // 每 30 秒自動嘗試補送離線佇列
  setInterval(flushOfflineQueue, 30000);
});

function loadLocalCache() {
  try {
    const s = localStorage.getItem(SHARED_STORAGE.STUDENTS);
    if (s) studentsMap = JSON.parse(s);
    const l = localStorage.getItem(SHARED_STORAGE.TODAY_LOGS);
    if (l) todayLogs = JSON.parse(l);
  } catch (e) {
    console.warn("讀取本地快取失敗", e);
  }
}

function saveLocalCache() {
  try {
    localStorage.setItem(SHARED_STORAGE.STUDENTS, JSON.stringify(studentsMap));
    localStorage.setItem(SHARED_STORAGE.TODAY_LOGS, JSON.stringify(todayLogs));
  } catch (e) {}
}

/* =========================================================
 * 核心身分與紀錄識別工具（徹底區分會友與新朋友，優先保留當時年級）
 * ========================================================= */

function isGuestRecord(student) {
  if (!student) return false;
  if (student.isGuest === true) return true;
  const rawId = getStudentId(student);
  return !rawId || rawId === "新朋友" || rawId.startsWith("guest:");
}

function findGuestByName(name) {
  const target = String(name || "").trim();
  if (!target) return [];
  return Object.entries(studentsMap).filter(([, st]) =>
    isGuestRecord(st) && getStudentName(st) === target
  );
}

function findRegularByName(name, exact = true) {
  const target = String(name || "").trim();
  if (!target) return [];
  return Object.entries(studentsMap).filter(([, st]) => {
    if (isGuestRecord(st)) return false;
    const stName = getStudentName(st);
    return exact ? stName === target : stName.includes(target);
  });
}

/**
 * 解析單筆刷卡紀錄對應的身分、唯一統計鍵值與顯示資訊
 * 優先採用紀錄當下儲存的年級（log.grade），若舊紀錄未存年級則回退抓取名單現有年級
 */
function resolveLogIdentity(log) {
  const rawId = String(log?.id || "").trim();
  const rawName = String(log?.name || "").trim();
  const hasRealId = Boolean(rawId && rawId !== "新朋友" && !rawId.startsWith("guest:"));

  let student = null;
  if (hasRealId) {
    const entry = Object.entries(studentsMap).find(([key, st]) =>
      !isGuestRecord(st) && (String(key) === rawId || getStudentId(st, key) === rawId)
    );
    if (entry) student = entry[1];
  }

  let isGuest = Boolean(log?.isGuest || rawId === "新朋友" || rawId.startsWith("guest:"));
  if (!student && rawName) {
    const guestMatches = findGuestByName(rawName);
    if (guestMatches.length > 0) {
      student = guestMatches[0][1];
      isGuest = true;
    }
  }
  if (!hasRealId && rawName) {
    isGuest = true;
  }

  const name = student ? getStudentName(student) : (rawName || rawId);
  const recordedGrade = String(log?.grade || "").trim();
  const grade = recordedGrade || (student ? getStudentGrade(student) : "");
  const personKey = isGuest
    ? `guest:${name || rawId}`
    : `reg:${hasRealId ? rawId : name}`;

  return {
    personKey,
    id: isGuest ? "新朋友" : (hasRealId ? rawId : ""),
    name,
    grade,
    isGuest,
    student
  };
}

function bindEvents() {
  document.querySelectorAll(".dashboard-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".dashboard-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      currentDashboard = btn.dataset.dashboard;
      renderDashboard();
    });
  });

  document.getElementById("gradeSelect")?.addEventListener("change", e => {
    selectedGrade = e.target.value;
    renderDashboard();
  });

  // 刷卡判斷模式切換（下拉選單＋狀態指示點同步）
  const modeSelect = document.getElementById("modeSelect");
  const modeDot = document.getElementById("modeDot");

  const MODE_DOT_COLORS = {
    auto: "pointer-events-none absolute left-3 w-2 h-2 rounded-full bg-emerald-600",
    in: "pointer-events-none absolute left-3 w-2 h-2 rounded-full bg-green-600",
    out: "pointer-events-none absolute left-3 w-2 h-2 rounded-full bg-sky-600",
    guest: "pointer-events-none absolute left-3 w-2 h-2 rounded-full bg-amber-500"
  };

  modeSelect?.addEventListener("change", e => {
    currentMode = e.target.value;
    if (modeDot) {
      modeDot.className = MODE_DOT_COLORS[currentMode] || MODE_DOT_COLORS.auto;
    }

    const guestPanel = document.getElementById("guestPanel");
    const modeHint = document.getElementById("modeHint");
    const scanHelp = document.getElementById("scanHelp");

    if (currentMode === "guest") {
      scanForm?.classList.add("hidden");
      scanHelp?.classList.add("invisible");
      guestPanel?.classList.remove("hidden");
      if (modeHint) {
        modeHint.textContent = "";
      }
      document.getElementById("guestNameInput")?.focus();
    } else {
      scanForm?.classList.remove("hidden");
      scanHelp?.classList.remove("invisible");
      guestPanel?.classList.add("hidden");
      if (modeHint) {
        if (currentMode === "auto") {
          modeHint.textContent = "自動判斷簽到／簽退（10 分鐘內防呆）";
        } else if (currentMode === "in") {
          modeHint.textContent = "一律記為「簽到」（僅限正式會友）";
        } else if (currentMode === "out") {
          modeHint.textContent = "一律記為「簽退」（僅限正式會友）";
        }
      }
      studentInput?.focus();
    }
  });

  // 即時刷卡紀錄篩選切換（全部 / 簽到 / 簽退）
  document.querySelectorAll(".log-filter-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".log-filter-btn").forEach(b => {
        b.classList.remove("bg-white", "text-stone-900", "font-semibold", "shadow-xs");
        b.classList.add("text-stone-600", "font-medium");
      });
      btn.classList.add("bg-white", "text-stone-900", "font-semibold", "shadow-xs");
      btn.classList.remove("text-stone-600", "font-medium");

      currentLogFilter = btn.dataset.filter;
      renderStatsAndLogs();
      studentInput?.focus();
    });
  });

  // 一般會友刷卡送出
  scanForm?.addEventListener("submit", e => {
    e.preventDefault();
    const raw = studentInput.value.trim();
    studentInput.value = "";
    studentInput.focus();
    if (!raw) return;
    handleScanInput(raw);
  });

  // 新朋友登記送出：直接比對已載入的本機名冊（不再每次重抓整個後台）
  document.getElementById("guestPanel")?.addEventListener("submit", e => {
    e.preventDefault();
    const nameInput = document.getElementById("guestNameInput");
    const name = nameInput ? nameInput.value.trim() : "";
    if (!name) {
      showFeedback("error", "請輸入新朋友姓名", "新朋友姓名不可為空白");
      playBeep("error");
      return;
    }

    if (Object.keys(studentsMap).length === 0) {
      showFeedback("error", "尚未載入名冊資料", "請先點擊上方「資料處理 → 同步資料」後再簽到");
      playBeep("error");
      return;
    }

    const guestMatches = findGuestByName(name);
    const regularMatches = findRegularByName(name, true);

    if (guestMatches.length === 0) {
      if (regularMatches.length > 0) {
        const [regKey, regStudent] = regularMatches[0];
        const regId = getStudentId(regStudent, regKey);
        const regGrade = getStudentGrade(regStudent);
        showFeedback(
          "error",
          `「${name}」已是正式會友（#${regId}）`,
          `請切換至「智慧自動」模式輸入編號或姓名簽到，避免人頭誤計入新朋友（年級：${regGrade || "未分類"}）`
        );
      } else {
        showFeedback(
          "error",
          `查無新朋友「${name}」`,
          "此姓名尚未建立資料卡，是否要立即登入資料卡？"
        );
        if (feedbackActions) {
          feedbackActions.innerHTML = `
            <button type="button" id="openGuestCardFromFeedbackBtn"
              class="px-5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-bold shadow-sm transition">
              登入資料卡
            </button>
          `;
          feedbackActions.classList.remove("hidden");
          document.getElementById("openGuestCardFromFeedbackBtn")?.addEventListener("click", () => {
            openGuestCardModal(name);
          });
        }
      }
      playBeep("error");
      nameInput?.focus();
      return;
    }

    if (guestMatches.length > 1) {
      const listStr = guestMatches
        .map(([, m]) => `${getStudentName(m)}（${getStudentGrade(m) || "未填年級"}）`)
        .join("、");
      showFeedback("error", "新朋友名冊中有多位同名資料", `請先至試算表區分姓名後再簽到：${listStr}`);
      playBeep("error");
      return;
    }

    const [, guest] = guestMatches[0];
    const guestIdentity = String(guest.identity || "").trim();
    const guestInfo = `上次出席日期：${guest.lastAttendanceDate || "無"}`;
    if (guestIdentity === "A已穩定") {
      alert(`A已穩定：此資料為已穩定學生，請確認是否要以新朋友模式簽到。\n${guestInfo}`);
    }

    if (nameInput) {
      nameInput.value = "";
      nameInput.focus();
    }
    submitAttendanceRecord({
      studentId: "",
      studentName: getStudentName(guest),
      grade: getStudentGrade(guest),
      type: "簽到",
      isGuest: true,
      lastAttendanceDate: guest.lastAttendanceDate || "",
      notice: guestInfo
    });
  });

  bindGuestCardModal();

  // 手動同步資料（由 site.js 統一生成 #refreshBtn）
  document.getElementById("refreshBtn")?.addEventListener("click", () => syncFromServer(false));

  // 立即補送離線佇列
  document.getElementById("retryQueueBtn")?.addEventListener("click", flushOfflineQueue);

  // 管理員指定出席日期（優先使用 15 分鐘歷史快取秒切，不再每次重抓整個後台）
  const applyLogsForDate = (rawLogs, effectiveDate) => {
    const normTarget = toSlashDate(effectiveDate) || effectiveDate;
    targetAttendDate = normTarget;
    todayLogs = (Array.isArray(rawLogs) ? rawLogs : []).filter(item => {
      const d = toSlashDate(item?.attendDate) || String(item?.attendDate || "").trim();
      return d === normTarget;
    });
    saveLocalCache();
    updateDateControlUI();
    renderStatsAndLogs();
  };

  const inferAcademicYearFromDate = dateStr => {
    const m = String(dateStr || "").match(/^(\d{4})[\/\-](\d{1,2})/);
    if (!m) return getSelectedAcademicYear();
    const y = Number(m[1]);
    const month = Number(m[2]);
    return (month >= 9 ? y : y - 1) - 1911;
  };

  const switchAttendDateFast = async effectiveDate => {
    if (!effectiveDate) return;
    const targetYear = inferAcademicYearFromDate(effectiveDate);
    const cacheKey = getHistoryCacheKey(targetYear);

    // 1. 優先讀取該學年度 15 分鐘內有效的本機快取（0 延遲）
    try {
      const cached = JSON.parse(
        sessionStorage.getItem(cacheKey) ||
        localStorage.getItem(cacheKey) ||
        "null"
      );
      if (cached && cached.timestamp && (Date.now() - cached.timestamp < 900000) && cached.data) {
        const allLogs = cached.data.logs || cached.data.history || cached.data.allLogs || [];
        applyLogsForDate(allLogs, effectiveDate);
        setStatusBadge("✅ 已同步", "ok");
        showFeedback("in", "已切換日期", `${effectiveDate}（共 ${todayLogs.length} 筆紀錄）`);
        return;
      }
    } catch (e) {}

    // 2. 該學年度沒有快取時才抓一次（後端只回傳該學年度）
    setStatusBadge("同步中...", "idle");
    try {
      const data = await fetchHistoryData(false, targetYear);
      if (data.students && Object.keys(data.students).length > 0) {
        studentsMap = data.students;
      }
      if (data.defaultAttendDate) defaultAttendDate = data.defaultAttendDate;
      applyLogsForDate(data.allRawLogs || data.logs || [], effectiveDate);
      setStatusBadge("✅ 已同步", "ok");
      showFeedback("in", "已切換日期", `${effectiveDate}（共 ${todayLogs.length} 筆紀錄）`);
    } catch (err) {
      setStatusBadge("⚠️ 連線失敗", "error");
      showFeedback("error", "切換日期失敗", err.message);
    }
  };

  const handleResetDate = () => {
    if (!customAttendDate) return;
    customAttendDate = "";
    updateDateControlUI();
    if (defaultAttendDate) switchAttendDateFast(defaultAttendDate);
    else syncFromServer(false);
    studentInput?.focus();
  };

  document.getElementById("attendDateInput")?.addEventListener("change", e => {
    if (!isCurrentUserAdmin()) {
      customAttendDate = "";
      updateDateControlUI();
      return;
    }
    const picked = toSlashDate(e.target.value);
    if (!picked || (defaultAttendDate && picked === defaultAttendDate)) {
      customAttendDate = "";
      updateDateControlUI();
      if (defaultAttendDate) switchAttendDateFast(defaultAttendDate);
      else syncFromServer(false);
    } else {
      customAttendDate = picked;
      updateDateControlUI();
      switchAttendDateFast(picked);
    }
  });

  document.getElementById("resetDateBtn")?.addEventListener("click", handleResetDate);
  document.getElementById("bannerResetDateBtn")?.addEventListener("click", handleResetDate);
}

/* =========================================================
 * 主日聚會回報四步驟引導精靈
 * ========================================================= */

function bindSundayReportModal() {
  const modal = document.getElementById("sundayReportModal");
  const openBtn = document.getElementById("openSundayReportBtn");
  const closeBtn = document.getElementById("closeReportBtn");
  const cancelBtn = document.getElementById("cancelReportBtn");
  const prevStepBtn = document.getElementById("reportPrevStepBtn");
  const step1NextBtn = document.getElementById("step1NextBtn");
  const step2SkipBtn = document.getElementById("step2SkipBtn");
  const step2ActionBtn = document.getElementById("step2ActionBtn");
  const step3NextBtn = document.getElementById("step3NextBtn");
  const copyBtn = document.getElementById("copyReportBtn");
  const manualNoteInput = document.getElementById("reportManualNoteInput");
  const previewText = document.getElementById("reportPreviewText");

  const closeFn = () => {
    modal?.classList.add("hidden");
    studentInput?.focus();
  };

  openBtn?.addEventListener("click", () => {
    const menu = document.querySelector(".header-menu");
    if (menu) menu.open = false;
    openSundayReportModal(true);
  });

  closeBtn?.addEventListener("click", closeFn);
  cancelBtn?.addEventListener("click", closeFn);

  prevStepBtn?.addEventListener("click", () => {
    if (currentReportStep > 1) {
      setReportStep(currentReportStep - 1);
    }
  });

  step1NextBtn?.addEventListener("click", () => {
    if (!checklistState.every(Boolean)) return;
    setReportStep(2);
  });

  step2SkipBtn?.addEventListener("click", () => {
    setReportStep(3);
  });

  step2ActionBtn?.addEventListener("click", async () => {
    const pending = getUncheckedOutPersons();
    if (pending.length === 0) {
      setReportStep(3);
      return;
    }
    const success = await handleBatchBackfillSignOut();
    if (success) {
      setReportStep(3);
    }
  });

  step3NextBtn?.addEventListener("click", () => {
    setReportStep(4);
  });

  manualNoteInput?.addEventListener("input", () => {
    if (previewText) previewText.value = generateSundayReportText();
  });

  copyBtn?.addEventListener("click", async () => {
    if (!previewText) return;
    const text = previewText.value;
    if (!text.trim()) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      previewText.select();
      document.execCommand("copy");
    }
    const origLabel = copyBtn.textContent;
    copyBtn.textContent = "✅ 已複製回報訊息";
    copyBtn.classList.replace("bg-emerald-700", "bg-stone-800");
    setTimeout(() => {
      copyBtn.textContent = origLabel;
      copyBtn.classList.replace("bg-stone-800", "bg-emerald-700");
    }, 2000);
  });
}

async function openSundayReportModal(resetChecklist = true) {
  const modal = document.getElementById("sundayReportModal");
  const statusEl = document.getElementById("reportSyncStatus");

  if (resetChecklist) {
    checklistState = new Array(CLOSING_CHECKLIST_ITEMS.length).fill(false);
    currentReportStep = 1;
  }

  modal?.classList.remove("hidden");
  renderChecklistStep1();
  setReportStep(currentReportStep);

  if (statusEl) statusEl.textContent = "⏳ 正在補送離線紀錄並與試算表同步最新名單...";

  await flushOfflineQueue();
  const synced = await syncFromServer(true);

  if (statusEl) {
    statusEl.textContent = synced ? "" : "⚠️ 無法連線至後台，目前依本機最新紀錄進行確認";
  }

  renderUncheckedOutStep2();
  const previewText = document.getElementById("reportPreviewText");
  if (previewText) previewText.value = generateSundayReportText();
  setReportStep(currentReportStep);
}

function setReportStep(step) {
  currentReportStep = step;

  const titleEl = document.getElementById("reportStepTitle");
  const titles = {
    1: "📋 步驟 1/4：聚會結束檢查清單",
    2: "⏳ 步驟 2/4：尚未簽退名單確認",
    3: "📌 步驟 3/4：填寫主日回報注意事項",
    4: "📨 步驟 4/4：主日聚會回報（給聚會負責人）"
  };
  if (titleEl) titleEl.textContent = titles[step] || titles[1];

  // 更新四段式進度條外觀
  [1, 2, 3, 4].forEach(idx => {
    const ind = document.getElementById(`stepIndicator${idx}`);
    if (!ind) return;
    if (idx === step) {
      ind.className = "px-2 py-1.5 rounded-lg bg-emerald-700 text-white text-center transition shadow-xs";
    } else if (idx < step) {
      ind.className = "px-2 py-1.5 rounded-lg bg-emerald-100 text-emerald-800 text-center transition";
    } else {
      ind.className = "px-2 py-1.5 rounded-lg bg-stone-100 text-stone-400 text-center transition";
    }
  });

  // 切換四個內容面板
  document.getElementById("reportStep1Panel")?.classList.toggle("hidden", step !== 1);
  document.getElementById("reportStep2Panel")?.classList.toggle("hidden", step !== 2);
  document.getElementById("reportStep3Panel")?.classList.toggle("hidden", step !== 3);
  document.getElementById("reportStep4Panel")?.classList.toggle("hidden", step !== 4);

  // 控制底部按鈕顯示
  const prevBtn = document.getElementById("reportPrevStepBtn");
  const step1NextBtn = document.getElementById("step1NextBtn");
  const step2SkipBtn = document.getElementById("step2SkipBtn");
  const step2ActionBtn = document.getElementById("step2ActionBtn");
  const step3NextBtn = document.getElementById("step3NextBtn");
  const copyBtn = document.getElementById("copyReportBtn");

  prevBtn?.classList.toggle("hidden", step === 1);
  step1NextBtn?.classList.toggle("hidden", step !== 1);
  step3NextBtn?.classList.toggle("hidden", step !== 3);
  copyBtn?.classList.toggle("hidden", step !== 4);

  if (step === 1) {
    step2SkipBtn?.classList.add("hidden");
    step2ActionBtn?.classList.add("hidden");
    renderChecklistStep1();
  } else if (step === 2) {
    renderUncheckedOutStep2();
  } else if (step === 3) {
    step2SkipBtn?.classList.add("hidden");
    step2ActionBtn?.classList.add("hidden");
    document.getElementById("reportManualNoteInput")?.focus();
  } else if (step === 4) {
    step2SkipBtn?.classList.add("hidden");
    step2ActionBtn?.classList.add("hidden");
    const previewText = document.getElementById("reportPreviewText");
    if (previewText) previewText.value = generateSundayReportText();
  }
}

function renderChecklistStep1() {
  const container = document.getElementById("checklistItemsContainer");
  const nextBtn = document.getElementById("step1NextBtn");
  if (!container) return;

  container.innerHTML = CLOSING_CHECKLIST_ITEMS.map((label, idx) => {
    const checked = Boolean(checklistState[idx]);
    const rowStyle = checked
      ? "bg-emerald-50 border-emerald-400 text-emerald-950"
      : "bg-stone-50 border-stone-200 text-stone-800 hover:bg-stone-100";
    return `
      <label class="flex items-center gap-3 p-3 rounded-xl border cursor-pointer select-none transition ${rowStyle}">
        <input type="checkbox" data-check-idx="${idx}" ${checked ? "checked" : ""}
          class="w-4 h-4 rounded text-emerald-600 focus:ring-emerald-600" />
        <span class="text-sm font-semibold flex-1">${escapeHtml(label)}</span>
        <span class="text-xs font-bold ${checked ? "text-emerald-700" : "text-stone-400"}">
          ${checked ? "✓ 已完成" : "待確認"}
        </span>
      </label>
    `;
  }).join("");

  container.querySelectorAll("input[type='checkbox']").forEach(cb => {
    cb.addEventListener("change", e => {
      const idx = Number(e.target.dataset.checkIdx);
      checklistState[idx] = e.target.checked;
      renderChecklistStep1();
    });
  });

  const checkedCount = checklistState.filter(Boolean).length;
  const totalCount = CLOSING_CHECKLIST_ITEMS.length;
  const allChecked = checkedCount === totalCount;

  if (nextBtn) {
    nextBtn.disabled = !allChecked;
    nextBtn.textContent = allChecked
      ? `全部確認完成，下一步 →`
      : `下一步（${checkedCount}/${totalCount}）→`;
    nextBtn.className = allChecked
      ? "px-5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold shadow-sm transition cursor-pointer"
      : "px-5 py-2 rounded-xl bg-stone-300 text-stone-500 cursor-not-allowed text-xs font-bold transition";
  }
}

function renderUncheckedOutStep2() {
  const pending = getUncheckedOutPersons();
  const box = document.getElementById("uncheckedOutSummaryBox");
  const header = document.getElementById("uncheckedOutHeader");
  const listBox = document.getElementById("uncheckedOutListBox");
  const hint = document.getElementById("uncheckedOutHint");
  const skipBtn = document.getElementById("step2SkipBtn");
  const actionBtn = document.getElementById("step2ActionBtn");

  if (!box || !header || !listBox) return;

  if (pending.length === 0) {
    box.className = "p-4 rounded-xl border border-emerald-200 bg-emerald-50/70";
    header.className = "text-sm font-bold text-emerald-900 mb-1";
    header.textContent = "🎉 太棒了！今日所有出席學生皆已完成簽退";
    listBox.innerHTML = "";
    if (hint) hint.textContent = "";

    if (currentReportStep === 2) {
      skipBtn?.classList.add("hidden");
      if (actionBtn) {
        actionBtn.classList.remove("hidden");
        actionBtn.textContent = "下一步 →";
        actionBtn.className = "px-5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold shadow-sm transition";
      }
    }
  } else {
    box.className = "p-4 rounded-xl border border-amber-200 bg-amber-50/70";
    header.className = "text-sm font-bold text-amber-900 mb-2";
    header.textContent = `⏳ 尚未簽退名單（共 ${pending.length} 人）`;
    listBox.innerHTML = pending.map(p => {
      const label = p.isGuest ? `${p.name}（新朋友）` : `${p.name}${p.grade ? `・${p.grade}` : ""}`;
      const badgeCls = p.isGuest
        ? "bg-amber-100 border-amber-300 text-amber-900"
        : "bg-white border-stone-300 text-stone-800";
      return `<span class="px-2.5 py-1 rounded-lg border text-xs font-semibold ${badgeCls}">${escapeHtml(label)}</span>`;
    }).join("");

    if (hint) {
      hint.textContent = "請向同工或教室確認以上孩子是否皆已由家長接回。確認無誤後點擊下方「確認無誤，一鍵補簽退」，系統將於試算表記為「補」並自動進入最後一步。";
    }

    if (currentReportStep === 2) {
      skipBtn?.classList.remove("hidden");
      if (actionBtn) {
        actionBtn.classList.remove("hidden");
        actionBtn.textContent = `✅ 確認無誤，一鍵補簽退（${pending.length} 人）`;
        actionBtn.className = "px-5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shadow-sm transition";
      }
    }
  }
}

function getUncheckedOutPersons() {
  const isCheckIn = type => type === "簽到" || type === "測試";
  const inPersons = new Map();
  const outKeys = new Set();

  todayLogs.forEach(log => {
    const resolved = resolveLogIdentity(log);
    if (!resolved.name && !resolved.id) return;
    if (isCheckIn(log.type) && !inPersons.has(resolved.personKey)) {
      inPersons.set(resolved.personKey, { ...resolved, firstLog: log });
    }
    if (log.type === "簽退") {
      outKeys.add(resolved.personKey);
    }
  });

  const pending = [];
  inPersons.forEach((person, personKey) => {
    if (!outKeys.has(personKey)) {
      pending.push(person);
    }
  });
  return pending;
}

async function handleBatchBackfillSignOut() {
  const pending = getUncheckedOutPersons();
  if (pending.length === 0) return true;

  const now = new Date();
  const pad = n => String(n).padStart(2, "0");
  const fullClientTime = `${now.getFullYear()}/${pad(now.getMonth() + 1)}/${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  const displayType = isServerTestMode ? "測試" : "簽退";

  const recordsPayload = pending.map(p => {
    todayLogs.push({
      opTime: fullClientTime,
      attendDate: targetAttendDate,
      type: displayType,
      id: p.isGuest ? "" : p.id,
      name: p.name,
      grade: p.grade,
      isGuest: p.isGuest,
      isManualBackfill: true,
      clientTimestamp: Date.now()
    });

    return {
      studentId: p.isGuest ? "" : p.id,
      studentName: p.name,
      grade: p.grade,
      type: "簽退",
      isGuest: p.isGuest,
      isManualBackfill: true,
      attendDate: targetAttendDate,
      clientTime: fullClientTime
    };
  });

  if (!isUsingCustomDate()) {
    saveLocalCache();
  }
  renderStatsAndLogs();

  const statusEl = document.getElementById("reportSyncStatus");
  const { apiUrl, apiPin } = getSavedApiConfig();
  if (!apiUrl || !apiPin) return true;

  if (statusEl) statusEl.textContent = `⏳ 正在寫入 ${pending.length} 筆補簽退紀錄至試算表...`;
  try {
    const result = await postApi(apiUrl, {
      action: "record",
      pin: apiPin,
      records: recordsPayload
    });
    if (!result.ok) throw new Error(result.error || "寫入失敗");
    clearHistoryCache();
    if (statusEl) statusEl.textContent = `✅ 已完成 ${pending.length} 人一鍵補簽退（試算表記為「補」）`;
  } catch (err) {
    recordsPayload.forEach(rec => enqueueOfflineRecord(rec));
    if (statusEl) statusEl.textContent = `⚠️ 網路異常，已將 ${pending.length} 筆補簽退暫存於本機佇列，稍後自動補送`;
  }
  return true;
}

function generateSundayReportText() {
  const isCheckIn = type => type === "簽到" || type === "測試";
  const inPersons = new Map();
  const outKeys = new Set();

  todayLogs.forEach(log => {
    const resolved = resolveLogIdentity(log);
    if (!resolved.name && !resolved.id) return;

    if (isCheckIn(log.type)) {
      if (!inPersons.has(resolved.personKey)) {
        inPersons.set(resolved.personKey, { ...resolved, firstLog: log });
      }
    }
    if (log.type === "簽退") {
      outKeys.add(resolved.personKey);
    }
  });

  let toddlerCount = 0;
  let elementaryCount = 0;
  const firstTimeGuests = [];
  const repeatGuests = [];
  const notSignedOutList = [];

  inPersons.forEach((person, personKey) => {
    const { student, firstLog, name, grade, isGuest } = person;

    if (isGuest) {
      const lastDate = String(student?.lastAttendanceDate || firstLog?.lastAttendanceDate || "").trim();
      const identity = String(student?.identity || "").trim();
      const attendCount = Number(student?.attendCount) || 0;
      const isFirstVisit = !lastDate && attendCount <= 1 && !identity.startsWith("B") && !identity.startsWith("A");

      if (isFirstVisit) {
        firstTimeGuests.push(name);
      } else {
        repeatGuests.push(name);
      }
    } else {
      if (matchesGradeFilter(grade, "toddler")) toddlerCount++;
      else if (matchesGradeFilter(grade, "elementary")) elementaryCount++;
    }

    if (!outKeys.has(personKey)) {
      const displayName = isGuest ? `${name}（新朋友）` : name;
      notSignedOutList.push(displayName);
    }
  });

  const totalGuests = firstTimeGuests.length + repeatGuests.length;
  const totalAttend = inPersons.size;
  const dateTitle = targetAttendDate || new Date().toLocaleDateString("zh-TW");
  const manualNote = (document.getElementById("reportManualNoteInput")?.value || "").trim();

  const lines = [
    `【${dateTitle}｜Bee Kids主日回報】`,
    `出席總人數：${totalAttend}人`,
    `會友：幼兒${toddlerCount}人、小學${elementaryCount}人`,
    `新朋友：${totalGuests}人`
  ];

  if (totalGuests > 0) {
    lines.push(``, `🌟 新朋友名單（共 ${totalGuests} 人）`);
    if (firstTimeGuests.length > 0) {
      lines.push(`初次來訪：${firstTimeGuests.join("、")}`);
    }
    if (repeatGuests.length > 0) {
      lines.push(`多次來訪：${repeatGuests.join("、")}`);
    }
  }

  if (notSignedOutList.length > 0) {
    lines.push(
      ``,
      `⏳ 尚未簽退名單（共 ${notSignedOutList.length} 人）`,
      notSignedOutList.join("、")
    );
  }

  if (manualNote) {
    lines.push(
      ``,
      `📌 注意事項`,
      manualNote
    );
  }

  return lines.join("\n");
}

function isCurrentUserAdmin() {
  const user = getSavedCurrentUser();
  return Boolean(user && (user.role === "管理員" || user.roleLabel === "管理員" || user.role === "admin"));
}

function toInputDate(slashDate) {
  const m = String(slashDate || "").trim().match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
  if (!m) return "";
  return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
}

function toSlashDate(inputDate) {
  const m = String(inputDate || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "";
  return `${m[1]}/${m[2]}/${m[3]}`;
}

function isUsingCustomDate() {
  return Boolean(isCurrentUserAdmin() && customAttendDate && defaultAttendDate && customAttendDate !== defaultAttendDate);
}

function updateDateControlUI() {
  const adminCtrl = document.getElementById("adminDateControl");
  const dateInput = document.getElementById("attendDateInput");
  const resetBtn = document.getElementById("resetDateBtn");
  const banner = document.getElementById("customDateBanner");

  const isAdmin = isCurrentUserAdmin();
  if (!isAdmin) customAttendDate = "";

  if (adminCtrl) adminCtrl.classList.toggle("hidden", !isAdmin);

  const effectiveDate = customAttendDate || defaultAttendDate || targetAttendDate;
  if (dateInput) {
    dateInput.value = toInputDate(effectiveDate);
  }

  const isCustom = isUsingCustomDate();
  if (resetBtn) resetBtn.classList.toggle("hidden", !isCustom);
  if (banner) banner.classList.toggle("hidden", !isCustom);
  if (isCustom) {
    setText("customDateText", customAttendDate);
  }
}

/**
 * 從 Apps Script 同步學生名單與今日刷卡狀態（帶入 PIN 碼驗證）
 */
async function syncFromServer(silent = false) {
  const { apiUrl, apiPin } = getSavedApiConfig();
  if (!apiUrl || !apiPin) {
    setStatusBadge("未登入", "idle");
    if (!silent) {
      showFeedback("error", "尚未完成連線設定", "請點擊右上角「☰ 選單 → ⚙️ 連線設定」輸入網址與通行 PIN 碼");
    }
    return null;
  }

  setStatusBadge("同步中...", "idle");

  try {
    const reqPayload = { action: "init", pin: apiPin };
    if (customAttendDate && isCurrentUserAdmin()) {
      reqPayload.attendDate = customAttendDate;
    }

    const data = await postApi(apiUrl, reqPayload);
    if (!data.ok) throw new Error(data.error || "API 回傳錯誤");

    const isAdmin = isCurrentUserAdmin();
    if (!isAdmin) customAttendDate = "";

    studentsMap = data.students || {};
    todayLogs = data.todayLogs || [];
    defaultAttendDate = data.defaultAttendDate || (customAttendDate ? defaultAttendDate : (data.targetAttendDate || ""));
    targetAttendDate = (isAdmin && customAttendDate)
      ? (data.targetAttendDate || customAttendDate)
      : (data.targetAttendDate || defaultAttendDate || "");
    isServerTestMode = Boolean(data.isTestMode);

    if (!isUsingCustomDate()) {
      saveLocalCache();
    }
    updateDateControlUI();
    renderStatsAndLogs();

    if (isServerTestMode) {
      setStatusBadge("🧪 測試版（寫入記為測試）", "warn");
    } else {
      setStatusBadge("✅ 連線中", "ok");
    }

    if (!silent) {
      const dateNote = isUsingCustomDate() ? `指定日期：${targetAttendDate}` : `出席日：${targetAttendDate}`;
      const regularCount = Object.values(studentsMap).filter(st => !isGuestRecord(st)).length;
      showFeedback("in", "資料同步完成", `已載入 ${regularCount} 位會友資料（${dateNote}）`);
    }

    flushOfflineQueue();
    return data;
  } catch (err) {
    setStatusBadge("⚠️ 離線模式", "error");
    if (!silent) {
      showFeedback("error", "連線失敗", err.message);
    }
    return null;
  }
}

/**
 * 處理一般會友條碼或姓名輸入（僅比對正式會友，若輸入新朋友姓名則提醒切換模式）
 */
function handleScanInput(query) {
  const normalized = query.replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)).trim();
  const noLeadingZero = normalized.replace(/^0+(?=\d)/, "");

  let student = null;
  let studentKey = "";

  // 1. 優先比對正式會友編號
  for (const candidate of [normalized, noLeadingZero]) {
    if (!candidate) continue;
    const found = Object.entries(studentsMap).find(([key, st]) =>
      !isGuestRecord(st) && (String(key) === candidate || getStudentId(st, key) === candidate)
    );
    if (found) {
      [studentKey, student] = found;
      break;
    }
  }

  // 2. 若非編號，在正式會友名單中比對姓名
  if (!student) {
    const exactMatches = findRegularByName(normalized, true);
    const matches = exactMatches.length > 0 ? exactMatches : findRegularByName(normalized, false);

    if (matches.length === 1) {
      [studentKey, student] = matches[0];
    } else if (matches.length > 1) {
      const listStr = matches.map(([key, m]) =>
        `${getStudentId(m, key)}:${getStudentName(m)}`
      ).join("、");
      showFeedback("error", "找到多位同名會友，請輸入編號", listStr);
      playBeep("error");
      return;
    }
  }

  // 3. 若正式會友找不到，檢查是否誤在一般模式輸入了新朋友姓名
  if (!student) {
    const guestMatches = findGuestByName(normalized);
    if (guestMatches.length > 0) {
      showFeedback(
        "error",
        `「${normalized}」為新朋友`,
        "請點擊上方「🌟 新朋友」模式進行簽到，人頭才會正確計入新朋友"
      );
    } else {
      showFeedback("error", `查無會友「${normalized}」`, "請確認學生編號，或若為新朋友請切換至「🌟 新朋友」模式");
    }
    playBeep("error");
    return;
  }

  const resolvedId = getStudentId(student, studentKey);
  let actionType = "簽到";
  if (currentMode === "in") {
    actionType = "簽到";
  } else if (currentMode === "out") {
    actionType = "簽退";
  } else {
    const personLogs = todayLogs.filter(l => {
      const r = resolveLogIdentity(l);
      return !r.isGuest && String(r.id) === String(resolvedId);
    });
    if (personLogs.length === 0) {
      actionType = "簽到";
    } else {
      const lastLog = personLogs[personLogs.length - 1];
      if (lastLog.clientTimestamp && (Date.now() - lastLog.clientTimestamp < 600000)) {
        showFeedback("error", `${getStudentName(student)}（${getStudentGrade(student)}）重複刷卡`, `剛才已於 ${lastLog.opTime.split(" ").pop()} 完成${lastLog.type}`);
        playBeep("error");
        return;
      }
      actionType = (lastLog.type === "簽到") ? "簽退" : "簽到";
    }
  }

  const noticeText = [student.note, student.adminNotice].filter(Boolean).join(" ｜ ");
  submitAttendanceRecord({
    studentId: resolvedId,
    studentName: getStudentName(student),
    grade: getStudentGrade(student),
    type: actionType,
    isGuest: false,
    lastAttendanceDate: "",
    notice: noticeText
  });
}

/**
 * 樂觀更新畫面並背景傳送至 Apps Script（同步帶入當時年級 grade）
 */
async function submitAttendanceRecord({ studentId, studentName, grade, type, notice, isGuest = false, lastAttendanceDate = "" }) {
  const now = new Date();
  const pad = n => String(n).padStart(2, "0");
  const timeOnly = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  const fullClientTime = `${now.getFullYear()}/${pad(now.getMonth() + 1)}/${pad(now.getDate())} ${timeOnly}`;

  const displayType = isServerTestMode ? "測試" : type;

  const localEntry = {
    opTime: fullClientTime,
    attendDate: targetAttendDate,
    type: displayType,
    id: isGuest ? "" : studentId,
    name: studentName,
    grade: grade,
    isGuest,
    lastAttendanceDate,
    clientTimestamp: Date.now()
  };
  todayLogs.push(localEntry);
  if (!isUsingCustomDate()) {
    saveLocalCache();
  }
  renderStatsAndLogs();

  const feedbackStyle = isServerTestMode ? "test" : (type === "簽到" ? "in" : "out");
  const dateSuffix = isUsingCustomDate() ? ` ・ 補：${targetAttendDate}` : "";
  showFeedback(
    feedbackStyle,
    isGuest ? `新朋友｜${studentName}（${grade || "學生"}）` : `${studentName}（${grade || "學生"}）`,
    `${isServerTestMode ? "🧪 測試模擬" : "✅ " + type}成功 ・ ${timeOnly}${dateSuffix}`,
    notice,
    isGuest
  );
  playBeep("ok");

  const { apiUrl, apiPin } = getSavedApiConfig();
  if (!apiUrl || !apiPin) return;

  const recordPayload = {
    studentId: isGuest ? "" : studentId,
    studentName,
    grade: grade || "",
    type,
    isGuest,
    attendDate: targetAttendDate,
    clientTime: fullClientTime
  };

  try {
    const result = await postApi(apiUrl, {
      action: "record",
      pin: apiPin,
      records: [recordPayload]
    });
    if (!result.ok) {
      throw new Error(result.error || "寫入失敗");
    }
    clearHistoryCache();
  } catch (err) {
    enqueueOfflineRecord(recordPayload);
  }
}

function enqueueOfflineRecord(rec) {
  const q = JSON.parse(localStorage.getItem(SHARED_STORAGE.OFFLINE_QUEUE) || "[]");
  q.push(rec);
  localStorage.setItem(SHARED_STORAGE.OFFLINE_QUEUE, JSON.stringify(q));
  updateOfflineBanner();
}

async function flushOfflineQueue() {
  const { apiUrl, apiPin } = getSavedApiConfig();
  const q = JSON.parse(localStorage.getItem(SHARED_STORAGE.OFFLINE_QUEUE) || "[]");
  if (!apiUrl || !apiPin || !isValidAppsScriptUrl(apiUrl) || q.length === 0) return;

  try {
    const result = await postApi(apiUrl, {
      action: "record",
      pin: apiPin,
      records: q
    });
    if (result.ok) {
      localStorage.removeItem(SHARED_STORAGE.OFFLINE_QUEUE);
      clearHistoryCache();
      updateOfflineBanner();
    }
  } catch (e) {}
}

function updateOfflineBanner() {
  const q = JSON.parse(localStorage.getItem(SHARED_STORAGE.OFFLINE_QUEUE) || "[]");
  const banner = document.getElementById("offlineBanner");
  setText("pendingQueueCount", q.length);
  if (banner) {
    if (q.length > 0) banner.classList.remove("hidden");
    else banner.classList.add("hidden");
  }
}

function showFeedback(status, title, subtitle, notice = "", plainNotice = false) {
  if (!feedbackCard) return;
  feedbackCard.className = "flex-1 min-h-0 bg-white p-6 rounded-2xl border-2 shadow-sm flex flex-col justify-center items-center text-center transition-all";

  if (status === "in") {
    feedbackCard.classList.add("card-success-in");
    if (feedbackBadge) {
      feedbackBadge.className = "px-3 py-1 rounded-full text-xs font-bold bg-emerald-600 text-white mb-3";
      feedbackBadge.textContent = "簽到完成";
    }
  } else if (status === "out") {
    feedbackCard.classList.add("card-success-out");
    if (feedbackBadge) {
      feedbackBadge.className = "px-3 py-1 rounded-full text-xs font-bold bg-sky-600 text-white mb-3";
      feedbackBadge.textContent = "簽退完成";
    }
  } else if (status === "test") {
    feedbackCard.classList.add("card-test");
    if (feedbackBadge) {
      feedbackBadge.className = "px-3 py-1 rounded-full text-xs font-bold bg-amber-500 text-white mb-3";
      feedbackBadge.textContent = "測試模式模擬";
    }
  } else {
    feedbackCard.classList.add("card-error");
    if (feedbackBadge) {
      feedbackBadge.className = "px-3 py-1 rounded-full text-xs font-bold bg-rose-600 text-white mb-3";
      feedbackBadge.textContent = "請注意";
    }
  }

  if (feedbackTitle) feedbackTitle.textContent = title;
  if (feedbackSub) feedbackSub.textContent = subtitle;

  if (feedbackNotice) {
    if (notice) {
      feedbackNotice.textContent = plainNotice ? notice : "📌 提醒事項：" + notice;
      feedbackNotice.className = plainNotice
        ? "mt-3 text-sm text-stone-500"
        : "mt-3 px-4 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-sm font-medium";
      feedbackNotice.classList.remove("hidden");
    } else {
      feedbackNotice.classList.add("hidden");
      feedbackNotice.className = "hidden";
    }
  }

  if (feedbackActions) {
    feedbackActions.innerHTML = "";
    feedbackActions.classList.add("hidden");
  }
}

let currentGuideStep = 0;

function buildLayoutSpotlightSvg(focus) {
  const dim = key => (focus === key ? "1" : "0.3");
  const redBox = {
    header:    `<rect x="14" y="12" width="612" height="40" rx="8" fill="none" stroke="#DC2626" stroke-width="4" />`,
    input:     `<rect x="14" y="62" width="302" height="58" rx="9" fill="none" stroke="#DC2626" stroke-width="4" />`,
    feedback:  `<rect x="14" y="128" width="302" height="84" rx="9" fill="none" stroke="#DC2626" stroke-width="4" />`,
    dashboard: `<rect x="324" y="62" width="302" height="150" rx="9" fill="none" stroke="#DC2626" stroke-width="4" />`
  }[focus] || "";

  return `
    <svg viewBox="0 0 640 226" class="w-full h-auto block" role="img" aria-label="簽到台版面示意圖">
      <rect x="4" y="4" width="632" height="218" rx="12" fill="#FFFFFF" stroke="#D8E3D2" stroke-width="2" />

      <!-- ① 頂部選單列 -->
      <g opacity="${dim("header")}">
        <rect x="18" y="16" width="604" height="32" rx="6" fill="#1E4D3B" />
        <text x="32" y="37" fill="#FFFFFF" font-size="13" font-weight="700">Bee Kids｜簽到台</text>
        <rect x="458" y="22" width="76" height="20" rx="5" fill="#FFFFFF" fill-opacity="0.2" />
        <text x="496" y="36" text-anchor="middle" fill="#EDF4E8" font-size="11" font-weight="600">資料處理</text>
        <rect x="542" y="22" width="70" height="20" rx="5" fill="#FFFFFF" fill-opacity="0.2" />
        <text x="577" y="36" text-anchor="middle" fill="#EDF4E8" font-size="11" font-weight="600">☰ 選單</text>
      </g>

      <!-- ② 左上：輸入欄 -->
      <g opacity="${dim("input")}">
        <rect x="18" y="66" width="294" height="50" rx="8" fill="#FBFDF8" stroke="#C2D1BC" stroke-width="1.5" />
        <rect x="28" y="79" width="62" height="24" rx="5" fill="#EDF4E8" stroke="#D8E3D2" />
        <text x="59" y="95" text-anchor="middle" fill="#22302A" font-size="10.5" font-weight="600">模式 ▾</text>
        <rect x="96" y="79" width="158" height="24" rx="5" fill="#FFFFFF" stroke="#C2D1BC" />
        <text x="106" y="95" fill="#5B6B62" font-size="10.5">條碼／編號／姓名…</text>
        <rect x="260" y="79" width="42" height="24" rx="5" fill="#1E4D3B" />
        <text x="281" y="95" text-anchor="middle" fill="#FFFFFF" font-size="10.5" font-weight="700">送出</text>
      </g>

      <!-- ③ 左下：簽到資訊 -->
      <g opacity="${dim("feedback")}">
        <rect x="18" y="132" width="294" height="76" rx="8" fill="#FBFDF8" stroke="#C2D1BC" stroke-width="1.5" />
        <rect x="125" y="144" width="80" height="19" rx="9.5" fill="#DCEBDD" />
        <text x="165" y="157" text-anchor="middle" fill="#1E4D3B" font-size="10.5" font-weight="700">簽到完成</text>
        <text x="165" y="182" text-anchor="middle" fill="#22302A" font-size="15" font-weight="700">王小明（一年級）</text>
        <text x="165" y="199" text-anchor="middle" fill="#5B6B62" font-size="10.5">狀態、提醒與建檔按鈕</text>
      </g>

      <!-- ④ 右側儀表板 -->
      <g opacity="${dim("dashboard")}">
        <rect x="328" y="66" width="94" height="36" rx="7" fill="#FBFDF8" stroke="#C2D1BC" />
        <text x="375" y="81" text-anchor="middle" fill="#5B6B62" font-size="9.5">已簽到</text>
        <text x="375" y="96" text-anchor="middle" fill="#1E4D3B" font-size="13" font-weight="700">42</text>
        <rect x="428" y="66" width="94" height="36" rx="7" fill="#FBFDF8" stroke="#C2D1BC" />
        <text x="475" y="81" text-anchor="middle" fill="#5B6B62" font-size="9.5">已簽退</text>
        <text x="475" y="96" text-anchor="middle" fill="#0369A1" font-size="13" font-weight="700">39</text>
        <rect x="528" y="66" width="94" height="36" rx="7" fill="#FBFDF8" stroke="#C2D1BC" />
        <text x="575" y="81" text-anchor="middle" fill="#5B6B62" font-size="9.5">尚未簽退</text>
        <text x="575" y="96" text-anchor="middle" fill="#B45309" font-size="13" font-weight="700">3</text>

        <rect x="328" y="110" width="70" height="22" rx="5" fill="#1E4D3B" />
        <text x="363" y="125" text-anchor="middle" fill="#FFFFFF" font-size="10" font-weight="600">刷卡紀錄</text>
        <rect x="403" y="110" width="70" height="22" rx="5" fill="#EDF4E8" />
        <text x="438" y="125" text-anchor="middle" fill="#48574E" font-size="10">年級統計</text>
        <rect x="478" y="110" width="70" height="22" rx="5" fill="#EDF4E8" />
        <text x="513" y="125" text-anchor="middle" fill="#48574E" font-size="10">出席壽星</text>
        <rect x="553" y="110" width="69" height="22" rx="5" fill="#EDF4E8" />
        <text x="587" y="125" text-anchor="middle" fill="#48574E" font-size="10">年級名單</text>

        <rect x="328" y="139" width="294" height="69" rx="8" fill="#FBFDF8" stroke="#C2D1BC" stroke-width="1.5" />
        <line x1="344" y1="158" x2="604" y2="158" stroke="#EDF4E8" stroke-width="8" stroke-linecap="round" />
        <line x1="344" y1="175" x2="580" y2="175" stroke="#EDF4E8" stroke-width="8" stroke-linecap="round" />
        <line x1="344" y1="192" x2="594" y2="192" stroke="#EDF4E8" stroke-width="8" stroke-linecap="round" />
      </g>

      ${redBox}
    </svg>
  `;
}

function buildSpotlightCard(label, desc) {
  return `
    <div class="rounded-xl border-2 border-red-600 bg-red-50 px-5 py-3.5 text-center space-y-1">
      <div class="text-lg font-bold text-red-700">${label}</div>
      <div class="text-sm sm:text-base text-red-950 leading-relaxed">${desc}</div>
    </div>
  `;
}

const GUIDE_STEPS = [
  {
    title: "📖 簽到系統操作說明",
    render: () => `
      <div class="py-6 text-center space-y-3">
        <div class="text-4xl">👋</div>
        <div class="text-xl font-bold text-emerald-700">歡迎使用 Bee Kids 簽到台</div>
        <p class="text-base text-stone-600 max-w-md mx-auto leading-relaxed">
          初次服事或需要複習流程嗎？<br>只需約 1 分鐘快速看懂簽到台、新朋友建檔與結束回報。
        </p>
      </div>
    `
  },
  {
    title: "版面認識 1／4｜頂部選單列",
    render: () => `
      ${buildLayoutSpotlightSvg("header")}
      ${buildSpotlightCard("① 頂部選單列", "異常時才顯示連線狀態；右側可開啟「資料處理」、「☰ 選單」與「登出」。")}
    `
  },
  {
    title: "版面認識 2／4｜左上輸入欄",
    render: () => `
      ${buildLayoutSpotlightSvg("input")}
      ${buildSpotlightCard("② 左上輸入欄", "可切換簽到模式，並掃描條碼槍或直接輸入學生編號／姓名。")}
    `
  },
  {
    title: "版面認識 3／4｜左下簽到資訊",
    render: () => `
      ${buildLayoutSpotlightSvg("feedback")}
      ${buildSpotlightCard("③ 左下簽到資訊", "即時顯示成功／錯誤提醒；查無新朋友時會出現「登入資料卡」按鈕。")}
    `
  },
  {
    title: "版面認識 4／4｜右側儀表板",
    render: () => `
      ${buildLayoutSpotlightSvg("dashboard")}
      ${buildSpotlightCard("④ 右側儀表板", "上方顯示已簽到／已簽退／尚未簽退人數，下方可切換刷卡紀錄、年級統計、出席壽星與年級名單。")}
    `
  },
  {
    title: "操作說明｜一般會友簽到／簽退",
    render: () => `
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div class="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-center space-y-1.5">
          <div class="font-bold text-base text-emerald-700">智慧自動</div>
          <div class="text-sm text-stone-700">自動判斷<br>簽到或簽退</div>
        </div>
        <div class="rounded-xl border border-sky-200 bg-sky-50 p-4 text-center space-y-1.5">
          <div class="font-bold text-base text-sky-800">簽到／簽退</div>
          <div class="text-sm text-sky-800">手動切換模式<br>強制記錄</div>
        </div>
        <div class="rounded-xl border border-rose-200 bg-rose-50 p-4 text-center space-y-1.5">
          <div class="font-bold text-base text-rose-800">重複掃描防呆</div>
          <div class="text-sm text-rose-800">10 分鐘內重複<br>視為錯誤輸入</div>
        </div>
      </div>
      <ul class="list-disc pl-6 space-y-1.5 text-sm sm:text-base text-stone-700 pt-1">
        <li>智慧自動模式下，首次輸入為簽到、再次輸入（超過 10 分鐘）為簽退。</li>
        <li>學生未帶簽到卡時，直接輸入<strong>姓名</strong>，或切換右側<strong>各年級名單</strong>查詢。</li>
      </ul>
    `
  },
  {
    title: "操作說明｜新朋友簽到與建檔",
    render: () => `
      <svg viewBox="0 0 640 130" class="w-full h-auto block" role="img" aria-label="新朋友簽到流程圖">
        <rect x="6" y="18" width="138" height="90" rx="12" fill="#FFFFFF" stroke="#C2D1BC" stroke-width="1.8" />
        <text x="75" y="54" text-anchor="middle" fill="#1E4D3B" font-size="14" font-weight="700">① 手寫簽到表</text>
        <text x="75" y="79" text-anchor="middle" fill="#5B6B62" font-size="11.5">維持現場手寫登記</text>
        <text x="156" y="69" text-anchor="middle" fill="#5B6B62" font-size="18" font-weight="700">→</text>

        <rect x="168" y="18" width="142" height="90" rx="12" fill="#EDF4E8" stroke="#8FBC9D" stroke-width="1.8" />
        <text x="239" y="54" text-anchor="middle" fill="#1E4D3B" font-size="14" font-weight="700">② 信息時間輸入</text>
        <text x="239" y="79" text-anchor="middle" fill="#48574E" font-size="11.5">切至「新朋友簽到」</text>
        <text x="322" y="69" text-anchor="middle" fill="#5B6B62" font-size="18" font-weight="700">→</text>

        <rect x="334" y="18" width="146" height="90" rx="12" fill="#FEF3C7" stroke="#F59E0B" stroke-width="1.8" />
        <text x="407" y="54" text-anchor="middle" fill="#92400E" font-size="14" font-weight="700">③ 若查無此人</text>
        <text x="407" y="79" text-anchor="middle" fill="#92400E" font-size="11.5">填資料卡並點按鈕輸入</text>
        <text x="492" y="69" text-anchor="middle" fill="#5B6B62" font-size="18" font-weight="700">→</text>

        <rect x="504" y="18" width="130" height="90" rx="12" fill="#1E4D3B" />
        <text x="569" y="54" text-anchor="middle" fill="#FFFFFF" font-size="14" font-weight="700">④ 歸還資料卡</text>
        <text x="569" y="79" text-anchor="middle" fill="#EDF4E8" font-size="11.5">聚會後交給負責人</text>
      </svg>
      <p class="text-sm sm:text-base text-stone-600 text-center leading-relaxed">輸入新朋友姓名按 Enter；已建檔會直接完成簽到，未建檔則請其填寫「新朋友資料卡」後點選畫面按鈕輸入。</p>
    `
  },
  {
    title: "操作說明｜聚會結束與權限說明",
    render: () => `
      <div class="rounded-xl border border-stone-200 bg-white p-4 space-y-3">
        <div class="text-base font-bold text-emerald-700">點右上角「☰ 選單 → 📋 主日聚會回報」</div>
        <div class="grid grid-cols-5 gap-1.5 text-center text-xs sm:text-sm">
          <div class="rounded-lg bg-emerald-50 border border-stone-200 py-2.5 px-1 font-semibold text-emerald-700">1<br>收尾檢核</div>
          <div class="rounded-lg bg-emerald-50 border border-stone-200 py-2.5 px-1 font-semibold text-emerald-700">2<br>未簽退名單</div>
          <div class="rounded-lg bg-amber-100 border border-amber-300 py-2.5 px-1 font-semibold text-amber-900">3<br>點擊補簽退</div>
          <div class="rounded-lg bg-emerald-50 border border-stone-200 py-2.5 px-1 font-semibold text-emerald-700">4<br>注意事項</div>
          <div class="rounded-lg bg-emerald-700 py-2.5 px-1 font-semibold text-white">5<br>複製回報</div>
        </div>
        <div class="text-sm text-stone-600 text-center">
          複製訊息貼給聚會負責人後，點選 <strong>「☰ 選單 → 🚪 登出」</strong> 完成收尾。
        </div>
      </div>

      <div class="rounded-xl border border-stone-200 bg-stone-100 p-4 space-y-1.5 text-sm">
        <div class="font-bold text-emerald-700 text-base">🔐 權限與聯絡說明</div>
        <ul class="list-disc pl-5 space-y-1 text-stone-700">
          <li><strong>公用帳號</strong>：提供當日簽到簽退、新朋友建檔與聚會回報使用（登入 3 小時後自動登出）。</li>
          <li><strong>管理員帳號</strong>：可查詢歷年報表、指定補登日期及開啟後台試算表。</li>
          <li>若有任何操作疑問或需協助，請聯繫<strong>聚會負責人</strong>。</li>
        </ul>
      </div>
    `
  }
];

function renderGuideStep() {
  const lastStep = GUIDE_STEPS.length - 1;
  const cur = GUIDE_STEPS[currentGuideStep];
  const titleEl = document.getElementById("guideTitle");
  const bodyEl = document.getElementById("guideBody");
  const dotsEl = document.getElementById("guideDots");
  const footEl = document.getElementById("guideFoot");
  if (!titleEl || !bodyEl || !dotsEl || !footEl) return;

  titleEl.textContent = cur.title;
  bodyEl.innerHTML = cur.render();
  dotsEl.innerHTML = currentGuideStep === 0 ? "" : GUIDE_STEPS.slice(1).map((_, idx) => {
    const stepNum = idx + 1;
    return `<span class="h-1.5 rounded-full transition-all ${stepNum === currentGuideStep ? "w-5 bg-emerald-700" : "w-1.5 bg-stone-200"}"></span>`;
  }).join("");

  if (currentGuideStep === 0) {
    footEl.innerHTML = `
      <button type="button" id="guideSkipBtn" class="px-4 py-2 rounded-lg border border-stone-300 bg-white text-sm font-semibold text-stone-600 hover:bg-stone-100 transition">我已使用過，跳過說明</button>
      <button type="button" id="guideNextBtn" class="px-5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-sm font-bold text-white shadow-sm transition">開始操作教學 →</button>
    `;
    document.getElementById("guideSkipBtn")?.addEventListener("click", closeGuideModal);
    document.getElementById("guideNextBtn")?.addEventListener("click", () => { currentGuideStep = 1; renderGuideStep(); });
  } else if (currentGuideStep < lastStep) {
    footEl.innerHTML = `
      <button type="button" id="guidePrevBtn" class="px-4 py-2 rounded-lg border border-stone-300 bg-white text-sm font-semibold text-stone-700 hover:bg-stone-100 transition">← 上一步</button>
      <button type="button" id="guideNextBtn" class="px-5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-sm font-bold text-white shadow-sm transition">下一步 →</button>
    `;
    document.getElementById("guidePrevBtn")?.addEventListener("click", () => { currentGuideStep--; renderGuideStep(); });
    document.getElementById("guideNextBtn")?.addEventListener("click", () => { currentGuideStep++; renderGuideStep(); });
  } else {
    footEl.innerHTML = `
      <button type="button" id="guidePrevBtn" class="px-4 py-2 rounded-lg border border-stone-300 bg-white text-sm font-semibold text-stone-700 hover:bg-stone-100 transition">← 上一步</button>
      <button type="button" id="guideDoneBtn" class="px-5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-sm font-bold text-white shadow-sm transition">我知道了，開始使用</button>
    `;
    document.getElementById("guidePrevBtn")?.addEventListener("click", () => { currentGuideStep--; renderGuideStep(); });
    document.getElementById("guideDoneBtn")?.addEventListener("click", closeGuideModal);
  }
}

function openGuideModal() {
  const menu = document.querySelector(".header-menu");
  if (menu) menu.open = false;
  currentGuideStep = 0;
  renderGuideStep();
  document.getElementById("guideModal")?.classList.remove("hidden");
}

function closeGuideModal() {
  document.getElementById("guideModal")?.classList.add("hidden");
  if (currentMode === "guest") {
    document.getElementById("guestNameInput")?.focus();
  } else {
    studentInput?.focus();
  }
}

function bindGuideModal() {
  const modal = document.getElementById("guideModal");
  if (!modal) return;
  document.getElementById("openGuideBtn")?.addEventListener("click", openGuideModal);
  document.getElementById("closeGuideBtn")?.addEventListener("click", closeGuideModal);
  window.addEventListener("bk:show-public-guide", openGuideModal);
}

function openGuestCardModal(prefillName = "") {
  const modal = document.getElementById("guestCardModal");
  const nameInput = document.getElementById("guestCardName");
  const gradeSelect = document.getElementById("guestCardGrade");
  const errBox = document.getElementById("guestCardError");
  if (!modal) return;

  if (nameInput) nameInput.value = prefillName;
  ["guestCardIdentity", "guestCardGrade", "guestCardBirthday", "guestCardContactName", "guestCardContactPhone", "guestCardReferrer", "guestCardPastor", "guestCardNote"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = "";
  });
  if (errBox) {
    errBox.textContent = "";
    errBox.classList.add("hidden");
  }

  modal.classList.remove("hidden");
  gradeSelect?.focus();
}

function closeGuestCardModal() {
  document.getElementById("guestCardModal")?.classList.add("hidden");
  document.getElementById("guestNameInput")?.focus();
}

function bindGuestCardModal() {
  const modal = document.getElementById("guestCardModal");
  const form = document.getElementById("guestCardForm");
  const errBox = document.getElementById("guestCardError");
  const submitBtn = document.getElementById("submitGuestCardBtn");
  if (!modal || !form) return;

  const showModalErr = msg => {
    if (!errBox) return;
    errBox.textContent = msg;
    errBox.classList.remove("hidden");
  };

  document.getElementById("closeGuestCardBtn")?.addEventListener("click", closeGuestCardModal);
  document.getElementById("cancelGuestCardBtn")?.addEventListener("click", closeGuestCardModal);
  modal.addEventListener("click", e => {
    if (e.target === modal) closeGuestCardModal();
  });

  form.addEventListener("submit", async e => {
    e.preventDefault();
    if (errBox) errBox.classList.add("hidden");

    const name = document.getElementById("guestCardName")?.value.trim() || "";
    const identity = document.getElementById("guestCardIdentity")?.value.trim() || "";
    const grade = document.getElementById("guestCardGrade")?.value.trim() || "";
    const birthday = document.getElementById("guestCardBirthday")?.value.trim() || "";
    const contactName = document.getElementById("guestCardContactName")?.value.trim() || "";
    const contactPhone = document.getElementById("guestCardContactPhone")?.value.trim() || "";
    const referrer = document.getElementById("guestCardReferrer")?.value.trim() || "";
    const pastor = document.getElementById("guestCardPastor")?.value.trim() || "";
    const note = document.getElementById("guestCardNote")?.value.trim() || "";

    if (!name || !identity || !grade || !birthday) {
      showModalErr("請完整填寫必填欄位：姓名、身分、年級、生日");
      return;
    }

    const { apiUrl, apiPin } = getSavedApiConfig();
    if (!apiUrl || !apiPin) {
      showModalErr("尚未完成連線設定，請先於右上角選單設定 API 網址與 PIN 碼");
      return;
    }

    if (submitBtn) submitBtn.disabled = true;
    try {
      const result = await postApi(apiUrl, {
        action: "addGuest",
        pin: apiPin,
        name,
        identity,
        grade,
        birthday,
        contactName,
        contactPhone,
        referrer,
        pastor,
        note
      });

      if (!result || !result.ok) {
        showModalErr(result?.error || "無法寫入資料卡，請確認後台 Apps Script 是否已支援 addGuest 動作");
        return;
      }

      const guestKey = result.guest?.guestKey || `guest:${name}`;
      studentsMap[guestKey] = {
        id: "新朋友",
        name,
        identity,
        grade,
        birthday,
        referrer,
        isGuest: true,
        lastAttendanceDate: ""
      };
      saveLocalCache();

      const mainGuestInput = document.getElementById("guestNameInput");
      if (mainGuestInput) mainGuestInput.value = "";
      closeGuestCardModal();

      submitAttendanceRecord({
        studentId: "",
        studentName: name,
        grade,
        type: "簽到",
        isGuest: true,
        lastAttendanceDate: "",
        notice: "已新增資料卡並完成簽到"
      });
    } catch (err) {
      showModalErr(`連線失敗：${err.message}`);
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

function renderStatsAndLogs() {
  const isCheckIn = type => type === "簽到" || type === "測試";
  const inKeys = new Set();
  const outKeys = new Set();

  todayLogs.forEach(log => {
    const resolved = resolveLogIdentity(log);
    if (!resolved.name && !resolved.id) return;
    if (isCheckIn(log.type)) inKeys.add(resolved.personKey);
    if (log.type === "簽退") outKeys.add(resolved.personKey);
  });

  let stayCount = 0;
  inKeys.forEach(key => {
    if (!outKeys.has(key)) stayCount++;
  });

  setText("statInCount", inKeys.size);
  setText("statOutCount", outKeys.size);
  setText("statStayCount", stayCount);

  renderDashboard();
}

function getGrades() {
  const gradeSet = new Set();
  Object.values(studentsMap).forEach(student => {
    const grade = getStudentGrade(student);
    if (grade && grade !== "全年級" && grade !== "已畢業" && grade !== "年級") gradeSet.add(grade);
  });
  todayLogs.forEach(log => {
    const resolved = resolveLogIdentity(log);
    const grade = resolved.grade;
    if (grade && grade !== "全年級" && grade !== "已畢業" && grade !== "年級") gradeSet.add(grade);
  });

  return sortGradesList([...gradeSet]);
}

function getStudentBirthday(student) {
  const birthdayKey = Object.keys(student).find(key => {
    const normalizedKey = key.toLowerCase();
    return normalizedKey === "生日" ||
      /birthday|birthdate|birth|dob|生日日期|出生/.test(normalizedKey);
  });
  return birthdayKey ? student[birthdayKey] : "";
}

function getMonthDay(value) {
  const text = String(value || "").trim();
  const serial = Number(text);
  if (Number.isFinite(serial) && serial > 1 && serial < 60000) {
    const date = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
    return `${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
  }

  const chinese = text.match(/(\d{1,2})月(\d{1,2})日/);
  if (chinese) return `${chinese[1].padStart(2, "0")}-${chinese[2].padStart(2, "0")}`;

  const parts = text.match(/\d{1,4}/g);
  if (!parts || parts.length < 2) return "";
  if (parts.length >= 3) {
    const first = Number(parts[0]);
    const second = Number(parts[1]);
    const third = Number(parts[2]);
    if (first > 31) return `${String(second).padStart(2, "0")}-${String(third).padStart(2, "0")}`;
    if (third > 31) return `${String(first).padStart(2, "0")}-${String(second).padStart(2, "0")}`;
  }
  return `${String(parts[0]).padStart(2, "0")}-${String(parts[1]).padStart(2, "0")}`;
}

function formatBirthday(value) {
  const text = String(value || "").trim();
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})T/);
  if (iso) {
    const date = new Date(text);
    if (!isNaN(date.getTime())) {
      const taipeiDate = new Date(date.getTime() + 8 * 60 * 60 * 1000);
      return `${taipeiDate.getUTCFullYear()}/${String(taipeiDate.getUTCMonth() + 1).padStart(2, "0")}/${String(taipeiDate.getUTCDate()).padStart(2, "0")}`;
    }
  }

  const parts = text.match(/\d{1,4}/g);
  if (parts && parts.length >= 3) {
    const first = Number(parts[0]);
    const second = Number(parts[1]);
    const third = Number(parts[2]);
    if (first > 31) return `${first}/${String(second).padStart(2, "0")}/${String(third).padStart(2, "0")}`;
  }
  return text;
}

function getAttendanceInfo() {
  const isCheckIn = type => type === "簽到" || type === "測試";
  const attendedMap = new Map();

  todayLogs.forEach(log => {
    if (!isCheckIn(log.type)) return;
    const resolved = resolveLogIdentity(log);
    if (!resolved.name && !resolved.id) return;
    if (!attendedMap.has(resolved.personKey)) {
      attendedMap.set(resolved.personKey, {
        id: resolved.id,
        name: resolved.name,
        grade: resolved.grade,
        isGuest: resolved.isGuest,
        birthday: getStudentBirthday(resolved.student || {})
      });
    }
  });

  return [...attendedMap.values()];
}

function renderDashboard() {
  const logsList = document.getElementById("recentLogsList");
  const panel = document.getElementById("dashboardPanel");
  const filterGroup = document.getElementById("logFilterGroup");
  const gradeSelect = document.getElementById("gradeSelect");
  const title = document.getElementById("dashboardTitle");
  const rosterCountLabel = document.getElementById("rosterCountLabel");

  const isLogs = currentDashboard === "logs";
  logsList?.classList.toggle("hidden", !isLogs);
  panel?.classList.toggle("hidden", isLogs);
  filterGroup?.classList.toggle("hidden", !isLogs);
  gradeSelect?.classList.toggle("hidden", currentDashboard !== "gradeList");

  const titles = {
    logs: "刷卡紀錄",
    gradeStats: "年級統計",
    birthdays: "出席壽星",
    gradeList: "年級名單"
  };
  if (title) title.textContent = titles[currentDashboard];

  // 「刷卡紀錄」與「年級統計」隱藏人數標籤；「年級統計」鎖定無捲軸自動貼合高度
  const isGradeStats = currentDashboard === "gradeStats";
  rosterCountLabel?.classList.toggle("hidden", isLogs || isGradeStats);
  panel?.classList.toggle("overflow-hidden", isGradeStats);
  panel?.classList.toggle("overflow-y-auto", !isGradeStats);

  if (isLogs) {
    renderLogs();
    return;
  }

  if (!panel) return;
  const attended = getAttendanceInfo();
  if (isGradeStats) {
    const stats = {};
    attended.filter(student => !student.isGuest).forEach(student => {
      const grade = student.grade || "未分類";
      stats[grade] = (stats[grade] || 0) + 1;
    });
    const grades = getGrades();
    const toddlerGrades = grades.filter(grade => grade.startsWith("幼"));
    const guestCount = attended.filter(student => student.isGuest).length;
    const elementaryGradeNames = ["一年級", "二年級", "三年級", "四年級", "五年級", "六年級"];
    const elementaryGrades = grades.filter(grade => elementaryGradeNames.includes(grade));
    const rowCount = Math.max(elementaryGrades.length, toddlerGrades.length + 1, 1);
    const renderCell = (grade, rowIdx) => `
      <div style="grid-row:${rowIdx + 2};grid-column:${grade.startsWith("幼") ? 1 : 2};"
        class="min-h-0 flex items-center justify-between px-2 border-b border-stone-100 hover:bg-stone-50">
        <span class="text-sm font-semibold text-stone-800">${escapeHtml(grade)}</span>
        <span class="text-sm sm:text-base font-extrabold tabular-nums text-emerald-700">${stats[grade] || 0} 人</span>
      </div>`;
    const guestLabelRow = rowCount > toddlerGrades.length + 1
      ? `<div style="grid-row:${rowCount};grid-column:1;" class="min-h-0 flex items-end px-2 pb-1 text-[11px] font-semibold text-stone-500">新朋友</div>`
      : "";
    panel.innerHTML = grades.length === 0
      ? `<div class="py-12 text-center text-sm text-stone-400">尚無年級資料</div>`
      : `<div class="h-full grid grid-cols-2 gap-x-4 overflow-hidden" style="grid-template-rows:auto repeat(${rowCount},minmax(0,1fr));">
          <div style="grid-row:1;grid-column:1;" class="h-5 flex items-center text-[11px] font-semibold text-stone-500 px-2">幼兒</div>
          <div style="grid-row:1;grid-column:2;" class="h-5 flex items-center text-[11px] font-semibold text-stone-500 px-2">小學</div>
          ${toddlerGrades.map((g, i) => renderCell(g, i)).join("")}
          ${elementaryGrades.map((g, i) => renderCell(g, i)).join("")}
          ${guestLabelRow}
          <div style="grid-row:${rowCount + 1};grid-column:1;"
            class="min-h-0 flex items-center justify-between px-2 border-b border-stone-100 hover:bg-stone-50">
            <span class="text-sm font-semibold text-stone-800">新朋友</span>
            <span class="text-sm sm:text-base font-extrabold tabular-nums text-emerald-700">${guestCount} 人</span>
          </div>
        </div>`;
  } else if (currentDashboard === "birthdays") {
    const targetMonth = getMonthDay(targetAttendDate).split("-")[0];
    const currentMonth = String(new Date().getMonth() + 1).padStart(2, "0");
    const attendMonth = targetMonth || currentMonth;
    const birthdays = attended.filter(student =>
      getMonthDay(student.birthday).split("-")[0] === attendMonth && attendMonth
    );
    if (rosterCountLabel) rosterCountLabel.textContent = `名單：${birthdays.length} 人`;
    const emptyBirthdayText = isUsingCustomDate()
      ? `${escapeHtml(targetAttendDate)} 出席者中沒有 ${Number(attendMonth)} 月壽星`
      : "本週出席者中沒有當月壽星";
    panel.innerHTML = birthdays.length === 0
      ? `<div class="py-12 text-center text-sm text-stone-400">${emptyBirthdayText}</div>`
      : birthdays.map(student =>
          `<div class="flex items-center justify-between px-3 py-2 border-b border-stone-100">
            <div><div class="text-sm font-semibold text-stone-800">${escapeHtml(student.name)}</div><div class="text-xs text-stone-500">${escapeHtml(student.grade || "未分類")}${student.isGuest ? "（新朋友）" : ""}</div></div>
            <span class="text-xs font-mono text-stone-500">${escapeHtml(formatBirthday(student.birthday))}</span>
          </div>`
        ).join("");
  } else {
    // 年級名單：加入「新朋友」選項，未選擇時預設顯示「請選擇」
    const grades = getGrades();
    const selectOptions = [...grades, "新朋友"];

    if (selectedGrade && !selectOptions.includes(selectedGrade)) selectedGrade = "";

    if (gradeSelect) {
      gradeSelect.innerHTML = `<option value="">請選擇</option>` +
        selectOptions.map(grade => `<option value="${escapeHtml(grade)}">${escapeHtml(grade)}</option>`).join("");
      gradeSelect.value = selectedGrade;
    }

    const members = !selectedGrade
      ? []
      : selectedGrade === "新朋友"
        ? attended.filter(student => student.isGuest)
        : attended.filter(student => student.grade === selectedGrade);

    if (rosterCountLabel) {
      rosterCountLabel.classList.toggle("hidden", !selectedGrade);
      rosterCountLabel.textContent = `名單：${members.length} 人`;
    }

    panel.innerHTML = !selectedGrade
      ? `<div class="py-12 text-center text-sm text-stone-400">請從右上角下拉選單選擇年級</div>`
      : members.length === 0
        ? `<div class="py-12 text-center text-sm text-stone-400">${escapeHtml(selectedGrade)} 尚無出席學生</div>`
        : members.map(student => {
            let rightLabel = "";
            if (selectedGrade === "新朋友") {
              rightLabel = student.grade ? escapeHtml(student.grade) : "新朋友";
            } else {
              rightLabel = student.isGuest ? "新朋友" : `#${escapeHtml(student.id)}`;
            }
            return `
              <div class="flex items-center justify-between px-3 py-2 border-b border-stone-100">
                <span class="text-sm font-semibold text-stone-800">${escapeHtml(student.name)}</span>
                <span class="font-mono text-xs text-stone-400">${rightLabel}</span>
              </div>
            `;
          }).join("");
  }
}

function renderLogs() {
  if (!recentLogsList) return;
  const filteredLogs = currentLogFilter === "all"
    ? todayLogs
    : todayLogs.filter(item => item.type === currentLogFilter);

  if (filteredLogs.length === 0) {
    const emptyLabel = currentLogFilter === "all" ? "尚無刷卡紀錄" : `尚無「${escapeHtml(currentLogFilter)}」紀錄`;
    recentLogsList.innerHTML = `<div class="py-12 text-center text-sm text-stone-400">${emptyLabel}</div>`;
    return;
  }

  const reversed = [...filteredLogs].reverse().slice(0, 100);
  recentLogsList.innerHTML = reversed.map(item => {
    const badgeColor = item.type === "簽到"
      ? "bg-emerald-100 text-emerald-800"
      : (item.type === "簽退" ? "bg-sky-100 text-sky-800" : "bg-amber-100 text-amber-800");
    const rawTimePart = String(item.opTime || "").split(" ").pop();
    const timePart = (item.isManualBackfill || rawTimePart.includes("補")) ? "補" : rawTimePart;
    const resolved = resolveLogIdentity(item);
    const displayId = resolved.isGuest ? "新朋友" : (resolved.id ? `#${resolved.id}` : "");
    const idSizeClass = resolved.isGuest ? "text-[11px]" : "text-xs";
    return `
      <div class="flex items-center justify-between px-3 py-2 hover:bg-stone-50 rounded-lg">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="shrink-0 px-2 py-0.5 rounded text-xs font-bold ${badgeColor}">${escapeHtml(item.type)}</span>
          <span class="w-12 shrink-0 font-mono ${idSizeClass} text-stone-400">${escapeHtml(displayId)}</span>
          <span class="w-16 shrink-0 truncate font-semibold text-sm text-stone-800">${escapeHtml(resolved.name)}</span>
          ${resolved.grade ? `<span class="shrink-0 text-xs text-stone-500">${escapeHtml(resolved.grade)}</span>` : ""}
        </div>
        <span class="shrink-0 font-mono text-xs text-stone-500">${escapeHtml(timePart)}</span>
      </div>
    `;
  }).join("");
}

function playBeep(type) {
  const soundToggle = document.getElementById("soundToggle");
  if (!soundToggle || !soundToggle.checked) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    if (type === "ok") {
      osc.type = "sine";
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(1320, ctx.currentTime + 0.12);
      gain.gain.setValueAtTime(0.2, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.15);
      osc.start();
      osc.stop(ctx.currentTime + 0.15);
    } else {
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(220, ctx.currentTime);
      gain.gain.setValueAtTime(0.25, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.3);
      osc.start();
      osc.stop(ctx.currentTime + 0.3);
    }
  } catch (e) {}
}
