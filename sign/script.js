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
    title: "兒童牧區｜智慧簽到系統",
    refreshLabel: "🔄 同步資料",
    showDownloadXlsx: false,
    showAcademicYearControl: true,
    showAdminDateControl: true,
    extraMenuButtonsHtml: `
      <button id="openSundayReportBtn" type="button"
        class="col-span-2 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-200 transition">
        📋 主日聚會回報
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

  // 管理員指定出席日期（空白或重新整理皆回到當週）
  const handleResetDate = () => {
    if (!customAttendDate) return;
    customAttendDate = "";
    updateDateControlUI();
    syncFromServer(false);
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
    } else {
      customAttendDate = picked;
    }
    updateDateControlUI();
    syncFromServer(false);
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
    const renderGradeRows = gradeList => gradeList.map(grade =>
      `<div class="h-[30px] shrink-0 flex items-center justify-between px-2 leading-none border-b border-stone-100 hover:bg-stone-50">
        <span class="text-sm font-semibold text-stone-800">${escapeHtml(grade)}</span>
        <span class="text-sm sm:text-base font-extrabold tabular-nums text-emerald-700">${stats[grade] || 0} 人</span>
      </div>`
    ).join("");
    panel.innerHTML = grades.length === 0
      ? `<div class="py-12 text-center text-sm text-stone-400">尚無年級資料</div>`
      : `<div class="grid grid-cols-2 gap-3 overflow-hidden">
          <div class="flex flex-col min-h-0">
            <div class="shrink-0 h-5 flex items-center text-[11px] font-semibold text-stone-500 px-2">幼兒</div>
            <div class="flex flex-col">${renderGradeRows(toddlerGrades)}</div>
            <div class="shrink-0 mt-2 flex flex-col">
              <div class="h-5 flex items-center text-[11px] font-semibold text-stone-500 px-2">新朋友</div>
              <div class="h-[30px] shrink-0 flex items-center justify-between px-2 leading-none border-b border-stone-100 hover:bg-stone-50">
                <span class="text-sm font-semibold text-stone-800">新朋友</span>
                <span class="text-sm sm:text-base font-extrabold tabular-nums text-emerald-700">${guestCount} 人</span>
              </div>
            </div>
          </div>
          <div class="flex flex-col min-h-0">
            <div class="shrink-0 h-5 flex items-center text-[11px] font-semibold text-stone-500 px-2">小學</div>
            <div class="flex flex-col">${renderGradeRows(elementaryGrades)}</div>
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
