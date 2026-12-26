/**
 * guests.js
 * 新朋友名冊與出席紀錄分頁（已整合 site.js）
 */

let rawHistoryData = null;
let currentExportRows = [];

initReportPage({
  title: "兒童牧區｜新朋友資料與出席紀錄",
  refreshLabel: "🔄 同步資料",
  showDownloadXlsx: true,
  filterIds: ["identityFilter", "gradeFilter", "countFilter", "searchInput"],
  onDataLoaded: data => {
    rawHistoryData = data;
    const mergedGuests = buildMergedGuestRecords(data);
    populateGuestFilters(mergedGuests);
  },
  onRender: () => {
    renderGuestsTable();
  },
  onDownloadXlsx: () => {
    downloadSheetXlsx({
      rows: currentExportRows,
      sheetName: "新朋友名冊與出席紀錄",
      fileNamePrefix: "新朋友出席紀錄",
      colWidths: [8, 14, 14, 12, 12, 14, 12, 48],
      targetAttendDate: rawHistoryData?.targetAttendDate
    });
  },
  onError: err => {
    document.getElementById("guestsTbody").innerHTML =
      `<tr><td colspan="8" class="py-16 text-center text-rose-600 font-semibold text-sm">${escapeHtml(err.message)}</td></tr>`;
  }
});

function buildMergedGuestRecords(data) {
  const studentsMap = data.students || {};
  const logs = data.logs || [];

  const baseGuests = Array.isArray(data.guests) && data.guests.length > 0
    ? data.guests
    : Object.values(studentsMap).filter(s => Boolean(s && s.isGuest));

  const logDatesByName = {};
  logs.forEach(log => {
    if (log.type !== "簽到") return;
    const name = String(log.name || log.id || "").trim();
    const dateStr = String(log.attendDate || "").trim();
    if (!name || !dateStr) return;
    if (!logDatesByName[name]) logDatesByName[name] = new Set();
    logDatesByName[name].add(dateStr);
  });

  return baseGuests.map((g, idx) => {
    const name = String(g.name || "").trim();
    const dateSet = new Set(Array.isArray(g.pastDates) ? g.pastDates : []);
    if (g.lastAttendanceDate) dateSet.add(String(g.lastAttendanceDate).trim());
    if (logDatesByName[name]) {
      logDatesByName[name].forEach(d => dateSet.add(d));
    }

    const sortedDates = [...dateSet].filter(Boolean).sort();
    const count = Math.max(Number(g.attendCount) || 0, sortedDates.length);

    return {
      seq: idx + 1,
      name,
      identity: String(g.identity || "").trim(),
      grade: String(g.grade || "").trim(),
      birthday: formatMonthDayDisplay(g.birthday),
      referrer: String(g.referrer || "").trim(),
      attendCount: count,
      pastDates: sortedDates
    };
  });
}

