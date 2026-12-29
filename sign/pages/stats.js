/**
 * stats.js
 * 對應原試算表「03.出席統計」分頁（已整合 site.js）
 */

let rawHistoryData = null;
let currentExportRows = [];

initReportPage({
  title: "Bee Kids｜出席次數表",
  refreshLabel: "🔄 同步資料",
  showDownloadXlsx: true,
  filterIds: ["gradeFilter", "attendanceFilter", "searchInput"],
  onDataLoaded: data => {
    rawHistoryData = data;
    populateGradeSelect("gradeFilter", data.students || {});
  },
  onRender: () => {
    renderStatsTable();
  },
  onDownloadXlsx: () => {
    downloadSheetXlsx({
      rows: currentExportRows,
      sheetName: "出席統計",
      fileNamePrefix: "出席統計",
      colWidths: [10, 14, 12, 10, 10, ...Array.from({ length: (currentExportRows[0]?.length || 5) - 5 }, () => 12)],
      targetAttendDate: rawHistoryData?.targetAttendDate
    });
  },
  onError: err => {
    document.getElementById("statsTbody").innerHTML =
      `<tr><td class="py-16 text-rose-600 font-semibold text-sm">${escapeHtml(err.message)}</td></tr>`;
  }
});

function normalizeRegisterDate(rawVal) {
  const text = String(rawVal || "").trim();
  if (!text) return "";
  const parts = text.match(/\d{1,4}/g);
  if (parts && parts.length >= 3 && Number(parts[0]) > 31) {
    return `${parts[0]}/${parts[1].padStart(2, "0")}/${parts[2].padStart(2, "0")}`;
  }
  return "";
}

