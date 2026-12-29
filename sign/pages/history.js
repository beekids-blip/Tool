/**
 * history.js
 * 對應試算表「Z.歷史查詢」獨立封存查詢分頁
 * 支援：
 * 1. 年級篩選以「現在年級」為準（優先採用 02.資料總表實際年級，其餘依年份推算至已畢業）
 * 2. 依人彙總：依現在年級由小到大排序；全部學年度時並列各年次數與出席率
 * 3. 依週統計：依學年度四季拆成 4 張表（月份 → 日期/週次 → 小學／幼兒／綜合，左欄各學年度）
 * 4. XLSX 匯出
 */

const HISTORY_ARCHIVE_CACHE_KEY = "attendance_history_archive_cache_v1";
const HISTORY_ARCHIVE_CACHE_TTL_MS = 15 * 60 * 1000;
const ARCHIVE_GRADE_LADDER = [
  "幼幼", "幼小", "幼中", "幼大",
  "一年級", "二年級", "三年級", "四年級", "五年級", "六年級"
];

const ARCHIVE_QUARTERS = [
  { id: "Q1", title: "第一季（9～11月）", months: [9, 10, 11] },
  { id: "Q2", title: "第二季（12～2月）", months: [12, 1, 2] },
  { id: "Q3", title: "第三季（3～5月）", months: [3, 4, 5] },
  { id: "Q4", title: "第四季（6～8月）", months: [6, 7, 8] }
];

let archiveRows = [];
let allPeopleMap = new Map();
let activeStudentsById = {};
let activeStudentsByName = {};
let latestAttendById = {};
let latestAttendByName = {};
let currentMode = "person";
let currentExportSheetData = null;

document.addEventListener("DOMContentLoaded", () => {
  renderSharedHeader({
    title: "Bee Kids｜歷史查詢",
    refreshLabel: "🔄 同步歷史資料",
    showDownloadXlsx: true,
    showAdminDateControl: false
  });

  ensureSettingsModal({
    saveButtonText: "儲存並重新載入",
    onSavedCallback: () => loadArchiveData(true)
  });

  document.getElementById("refreshBtn")?.addEventListener("click", () => loadArchiveData(true));
  document.getElementById("downloadXlsxBtn")?.addEventListener("click", exportArchiveXlsx);

  ["yearFilter", "gradeFilter", "pastGradeFilter", "searchInput"].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    const evt = el.tagName === "INPUT" ? "input" : "change";
    el.addEventListener(evt, () => {
      if (id === "yearFilter") {
        updatePastGradeFilterUI();
      }
      renderArchiveView();
    });
  });

  document.querySelectorAll(".history-tab").forEach(btn => {
    btn.addEventListener("click", () => {
      currentMode = btn.dataset.mode || "person";
      document.querySelectorAll(".history-tab").forEach(tab => {
        const isActive = tab === btn;
        tab.setAttribute("aria-selected", isActive ? "true" : "false");
        tab.className = isActive
          ? "history-tab px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-white text-emerald-800 shadow-2xs transition"
          : "history-tab px-3.5 py-1.5 rounded-lg text-xs font-semibold text-stone-600 hover:text-stone-900 transition";
      });
      renderArchiveView();
    });
  });

  loadArchiveData(false);
});

