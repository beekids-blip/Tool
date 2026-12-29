/**
 * roster.js
 * 年級會友名單分頁（已整合 site.js 與 site.css）
 */

let allStudents = [];
let selectedGrades = new Set(); // 空集合代表「全部」
let currentExportRows = [];
let lastTargetDate = "";

initReportPage({
  title: "Bee Kids｜各年級名單",
  refreshLabel: "🔄 同步資料",
  showDownloadXlsx: true,
  filterIds: ["searchInput"],
  onDataLoaded: data => {
    lastTargetDate = data.targetAttendDate || "";
    const studentsObj = data.students || {};
    allStudents = Object.entries(studentsObj)
      .map(([key, st]) => ({
        ...st,
        id: getStudentId(st, key),
        name: getStudentName(st),
        grade: getStudentGrade(st),
        adminNote: String(st.adminNote ?? st.adminNotice ?? st.note ?? st["行政事務通知"] ?? "").trim()
      }))
      .filter(isValidStudentRecord);

    renderGradeButtons();
  },
  onRender: () => {
    renderRoster();
  },
  onDownloadXlsx: () => {
    downloadSheetXlsx({
      rows: currentExportRows,
      sheetName: "年級會友名單",
      fileNamePrefix: "年級會友名單",
      colWidths: [12, 10, 14, 24],
      targetAttendDate: lastTargetDate
    });
  },
  onError: err => {
    document.getElementById("rosterContainer").innerHTML =
      `<div class="w-full py-16 text-center text-rose-600 font-semibold text-sm">${escapeHtml(err.message)}</div>`;
  }
});

function renderGradeButtons() {
  const container = document.getElementById("gradeFilters");
  const availableGrades = sortGradesList([...new Set(allStudents.map(s => s.grade).filter(Boolean))]);
  const grades = ["ALL", ...availableGrades];
  const isAll = selectedGrades.size === 0;

  container.innerHTML = grades.map(g => {
    const isActive = g === "ALL" ? isAll : selectedGrades.has(g);
    const active = isActive
      ? "bg-emerald-700 text-white font-semibold shadow-xs"
      : "bg-stone-100 text-stone-700 hover:bg-stone-200";
    const label = g === "ALL" ? `全部 (${allStudents.length})` : g;
    return `<button type="button" data-grade="${escapeHtml(g)}" aria-pressed="${isActive}" class="grade-pill-btn px-3 py-1 rounded-full text-xs transition ${active}">${escapeHtml(label)}</button>`;
  }).join("");

  container.querySelectorAll(".grade-pill-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const g = btn.dataset.grade;
      if (g === "ALL") {
        selectedGrades.clear();
      } else {
        if (selectedGrades.has(g)) {
          selectedGrades.delete(g);
        } else {
          selectedGrades.add(g);
          if (selectedGrades.size === availableGrades.length) {
            selectedGrades.clear();
          }
        }
      }
      renderGradeButtons();
      renderRoster();
    });
  });
}

function getStatusBadge(note) {
  if (!note) return "";
  if (note.includes("未領卡")) return `<span class="text-[11px] px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-medium">${escapeHtml(note)}</span>`;
  if (note.includes("需製卡")) return `<span class="text-[11px] px-2 py-0.5 rounded bg-sky-100 text-sky-800 font-medium">${escapeHtml(note)}</span>`;
  if (note.includes("缺資料")) return `<span class="text-[11px] px-2 py-0.5 rounded bg-rose-100 text-rose-800 font-medium">${escapeHtml(note)}</span>`;
  return `<span class="text-[11px] px-2 py-0.5 rounded bg-stone-100 text-stone-600">${escapeHtml(note)}</span>`;
}

function renderRoster() {
  const keyword = document.getElementById("searchInput").value.trim().toLowerCase();
  const availableGrades = sortGradesList([...new Set(allStudents.map(s => s.grade).filter(Boolean))]);
  const isAll = selectedGrades.size === 0;
  const targetGrades = isAll ? availableGrades : availableGrades.filter(g => selectedGrades.has(g));
  const container = document.getElementById("rosterContainer");

  let totalShown = 0;
  currentExportRows = [["年級", "編號", "姓名", "備註／行政事務通知"]];

  const html = targetGrades.map(grade => {
    const members = allStudents
      .filter(s => {
        if (s.grade !== grade) return false;
        if (keyword && !s.name.toLowerCase().includes(keyword) && !s.id.toLowerCase().includes(keyword)) return false;
        return true;
      })
      .sort((a, b) => Number(a.id) - Number(b.id));

    if (isAll && keyword && members.length === 0) return "";

    totalShown += members.length;
    members.forEach(m => {
      currentExportRows.push([grade, m.id, m.name, m.adminNote]);
    });

    const rows = members.length
      ? members.map(m => `
          <div class="flex items-center justify-between gap-1.5 py-2 px-2.5 hover:bg-stone-50">
            <div class="flex items-center gap-2 min-w-0">
              <span class="shrink-0 text-[11px] font-mono bg-stone-100 text-stone-500 px-1.5 py-0.5 rounded">#${escapeHtml(m.id)}</span>
              <span class="font-semibold text-sm text-stone-800 truncate">${escapeHtml(m.name)}</span>
            </div>
            ${m.adminNote ? `<div class="shrink-0">${getStatusBadge(m.adminNote)}</div>` : ""}
          </div>
        `).join("")
      : `<div class="py-6 text-center text-xs text-stone-400">無符合條件的會友</div>`;

    const colWidthCls = targetGrades.length === 1 ? "w-full max-w-md" : "w-[220px] shrink-0";
    return `
      <section class="${colWidthCls} h-full bg-white rounded-2xl shadow-sm border border-stone-200 overflow-hidden flex flex-col">
        <div class="bg-stone-800 text-white px-3 py-2.5 flex items-center justify-between gap-2 shrink-0">
          <h2 class="font-bold text-sm truncate">${escapeHtml(grade)}</h2>
          <span class="shrink-0 text-xs bg-white/20 px-2 py-0.5 rounded-full">${members.length} 人</span>
        </div>
        <div class="flex-1 min-h-0 overflow-y-auto divide-y divide-stone-100">${rows}</div>
      </section>
    `;
  }).join("");

  setText("filteredRosterCount", totalShown);
  container.innerHTML = html || '<div class="w-full py-12 text-center text-stone-400 text-sm">找不到符合的會友資料</div>';
}