function renderStatsTable() {
  if (!rawHistoryData) return;

  const studentsMap = rawHistoryData.students || {};
  const logs = rawHistoryData.logs || [];
  const { academicYear, sundays } = getAcademicSundays(rawHistoryData.targetAttendDate);
  setText("academicTitle", `${academicYear} 學年度出席統計`);

  // 計算從學期開始（9月第一個週日）到「剛過的禮拜天（含今天若為週日）」的已過週日清單
  const now = new Date();
  const pad = n => String(n).padStart(2, "0");
  const todayStr = `${now.getFullYear()}/${pad(now.getMonth() + 1)}/${pad(now.getDate())}`;
  const elapsedSundays = sundays.filter(s => s.full <= todayStr);
  const semesterElapsedWeeks = elapsedSundays.length;

  setText("heldWeeksCount", semesterElapsedWeeks);

  const attendByStudentDate = {};
  logs.forEach(log => {
    if (log.type !== "簽到") return;
    const id = String(log.id).trim();
    const d = String(log.attendDate).trim();
    if (!id || !d) return;

    if (!attendByStudentDate[id]) attendByStudentDate[id] = new Set();
    attendByStudentDate[id].add(d);
  });

  const allStudents = Object.values(studentsMap).filter(isValidStudentRecord);
  const weeklyTotal = {};
  const weeklyToddler = {};
  const weeklyElem = {};

  sundays.forEach(s => {
    weeklyTotal[s.full] = 0;
    weeklyToddler[s.full] = 0;
    weeklyElem[s.full] = 0;
  });

  let sumAllAttend = 0;
  let sumToddlerAttend = 0;
  let sumElemAttend = 0;

  allStudents.forEach(st => {
    const attendedDates = attendByStudentDate[st.id] || new Set();
    const isToddler = matchesGradeFilter(st.grade, "toddler");
    const isElem = matchesGradeFilter(st.grade, "elementary");

    attendedDates.forEach(d => {
      if (weeklyTotal[d] !== undefined) {
        weeklyTotal[d]++;
        sumAllAttend++;
        if (isToddler) {
          weeklyToddler[d]++;
          sumToddlerAttend++;
        } else if (isElem) {
          weeklyElem[d]++;
          sumElemAttend++;
        }
      }
    });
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
    "left-[224px] w-[64px] min-w-[64px]",
    "left-[288px] w-[68px] min-w-[68px] border-r-2 border-stone-300"
  ];

  const renderSummaryRow = (label, badgeText, totalCount, weeklyMap, rowBg) => {
    const avgWeekly = semesterElapsedWeeks > 0 ? (totalCount / semesterElapsedWeeks).toFixed(1) : "0.0";
    return `
      <tr class="${rowBg} font-bold text-stone-800 border-b border-stone-200">
        <td class="sticky ${stickyLeftCols[0]} z-30 ${rowBg} px-2 py-1.5 text-stone-400 font-mono">彙總</td>
        <td class="sticky ${stickyLeftCols[1]} z-30 ${rowBg} px-2 py-1.5 text-left">${label}</td>
        <td class="sticky ${stickyLeftCols[2]} z-30 ${rowBg} px-2 py-1.5">${badgeText}</td>
        <td class="sticky ${stickyLeftCols[3]} z-30 ${rowBg} px-2 py-1.5 text-emerald-800">${totalCount}</td>
        <td class="sticky ${stickyLeftCols[4]} z-30 ${rowBg} px-2 py-1.5 text-stone-600" title="平均每週出席人數">${avgWeekly}</td>
        ${sundays.map(s => {
          const val = weeklyMap[s.full] || 0;
          return `<td class="px-2 py-1.5 border-l border-stone-200/70 ${val > 0 ? "text-emerald-900" : "text-stone-300"}">${val > 0 ? val : ""}</td>`;
        }).join("")}
      </tr>
    `;
  };

  document.getElementById("statsThead").innerHTML = `
    <tr class="bg-stone-200 text-stone-700 font-bold border-b border-stone-300">
      <th rowspan="2" class="sticky ${stickyLeftCols[0]} z-30 bg-stone-200 px-2 py-2">編號</th>
      <th rowspan="2" class="sticky ${stickyLeftCols[1]} z-30 bg-stone-200 px-2 py-2 text-left">姓名</th>
      <th rowspan="2" class="sticky ${stickyLeftCols[2]} z-30 bg-stone-200 px-2 py-2">年級</th>
      <th rowspan="2" class="sticky ${stickyLeftCols[3]} z-30 bg-stone-200 px-2 py-2">出席數</th>
      <th rowspan="2" class="sticky ${stickyLeftCols[4]} z-30 bg-stone-200 px-2 py-2">出席率</th>
      ${monthGroups.map(g => `<th colspan="${g.span}" class="px-2 py-1.5 border-l border-stone-300 bg-stone-200">${g.month}</th>`).join("")}
    </tr>
    <tr class="bg-stone-100 text-stone-600 font-semibold border-b border-stone-300">
      ${sundays.map(s => `<th class="px-2 py-1 border-l border-stone-200 min-w-[44px]">${s.shortLabel.split("/")[1]}</th>`).join("")}
    </tr>
    ${renderSummaryRow("全體總出席", "全牧區", sumAllAttend, weeklyTotal, "bg-emerald-50")}
    ${renderSummaryRow("幼兒總出席", "幼兒部", sumToddlerAttend, weeklyToddler, "bg-amber-50/70")}
    ${renderSummaryRow("小學總出席", "小學部", sumElemAttend, weeklyElem, "bg-sky-50/70")}
  `;

  const gradeFilter = document.getElementById("gradeFilter").value;
  const attFilter = document.getElementById("attendanceFilter").value;
  const keyword = document.getElementById("searchInput").value.trim().toLowerCase();

  const filteredStudents = allStudents
    .map(st => {
      const attendedDates = attendByStudentDate[st.id] || new Set();
      const count = attendedDates.size;

      // 舊生（無登記時間或早於學期第一週日）從學期第一週日起算；插班生從登記日當天或之後的第一個週日起算
      const regDate = normalizeRegisterDate(st.registerDate);
      const studentWeeks = regDate
        ? elapsedSundays.filter(s => s.full >= regDate).length
        : semesterElapsedWeeks;

      const rate = studentWeeks > 0 ? Math.min(100, Math.round((count / studentWeeks) * 100)) : 0;
      return { ...st, attendedDates, count, rate, studentWeeks, regDate };
    })
    .filter(st => {
      if (!matchesGradeFilter(st.grade, gradeFilter)) return false;

      if (attFilter === "active" && st.count === 0) return false;
      if (attFilter === "low" && (st.count === 0 || st.rate >= 30)) return false;
      if (attFilter === "zero" && st.count > 0) return false;

      if (keyword && !String(st.id).toLowerCase().includes(keyword) && !st.name.toLowerCase().includes(keyword)) return false;
      return true;
    })
    .sort((a, b) => {
      const ga = GRADE_ORDER.indexOf(a.grade);
      const gb = GRADE_ORDER.indexOf(b.grade);
      if (ga !== gb) return (ga === -1 ? 999 : ga) - (gb === -1 ? 999 : gb);
      return Number(a.id) - Number(b.id);
    });

  setText("filteredStudentCount", filteredStudents.length);

  const summaryExportRows = [
    { label: "全體總出席", badge: "全牧區", total: sumAllAttend, weeklyMap: weeklyTotal },
    { label: "幼兒總出席", badge: "幼兒部", total: sumToddlerAttend, weeklyMap: weeklyToddler },
    { label: "小學總出席", badge: "小學部", total: sumElemAttend, weeklyMap: weeklyElem }
  ].map(row => {
    const avgWeekly = semesterElapsedWeeks > 0 ? (row.total / semesterElapsedWeeks).toFixed(1) : "0.0";
    return [
      "彙總",
      row.label,
      row.badge,
      row.total,
      avgWeekly,
      ...sundays.map(s => row.weeklyMap[s.full] || "")
    ];
  });

  currentExportRows = [
    ["編號", "姓名", "年級", "出席數", "出席率", ...sundays.map(s => s.full)],
    ...summaryExportRows,
    ...filteredStudents.map(st => [
      st.id,
      st.name,
      st.grade || "",
      st.count,
      `${st.rate}%`,
      ...sundays.map(s => st.attendedDates.has(s.full) ? 1 : "")
    ])
  ];

  if (filteredStudents.length === 0) {
    document.getElementById("statsTbody").innerHTML =
      `<tr><td colspan="${5 + sundays.length}" class="py-12 text-stone-400 text-sm">沒有符合篩選條件的學生資料</td></tr>`;
    return;
  }

  document.getElementById("statsTbody").innerHTML = filteredStudents.map(st => {
    const rateColor = st.rate >= 70
      ? "text-emerald-700 font-bold"
      : (st.rate >= 30 ? "text-stone-700" : "text-rose-600 font-semibold");
    const rateTitle = st.regDate && st.studentWeeks < semesterElapsedWeeks
      ? `登記日：${st.regDate}（應到 ${st.studentWeeks} 週）`
      : `全學期應到 ${st.studentWeeks} 週`;

    return `
      <tr class="hover:bg-stone-50 group">
        <td class="sticky ${stickyLeftCols[0]} z-10 bg-white group-hover:bg-stone-50 px-2 py-2 font-mono text-stone-400">${escapeHtml(st.id)}</td>
        <td class="sticky ${stickyLeftCols[1]} z-10 bg-white group-hover:bg-stone-50 px-2 py-2 text-left font-semibold text-stone-800">${escapeHtml(st.name)}</td>
        <td class="sticky ${stickyLeftCols[2]} z-10 bg-white group-hover:bg-stone-50 px-2 py-2 text-stone-600">${escapeHtml(st.grade || "-")}</td>
        <td class="sticky ${stickyLeftCols[3]} z-10 bg-white group-hover:bg-stone-50 px-2 py-2 font-bold text-stone-900">${st.count}</td>
        <td class="sticky ${stickyLeftCols[4]} z-10 bg-white group-hover:bg-stone-50 px-2 py-2 ${rateColor}" title="${escapeHtml(rateTitle)}">${st.rate}%</td>
        ${sundays.map(s => {
          const hasAttend = st.attendedDates.has(s.full);
          return hasAttend
            ? `<td class="px-2 py-2 border-l border-stone-100 bg-emerald-100/80 text-emerald-800 font-bold">1</td>`
            : `<td class="px-2 py-2 border-l border-stone-100 text-stone-200"></td>`;
        }).join("")}
      </tr>
    `;
  }).join("");
}