function getArchiveAcademicYear(dateStr) {
  const norm = normalizeAttendDateStr(dateStr);
  const m = norm.match(/^(\d{4})\/(\d{2})\/(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  return month >= 9 ? (year - 1911) : (year - 1912);
}

function getDateParts(dateStr) {
  const norm = normalizeAttendDateStr(dateStr);
  const m = norm.match(/^(\d{4})\/(\d{2})\/(\d{2})$/);
  if (!m) return null;
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

function estimateCurrentGrade(pastGrade, recordYear, studentId, studentName) {
  if (studentId && activeStudentsById[studentId]?.grade) {
    return activeStudentsById[studentId].grade;
  }
  if (studentName && activeStudentsByName[studentName]?.grade) {
    return activeStudentsByName[studentName].grade;
  }
  const idx = ARCHIVE_GRADE_LADDER.indexOf(pastGrade);
  if (idx === -1 || !recordYear) return pastGrade || "-";
  const currentYear = getDefaultAcademicYear();
  const nextIdx = idx + (currentYear - Number(recordYear));
  if (nextIdx >= ARCHIVE_GRADE_LADDER.length) return "已畢業";
  if (nextIdx < 0) return pastGrade;
  return ARCHIVE_GRADE_LADDER[nextIdx];
}

function getCurrentGradeRank(grade) {
  if (grade === "已畢業") return 999;
  const idx = ARCHIVE_GRADE_LADDER.indexOf(grade);
  return idx === -1 ? 998 : idx;
}

function matchesCurrentGradeFilter(curGrade, filterVal) {
  if (!filterVal || filterVal === "all") return true;
  if (filterVal === "toddler") return Boolean(curGrade && curGrade.startsWith("幼"));
  if (filterVal === "elementary") {
    return ["一年級", "二年級", "三年級", "四年級", "五年級", "六年級"].includes(curGrade);
  }
  return curGrade === filterVal;
}

function rebuildPeopleMap(rows) {
  const map = new Map();
  rows.forEach(r => {
    if (!map.has(r.name)) {
      map.set(r.name, {
        name: r.name,
        id: r.id,
        latestGrade: r.grade,
        latestYear: r.academicYear || 0,
        dates: new Set(),
        datesByYear: {},
        gradeByYear: {}
      });
    }
    const p = map.get(r.name);
    if (!p.id && r.id) p.id = r.id;
    if ((r.academicYear || 0) >= p.latestYear) {
      p.latestYear = r.academicYear || p.latestYear;
      if (r.grade) p.latestGrade = r.grade;
    }
    if (r.academicYear && r.grade) {
      p.gradeByYear[r.academicYear] = r.grade;
    }
    p.dates.add(r.attendDate);
    if (r.academicYear) {
      if (!p.datesByYear[r.academicYear]) p.datesByYear[r.academicYear] = new Set();
      p.datesByYear[r.academicYear].add(r.attendDate);
    }
  });

  map.forEach(p => {
    p.currentGrade = estimateCurrentGrade(p.latestGrade, p.latestYear, p.id, p.name);
  });
  return map;
}

function getLatestAttendanceDate(person, fallbackDates = []) {
  const candidates = [...fallbackDates];
  if (person?.id && latestAttendById[person.id]) {
    candidates.push(latestAttendById[person.id]);
  }
  if (person?.name && latestAttendByName[person.name]) {
    candidates.push(latestAttendByName[person.name]);
  }
  const normalized = candidates.map(normalizeAttendDateStr).filter(Boolean).sort().reverse();
  return normalized[0] || "";
}

function updatePastGradeFilterUI() {
  const yearVal = document.getElementById("yearFilter")?.value || "all";
  const pastSelect = document.getElementById("pastGradeFilter");
  if (!pastSelect) return;

  if (yearVal === "all") {
    pastSelect.classList.add("hidden");
    pastSelect.value = "all";
    return;
  }

  const yr = Number(yearVal);
  const prevVal = pastSelect.value;
  const grades = sortGradesList([
    ...new Set(archiveRows.filter(r => r.academicYear === yr && r.grade).map(r => r.grade))
  ]);

  pastSelect.innerHTML = [
    `<option value="all">全部當時年級（${yearVal}）</option>`,
    `<option value="toddler">幼兒部（幼幼～幼大）</option>`,
    `<option value="elementary">小學部（一年級～六年級）</option>`,
    ...grades.map(g => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`)
  ].join("");

  if ([...pastSelect.options].some(o => o.value === prevVal)) {
    pastSelect.value = prevVal;
  } else {
    pastSelect.value = "all";
  }
  pastSelect.classList.remove("hidden");
}

function populateArchiveFilters(rows, peopleMap) {
  const yearSelect = document.getElementById("yearFilter");
  const gradeSelect = document.getElementById("gradeFilter");

  if (yearSelect) {
    const prevYear = yearSelect.value;
    const years = [...new Set(rows.map(r => r.academicYear).filter(Boolean))].sort((a, b) => b - a);
    yearSelect.innerHTML = [
      `<option value="all">全部學年度</option>`,
      ...years.map(y => `<option value="${y}">${y} 學年度</option>`)
    ].join("");
    if ([...yearSelect.options].some(o => o.value === prevYear)) {
      yearSelect.value = prevYear;
    }
  }

  if (gradeSelect) {
    const prevGrade = gradeSelect.value;
    const curGradesSet = new Set();
    peopleMap.forEach(p => {
      if (p.currentGrade) curGradesSet.add(p.currentGrade);
    });
    const sortedGrades = [...curGradesSet].sort((a, b) => {
      const ra = getCurrentGradeRank(a);
      const rb = getCurrentGradeRank(b);
      if (ra !== rb) return ra - rb;
      return a.localeCompare(b, "zh-Hant");
    });

    gradeSelect.innerHTML = [
      `<option value="all">全部現在年級</option>`,
      `<option value="toddler">幼兒部（幼幼～幼大）</option>`,
      `<option value="elementary">小學部（一年級～六年級）</option>`,
      ...sortedGrades.map(g => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`)
    ].join("");
    if ([...gradeSelect.options].some(o => o.value === prevGrade)) {
      gradeSelect.value = prevGrade;
    }
  }
}

async function fetchArchiveFromApi(forceRefresh = false) {
  const { apiUrl, apiPin } = getSavedApiConfig();
  if (!apiUrl || !apiPin) {
    throw new Error("尚未登入，請點擊右上角「☰ 選單 → 🔑 登入」輸入管理員 PIN 碼");
  }

  if (!forceRefresh) {
    try {
      const cached = JSON.parse(sessionStorage.getItem(HISTORY_ARCHIVE_CACHE_KEY) || "null");
      if (cached && cached.timestamp && (Date.now() - cached.timestamp < HISTORY_ARCHIVE_CACHE_TTL_MS)) {
        return cached.data;
      }
    } catch (e) {}
  }

  const data = await postApi(apiUrl, { action: "historyArchive", pin: apiPin });
  if (!data.ok) {
    throw new Error(data.error || "讀取「Z.歷史查詢」失敗");
  }

  try {
    sessionStorage.setItem(HISTORY_ARCHIVE_CACHE_KEY, JSON.stringify({
      timestamp: Date.now(),
      data
    }));
  } catch (e) {}

  return data;
}

async function loadArchiveData(forceRefresh = false) {
  setStatusBadge("同步中...", "idle");
  const mount = document.getElementById("historyViewMount");

  try {
    const data = await fetchArchiveFromApi(forceRefresh);
    updateCurrentUserDisplay();

    activeStudentsById = {};
    activeStudentsByName = {};
    Object.values(data.currentStudents || {}).forEach(st => {
      if (!st || !st.name) return;
      if (st.id) activeStudentsById[String(st.id).trim()] = st;
      if (!activeStudentsByName[st.name]) activeStudentsByName[st.name] = st;
    });

    latestAttendById = data.latestAttendById || {};
    latestAttendByName = data.latestAttendByName || {};

    const rawRows = Array.isArray(data.rows) ? data.rows : [];
    archiveRows = rawRows
      .map(r => {
        const attendDate = normalizeAttendDateStr(r.attendDate);
        const parts = getDateParts(attendDate);
        return {
          attendDate,
          academicYear: getArchiveAcademicYear(attendDate),
          month: parts ? parts.month : 0,
          day: parts ? parts.day : 0,
          id: String(r.id || "").trim(),
          name: String(r.name || "").trim(),
          grade: String(r.grade || "").trim(),
          source: String(r.source || "").trim()
        };
      })
      .filter(r => r.attendDate && r.name);

    allPeopleMap = rebuildPeopleMap(archiveRows);
    populateArchiveFilters(archiveRows, allPeopleMap);
    updatePastGradeFilterUI();
    renderArchiveView();
    setStatusBadge("✅ 已同步", "ok");
  } catch (err) {
    updateCurrentUserDisplay();
    setStatusBadge("⚠️ 連線失敗", "error");
    if (mount) {
      mount.innerHTML = `<div class="table-card"><div class="py-16 text-center text-rose-600 font-semibold text-sm">${escapeHtml(err.message)}</div></div>`;
    }
  }
}

function getFilteredArchiveRows() {
  const yearVal = document.getElementById("yearFilter")?.value || "all";
  const gradeVal = document.getElementById("gradeFilter")?.value || "all";
  const pastGradeVal = document.getElementById("pastGradeFilter")?.value || "all";
  const keyword = (document.getElementById("searchInput")?.value || "").trim().toLowerCase();

  return archiveRows.filter(r => {
    const p = allPeopleMap.get(r.name);
    const curGrade = p ? p.currentGrade : r.grade;
    if (yearVal !== "all" && String(r.academicYear) !== yearVal) return false;
    if (!matchesCurrentGradeFilter(curGrade, gradeVal)) return false;
    if (yearVal !== "all" && pastGradeVal !== "all" && !matchesGradeFilter(r.grade, pastGradeVal)) return false;
    if (keyword && !r.name.toLowerCase().includes(keyword) && !r.id.toLowerCase().includes(keyword)) return false;
    return true;
  });
}

function renderArchiveView() {
  const mount = document.getElementById("historyViewMount");
  if (!mount) return;

  const rows = getFilteredArchiveRows();
  const peopleNames = new Set(rows.map(r => r.name));
  setText("statRows", rows.length);
  setText("statPeople", peopleNames.size);

  if (rows.length === 0) {
    mount.innerHTML = `<div class="table-card"><div class="py-14 text-center text-stone-400 text-sm">沒有符合條件的歷史紀錄</div></div>`;
    currentExportSheetData = null;
    return;
  }

  if (currentMode === "person") {
    renderPersonSummaryView(rows, peopleNames, mount);
  } else {
    renderQuarterlyWeeklyView(rows, mount);
  }
}

function renderPersonSummaryView(rows, peopleNames, mount) {
  const selectedYear = document.getElementById("yearFilter")?.value || "all";
  const yearsInData = [...new Set(rows.map(r => r.academicYear).filter(Boolean))].sort((a, b) => b - a);
  const weeksByYear = {};
  yearsInData.forEach(y => {
    weeksByYear[y] = Math.max(1, new Set(rows.filter(r => r.academicYear === y).map(r => r.attendDate)).size);
  });
  const totalWeeks = Math.max(1, new Set(rows.map(r => r.attendDate)).size);

  const list = [...peopleNames]
    .map(name => allPeopleMap.get(name))
    .filter(Boolean)
    .sort((a, b) => {
      const ga = getCurrentGradeRank(a.currentGrade);
      const gb = getCurrentGradeRank(b.currentGrade);
      if (ga !== gb) return ga - gb;
      const na = Number(a.id);
      const nb = Number(b.id);
      const aNum = Number.isFinite(na) && a.id !== "";
      const bNum = Number.isFinite(nb) && b.id !== "";
      if (aNum && bNum) return na - nb;
      if (aNum) return -1;
      if (bNum) return 1;
      return a.name.localeCompare(b.name, "zh-Hant");
    });

  if (selectedYear === "all") {
    currentExportSheetData = {
      name: "歷年依人彙總",
      merges: [],
      rows: [
        ["編號", "姓名", "現在年級", ...yearsInData.map(y => `${y} 學年（次／率）`), "總出席數", "總出席率", "最近出席日"],
        ...list.map(p => {
          const dates = [...p.dates].sort().reverse();
          const latestDate = getLatestAttendanceDate(p, dates);
          const totalRate = Math.min(100, Math.round((dates.length / totalWeeks) * 100));
          return [
            p.id || "無編號",
            p.name,
            p.currentGrade,
            ...yearsInData.map(y => {
              const cnt = p.datesByYear[y] ? p.datesByYear[y].size : 0;
              if (cnt <= 0) return "-";
              const rate = Math.min(100, Math.round((cnt / weeksByYear[y]) * 100));
              return `${cnt} (${rate}%)`;
            }),
            dates.length,
            `${totalRate}%`,
            latestDate
          ];
        })
      ]
    };

    const theadHtml = `
      <tr class="bg-stone-100 text-stone-700 font-bold border-b border-stone-300">
        <th class="px-3 py-2.5 text-left">編號</th>
        <th class="px-3 py-2.5 text-left">姓名</th>
        <th class="px-3 py-2.5 text-center">現在年級</th>
        ${yearsInData.map(y => `<th class="px-3 py-2.5 text-center">${y} 學年（次／率）</th>`).join("")}
        <th class="px-3 py-2.5 text-center">總出席數</th>
        <th class="px-3 py-2.5 text-center">總出席率</th>
        <th class="px-3 py-2.5 text-center">最近出席日</th>
      </tr>
    `;

    const tbodyHtml = list.map(p => {
      const dates = [...p.dates].sort().reverse();
      const latestDate = getLatestAttendanceDate(p, dates);
      const totalRate = Math.min(100, Math.round((dates.length / totalWeeks) * 100));
      const yearCells = yearsInData.map(y => {
        const cnt = p.datesByYear[y] ? p.datesByYear[y].size : 0;
        const rate = Math.min(100, Math.round((cnt / weeksByYear[y]) * 100));
        return cnt > 0
          ? `<td class="px-3 py-2 text-center" title="${y} 學年：${cnt} / ${weeksByYear[y]} 週"><strong class="text-emerald-800">${cnt}</strong> <span class="font-mono text-[11px] text-stone-500">(${rate}%)</span></td>`
          : `<td class="px-3 py-2 text-center font-mono text-stone-300">-</td>`;
      }).join("");

      return `
        <tr class="hover:bg-stone-50">
          <td class="px-3 py-2 font-mono text-stone-500">${escapeHtml(p.id || "無編號")}</td>
          <td class="px-3 py-2 font-semibold text-stone-800">${escapeHtml(p.name)}</td>
          <td class="px-3 py-2 text-center ${p.currentGrade === "已畢業" ? "text-stone-400" : "text-stone-700"}">${escapeHtml(p.currentGrade)}</td>
          ${yearCells}
          <td class="px-3 py-2 text-center font-bold text-emerald-800">${dates.length}</td>
          <td class="px-3 py-2 text-center text-stone-700" title="${dates.length} / ${totalWeeks} 週">${totalRate}%</td>
          <td class="px-3 py-2 text-center font-mono text-stone-500">${escapeHtml(latestDate || "-")}</td>
        </tr>
      `;
    }).join("");

    mount.innerHTML = `
      <div class="table-card">
        <table class="w-full border-collapse text-xs text-left whitespace-nowrap">
          <thead class="sticky top-0 z-20 bg-stone-100 shadow-xs">${theadHtml}</thead>
          <tbody class="divide-y divide-stone-100">${tbodyHtml}</tbody>
        </table>
      </div>
    `;
  } else {
    const yr = Number(selectedYear);
    currentExportSheetData = {
      name: `${selectedYear}學年依人彙總`,
      merges: [],
      rows: [
        ["編號", "姓名", "現在年級", `當時年級（${selectedYear}）`, "出席數", "出席率", "最近出席日"],
        ...list.map(p => {
          const dates = [...(p.datesByYear[yr] || new Set())].sort().reverse();
          const latestDate = getLatestAttendanceDate(p, [...p.dates]);
          const rate = Math.min(100, Math.round((dates.length / totalWeeks) * 100));
          return [p.id || "無編號", p.name, p.currentGrade, p.gradeByYear[yr] || "-", dates.length, `${rate}%`, latestDate];
        })
      ]
    };

    const theadHtml = `
      <tr class="bg-stone-100 text-stone-700 font-bold border-b border-stone-300">
        <th class="px-3 py-2.5 text-left">編號</th>
        <th class="px-3 py-2.5 text-left">姓名</th>
        <th class="px-3 py-2.5 text-center">現在年級</th>
        <th class="px-3 py-2.5 text-center">當時年級（${escapeHtml(selectedYear)}）</th>
        <th class="px-3 py-2.5 text-center">出席數</th>
        <th class="px-3 py-2.5 text-center">出席率</th>
        <th class="px-3 py-2.5 text-center">最近出席日</th>
      </tr>
    `;

    const tbodyHtml = list.map(p => {
      const dates = [...(p.datesByYear[yr] || new Set())].sort().reverse();
      const latestDate = getLatestAttendanceDate(p, [...p.dates]);
      const rate = Math.min(100, Math.round((dates.length / totalWeeks) * 100));
      return `
        <tr class="hover:bg-stone-50">
          <td class="px-3 py-2 font-mono text-stone-500">${escapeHtml(p.id || "無編號")}</td>
          <td class="px-3 py-2 font-semibold text-stone-800">${escapeHtml(p.name)}</td>
          <td class="px-3 py-2 text-center ${p.currentGrade === "已畢業" ? "text-stone-400" : "text-stone-700"}">${escapeHtml(p.currentGrade)}</td>
          <td class="px-3 py-2 text-center text-stone-600">${escapeHtml(p.gradeByYear[yr] || "-")}</td>
          <td class="px-3 py-2 text-center font-bold text-emerald-800">${dates.length}</td>
          <td class="px-3 py-2 text-center text-stone-700" title="${dates.length} / ${totalWeeks} 週">${rate}%</td>
          <td class="px-3 py-2 text-center font-mono text-stone-500">${escapeHtml(latestDate || "-")}</td>
        </tr>
      `;
    }).join("");

    mount.innerHTML = `
      <div class="table-card">
        <table class="w-full border-collapse text-xs text-left whitespace-nowrap">
          <thead class="sticky top-0 z-20 bg-stone-100 shadow-xs">${theadHtml}</thead>
          <tbody class="divide-y divide-stone-100">${tbodyHtml}</tbody>
        </table>
      </div>
    `;
  }
}

function renderQuarterlyWeeklyView(rows, mount) {
  const selectedYear = document.getElementById("yearFilter")?.value || "all";
  const displayYears = [...new Set(rows.map(r => r.academicYear).filter(Boolean))].sort((a, b) => b - a);
  const isSingleYear = selectedYear !== "all" || displayYears.length === 1;

  // 建立統計索引：byYearMonth[year][month] = [{ date, day, elem, toddler, total }, ...]（依日期升冪）
  const dateAgg = new Map();
  rows.forEach(r => {
    const key = `${r.academicYear}|${r.attendDate}`;
    if (!dateAgg.has(key)) {
      dateAgg.set(key, {
        year: r.academicYear,
        month: r.month,
        day: r.day,
        date: r.attendDate,
        elem: 0,
        toddler: 0,
        total: 0
      });
    }
    const item = dateAgg.get(key);
    item.total++;
    if (matchesGradeFilter(r.grade, "elementary")) item.elem++;
    else if (matchesGradeFilter(r.grade, "toddler")) item.toddler++;
  });

  const byYearMonth = {};
  dateAgg.forEach(item => {
    if (!byYearMonth[item.year]) byYearMonth[item.year] = {};
    if (!byYearMonth[item.year][item.month]) byYearMonth[item.year][item.month] = [];
    byYearMonth[item.year][item.month].push(item);
  });
  Object.values(byYearMonth).forEach(monthMap => {
    Object.values(monthMap).forEach(arr => arr.sort((a, b) => a.date.localeCompare(b.date)));
  });

  const exportRows = [];
  const exportMerges = [];

  const quarterCardsHtml = ARCHIVE_QUARTERS.map(qtr => {
    // 計算這個季度內，每個月份最多有幾週
    const monthSlots = qtr.months.map(m => {
      let maxWeeks = 0;
      displayYears.forEach(yr => {
        const len = byYearMonth[yr]?.[m]?.length || 0;
        if (len > maxWeeks) maxWeeks = len;
      });
      return { month: m, maxWeeks };
    }).filter(slot => slot.maxWeeks > 0);

    if (monthSlots.length === 0) {
      return `
        <div class="bg-white rounded-xl border border-stone-200 overflow-hidden shadow-2xs shrink-0">
          <div class="px-3.5 py-2 bg-stone-50 border-b border-stone-200 flex items-center justify-between">
            <h3 class="text-xs font-bold text-emerald-900">${qtr.title}</h3>
            <span class="text-[11px] text-stone-400">無資料</span>
          </div>
        </div>
      `;
    }

    const monthRowHtml = monthSlots.map(slot =>
      `<th colspan="${slot.maxWeeks * 3}" class="px-2 py-1.5 bg-emerald-50/70 text-emerald-900 font-bold border-b border-r border-stone-200 text-center">${slot.month} 月</th>`
    ).join("");

    const dayRowHtml = monthSlots.flatMap(slot =>
      Array.from({ length: slot.maxWeeks }, (_, idx) => {
        const label = isSingleYear
          ? `${byYearMonth[displayYears[0]]?.[slot.month]?.[idx]?.day || idx + 1}日`
          : `第${idx + 1}週`;
        return `<th colspan="3" class="px-1.5 py-1 bg-stone-100 text-stone-700 font-semibold border-b border-r border-stone-200 text-center text-[11px]">${label}</th>`;
      })
    ).join("");

    const subRowHtml = monthSlots.flatMap(slot =>
      Array.from({ length: slot.maxWeeks }, () => `
        <th class="px-1.5 py-1 bg-stone-50 text-stone-500 font-semibold border-b border-r border-stone-200 text-center text-[11px]">小學</th>
        <th class="px-1.5 py-1 bg-stone-50 text-stone-500 font-semibold border-b border-r border-stone-200 text-center text-[11px]">幼兒</th>
        <th class="px-1.5 py-1 bg-emerald-50/40 text-emerald-900 font-bold border-b border-r border-stone-200 text-center text-[11px]">綜合</th>
      `)
    ).join("");

    const bodyRowsHtml = displayYears.map(yr => {
      const cells = monthSlots.flatMap(slot =>
        Array.from({ length: slot.maxWeeks }, (_, idx) => {
          const rec = byYearMonth[yr]?.[slot.month]?.[idx];
          if (!rec) {
            return `
              <td class="px-1.5 py-1.5 text-center text-stone-300 border-b border-r border-stone-100">-</td>
              <td class="px-1.5 py-1.5 text-center text-stone-300 border-b border-r border-stone-100">-</td>
              <td class="px-1.5 py-1.5 text-center text-stone-300 bg-emerald-50/20 border-b border-r border-stone-200">-</td>
            `;
          }
          return `
            <td class="px-1.5 py-1.5 text-center text-stone-700 border-b border-r border-stone-100" title="${rec.date}">${rec.elem}</td>
            <td class="px-1.5 py-1.5 text-center text-stone-700 border-b border-r border-stone-100" title="${rec.date}">${rec.toddler}</td>
            <td class="px-1.5 py-1.5 text-center font-bold text-emerald-900 bg-emerald-50/30 border-b border-r border-stone-200" title="${rec.date}">${rec.total}</td>
          `;
        })
      ).join("");

      return `
        <tr class="hover:bg-stone-50">
          <td class="sticky left-0 z-10 bg-white px-3 py-1.5 font-bold text-emerald-900 border-b border-r-2 border-stone-200 text-center whitespace-nowrap">${yr} 學年</td>
          ${cells}
        </tr>
      `;
    }).join("");

    // 準備單一工作表 XLSX（完全比照畫面：季標題 → 3 列合併表頭 → 各學年度資料列）
    const titleRowIdx = exportRows.length;
    exportRows.push([qtr.title]);
    const headerStartRow = exportRows.length;

    const rMonth = ["學年度"];
    const rDay = [""];
    const rSub = [""];
    exportMerges.push({ s: { r: headerStartRow, c: 0 }, e: { r: headerStartRow + 2, c: 0 } });

    let colCursor = 1;
    monthSlots.forEach(slot => {
      const span = slot.maxWeeks * 3;
      rMonth.push(`${slot.month} 月`, ...Array(span - 1).fill(""));
      exportMerges.push({ s: { r: headerStartRow, c: colCursor }, e: { r: headerStartRow, c: colCursor + span - 1 } });

      for (let idx = 0; idx < slot.maxWeeks; idx++) {
        const dayLabel = isSingleYear
          ? `${byYearMonth[displayYears[0]]?.[slot.month]?.[idx]?.day || idx + 1}日`
          : `第${idx + 1}週`;
        rDay.push(dayLabel, "", "");
        exportMerges.push({ s: { r: headerStartRow + 1, c: colCursor }, e: { r: headerStartRow + 1, c: colCursor + 2 } });
        rSub.push("小學", "幼兒", "綜合");
        colCursor += 3;
      }
    });

    exportRows.push(rMonth, rDay, rSub);
    displayYears.forEach(yr => {
      exportRows.push([
        `${yr} 學年`,
        ...monthSlots.flatMap(slot => Array.from({ length: slot.maxWeeks }, (_, idx) => {
          const rec = byYearMonth[yr]?.[slot.month]?.[idx];
          return rec ? [rec.elem, rec.toddler, rec.total] : ["", "", ""];
        }).flat())
      ]);
    });
    if (colCursor > 1) {
      exportMerges.push({ s: { r: titleRowIdx, c: 0 }, e: { r: titleRowIdx, c: colCursor - 1 } });
    }
    exportRows.push([]);

    return `
      <div class="bg-white rounded-xl border border-stone-200 overflow-hidden shadow-2xs shrink-0">
        <div class="px-3.5 py-2 bg-stone-50 border-b border-stone-200 flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-xs font-bold text-emerald-900">${qtr.title}</h3>
          <span class="text-[11px] text-stone-500">${isSingleYear ? "欄位顯示當日日期（日）" : "跨年度以第 1～5 週對齊，滑鼠移到數字上可看該年實際日期"}</span>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full border-collapse text-xs whitespace-nowrap">
            <thead>
              <tr>
                <th rowspan="3" class="sticky left-0 z-20 bg-emerald-50 text-emerald-900 font-bold px-3 py-2 border-b border-r-2 border-stone-200 text-center">學年度</th>
                ${monthRowHtml}
              </tr>
              <tr>${dayRowHtml}</tr>
              <tr>${subRowHtml}</tr>
            </thead>
            <tbody>${bodyRowsHtml}</tbody>
          </table>
        </div>
      </div>
    `;
  }).join("");

  currentExportSheetData = {
    name: "歷史四季統計",
    rows: exportRows,
    merges: exportMerges
  };

  mount.innerHTML = `<div class="flex flex-col gap-3 pb-4">${quarterCardsHtml}</div>`;
}

function exportArchiveXlsx() {
  if (typeof XLSX === "undefined") {
    alert("XLSX 下載元件尚未載入，請重新整理頁面後再試。");
    return;
  }
  if (!currentExportSheetData || !Array.isArray(currentExportSheetData.rows) || currentExportSheetData.rows.length === 0) {
    alert("目前沒有可下載的篩選結果。");
    return;
  }

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(currentExportSheetData.rows);
  if (Array.isArray(currentExportSheetData.merges) && currentExportSheetData.merges.length > 0) {
    ws["!merges"] = currentExportSheetData.merges;
  }
  const safeName = String(currentExportSheetData.name || "歷史查詢").slice(0, 31);
  XLSX.utils.book_append_sheet(wb, ws, safeName);

  const yearVal = document.getElementById("yearFilter")?.value || "all";
  const tag = yearVal === "all" ? "全部學年" : `${yearVal}學年`;
  const modeLabel = currentMode === "person" ? "歷史依人彙總" : "歷史四季統計";
  XLSX.writeFile(wb, `${modeLabel}_${tag}.xlsx`);
}
