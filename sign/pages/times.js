/**
 * times.js
 * 對應原試算表「04.出席時間總表」分頁（已整合 site.js）
 */

let rawHistoryData = null;
let currentExportRows = [];

initReportPage({
  title: "Bee Kids｜出席時間表",
  refreshLabel: "🔄 同步資料",
  showDownloadXlsx: true,
  filterIds: ["gradeFilter", "recordFilter", "searchInput"],
  onDataLoaded: data => {
    rawHistoryData = data;
    populateGradeSelect("gradeFilter", data.students || {});
  },
  onRender: () => {
    renderTimesTable();
  },
  onDownloadXlsx: () => {
    downloadSheetXlsx({
      rows: currentExportRows,
      sheetName: "出席時間總表",
      fileNamePrefix: "出席時間總表",
      colWidths: [10, 14, 12, 12, 12, ...Array.from({ length: (currentExportRows[0]?.length || 5) - 5 }, () => 16)],
      targetAttendDate: rawHistoryData?.targetAttendDate
    });
  },
  onError: err => {
    document.getElementById("timesTbody").innerHTML =
      `<tr><td class="py-16 text-rose-600 font-semibold text-sm">${escapeHtml(err.message)}</td></tr>`;
  }
});

function timeToMinutes(hhmm) {
  const m = String(hhmm || "").match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function minutesToTime(totalMins) {
  if (!Number.isFinite(totalMins)) return "-";
  const rounded = Math.round(totalMins);
  const h = String(Math.floor(rounded / 60)).padStart(2, "0");
  const m = String(rounded % 60).padStart(2, "0");
  return `${h}:${m}`;
}

function renderTimesTable() {
  if (!rawHistoryData) return;

  const studentsMap = rawHistoryData.students || {};
  const logs = rawHistoryData.logs || [];
  const { academicYear, sundays } = getAcademicSundays(rawHistoryData.targetAttendDate);
  setText("academicTitle", `${academicYear} 學年度出席時間總表`);

  const timeMatrix = {};
  const heldWeeksSet = new Set();

  logs.forEach(log => {
    const id = String(log.id).trim();
    const d = String(log.attendDate).trim();
    const t = String(log.time || "").trim();
    if (!id || !d) return;

    heldWeeksSet.add(d);
    if (!timeMatrix[id]) timeMatrix[id] = {};
    if (!timeMatrix[id][d]) timeMatrix[id][d] = { inTime: "", outTime: "" };

    if (log.type === "簽到") {
      if (!timeMatrix[id][d].inTime || (t !== "補" && timeMatrix[id][d].inTime === "補")) {
        timeMatrix[id][d].inTime = t || "補";
      }
    } else if (log.type === "簽退") {
      timeMatrix[id][d].outTime = t || "補";
    }
  });

  const monthGroups = [];
  sundays.forEach(s => {
    const last = monthGroups[monthGroups.length - 1];
    if (last && last.month === s.monthLabel) last.span++;
    else monthGroups.push({ month: s.monthLabel, span: 1 });
  });

  const stickyLeftCols = [
    "left-0 w-[56px] min-w-[56px]",
    "left-[56px] w-[96px] min-w-[96px]",
    "left-[152px] w-[72px] min-w-[72px]",
    "left-[224px] w-[72px] min-w-[72px]",
    "left-[296px] w-[72px] min-w-[72px] border-r-2 border-stone-300"
  ];

  document.getElementById("timesThead").innerHTML = `
    <tr class="bg-stone-200 text-stone-700 font-bold border-b border-stone-300">
      <th rowspan="2" class="sticky ${stickyLeftCols[0]} z-30 bg-stone-200 px-2 py-2">編號</th>
      <th rowspan="2" class="sticky ${stickyLeftCols[1]} z-30 bg-stone-200 px-2 py-2 text-left">姓名</th>
      <th rowspan="2" class="sticky ${stickyLeftCols[2]} z-30 bg-stone-200 px-2 py-2">年級</th>
      <th rowspan="2" class="sticky ${stickyLeftCols[3]} z-30 bg-stone-200 px-2 py-2 text-emerald-800">平均簽到</th>
      <th rowspan="2" class="sticky ${stickyLeftCols[4]} z-30 bg-stone-200 px-2 py-2 text-sky-800">平均簽退</th>
      ${monthGroups.map(g => `<th colspan="${g.span}" class="px-2 py-1.5 border-l border-stone-300 bg-stone-200">${g.month}</th>`).join("")}
    </tr>
    <tr class="bg-stone-100 text-stone-600 font-semibold border-b border-stone-300">
      ${sundays.map(s => `<th class="px-2.5 py-1 border-l border-stone-200 min-w-[88px]">${s.shortLabel}</th>`).join("")}
    </tr>
  `;

  const gradeFilter = document.getElementById("gradeFilter").value;
  const recordFilter = document.getElementById("recordFilter").value;
  const keyword = document.getElementById("searchInput").value.trim().toLowerCase();

  const rows = Object.values(studentsMap)
    .filter(isValidStudentRecord)
    .map(st => {
      const dateMap = timeMatrix[st.id] || {};
      const inMins = [];
      const outMins = [];
      let hasAnyRecord = false;
      let hasMissingOrManualOut = false;

      Object.values(dateMap).forEach(rec => {
        if (rec.inTime || rec.outTime) hasAnyRecord = true;
        const im = timeToMinutes(rec.inTime);
        const om = timeToMinutes(rec.outTime);
        if (im !== null) inMins.push(im);
        if (om !== null) outMins.push(om);
        if (rec.inTime && (!rec.outTime || rec.outTime === "補")) {
          hasMissingOrManualOut = true;
        }
      });

      const avgIn = inMins.length > 0 ? minutesToTime(inMins.reduce((a, b) => a + b, 0) / inMins.length) : "-";
      const avgOut = outMins.length > 0 ? minutesToTime(outMins.reduce((a, b) => a + b, 0) / outMins.length) : "-";

      return { ...st, dateMap, avgIn, avgOut, hasAnyRecord, hasMissingOrManualOut };
    })
    .filter(st => {
      if (!matchesGradeFilter(st.grade, gradeFilter)) return false;

      if (recordFilter === "active" && !st.hasAnyRecord) return false;
      if (recordFilter === "missingOut" && !st.hasMissingOrManualOut) return false;

      if (keyword && !String(st.id).toLowerCase().includes(keyword) && !st.name.toLowerCase().includes(keyword)) return false;
      return true;
    })
    .sort((a, b) => {
      const ga = GRADE_ORDER.indexOf(a.grade);
      const gb = GRADE_ORDER.indexOf(b.grade);
      if (ga !== gb) return (ga === -1 ? 999 : ga) - (gb === -1 ? 999 : gb);
      return Number(a.id) - Number(b.id);
    });

  setText("filteredCount", rows.length);
  currentExportRows = [
    ["編號", "姓名", "年級", "平均簽到", "平均簽退", ...sundays.map(s => s.full)],
    ...rows.map(st => [
      st.id,
      st.name,
      st.grade || "",
      st.avgIn,
      st.avgOut,
      ...sundays.map(s => {
        const rec = st.dateMap[s.full];
        if (!rec) return "";
        return [rec.inTime, rec.outTime].filter(Boolean).join("~") || "";
      })
    ])
  ];

  if (rows.length === 0) {
    document.getElementById("timesTbody").innerHTML =
      `<tr><td colspan="${5 + sundays.length}" class="py-12 text-stone-400 text-sm">沒有符合篩選條件的紀錄</td></tr>`;
    return;
  }

  document.getElementById("timesTbody").innerHTML = rows.map(st => {
    return `
      <tr class="hover:bg-stone-50 group">
        <td class="sticky ${stickyLeftCols[0]} z-10 bg-white group-hover:bg-stone-50 px-2 py-2 font-mono text-stone-400">${escapeHtml(st.id)}</td>
        <td class="sticky ${stickyLeftCols[1]} z-10 bg-white group-hover:bg-stone-50 px-2 py-2 text-left font-semibold text-stone-800">${escapeHtml(st.name)}</td>
        <td class="sticky ${stickyLeftCols[2]} z-10 bg-white group-hover:bg-stone-50 px-2 py-2 text-stone-600">${escapeHtml(st.grade || "-")}</td>
        <td class="sticky ${stickyLeftCols[3]} z-10 bg-white group-hover:bg-stone-50 px-2 py-2 font-mono font-bold text-emerald-700">${escapeHtml(st.avgIn)}</td>
        <td class="sticky ${stickyLeftCols[4]} z-10 bg-white group-hover:bg-stone-50 px-2 py-2 font-mono font-bold text-sky-700">${escapeHtml(st.avgOut)}</td>
        ${sundays.map(s => {
          const rec = st.dateMap[s.full];
          if (!rec || (!rec.inTime && !rec.outTime)) {
            return `<td class="px-2 py-2 border-l border-stone-100"></td>`;
          }
          const leftPart = rec.inTime || "?";
          const rightPart = rec.outTime || "未退";
          const isNormal = rec.inTime && rec.outTime && rec.inTime !== "補" && rec.outTime !== "補";
          const cellStyle = isNormal
            ? "bg-emerald-50/70 text-stone-700"
            : "bg-amber-50 text-amber-900 font-medium";
          return `<td class="px-2 py-2 border-l border-stone-100 font-mono text-[11px] ${cellStyle}">${escapeHtml(leftPart)}~${escapeHtml(rightPart)}</td>`;
        }).join("")}
      </tr>
    `;
  }).join("");
}