function populateGuestFilters(guests) {
  const idSelect = document.getElementById("identityFilter");
  const gradeSelect = document.getElementById("gradeFilter");
  const prevId = idSelect.value;
  const prevGrade = gradeSelect.value;

  const identities = [...new Set(guests.map(g => g.identity).filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh-Hant"));
  const grades = sortGradesList([...new Set(guests.map(g => g.grade).filter(Boolean))]);

  idSelect.innerHTML = `<option value="all">全部身分狀態</option>` +
    identities.map(id => `<option value="${escapeHtml(id)}">${escapeHtml(id)}</option>`).join("");
  gradeSelect.innerHTML = `<option value="all">全部年級</option>` +
    grades.map(gr => `<option value="${escapeHtml(gr)}">${escapeHtml(gr)}</option>`).join("");

  if ([...idSelect.options].some(o => o.value === prevId)) idSelect.value = prevId;
  if ([...gradeSelect.options].some(o => o.value === prevGrade)) gradeSelect.value = prevGrade;
}

function renderGuestsTable() {
  if (!rawHistoryData) return;

  const allGuests = buildMergedGuestRecords(rawHistoryData);
  setText("totalGuestCount", allGuests.length);

  const idFilter = document.getElementById("identityFilter").value;
  const gradeFilter = document.getElementById("gradeFilter").value;
  const countFilter = document.getElementById("countFilter").value;
  const keyword = document.getElementById("searchInput").value.trim().toLowerCase();

  const filtered = allGuests.filter(g => {
    if (idFilter !== "all" && g.identity !== idFilter) return false;
    if (gradeFilter !== "all" && g.grade !== gradeFilter) return false;

    if (countFilter === "1" && g.attendCount !== 1) return false;
    if (countFilter === "2" && g.attendCount !== 2) return false;
    if (countFilter === "3plus" && g.attendCount < 3) return false;

    if (keyword) {
      const hay = `${g.name} ${g.identity} ${g.grade} ${g.referrer} ${g.pastDates.join(" ")}`.toLowerCase();
      if (!hay.includes(keyword)) return false;
    }
    return true;
  });

  setText("filteredGuestCount", filtered.length);

  currentExportRows = [
    ["序號", "姓名", "身分", "年級", "生日月日", "介紹人", "出席次數", "過去出席日期"],
    ...filtered.map((g, i) => [
      i + 1,
      g.name,
      g.identity,
      g.grade,
      g.birthday,
      g.referrer,
      g.attendCount,
      g.pastDates.join("、")
    ])
  ];

  const tbody = document.getElementById("guestsTbody");
  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="py-12 text-center text-stone-400 text-sm">沒有符合篩選條件的新朋友資料</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map((g, idx) => {
    const identityBadge = g.identity.startsWith("A")
      ? "bg-sky-100 text-sky-800"
      : g.identity.startsWith("B")
        ? "bg-rose-100 text-rose-800"
        : g.identity.startsWith("C")
          ? "bg-emerald-100 text-emerald-800"
          : g.identity.startsWith("D")
            ? "bg-white text-stone-700 border border-stone-300"
            : "bg-stone-100 text-stone-500";

    const dateChips = g.pastDates.length > 0
      ? g.pastDates.map(d =>
          `<span class="inline-block px-2 py-0.5 mr-1.5 mb-1 rounded-md bg-stone-100 border border-stone-200 font-mono text-[11px] text-stone-700">${escapeHtml(d)}</span>`
        ).join("")
      : `<span class="text-stone-300">尚無出席紀錄</span>`;

    return `
      <tr class="hover:bg-stone-50">
        <td class="px-3 py-2.5 text-center font-mono text-stone-400">${idx + 1}</td>
        <td class="px-3 py-2.5 font-semibold text-stone-900 whitespace-nowrap">${escapeHtml(g.name)}</td>
        <td class="px-3 py-2.5 whitespace-nowrap">
          ${g.identity ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold ${identityBadge}">${escapeHtml(g.identity)}</span>` : `<span class="text-stone-300">-</span>`}
        </td>
        <td class="px-3 py-2.5 text-stone-700 whitespace-nowrap">${escapeHtml(g.grade || "-")}</td>
        <td class="px-3 py-2.5 text-center font-mono text-stone-600 whitespace-nowrap">${escapeHtml(g.birthday || "-")}</td>
        <td class="px-3 py-2.5 text-stone-700 whitespace-nowrap">${escapeHtml(g.referrer || "-")}</td>
        <td class="px-3 py-2.5 text-center whitespace-nowrap">
          <span class="px-2.5 py-0.5 rounded-full text-xs font-extrabold ${g.attendCount >= 3 ? "bg-emerald-100 text-emerald-800" : "bg-sky-100 text-sky-800"}">
            ${g.attendCount} 次
          </span>
        </td>
        <td class="px-3 py-2.5 leading-relaxed">${dateChips}</td>
      </tr>
    `;
  }).join("");
}
