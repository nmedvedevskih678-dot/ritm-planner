/* ============================================================
   «Ритм» · приложение
   ============================================================ */
(() => {
  "use strict";

  const C = window.DailyCore;
  const CFG = window.RITM || {};
  const LS_KEY = "ritm-state-v1";
  const LS_PREV = LS_KEY + "-prev";
  const SYNC_KEY = "ritm-sync-v1";
  const PUSH_KEY = "ritm-push-v1";
  const NOTIFIED_KEY = "ritm-notified-v1";
  const SYNC_URL = String(window.RITM_SYNC_URL || CFG.apiUrl || "").replace(/\/+$/, "");
  const SYNC_ANON = String(window.RITM_SYNC_KEY || CFG.apiKey || "");
  const PUSH_VAPID = String(window.RITM_VAPID || "").trim();
  const SYNC_POLL = 25000;
  const SYNC_BATCH = 80;
  const SYNC_ARRAY_KINDS = ["tasks", "projects", "history"];
  const TITLES = {
    today: "Сегодня",
    tasks: "Все задачи",
    calendar: "Календарь",
    projects: "Проекты",
    reminders: "Напоминания",
    settings: "Настройки"
  };

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  let state = loadState();
  let sync = loadSync();
  let pushState = loadPushState();
  let notified = loadNotified();
  let installEvent = null;
  let joinPrefill = "";
  let toastTimer = null;
  let syncBusy = false;
  let syncSoonTimer = null;
  let pushTimer = null;
  let searchTimer = null;

  const ui = {
    taskFilter: "all",
    taskQuery: "",
    projectFilter: "all",
    priorityFilter: "all",
    calendarCursor: C.todayISO().slice(0, 8) + "01",
    calendarSelected: C.todayISO()
  };

  /* ---------- хранение ---------- */
  function loadState() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (raw) return C.normalizeState(JSON.parse(raw));
    } catch (error) { /* используем чистый старт */ }
    return C.createSeed();
  }

  function saveState(showToast) {
    const dot = $("#saveDot");
    if (dot) dot.classList.add("saving");
    try {
      const previous = localStorage.getItem(LS_KEY);
      const next = JSON.stringify(state);
      if (previous && previous !== next) {
        localStorage.setItem(LS_PREV, JSON.stringify({ at: new Date().toISOString(), data: JSON.parse(previous) }));
      }
      localStorage.setItem(LS_KEY, next);
    } catch (error) {
      toast("Не удалось сохранить данные на устройстве");
    }
    markSyncChanges();
    scheduleSyncSoon();
    schedulePushReminders(5000);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { if (dot) dot.classList.remove("saving"); }, 450);
    if (showToast) toast("Сохранено");
  }

  function commit(showToast) {
    saveState(showToast);
    render();
  }

  function previousBackup() {
    try {
      const raw = localStorage.getItem(LS_PREV);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && parsed.data ? parsed : null;
    } catch (error) {
      return null;
    }
  }

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, char => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[char]));
  }

  function toast(message) {
    const root = $("#toast");
    if (!root) return;
    root.textContent = message;
    root.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => root.classList.remove("show"), 2800);
  }

  function projectById(id) {
    return state.projects.find(project => project.id === id) || null;
  }

  function priorityById(id) {
    return C.PRIORITIES.find(priority => priority.value === id) || C.PRIORITIES[1];
  }

  function statusById(id) {
    return C.STATUSES.find(status => status.value === id) || C.STATUSES[0];
  }

  function localDateFromISO(value) {
    const date = new Date(value || "");
    return isNaN(date.getTime()) ? "" : C.isoDate(date);
  }

  function isOverdue(task, today) {
    return !!task.dueDate && task.dueDate < today && !C.completedOccurrence(task, task.dueDate, state.history);
  }

  function taskCompletedForList(task) {
    return C.completedOccurrence(task, task.dueDate, state.history);
  }

  function sortTasks(tasks) {
    const weight = { high: 0, normal: 1, low: 2 };
    return tasks.slice().sort((a, b) => {
      const doneA = taskCompletedForList(a) ? 1 : 0;
      const doneB = taskCompletedForList(b) ? 1 : 0;
      if (doneA !== doneB) return doneA - doneB;
      if (!a.dueDate && b.dueDate) return 1;
      if (a.dueDate && !b.dueDate) return -1;
      if (a.dueDate !== b.dueDate) return a.dueDate < b.dueDate ? -1 : 1;
      if (a.dueTime !== b.dueTime) return (a.dueTime || "99:99") < (b.dueTime || "99:99") ? -1 : 1;
      const priority = weight[a.priority] - weight[b.priority];
      if (priority) return priority;
      return String(a.createdAt).localeCompare(String(b.createdAt));
    });
  }

  function todayStats() {
    const today = C.todayISO();
    const todayTasks = state.tasks.filter(task => task.dueDate === today);
    const todayDone = todayTasks.filter(task => C.completedOccurrence(task, today, state.history)).length;
    const overdue = state.tasks.filter(task => isOverdue(task, today)).length;
    const weekEnd = C.addDays(today, 7);
    const upcoming = state.tasks.filter(task => task.dueDate > today && task.dueDate <= weekEnd && !taskCompletedForList(task)).length;
    const completedToday = state.history.filter(item => localDateFromISO(item.completedAt) === today).length +
      state.tasks.filter(task => C.normalizeRepeat(task.repeat).type === "none" && task.status === "done" && localDateFromISO(task.completedAt) === today).length;
    const total = todayTasks.length;
    return {
      todayTasks, todayDone, overdue, upcoming, completedToday, total,
      percent: total ? Math.round(todayDone / total * 100) : 0
    };
  }

  /* ---------- навигация и отрисовка ---------- */
  function currentView() {
    const hash = location.hash.replace("#", "");
    return TITLES[hash] ? hash : "today";
  }

  function navigate(view) {
    if (!TITLES[view]) return;
    closeMenu();
    if (currentView() === view) render();
    else location.hash = view;
  }

  function render() {
    const view = currentView();
    const root = $("#view");
    if (!root) return;
    clearTimeout(searchTimer);
    root.innerHTML = VIEWS[view]();
    renderShell(view);
    updateSyncBadge();
  }

  function renderShell(view) {
    const title = $("#topbarTitle");
    if (title) title.textContent = TITLES[view] || "";
    $$("[data-nav]").forEach(button => button.classList.toggle("active", button.dataset.nav === view));
    const today = C.todayISO();
    const label = $("#todayLabel");
    if (label) label.textContent = C.formatShort(today);
    const sideDate = $("#sideDate");
    if (sideDate) sideDate.textContent = C.formatLong(today);
    const stats = todayStats();
    const progress = $("#sideProgress");
    const bar = $("#sideProgressBar");
    if (progress) progress.textContent = stats.percent + "%";
    if (bar) bar.style.setProperty("--p", stats.percent);
    const mark = $(".brand .mark");
    if (mark) mark.textContent = String(CFG.brand || "Ритм").charAt(0);
    const offline = $("#offlineBadge");
    if (offline) offline.hidden = navigator.onLine !== false;
  }

  function pageHead(title, sub, actions) {
    return `<div class="section-head">
      <div>${eyebrow("Ритм · личный порядок")}<h2>${esc(title)}</h2>${sub ? `<p>${esc(sub)}</p>` : ""}</div>
      <div class="toolbar" style="margin:0">${actions || ""}</div>
    </div>`;
  }

  function eyebrow(text) {
    return `<div class="eyebrow">${esc(text)}</div>`;
  }

  function emptyBlock(text, actionLabel, action) {
    return `<div class="empty">${esc(text)}${actionLabel ? `<div><button class="btn ghost small" data-action="${esc(action)}">${esc(actionLabel)}</button></div>` : ""}</div>`;
  }

  function openMenu() {
    $("#sidebar")?.classList.add("open");
    $("#scrim")?.classList.add("show");
  }

  function closeMenu() {
    $("#sidebar")?.classList.remove("open");
    $("#scrim")?.classList.remove("show");
  }

  /* ---------- задачи: общие блоки ---------- */
  function taskRowHTML(task, options) {
    const settings = options || {};
    const date = settings.date || task.dueDate;
    const done = C.completedOccurrence(task, date, state.history);
    const project = projectById(task.projectId);
    const priority = priorityById(task.priority);
    const today = C.todayISO();
    const overdue = isOverdue(task, today);
    let dateLabel = task.dueDate ? C.formatShort(task.dueDate) : "Без срока";
    let dateClass = "";
    if (task.dueDate === today) { dateLabel = "Сегодня"; dateClass = "today"; }
    else if (overdue) { dateLabel = "Просрочено"; dateClass = "overdue"; }
    const repeat = C.normalizeRepeat(task.repeat).type !== "none";
    return `<div class="task-row ${done ? "completed" : ""}" data-task-row="${esc(task.id)}">
      <button class="task-check ${done ? "checked" : ""}" data-action="toggle-task" data-id="${esc(task.id)}"
        aria-label="${done ? "Вернуть задачу" : "Выполнить задачу"}" aria-pressed="${done ? "true" : "false"}">${done ? "✓" : ""}</button>
      <div class="task-main">
        <button class="task-title task-title-button" data-action="edit-task" data-id="${esc(task.id)}">${esc(task.title)}</button>
        <div class="task-meta">
          ${repeat ? `<span class="repeat-mark" title="Повторяющаяся задача">↻</span>` : ""}
          ${project ? `<span class="project"><i style="--project-color:${project.color}"></i>${esc(project.name)}</span>` : ""}
          ${task.status === "doing" ? `<span class="pill doing">В работе</span>` : ""}
          ${task.priority === "high" ? `<span class="pill high">Важно</span>` : ""}
          ${task.note ? `<span title="Есть заметка">✎</span>` : ""}
        </div>
      </div>
      <div class="task-side">
        <span class="task-date ${dateClass}">${esc(dateLabel)}</span>
        ${task.dueTime ? `<span class="task-time">${esc(task.dueTime)}</span>` : ""}
        ${!settings.compact ? `<span class="pill ${priority.value}">${esc(priority.label)}</span>` : ""}
      </div>
      <div class="task-actions">
        <button class="btn icon" data-action="edit-task" data-id="${esc(task.id)}" title="Редактировать" aria-label="Редактировать задачу">✎</button>
      </div>
    </div>`;
  }

  function historyRowHTML(item) {
    const task = state.tasks.find(entry => entry.id === item.taskId);
    const title = task
      ? `<button class="task-title task-title-button" data-action="edit-task" data-id="${esc(item.taskId)}">${esc(item.title)}</button>`
      : `<span class="task-title">${esc(item.title)}</span>`;
    return `<div class="task-row completed">
      <span class="task-check checked" aria-hidden="true">✓</span>
      <div class="task-main">
        ${title}
        <div class="task-meta"><span>Выполнено ${esc(C.formatMoment(item.completedAt))}</span><span>·</span><span>за ${esc(C.formatDate(item.occurrenceDate))}</span></div>
      </div>
      <div class="task-side"><span class="pill done">Готово</span></div>
      <div class="task-actions">${task ? `<button class="btn icon" data-action="undo-history" data-id="${esc(item.id)}" title="Вернуть выполнение" aria-label="Вернуть выполнение">↶</button>` : ""}</div>
    </div>`;
  }

  function taskSection(title, tasks, emptyText, options, actions) {
    if (!tasks.length) return `<section class="card">${emptyBlock(emptyText, "Добавить задачу", "add-task")}</section>`;
    return `<section class="card">
      <div class="card-head"><h3>${esc(title)}</h3><div class="card-head-actions"><span class="badge-soft">${tasks.length}</span>${actions || ""}</div></div>
      <div class="task-list">${tasks.map(task => taskRowHTML(task, options)).join("")}</div>
    </section>`;
  }

  /* ---------- сегодня ---------- */
  function greeting() {
    const hour = new Date().getHours();
    if (hour < 6) return "Доброй ночи";
    if (hour < 12) return "Доброе утро";
    if (hour < 18) return "Добрый день";
    return "Добрый вечер";
  }

  function renderToday() {
    const today = C.todayISO();
    const stats = todayStats();
    const date = C.parseISO(today);
    const overdue = sortTasks(state.tasks.filter(task => isOverdue(task, today)));
    const todayOpen = sortTasks(stats.todayTasks.filter(task => !C.completedOccurrence(task, today, state.history)));
    const completed = state.history.filter(item => localDateFromISO(item.completedAt) === today).sort((a, b) => String(b.completedAt).localeCompare(String(a.completedAt)));
    const doneTasks = state.tasks.filter(task => C.normalizeRepeat(task.repeat).type === "none" && task.status === "done" && localDateFromISO(task.completedAt) === today);
    const upcoming = sortTasks(state.tasks.filter(task => task.dueDate > today && task.dueDate <= C.addDays(today, 14) && !taskCompletedForList(task))).slice(0, 5);

    return `
      <section class="hero">
        <div class="hero-row">
          <div>
            ${eyebrow(C.formatLong(today))}
            <h1>${greeting()}</h1>
            <div class="gold-rule"></div>
            <p class="sub">${stats.total ? `Сегодня ${stats.todayDone} из ${stats.total} задач выполнено.` : "День пока без задач. Добавьте первое дело."}</p>
          </div>
          <div class="date-badge"><span class="day">${date.getDate()}</span><span class="month">${C.MONTHS[date.getMonth()]} ${date.getFullYear()}</span></div>
        </div>
      </section>

      <form class="quick-add" id="quickAdd">
        <input name="title" type="text" maxlength="300" placeholder="Что нужно сделать сегодня?" aria-label="Новая задача на сегодня" required>
        <button class="btn primary" type="submit">+ Добавить</button>
      </form>

      ${!sync.pair ? `<section class="card sync-invite">
        <div><strong>Один план — на двух устройствах</strong><p>Создайте пространство и подключите второй телефон по коду.</p></div>
        <button class="btn ghost small" data-action="open-sync">Подключить устройство</button>
      </section>` : ""}

      <div class="kpi-grid">
        <div class="kpi" style="--accent:var(--olive)">
          <div class="label">На сегодня</div>
          <div class="value">${stats.todayDone} / ${stats.total}</div>
          <div class="hint">${stats.percent}% выполнено</div>
        </div>
        <div class="kpi" style="--accent:var(--red)">
          <div class="label">Просрочено</div>
          <div class="value">${stats.overdue}</div>
          <div class="hint">${stats.overdue ? "Стоит разобрать в первую очередь" : "Всё под контролем"}</div>
        </div>
        <div class="kpi" style="--accent:var(--gold)">
          <div class="label">Ближайшие 7 дней</div>
          <div class="value">${stats.upcoming}</div>
          <div class="hint">${stats.completedToday} выполнено за сегодня</div>
        </div>
      </div>

      <div class="grid two">
        ${taskSection("Просрочено", overdue, "Просроченных задач нет.", null, overdue.length ? `<button class="btn link" data-action="postpone-overdue">Перенести на сегодня</button>` : "")}
        ${taskSection("На сегодня", todayOpen, "На сегодня задач нет.")}
      </div>

      ${completed.length || doneTasks.length ? `<section class="card" style="margin-top:16px">
        <div class="card-head"><h3>Выполнено сегодня</h3><span class="badge-soft ok">${completed.length + doneTasks.length}</span></div>
        <div class="task-list">
          ${completed.map(historyRowHTML).join("")}
          ${doneTasks.map(task => `<div class="task-row completed">
            <span class="task-check checked" aria-hidden="true">✓</span>
            <div class="task-main"><button class="task-title task-title-button" data-action="edit-task" data-id="${esc(task.id)}">${esc(task.title)}</button><div class="task-meta"><span>Выполнено ${esc(C.formatMoment(task.completedAt))}</span></div></div>
            <div class="task-side"><span class="pill done">Готово</span></div>
            <div class="task-actions"><button class="btn icon" data-action="edit-task" data-id="${esc(task.id)}" aria-label="Редактировать задачу">✎</button></div>
          </div>`).join("")}
        </div>
      </section>` : ""}

      ${upcoming.length ? `<section class="card" style="margin-top:16px">
        <div class="card-head"><h3>Ближайшие дела</h3><button class="btn link" data-nav="tasks">Все задачи →</button></div>
        <div class="task-list">${upcoming.map(task => taskRowHTML(task, { compact: true })).join("")}</div>
      </section>` : ""}
    `;
  }

  /* ---------- все задачи ---------- */
  function taskResults() {
    const query = ui.taskQuery.trim().toLowerCase();
    const today = C.todayISO();
    let tasks = state.tasks.filter(task => {
      const project = projectById(task.projectId);
      const text = [task.title, task.note, project ? project.name : ""].join(" ").toLowerCase();
      if (query && !text.includes(query)) return false;
      if (ui.projectFilter !== "all" && task.projectId !== ui.projectFilter) return false;
      if (ui.priorityFilter !== "all" && task.priority !== ui.priorityFilter) return false;
      if (ui.taskFilter === "today" && task.dueDate !== today) return false;
      if (ui.taskFilter === "upcoming" && !(task.dueDate > today && !taskCompletedForList(task))) return false;
      if (ui.taskFilter === "overdue" && !isOverdue(task, today)) return false;
      if (ui.taskFilter === "done" && !taskCompletedForList(task)) return false;
      if (!state.settings.showCompleted && ui.taskFilter === "all" && taskCompletedForList(task)) return false;
      return true;
    });
    return sortTasks(tasks);
  }

  function taskCount(key) {
    const today = C.todayISO();
    if (key === "all") return state.tasks.length;
    if (key === "today") return state.tasks.filter(task => task.dueDate === today).length;
    if (key === "upcoming") return state.tasks.filter(task => task.dueDate > today && !taskCompletedForList(task)).length;
    if (key === "overdue") return state.tasks.filter(task => isOverdue(task, today)).length;
    if (key === "done") return state.tasks.filter(task => taskCompletedForList(task)).length;
    return 0;
  }

  function taskListHTML() {
    const tasks = taskResults();
    if (!tasks.length) {
      return state.tasks.length
        ? `<div class="empty">По выбранным фильтрам задач нет.</div>`
        : emptyBlock("Задач пока нет. Начните с небольшого дела.", "Добавить задачу", "add-task");
    }
    return `<div class="task-list">${tasks.map(task => taskRowHTML(task)).join("")}</div>
      <div class="list-summary"><span>Показано ${tasks.length} из ${state.tasks.length}</span><span>Выполнено ${taskCount("done")}</span></div>`;
  }

  function paintTaskList() {
    const root = $("#taskList");
    if (root) root.innerHTML = taskListHTML();
    $$("[data-task-filter]").forEach(chip => chip.classList.toggle("active", chip.dataset.taskFilter === ui.taskFilter));
  }

  function renderTasks() {
    const filters = [
      ["all", "Все"], ["today", "Сегодня"], ["upcoming", "Предстоящие"],
      ["overdue", "Просрочено"], ["done", "Выполнено"]
    ];
    const projects = state.projects.filter(project => !project.archived);
    return `
      ${pageHead("Все задачи", "Единое место для дел, сроков и повторений.", `<button class="btn primary" data-action="add-task">+ Задача</button>`)}
      <div class="toolbar">
        <input class="input search" type="search" placeholder="Поиск по задачам" data-search="tasks" value="${esc(ui.taskQuery)}" aria-label="Поиск по задачам">
        <div class="filters">
          ${filters.map(([key, label]) => `<button class="chipfilter ${ui.taskFilter === key ? "active" : ""}" data-task-filter="${key}">${label}<span class="count">${taskCount(key)}</span></button>`).join("")}
        </div>
        <span class="spacer"></span>
        <select class="input" data-filter="project" aria-label="Фильтр по проекту">
          <option value="all">Все проекты</option>
          ${projects.map(project => `<option value="${esc(project.id)}" ${ui.projectFilter === project.id ? "selected" : ""}>${esc(project.name)}</option>`).join("")}
        </select>
        <select class="input" data-filter="priority" aria-label="Фильтр по приоритету">
          <option value="all">Любой приоритет</option>
          ${C.PRIORITIES.map(priority => `<option value="${priority.value}" ${ui.priorityFilter === priority.value ? "selected" : ""}>${esc(priority.label)}</option>`).join("")}
        </select>
      </div>
      <section class="card"><div id="taskList">${taskListHTML()}</div></section>
    `;
  }

  /* ---------- календарь ---------- */
  function changeMonth(delta) {
    const date = C.parseISO(ui.calendarCursor);
    date.setMonth(date.getMonth() + delta);
    ui.calendarCursor = C.isoDate(date).slice(0, 8) + "01";
    render();
  }

  function renderCalendar() {
    const cursor = C.parseISO(ui.calendarCursor);
    const year = cursor.getFullYear();
    const month = cursor.getMonth();
    const cells = C.calendarMonth(year, month, state.settings.weekStartsMonday);
    let weekdays = C.WEEKDAYS_SHORT.slice();
    if (!state.settings.weekStartsMonday) weekdays = ["Вс", ...weekdays.slice(0, 6)];
    const byDate = new Map();
    state.tasks.forEach(task => {
      if (!task.dueDate) return;
      if (!byDate.has(task.dueDate)) byDate.set(task.dueDate, []);
      byDate.get(task.dueDate).push(task);
    });
    const selectedTasks = sortTasks(byDate.get(ui.calendarSelected) || []);
    const monthTitle = C.MONTHS[month] + " " + year;

    return `
      ${pageHead("Календарь", "Сроки и повторяющиеся дела в одном месяце.", `<button class="btn primary" data-action="calendar-add" data-date="${esc(ui.calendarSelected)}">+ Задача</button>`)}
      <section class="card">
        <div class="calendar-head">
          <div class="calendar-title">${esc(monthTitle)}</div>
          <div class="calendar-nav">
            <button class="btn ghost small" data-action="calendar-prev" aria-label="Предыдущий месяц">←</button>
            <button class="btn ghost small" data-action="calendar-today">Сегодня</button>
            <button class="btn ghost small" data-action="calendar-next" aria-label="Следующий месяц">→</button>
          </div>
        </div>
        <div class="calendar-grid">
          ${weekdays.map(day => `<div class="calendar-weekday">${day}</div>`).join("")}
          ${cells.map(cell => {
            const tasks = sortTasks(byDate.get(cell.value) || []);
            const visible = tasks.slice(0, 3);
            return `<div class="calendar-day ${cell.inMonth ? "" : "outside"} ${cell.isToday ? "today" : ""} ${cell.value === ui.calendarSelected ? "selected" : ""}">
              <button class="day-number" data-action="calendar-select" data-date="${cell.value}" aria-label="${esc(C.formatLong(cell.value))}">${cell.day}</button>
              ${visible.map(task => {
                const done = C.completedOccurrence(task, cell.value, state.history);
                return `<button class="calendar-task ${task.priority === "high" ? "high" : ""} ${done ? "done" : ""}" data-action="edit-task" data-id="${esc(task.id)}" title="${esc(task.title)}">${esc(task.title)}</button>`;
              }).join("")}
              ${tasks.length > 3 ? `<span class="calendar-more">+${tasks.length - 3} ещё</span>` : ""}
            </div>`;
          }).join("")}
        </div>
      </section>

      <section class="card calendar-selected">
        <div class="card-head">
          <div>${eyebrow("Выбранный день")}<h3>${esc(C.formatLong(ui.calendarSelected))}</h3></div>
          <button class="btn ghost small" data-action="calendar-add" data-date="${esc(ui.calendarSelected)}">+ Задача</button>
        </div>
        ${selectedTasks.length ? `<div class="task-list">${selectedTasks.map(task => taskRowHTML(task, { date: ui.calendarSelected, compact: true })).join("")}</div>` : `<div class="empty">На этот день задач нет.</div>`}
      </section>
    `;
  }

  /* ---------- проекты ---------- */
  function projectCardHTML(project) {
    const active = state.tasks.filter(task => task.projectId === project.id && !taskCompletedForList(task)).length;
    return `<article class="project-card ${project.archived ? "archived" : ""}" style="--project-color:${project.color}">
      <h3>${esc(project.name)}</h3>
      <div class="count">${active} активных · ${project.archived ? "в архиве" : "активен"}</div>
      <div class="actions">
        ${project.archived ? `<button class="btn icon" data-action="project-restore" data-id="${esc(project.id)}" title="Вернуть из архива" aria-label="Вернуть проект из архива">↶</button>` : `<button class="btn icon" data-action="project-archive" data-id="${esc(project.id)}" title="В архив" aria-label="Архивировать проект">▣</button>`}
        <button class="btn icon" data-action="edit-project" data-id="${esc(project.id)}" title="Редактировать" aria-label="Редактировать проект">✎</button>
        <button class="btn icon" data-action="delete-project" data-id="${esc(project.id)}" title="Удалить" aria-label="Удалить проект">🗑</button>
      </div>
    </article>`;
  }

  function renderProjects() {
    const active = state.projects.filter(project => !project.archived);
    const archived = state.projects.filter(project => project.archived);
    return `
      ${pageHead("Проекты", "Разделяйте быт, работу, учёбу и личные цели.", `<button class="btn primary" data-action="add-project">+ Проект</button>`)}
      <div class="project-grid">
        ${active.map(projectCardHTML).join("")}
        <button class="project-add" data-action="add-project">+ Новый проект</button>
      </div>
      ${archived.length ? `<div class="section-title"><h3>Архив</h3><span>${archived.length}</span></div><div class="project-grid">${archived.map(projectCardHTML).join("")}</div>` : ""}
    `;
  }

  /* ---------- напоминания ---------- */
  function reminderPermissionText() {
    if (typeof Notification === "undefined") return "Браузер не поддерживает уведомления";
    if (Notification.permission === "granted") return "Разрешено";
    if (Notification.permission === "denied") return "Запрещено в настройках браузера";
    return "Нужно разрешить";
  }

  function switchHTML(name, checked, label) {
    return `<label class="switch"><input type="checkbox" data-setting="${name}" ${checked ? "checked" : ""} aria-label="${esc(label)}"><span></span></label>`;
  }

  function renderReminders() {
    const reminders = C.buildReminders(state, new Date(), 14).slice(0, 20);
    return `
      ${pageHead("Напоминания", "Настройте время и способ получения напоминаний.")}
      <div class="grid two">
        <section class="card">
          <div class="card-head"><div>${eyebrow("Основные")}<h3>Когда напоминать</h3></div></div>
          <div class="setting-row">
            <div class="text"><strong>Напоминания включены</strong><small>Главный выключатель для этого устройства.</small></div>
            <div class="control">${switchHTML("notifications", state.settings.notifications, "Напоминания включены")}</div>
          </div>
          <div class="setting-row">
            <div class="text"><strong>За сколько предупредить</strong><small>Можно переопределить у отдельной задачи.</small></div>
            <div class="control"><select class="input" data-setting="defaultLead" aria-label="Время напоминания по умолчанию">${C.LEAD_OPTIONS.map(option => `<option value="${option.value}" ${state.settings.defaultLead === option.value ? "selected" : ""}>${esc(option.label)}</option>`).join("")}</select></div>
          </div>
          <div class="setting-row">
            <div class="text"><strong>Время по умолчанию</strong><small>Для задач без указанного времени.</small></div>
            <div class="control"><input class="input" type="time" data-setting="defaultTime" value="${esc(state.settings.defaultTime)}" aria-label="Время по умолчанию"></div>
          </div>
        </section>

        <section class="card">
          <div class="card-head"><div>${eyebrow("Устройство")}<h3>Разрешения</h3></div><span class="badge-soft ${typeof Notification !== "undefined" && Notification.permission === "granted" ? "ok" : ""}">${esc(reminderPermissionText())}</span></div>
          <p class="note">Пока приложение открыто, напоминания показывает браузер. Фоновые уведомления требуют установки PWA и подключения синхронизации.</p>
          <div class="toolbar" style="margin-top:14px">
            <button class="btn ghost small" data-action="reminders-permission">Разрешить уведомления</button>
            <button class="btn ghost small" data-action="reminders-test">Проверить локально</button>
          </div>
          ${pushBlockHTML()}
        </section>
      </div>

      <section class="card" style="margin-top:16px">
        <div class="card-head"><div>${eyebrow("Ближайшие 14 дней")}<h3>Расписание</h3></div><span class="badge-soft">${reminders.length}</span></div>
        ${reminders.length ? `<div class="reminder-list">${reminders.map(item => `
          <div class="reminder-row">
            <div class="reminder-when">${esc(C.formatMoment(item.at))}<small>${esc(C.formatDate(item.date))}</small></div>
            <div><button class="btn link reminder-title" data-action="edit-task" data-id="${esc(item.taskId)}">${esc(item.title)}</button><div class="reminder-body">${esc(item.body)}</div></div>
            <button class="btn icon" data-action="edit-task" data-id="${esc(item.taskId)}" aria-label="Редактировать задачу">✎</button>
          </div>`).join("")}</div>` : `<div class="empty">Ближайших напоминаний нет.</div>`}
      </section>
    `;
  }

  /* ---------- настройки ---------- */
  function installBlockHTML() {
    const standalone = window.matchMedia && window.matchMedia("(display-mode: standalone)").matches;
    if (standalone) return `<section class="card"><div class="card-head"><div>${eyebrow("Приложение")}<h3>Установлено</h3></div><span class="badge-soft ok">PWA</span></div><p class="note">Ритм работает как отдельное приложение на этом устройстве.</p></section>`;
    if (installEvent) return `<section class="card"><div class="card-head"><div>${eyebrow("Приложение")}<h3>Установить Ритм</h3></div></div><p class="note">Добавьте планировщик на домашний экран для удобного запуска и фоновых уведомлений.</p><button class="btn primary small" style="margin-top:12px" data-action="pwa-install">Установить</button></section>`;
    return `<section class="card"><div class="card-head"><div>${eyebrow("Приложение")}<h3>Установка</h3></div></div><p class="note"><b>iPhone:</b> откройте ссылку в Safari → «Поделиться» → «На экран Домой».<br><b>Android:</b> меню Chrome → «Установить приложение».</p></section>`;
  }

  function renderSettings() {
    const backup = previousBackup();
    return `
      ${pageHead("Настройки", "Личные параметры, синхронизация и резервные копии.")}
      <div class="grid two">
        <section class="card">
          <div class="card-head"><div>${eyebrow("Интерфейс")}<h3>Параметры</h3></div></div>
          <div class="setting-row">
            <div class="text"><strong>Неделя начинается с понедельника</strong><small>Влияет на календарь.</small></div>
            <div class="control">${switchHTML("weekStartsMonday", state.settings.weekStartsMonday, "Неделя начинается с понедельника")}</div>
          </div>
          <div class="setting-row">
            <div class="text"><strong>Показывать выполненные</strong><small>В общем списке задач.</small></div>
            <div class="control">${switchHTML("showCompleted", state.settings.showCompleted, "Показывать выполненные")}</div>
          </div>
        </section>

        <section class="card">
          <div class="card-head"><div>${eyebrow("Данные")}<h3>Резервная копия</h3></div></div>
          <p class="note">Экспорт содержит задачи, проекты, настройки и историю повторений. Импорт заменяет текущие данные на этом устройстве.</p>
          <div class="data-actions" style="margin-top:14px">
            <button class="btn ghost small" data-action="export">Скачать JSON</button>
            <button class="btn ghost small" data-action="import">Загрузить JSON</button>
            <button class="btn ghost small" data-action="restore" ${backup ? "" : "disabled"}>Вернуть предыдущую</button>
            <button class="btn danger small" data-action="clear">Очистить задачи</button>
          </div>
          ${backup ? `<p class="note">Предыдущая копия: ${esc(C.formatMoment(backup.at))}</p>` : ""}
        </section>
      </div>

      <div style="margin-top:16px">${syncCardHTML()}</div>
      ${installBlockHTML()}
      <section class="card">
        <div class="card-head"><div>${eyebrow("О приложении")}<h3>Ритм</h3></div><span class="badge-soft">версия 1.0</span></div>
        <p class="note">Повседневный планер с офлайн-работой, календарём, повторениями и синхронизацией до двух устройств. Данные хранятся на устройстве и в отдельном пространстве Supabase.</p>
        ${CFG.supportTelegram ? `<p class="note">Поддержка: <a href="https://t.me/${esc(CFG.supportTelegram)}" target="_blank" rel="noopener">@${esc(CFG.supportTelegram)}</a></p>` : ""}
      </section>
    `;
  }

  /* ---------- модальные окна ---------- */
  function closeModal() {
    const root = $("#modalRoot");
    if (root) root.innerHTML = "";
    document.body.classList.remove("modal-open");
  }

  function openModal(options) {
    closeModal();
    const root = $("#modalRoot");
    root.innerHTML = `<div class="modal-backdrop">
      <form class="modal ${options.wide ? "wide" : ""}" id="modalForm">
        <div class="modal-head">
          <div>${eyebrow(options.eyebrow || "Запись")}<h3>${esc(options.title)}</h3></div>
          <button type="button" class="modal-close" data-action="close-modal" aria-label="Закрыть">×</button>
        </div>
        <div class="form-grid">${options.body}</div>
        <div class="modal-actions">
          <div>${options.onDelete ? `<button type="button" class="btn danger" data-action="modal-delete">Удалить</button>` : ""}</div>
          <div class="right"><button type="button" class="btn ghost" data-action="close-modal">Отмена</button><button type="submit" class="btn primary">${esc(options.submitLabel || "Сохранить")}</button></div>
        </div>
      </form>
    </div>`;
    document.body.classList.add("modal-open");
    const form = $("#modalForm", root);
    form.addEventListener("submit", event => {
      event.preventDefault();
      const data = formToObject(form);
      if (options.validate && !options.validate(data, form)) return;
      closeModal();
      options.onSubmit(data, form);
    });
    const remove = $("[data-action='modal-delete']", form);
    if (remove && options.onDelete) remove.addEventListener("click", () => { closeModal(); options.onDelete(); });
    if (options.afterOpen) options.afterOpen(form, root);
    const first = form.querySelector("input:not([type=checkbox]),select,textarea");
    if (first) requestAnimationFrame(() => first.focus());
  }

  function formToObject(form) {
    const data = { repeatDays: [] };
    Array.from(form.elements).forEach(element => {
      if (!element.name) return;
      if (element.type === "checkbox") {
        if (element.name === "repeatDays") {
          if (element.checked) data.repeatDays.push(Number(element.value));
        } else {
          data[element.name] = element.checked;
        }
      } else if (element.type === "number") {
        data[element.name] = element.value === "" ? 0 : Number(element.value);
      } else {
        data[element.name] = element.value.trim();
      }
    });
    return data;
  }

  function fieldInput(label, name, value, options) {
    const opts = options || {};
    return `<label class="field ${opts.full ? "full" : ""}">${esc(label)}
      <input name="${name}" type="${opts.type || "text"}" value="${esc(value)}" ${opts.required ? "required" : ""} ${opts.min != null ? `min="${opts.min}"` : ""} ${opts.max != null ? `max="${opts.max}"` : ""} placeholder="${esc(opts.placeholder || "")}">
    </label>`;
  }

  function fieldSelect(label, name, value, options, full) {
    return `<label class="field ${full ? "full" : ""}">${esc(label)}
      <select name="${name}">${options.map(option => `<option value="${esc(option.value)}" ${String(option.value) === String(value) ? "selected" : ""}>${esc(option.label)}</option>`).join("")}</select>
    </label>`;
  }

  function fieldArea(label, name, value, placeholder) {
    return `<label class="field full">${esc(label)}<textarea name="${name}" placeholder="${esc(placeholder || "")}">${esc(value)}</textarea></label>`;
  }

  function taskModal(id, presetDate) {
    const task = id ? state.tasks.find(item => item.id === id) : null;
    const item = task || {
      title: "", note: "", dueDate: presetDate || C.todayISO(), dueTime: "",
      priority: "normal", projectId: "", status: "todo",
      repeat: C.normalizeRepeat({}), reminderLead: -1
    };
    const repeat = C.normalizeRepeat(item.repeat);
    const projects = state.projects.filter(project => !project.archived || project.id === item.projectId);
    const history = task ? state.history.filter(entry => entry.taskId === task.id).slice(0, 12) : [];
    openModal({
      wide: true,
      eyebrow: task ? "Редактирование" : "Новая запись",
      title: task ? "Задача" : "Новая задача",
      submitLabel: task ? "Сохранить" : "Добавить",
      body: `
        ${fieldInput("Название", "title", item.title, { required: true, full: true, max: 300, placeholder: "Например: забрать посылку" })}
        ${fieldInput("Дата", "dueDate", item.dueDate, { type: "date" })}
        ${fieldInput("Время", "dueTime", item.dueTime, { type: "time" })}
        ${fieldSelect("Проект", "projectId", item.projectId, [{ value: "", label: "Без проекта" }, ...projects.map(project => ({ value: project.id, label: project.name }))])}
        ${fieldSelect("Приоритет", "priority", item.priority, C.PRIORITIES)}
        ${fieldSelect("Статус", "status", item.status, C.STATUSES)}
        ${fieldSelect("Повторение", "repeatType", repeat.type, C.REPEAT_TYPES, true)}
        <div class="field repeat-extra" id="repeatIntervalWrap" ${repeat.type === "interval" ? "" : "hidden"}>
          <span>Интервал, дней</span><input class="input" name="repeatInterval" type="number" min="1" max="365" value="${repeat.interval}">
        </div>
        <div class="repeat-extra" id="repeatDaysWrap" ${repeat.type === "selected" ? "" : "hidden"}>
          <div class="field" style="margin-bottom:7px">Дни недели</div>
          <div class="repeat-days">${C.WEEKDAYS_SHORT.map((day, index) => `<label class="repeat-day"><input type="checkbox" name="repeatDays" value="${index}" ${repeat.days.indexOf(index) >= 0 ? "checked" : ""}><span>${day}</span></label>`).join("")}</div>
        </div>
        ${fieldSelect("Напоминание", "reminderLead", item.reminderLead, [{ value: -1, label: "По умолчанию" }, ...C.LEAD_OPTIONS], true)}
        ${fieldArea("Заметка", "note", item.note, "Детали, ссылки, контакты")}
        ${history.length ? `<div class="field full"><span>История повторений</span><div class="history-list">${history.map(entry => `<div class="history-row"><span>${esc(C.formatDate(entry.occurrenceDate))} · ${esc(C.formatMoment(entry.completedAt))}</span><button type="button" class="btn link" data-action="undo-history" data-id="${esc(entry.id)}">Вернуть</button></div>`).join("")}</div></div>` : ""}
      `,
      afterOpen(form) {
        const type = form.elements.repeatType;
        const update = () => {
          $("#repeatIntervalWrap", form).hidden = type.value !== "interval";
          $("#repeatDaysWrap", form).hidden = type.value !== "selected";
        };
        type.addEventListener("change", update);
        update();
      },
      validate(data) {
        if (!data.title.trim()) return false;
        if (data.repeatType === "selected" && !data.repeatDays.length) {
          toast("Выберите хотя бы один день недели");
          return false;
        }
        return true;
      },
      onSubmit(data) {
        const payload = {
          title: data.title,
          note: data.note,
          dueDate: data.dueDate,
          dueTime: data.dueTime,
          projectId: data.projectId,
          priority: data.priority,
          status: data.status,
          repeat: C.normalizeRepeat({ type: data.repeatType, interval: data.repeatInterval, days: data.repeatDays }),
          reminderLead: Number(data.reminderLead),
          completedAt: data.status === "done" ? (task && task.completedAt) || new Date().toISOString() : "",
          updatedAt: new Date().toISOString()
        };
        if (payload.repeat.type !== "none" && payload.status === "done") {
          payload.status = "todo";
          payload.completedAt = "";
        }
        if (task) Object.assign(task, payload);
        else state.tasks.push({ id: C.uid("task"), createdAt: new Date().toISOString(), ...payload });
        commit(true);
      },
      onDelete: task ? () => {
        state.tasks = state.tasks.filter(entry => entry.id !== task.id);
        state.history = state.history.filter(entry => entry.taskId !== task.id);
        commit(true);
      } : null
    });
  }

  function projectModal(id) {
    const project = id ? state.projects.find(item => item.id === id) : null;
    const item = project || { name: "", color: C.PROJECT_COLORS[0], archived: false };
    openModal({
      title: project ? "Проект" : "Новый проект",
      eyebrow: project ? "Редактирование" : "Новая запись",
      submitLabel: project ? "Сохранить" : "Добавить",
      body: `
        ${fieldInput("Название", "name", item.name, { required: true, full: true, max: 80, placeholder: "Например: Дом" })}
        <div class="field full"><span>Цвет</span><div class="repeat-days">${C.PROJECT_COLORS.map(color => `<label class="repeat-day"><input type="radio" name="color" value="${color}" ${item.color === color ? "checked" : ""}><span style="background:${color};color:#fff;border-color:${color}">●</span></label>`).join("")}</div></div>
        <label class="field-check full"><input type="checkbox" name="archived" ${item.archived ? "checked" : ""}>В архиве</label>
      `,
      onSubmit(data) {
        const payload = { name: data.name, color: data.color, archived: data.archived, updatedAt: new Date().toISOString() };
        if (project) Object.assign(project, payload);
        else state.projects.push({ id: C.uid("project"), createdAt: new Date().toISOString(), ...payload });
        commit(true);
      },
      onDelete: project ? () => deleteProject(project.id) : null
    });
  }

  function postponeOverdue() {
    const today = C.todayISO();
    const tasks = state.tasks.filter(task => isOverdue(task, today));
    if (!tasks.length) return;
    if (!confirm(`Перенести ${tasks.length} просроченных задач на сегодня? Время и повторения сохранятся.`)) return;
    const now = new Date().toISOString();
    tasks.forEach(task => {
      task.dueDate = today;
      task.updatedAt = now;
    });
    commit(true);
    toast("Просроченные задачи перенесены на сегодня");
  }

  function toggleTask(id) {
    const task = state.tasks.find(item => item.id === id);
    if (!task) return;
    const now = new Date().toISOString();
    const today = C.todayISO();
    const repeat = C.normalizeRepeat(task.repeat);
    if (repeat.type === "none") {
      if (task.status === "done") {
        task.status = "todo";
        task.completedAt = "";
      } else {
        task.status = "done";
        task.completedAt = now;
      }
    } else {
      if (C.completedOccurrence(task, task.dueDate, state.history)) return;
      const occurrenceDate = task.dueDate || today;
      state.history.unshift({
        id: C.uid("history"), taskId: task.id, title: task.title,
        occurrenceDate, previousDueDate: occurrenceDate, completedAt: now
      });
      const base = occurrenceDate < today ? today : occurrenceDate;
      task.dueDate = C.nextOccurrence(task, base);
      task.status = "todo";
      task.completedAt = "";
    }
    task.updatedAt = now;
    commit();
  }

  function undoHistory(id) {
    const entry = state.history.find(item => item.id === id);
    if (!entry) return;
    const task = state.tasks.find(item => item.id === entry.taskId);
    state.history = state.history.filter(item => item.id !== id);
    if (task && C.normalizeRepeat(task.repeat).type !== "none") {
      task.dueDate = entry.previousDueDate || entry.occurrenceDate;
      task.status = "todo";
      task.completedAt = "";
      task.updatedAt = new Date().toISOString();
    }
    commit();
  }

  function deleteProject(id) {
    const project = projectById(id);
    if (!project) return;
    if (!confirm(`Удалить проект «${project.name}»? Задачи останутся, но потеряют проект.`)) return;
    state.projects = state.projects.filter(item => item.id !== id);
    state.tasks.forEach(task => { if (task.projectId === id) { task.projectId = ""; task.updatedAt = new Date().toISOString(); } });
    if (ui.projectFilter === id) ui.projectFilter = "all";
    commit(true);
  }

  /* ---------- синхронизация ---------- */
  function syncDefaults() {
    return { session: null, pair: null, cursor: 0, clock: 0, ts: {}, hash: {}, last: null };
  }

  function loadSync() {
    const base = syncDefaults();
    try {
      const raw = localStorage.getItem(SYNC_KEY);
      if (!raw) return base;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return base;
      return {
        session: parsed.session && parsed.session.access_token ? parsed.session : null,
        pair: parsed.pair && parsed.pair.id ? parsed.pair : null,
        cursor: Math.max(0, Number(parsed.cursor) || 0),
        clock: Math.max(0, Number(parsed.clock) || 0),
        ts: parsed.ts && typeof parsed.ts === "object" ? parsed.ts : {},
        hash: parsed.hash && typeof parsed.hash === "object" ? parsed.hash : {},
        last: parsed.last && typeof parsed.last === "object" ? parsed.last : null
      };
    } catch (error) {
      return base;
    }
  }

  function saveSync() {
    try { localStorage.setItem(SYNC_KEY, JSON.stringify(sync)); } catch (error) { /* ignore */ }
  }

  function syncTick() {
    const value = Math.max(Date.now(), (Number(sync.clock) || 0) + 1);
    sync.clock = value;
    return value;
  }

  function syncRecords() {
    const records = { "settings/settings": state.settings };
    SYNC_ARRAY_KINDS.forEach(kind => {
      (Array.isArray(state[kind]) ? state[kind] : []).forEach(item => {
        if (item && item.id) records[kind + "/" + item.id] = item;
      });
    });
    return records;
  }

  function markSyncChanges() {
    if (!sync.pair) return;
    const records = syncRecords();
    let changed = false;
    Object.keys(records).forEach(key => {
      if (sync.hash[key] === C.hashRecord(records[key])) return;
      sync.ts[key] = syncTick();
      changed = true;
    });
    Object.keys(sync.hash).forEach(key => {
      if (records[key]) return;
      sync.ts[key] = syncTick();
      changed = true;
    });
    if (changed) saveSync();
  }

  function syncDirty(records) {
    const keys = new Set([...Object.keys(records), ...Object.keys(sync.hash)]);
    return Array.from(keys).filter(key => {
      if (!records[key]) return key in sync.hash;
      return sync.hash[key] !== C.hashRecord(records[key]);
    });
  }

  function syncRows(keys, records, forceTs) {
    return keys.map(key => {
      const slash = key.indexOf("/");
      const kind = key.slice(0, slash);
      const id = key.slice(slash + 1);
      const record = records[key];
      const ts = forceTs != null ? forceTs : (Number(sync.ts[key]) || syncTick());
      return {
        kind, id, data: record == null ? {} : record,
        deleted: record == null,
        client_ts: new Date(ts).toISOString()
      };
    });
  }

  function syncSession(json) {
    if (!json || !json.access_token) throw new Error("Не удалось войти в облако");
    const previous = sync.session || {};
    sync.session = {
      access_token: json.access_token,
      refresh_token: json.refresh_token || previous.refresh_token || "",
      expires_at: Date.now() + (Number(json.expires_in) || 3600) * 1000 - 60000,
      user_id: (json.user && json.user.id) || previous.user_id || ""
    };
    saveSync();
  }

  async function syncSignup() {
    const response = await fetch(SYNC_URL + "/auth/v1/signup", {
      method: "POST",
      headers: { apikey: SYNC_ANON, "Content-Type": "application/json" },
      body: JSON.stringify({ data: {}, gotrue_meta_security: {} })
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (error) { data = null; }
    if (!response.ok) {
      const error = new Error("Не удалось подключиться к облаку");
      error.detail = data && (data.msg || data.message || data.error_description) || "";
      throw error;
    }
    syncSession(data);
  }

  async function syncRefresh() {
    if (!sync.session || !sync.session.refresh_token) return false;
    const response = await fetch(SYNC_URL + "/auth/v1/token?grant_type=refresh_token", {
      method: "POST",
      headers: { apikey: SYNC_ANON, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: sync.session.refresh_token })
    });
    if (!response.ok) {
      sync.session = null;
      saveSync();
      return false;
    }
    syncSession(await response.json());
    return true;
  }

  async function syncEnsureSession(force) {
    const session = sync.session;
    if (!force && session && session.access_token && Number(session.expires_at) > Date.now()) return;
    if (session && session.refresh_token && await syncRefresh()) return;
    await syncSignup();
  }

  async function syncRpc(name, body, retried) {
    await syncEnsureSession();
    const response = await fetch(SYNC_URL + "/rest/v1/rpc/" + name, {
      method: "POST",
      headers: {
        apikey: SYNC_ANON,
        Authorization: "Bearer " + sync.session.access_token,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body || {})
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (error) { data = null; }
    if (response.status === 401 && !retried) {
      if (sync.session) sync.session.expires_at = 0;
      await syncEnsureSession();
      return syncRpc(name, body, true);
    }
    if (!response.ok) {
      const error = new Error("Ошибка облака");
      error.code = data && (data.code || data.error) || "";
      error.detail = data && (data.message || data.msg || data.error_description || data.error) || "";
      throw error;
    }
    return data;
  }

  function syncHuman(error) {
    const text = String(error && (error.detail || error.message) || "");
    if (/not a member|42501/i.test(text)) return "нет доступа к пространству — подключитесь заново";
    if (/too many attempts/i.test(text)) return "слишком много попыток — подождите час";
    if (/pair not found/i.test(text)) return "пространство с таким кодом не найдено";
    if (/already in a pair/i.test(text)) return "это устройство уже подключено к пространству";
    if (/already in another pair/i.test(text)) return "устройство уже подключено к другому пространству";
    if (/pair full/i.test(text)) return "в пространстве уже два устройства — отключите старое";
    if (/not authenticated|28000/i.test(text)) return "сессия истекла — попробуйте ещё раз";
    if (/Failed to fetch|NetworkError|Load failed|fetch/i.test(text)) return "нет связи с облаком";
    return text || "не удалось синхронизироваться";
  }

  function syncErrorText(code) {
    const map = {
      "not authenticated": "сессия истекла — попробуйте ещё раз",
      "too many attempts": "слишком много попыток — подождите час",
      "pair not found": "пространство с таким кодом не найдено",
      "already in another pair": "устройство уже подключено к другому пространству",
      "pair full": "в пространстве уже два устройства",
      "no pair": "сначала создайте пространство",
      "only owner": "это может сделать только владелец",
      "member not found": "устройство уже отключено",
      "cannot remove self": "нельзя отключить это устройство — используйте «Отключить»"
    };
    return map[code] || code || "не удалось выполнить запрос";
  }

  async function syncPush(forceTs) {
    if (!sync.pair) return;
    for (let round = 0; round < 20; round += 1) {
      const records = syncRecords();
      const keys = syncDirty(records);
      if (!keys.length) return;
      const batch = keys.slice(0, SYNC_BATCH);
      await syncRpc("push_entities", { p_pair: sync.pair.id, p_rows: syncRows(batch, records, forceTs) });
      const after = syncRecords();
      batch.forEach(key => {
        if (!after[key]) {
          delete sync.hash[key];
          delete sync.ts[key];
          return;
        }
        if (C.hashRecord(after[key]) === C.hashRecord(records[key])) {
          sync.hash[key] = C.hashRecord(records[key]);
          if (forceTs != null) sync.ts[key] = forceTs;
        }
      });
      saveSync();
      if (keys.length <= SYNC_BATCH) return;
    }
  }

  function applySyncRows(rows) {
    const records = syncRecords();
    const touched = [];
    let changed = 0;
    rows.forEach(row => {
      if (!row || !row.kind || !row.id) return;
      const key = row.kind + "/" + row.id;
      const ts = Date.parse(row.client_ts) || 0;
      if (ts > (Number(sync.clock) || 0)) sync.clock = ts;
      const local = records[key];
      const localTs = Number(sync.ts[key]) || 0;
      const dirty = local ? sync.hash[key] !== C.hashRecord(local) : (key in sync.hash);
      if (dirty && localTs > ts) return;

      if (row.deleted) {
        if (SYNC_ARRAY_KINDS.indexOf(row.kind) >= 0) {
          const list = Array.isArray(state[row.kind]) ? state[row.kind] : [];
          const next = list.filter(item => !item || String(item.id) !== String(row.id));
          if (next.length !== list.length) {
            state[row.kind] = next;
            changed += 1;
          }
        }
        delete sync.hash[key];
        delete sync.ts[key];
        touched.push({ key, deleted: true, ts });
        return;
      }

      const data = row.data && typeof row.data === "object" ? row.data : {};
      if (local && sync.hash[key] === C.hashRecord(data)) {
        sync.ts[key] = Math.max(localTs, ts);
        return;
      }
      if (row.kind === "settings") {
        state.settings = C.normalizeSettings(data);
      } else if (SYNC_ARRAY_KINDS.indexOf(row.kind) >= 0) {
        data.id = String(row.id);
        const list = Array.isArray(state[row.kind]) ? state[row.kind] : [];
        const index = list.findIndex(item => item && String(item.id) === String(row.id));
        if (index >= 0) list[index] = data;
        else list.push(data);
        state[row.kind] = list;
      } else {
        return;
      }
      touched.push({ key, deleted: false, ts });
      changed += 1;
    });

    if (changed) state = C.normalizeState(state);
    const normalized = syncRecords();
    touched.forEach(entry => {
      if (entry.deleted || !normalized[entry.key]) {
        delete sync.hash[entry.key];
        delete sync.ts[entry.key];
      } else {
        sync.hash[entry.key] = C.hashRecord(normalized[entry.key]);
        sync.ts[entry.key] = Math.max(Number(sync.ts[entry.key]) || 0, entry.ts);
      }
    });
    return changed;
  }

  async function syncPull() {
    let total = 0;
    for (let round = 0; round < 20; round += 1) {
      const rows = await syncRpc("pull_entities", { p_pair: sync.pair.id, p_since: Number(sync.cursor) || 0 });
      if (!Array.isArray(rows) || !rows.length) break;
      total += applySyncRows(rows);
      const maxSeq = rows.reduce((max, row) => Math.max(max, Number(row.sync_seq) || 0), 0);
      if (maxSeq > (Number(sync.cursor) || 0)) sync.cursor = maxSeq;
      saveSync();
      if (rows.length < 500) break;
    }
    if (total) {
      saveState(false);
      render();
    }
    return total;
  }

  function syncCanRender() {
    if (document.querySelector(".modal-backdrop")) return false;
    const active = document.activeElement;
    if (active && active.closest && active.closest("#view") && active.matches("input,select,textarea")) return false;
    return true;
  }

  function scheduleSyncSoon() {
    if (!sync.pair) return;
    clearTimeout(syncSoonTimer);
    syncSoonTimer = setTimeout(() => syncRun(false), 1800);
  }

  async function syncRun(manual) {
    if (!sync.pair || syncBusy) return;
    if (navigator.onLine === false) {
      if (manual) toast("Нет интернета — изменения сохранятся на устройстве");
      updateSyncBadge();
      return;
    }
    if (!syncCanRender()) {
      if (manual) toast("Закройте форму или поле ввода и повторите");
      return;
    }
    syncBusy = true;
    updateSyncBadge("busy");
    try {
      await syncPush();
      const changed = await syncPull();
      if (changed) {
        await syncPush();
        await syncPull();
      }
      sync.last = { at: Date.now(), ok: true, error: "" };
      saveSync();
      if (manual) toast("Синхронизация завершена");
    } catch (error) {
      const message = syncHuman(error);
      sync.last = { at: Date.now(), ok: false, error: message };
      saveSync();
      if (manual) toast("Не получилось: " + message);
    } finally {
      syncBusy = false;
      updateSyncBadge();
      if (currentView() === "settings") render();
    }
  }

  async function syncCreateSpace() {
    if (syncBusy) return;
    if (!confirm("Создать пространство? Второе устройство подключится по коду.")) return;
    syncBusy = true;
    updateSyncBadge("busy");
    try {
      const info = await syncRpc("create_pair", {});
      sync.pair = {
        id: info.pair_id, code: info.code, role: "owner", members: 1,
        devices: [{ user_id: sync.session.user_id, role: "owner", created_at: new Date().toISOString(), is_me: true }]
      };
      sync.cursor = 0;
      sync.hash = {};
      sync.ts = {};
      sync.clock = Date.now();
      markSyncChanges();
      saveSync();
      await syncPush();
      await syncPull();
      sync.last = { at: Date.now(), ok: true, error: "" };
      saveSync();
      updateSyncBadge();
      render();
      toast("Пространство создано. Код: " + formatCode(info.code));
    } catch (error) {
      const message = syncHuman(error);
      sync.last = { at: Date.now(), ok: false, error: message };
      saveSync();
      updateSyncBadge();
      toast("Не получилось: " + message);
    } finally {
      syncBusy = false;
      updateSyncBadge();
    }
  }

  async function syncJoinSpace(raw) {
    if (syncBusy) return;
    const code = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!/^[A-Z0-9]{6,12}$/.test(code)) {
      toast("Введите код пространства");
      return;
    }
    syncBusy = true;
    updateSyncBadge("busy");
    try {
      const info = await syncRpc("join_pair", { p_code: code });
      if (!info || info.ok === false) throw new Error(syncErrorText(info && info.error));
      sync.pair = { id: info.pair_id, code: info.code, role: "member", members: 1 };
      sync.cursor = 0;
      sync.hash = {};
      sync.ts = {};
      sync.clock = Date.now();
      saveSync();
      await syncPull();
      await syncPush(0);
      await syncPull();
      try {
        const pairInfo = await syncRpc("pair_info", {});
        if (pairInfo) {
          sync.pair.members = Number(pairInfo.members) || 1;
          sync.pair.devices = Array.isArray(pairInfo.devices) ? pairInfo.devices : [];
        }
      } catch (error) { /* не критично */ }
      sync.last = { at: Date.now(), ok: true, error: "" };
      saveSync();
      updateSyncBadge();
      render();
      schedulePushReminders(2000);
      toast("Подключено к пространству " + formatCode(info.code));
    } catch (error) {
      const message = syncHuman(error);
      sync.last = { at: Date.now(), ok: false, error: message };
      saveSync();
      updateSyncBadge();
      toast("Не получилось: " + message);
    } finally {
      syncBusy = false;
      updateSyncBadge();
    }
  }

  async function syncLeaveSpace() {
    if (!sync.pair) return;
    if (!confirm("Отключить синхронизацию на этом устройстве? Локальные данные останутся.")) return;
    sync.pair = null;
    sync.cursor = 0;
    sync.hash = {};
    sync.ts = {};
    sync.last = null;
    saveSync();
    updateSyncBadge();
    render();
    toast("Синхронизация отключена");
    try { await syncRpc("leave_pair", {}); } catch (error) { /* офлайн — не критично */ }
  }

  async function syncRotateCode() {
    if (!sync.pair || sync.pair.role !== "owner") return;
    if (!confirm("Создать новый код? Старый перестанет работать.")) return;
    try {
      const info = await syncRpc("rotate_pair_code", {});
      if (!info || info.ok === false) throw new Error(syncErrorText(info && info.error));
      sync.pair.code = info.code;
      saveSync();
      render();
      toast("Новый код: " + formatCode(info.code));
    } catch (error) {
      toast("Не получилось: " + syncHuman(error));
    }
  }

  async function syncRemoveDevice(userId) {
    if (!sync.pair || sync.pair.role !== "owner" || !userId) return;
    if (!confirm("Отключить это устройство? Код пространства изменится.")) return;
    try {
      const info = await syncRpc("remove_member", { p_user: userId });
      if (!info || info.ok === false) throw new Error(syncErrorText(info && info.error));
      sync.pair.code = info.code || sync.pair.code;
      sync.pair.members = Number(info.members) || 1;
      sync.pair.devices = (Array.isArray(sync.pair.devices) ? sync.pair.devices : []).filter(device => device.user_id !== userId);
      saveSync();
      render();
      toast("Устройство отключено. Новый код: " + formatCode(sync.pair.code));
    } catch (error) {
      toast("Не получилось: " + syncHuman(error));
    }
  }

  async function syncDeleteSpace() {
    if (!sync.pair || sync.pair.role !== "owner") return;
    if (!confirm("Удалить пространство из облака? Локальные копии на устройствах останутся.")) return;
    try {
      const info = await syncRpc("delete_pair", {});
      if (!info || info.ok === false) throw new Error(syncErrorText(info && info.error));
      sync.pair = null;
      sync.cursor = 0;
      sync.hash = {};
      sync.ts = {};
      sync.last = null;
      saveSync();
      updateSyncBadge();
      render();
      toast("Пространство удалено из облака");
    } catch (error) {
      toast("Не получилось: " + syncHuman(error));
    }
  }

  function syncStatus() {
    if (!sync.pair) return { text: "выключена", tone: "" };
    if (syncBusy) return { text: "синхронизация…", tone: "" };
    if (navigator.onLine === false) return { text: "нет интернета", tone: "warn" };
    if (sync.last && sync.last.ok === false) return { text: sync.last.error, tone: "err" };
    if (sync.last && sync.last.at) return { text: "обновлено " + C.formatMoment(new Date(sync.last.at)), tone: "ok" };
    return { text: "ожидает связи", tone: "" };
  }

  function updateSyncBadge(force) {
    const status = force === "busy" ? { text: "синхронизация…", tone: "" } : syncStatus();
    const top = $("#syncText");
    if (top) {
      top.hidden = !sync.pair;
      top.textContent = status.text;
      top.className = "sync-text " + status.tone;
    }
    const box = $("#syncStatus");
    if (box) {
      box.textContent = status.text;
      box.className = "sync-status " + status.tone;
    }
  }

  function formatCode(code) {
    const value = String(code || "");
    return value.length === 10 ? value.slice(0, 5) + "-" + value.slice(5) : value;
  }

  function pairLink() {
    if (!sync.pair || !sync.pair.code) return "";
    return location.origin + location.pathname + "#join=" + sync.pair.code;
  }

  async function copyText(text, message) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(text);
      else {
        const area = document.createElement("textarea");
        area.value = text;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        area.remove();
      }
      toast(message || "Скопировано");
    } catch (error) {
      toast("Не удалось скопировать");
    }
  }

  async function shareSpace() {
    if (!sync.pair) return;
    const code = formatCode(sync.pair.code);
    const link = pairLink();
    const text = `Код пространства «Ритм»: ${code}. Открой ссылку — код подставится сам.`;
    if (navigator.share) {
      try {
        await navigator.share({ title: "Ритм · подключение", text, url: link });
        return;
      } catch (error) {
        if (error.name === "AbortError") return;
      }
    }
    copyText(text + "\n" + link, "Ссылка скопирована");
  }

  function syncCardHTML() {
    if (!sync.pair) {
      return `<section class="card">
        <div class="card-head"><div>${eyebrow("Облако")}<h3>Синхронизация</h3></div><span class="badge-soft">выключена</span></div>
        <p class="note">Создайте пространство на первом устройстве и введите его код на втором. Изменения будут приходить автоматически, работа без интернета сохранится.</p>
        <div class="sync-setup">
          <button class="btn primary" data-action="sync-create">Создать пространство</button>
          <span class="muted small-text">или</span>
          <input class="sync-code-input" id="joinCode" placeholder="КОД" value="${esc(joinPrefill)}" aria-label="Код пространства">
          <button class="btn ghost" data-action="sync-join">Присоединиться</button>
        </div>
        <p class="note">В одном пространстве может быть до двух устройств. Регистрация и пароль не нужны.</p>
      </section>`;
    }
    const status = syncStatus();
    const devices = Array.isArray(sync.pair.devices) ? sync.pair.devices : [];
    return `<section class="card">
      <div class="card-head"><div>${eyebrow("Облако")}<h3>Синхронизация</h3></div><span class="badge-soft ok">подключено</span></div>
      <div class="sync-code-row">
        <div><div class="mini-label">Код пространства</div><div class="sync-code-value">${esc(formatCode(sync.pair.code))}</div></div>
        <div class="sync-buttons">
          <button class="btn ghost small" data-action="sync-copy">Копировать</button>
          <button class="btn ghost small" data-action="sync-share">Поделиться</button>
        </div>
      </div>
      <p class="note">Сохраните код: по нему можно восстановить данные после переустановки. Устройств: ${Number(sync.pair.members) || devices.length || 1} из 2.</p>
      ${devices.length ? `<div style="margin-top:10px">${devices.map((device, index) => `<div class="device-row"><div>${device.is_me ? "Это устройство" : "Устройство " + (index + 1)}<small>${esc(C.formatMoment(device.created_at))} · ${device.role === "owner" ? "владелец" : "участник"}</small></div>${!device.is_me && sync.pair.role === "owner" ? `<button class="btn danger small" data-action="sync-remove-device" data-id="${esc(device.user_id)}">Отключить</button>` : ""}</div>`).join("")}</div>` : ""}
      <div class="sync-foot">
        <span class="sync-status ${status.tone}" id="syncStatus">${esc(status.text)}</span>
        <div class="sync-buttons">
          <button class="btn primary small" data-action="sync-now">Обновить</button>
          ${sync.pair.role === "owner" ? `<button class="btn ghost small" data-action="sync-rotate">Новый код</button>` : ""}
          ${sync.pair.role === "owner" ? `<button class="btn danger small" data-action="sync-delete-pair">Удалить из облака</button>` : ""}
          <button class="btn ghost small" data-action="sync-leave">Отключить</button>
        </div>
      </div>
    </section>`;
  }

  /* ---------- фоновые push ---------- */
  function loadPushState() {
    const base = { endpoint: "", at: 0, hash: "", error: "" };
    try {
      const raw = localStorage.getItem(PUSH_KEY);
      if (!raw) return base;
      const parsed = JSON.parse(raw);
      return {
        endpoint: typeof parsed.endpoint === "string" ? parsed.endpoint : "",
        at: Number(parsed.at) || 0,
        hash: typeof parsed.hash === "string" ? parsed.hash : "",
        error: typeof parsed.error === "string" ? parsed.error : ""
      };
    } catch (error) {
      return base;
    }
  }

  function savePushState() {
    try { localStorage.setItem(PUSH_KEY, JSON.stringify(pushState)); } catch (error) { /* ignore */ }
  }

  function pushSupported() {
    return !!PUSH_VAPID && "serviceWorker" in navigator && "PushManager" in window &&
      (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1");
  }

  function urlBase64ToUint8Array(base64) {
    const padded = (base64 + "===".slice((base64.length + 3) % 4)).replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(padded);
    const output = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
    return output;
  }

  function pushHuman(error) {
    const text = String(error && (error.detail || error.message) || "");
    if (/denied|NotAllowedError/i.test(text)) return "уведомления запрещены в настройках устройства";
    if (/Registration failed|AbortError|push service/i.test(text)) return "устройство не выдало подписку на push";
    if (/not a member|42501/i.test(text)) return "пространство не найдено — подключитесь заново";
    if (/relation|does not exist|PGRST205/i.test(text)) return "в облаке ещё не включена рассылка";
    if (/Failed to fetch|NetworkError|Load failed/i.test(text)) return "нет связи с облаком";
    return text || "не удалось включить";
  }

  function pushItems() {
    return C.buildReminders(state, new Date(), 45).slice(0, 100).map(item => ({
      key: item.key,
      at: item.at.toISOString(),
      title: item.title,
      body: item.body || ""
    }));
  }

  async function pushReminders(manual) {
    if (!sync.pair || !pushState.endpoint) return;
    const items = pushItems();
    const hash = C.hashRecord(items);
    if (!manual && hash === pushState.hash) return;
    await syncRpc("set_reminders", { p_pair: sync.pair.id, p_items: items });
    pushState.hash = hash;
    pushState.at = Date.now();
    pushState.error = "";
    savePushState();
  }

  function schedulePushReminders(delay) {
    if (!sync.pair || !pushState.endpoint) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      pushReminders(false).catch(error => {
        pushState.error = pushHuman(error);
        savePushState();
      });
    }, delay || 5000);
  }

  async function enableWebPush() {
    if (!pushSupported()) {
      toast("Фоновые уведомления доступны в установленной PWA по ссылке https");
      return;
    }
    if (!sync.pair) {
      toast("Сначала подключите пространство в настройках");
      return;
    }
    try {
      const permission = typeof Notification !== "undefined" && Notification.permission === "granted"
        ? "granted"
        : await Notification.requestPermission();
      if (permission !== "granted") {
        toast("Уведомления не разрешены");
        return;
      }
      const registration = await navigator.serviceWorker.ready;
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(PUSH_VAPID)
        });
      }
      const json = subscription.toJSON();
      const keys = json.keys || {};
      await syncEnsureSession();
      const response = await fetch(SYNC_URL + "/rest/v1/push_subs?on_conflict=user_id,endpoint", {
        method: "POST",
        headers: {
          apikey: SYNC_ANON,
          Authorization: "Bearer " + sync.session.access_token,
          "Content-Type": "application/json",
          Prefer: "resolution=merge-duplicates,return=minimal"
        },
        body: JSON.stringify({
          user_id: sync.session.user_id,
          endpoint: json.endpoint,
          p256dh: keys.p256dh || "",
          auth: keys.auth || "",
          user_agent: String(navigator.userAgent || "").slice(0, 180)
        })
      });
      if (!response.ok) throw new Error(await response.text());
      pushState = { endpoint: json.endpoint, at: Date.now(), hash: "", error: "" };
      savePushState();
      await pushReminders(true);
      toast("Фоновые уведомления включены");
    } catch (error) {
      pushState.error = pushHuman(error);
      savePushState();
      toast("Не получилось: " + pushState.error);
    } finally {
      if (currentView() === "reminders") render();
    }
  }

  async function disableWebPush() {
    if (!pushState.endpoint) return;
    const endpoint = pushState.endpoint;
    pushState = { endpoint: "", at: 0, hash: "", error: "" };
    savePushState();
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) await subscription.unsubscribe();
    } catch (error) { /* ignore */ }
    try {
      await syncEnsureSession();
      await fetch(SYNC_URL + "/rest/v1/push_subs?endpoint=eq." + encodeURIComponent(endpoint), {
        method: "DELETE",
        headers: { apikey: SYNC_ANON, Authorization: "Bearer " + sync.session.access_token }
      });
    } catch (error) { /* сервер удалит мёртвую подписку сам */ }
    toast("Фоновые уведомления выключены");
    if (currentView() === "reminders") render();
  }

  async function pushTestReminder() {
    if (!sync.pair || !pushState.endpoint) return;
    try {
      const items = pushItems().slice(0, 99);
      items.push({
        key: "test:" + Date.now(),
        at: new Date(Date.now() + 15000).toISOString(),
        title: "Проверка связи",
        body: "Фоновые уведомления «Ритм» работают."
      });
      await syncRpc("set_reminders", { p_pair: sync.pair.id, p_items: items });
      pushState.hash = "";
      savePushState();
      toast("Проверочное уведомление придёт в течение двух минут");
    } catch (error) {
      toast("Не получилось: " + pushHuman(error));
    }
  }

  function pushBlockHTML() {
    if (!PUSH_VAPID) {
      return `<div class="push-block"><div class="push-head"><span class="mini-label">Фон</span><span class="badge-soft">в собранной PWA</span></div><p class="note">Фоновые уведомления появятся после сборки и публикации приложения.</p></div>`;
    }
    if (!pushSupported()) {
      return `<div class="push-block"><div class="push-head"><span class="mini-label">Фон</span><span class="badge-soft">нужна установка</span></div><p class="note">Откройте приложение по https и добавьте его на домашний экран.</p></div>`;
    }
    if (!sync.pair) {
      return `<div class="push-block"><div class="push-head"><span class="mini-label">Фон</span><span class="badge-soft">нужно пространство</span></div><p class="note">Сначала создайте или подключите пространство в настройках.</p><button class="btn ghost small" style="margin-top:10px" data-action="open-sync">Открыть синхронизацию</button></div>`;
    }
    if (!pushState.endpoint) {
      return `<div class="push-block"><div class="push-head"><span class="mini-label">Фон</span><span class="badge-soft">выключено</span></div><p class="note">Напоминания будут приходить даже при закрытом приложении.</p><button class="btn primary small" style="margin-top:10px" data-action="push-enable">Включить фоновые уведомления</button>${pushState.error ? `<p class="note err">${esc(pushState.error)}</p>` : ""}</div>`;
    }
    return `<div class="push-block"><div class="push-head"><span class="mini-label">Фон</span><span class="badge-soft ok">включено</span></div><p class="note">Расписание обновлено ${esc(C.formatMoment(new Date(pushState.at)))}.</p><div class="sync-buttons" style="margin-top:10px"><button class="btn ghost small" data-action="push-test">Проверить</button><button class="btn ghost small" data-action="push-off">Выключить</button></div>${pushState.error ? `<p class="note err">${esc(pushState.error)}</p>` : ""}</div>`;
  }

  /* ---------- локальные уведомления ---------- */
  function loadNotified() {
    try { return JSON.parse(localStorage.getItem(NOTIFIED_KEY) || "{}") || {}; } catch (error) { return {}; }
  }

  function saveNotified() {
    try { localStorage.setItem(NOTIFIED_KEY, JSON.stringify(notified)); } catch (error) { /* ignore */ }
  }

  async function showLocalNotification(title, body, tag) {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const options = { body: body || "", tag: tag || "ritm-local", icon: "./icons/icon-192.png" };
    if ("serviceWorker" in navigator) {
      try {
        const registration = await navigator.serviceWorker.getRegistration();
        if (registration) {
          await registration.showNotification(title, options);
          return;
        }
      } catch (error) { /* fallback ниже */ }
    }
    try { new Notification(title, options); } catch (error) { /* некоторые браузеры запрещают конструктор */ }
  }

  async function requestLocalNotifications() {
    if (typeof Notification === "undefined") {
      toast("Этот браузер не поддерживает уведомления");
      return;
    }
    const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
    if (permission === "granted") toast("Уведомления разрешены");
    else toast("Уведомления не разрешены");
    if (currentView() === "reminders") render();
  }

  async function testLocalNotification() {
    await requestLocalNotifications();
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      await showLocalNotification("Ритм", "Локальные уведомления работают.", "ritm-test-" + Date.now());
    }
  }

  function runLocalReminders() {
    if (!state.settings.notifications || typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const now = Date.now();
    const cutoff = now - 7 * 86400000;
    Object.keys(notified).forEach(key => { if (Number(notified[key]) < cutoff) delete notified[key]; });
    C.buildReminders(state, new Date(now - 5 * 60000), 1).forEach(item => {
      if (item.at.getTime() > now || notified[item.key]) return;
      notified[item.key] = now;
      showLocalNotification(item.title, item.body, item.key);
    });
    saveNotified();
  }

  /* ---------- импорт, экспорт, резервные копии ---------- */
  function exportJSON() {
    const payload = { app: "ritm", version: 1, exportedAt: new Date().toISOString(), data: state };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "ritm-backup-" + C.todayISO() + ".json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("Резервная копия скачана");
  }

  async function importJSON(file) {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const data = parsed && parsed.data ? parsed.data : parsed;
      if (!data || !Array.isArray(data.tasks)) throw new Error("not a ritm backup");
      if (!confirm("Заменить текущие данные содержимым файла?")) return;
      state = C.normalizeState(data);
      commit(true);
    } catch (error) {
      toast("Не удалось прочитать резервную копию");
    } finally {
      $("#importFile").value = "";
    }
  }

  function restorePrevious() {
    const backup = previousBackup();
    if (!backup) return;
    if (!confirm("Вернуть предыдущую версию данных? Текущие изменения будут заменены.")) return;
    state = C.normalizeState(backup.data);
    commit(true);
  }

  function clearData() {
    if (!confirm("Удалить все задачи, проекты и историю? Настройки останутся.")) return;
    state.tasks = [];
    state.projects = [];
    state.history = [];
    commit(true);
  }

  /* ---------- события ---------- */
  document.addEventListener("click", event => {
    const nav = event.target.closest("[data-nav]");
    if (nav) {
      navigate(nav.dataset.nav);
      return;
    }
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const action = button.dataset.action;
    const id = button.dataset.id || "";

    switch (action) {
      case "open-menu": openMenu(); break;
      case "close-menu": closeMenu(); break;
      case "close-modal": closeModal(); break;
      case "add-task": taskModal(null, button.dataset.date || ""); break;
      case "edit-task": taskModal(id); break;
      case "toggle-task": toggleTask(id); break;
      case "postpone-overdue": postponeOverdue(); break;
      case "undo-history": undoHistory(id); break;
      case "add-project": projectModal(null); break;
      case "edit-project": projectModal(id); break;
      case "project-archive": {
        const project = projectById(id);
        if (project) { project.archived = true; project.updatedAt = new Date().toISOString(); commit(); }
        break;
      }
      case "project-restore": {
        const project = projectById(id);
        if (project) { project.archived = false; project.updatedAt = new Date().toISOString(); commit(); }
        break;
      }
      case "delete-project": deleteProject(id); break;
      case "calendar-prev": changeMonth(-1); break;
      case "calendar-next": changeMonth(1); break;
      case "calendar-today":
        ui.calendarCursor = C.todayISO().slice(0, 8) + "01";
        ui.calendarSelected = C.todayISO();
        render();
        break;
      case "calendar-select":
        ui.calendarSelected = button.dataset.date;
        render();
        break;
      case "calendar-add": taskModal(null, button.dataset.date || ui.calendarSelected); break;
      case "export": exportJSON(); break;
      case "import": $("#importFile").click(); break;
      case "restore": restorePrevious(); break;
      case "clear": clearData(); break;
      case "reminders-permission": requestLocalNotifications(); break;
      case "reminders-test": testLocalNotification(); break;
      case "push-enable": enableWebPush(); break;
      case "push-off": disableWebPush(); break;
      case "push-test": pushTestReminder(); break;
      case "open-sync": navigate("settings"); break;
      case "sync-create": syncCreateSpace(); break;
      case "sync-join": syncJoinSpace($("#joinCode")?.value || joinPrefill); break;
      case "sync-now": syncRun(true); break;
      case "sync-leave": syncLeaveSpace(); break;
      case "sync-rotate": syncRotateCode(); break;
      case "sync-remove-device": syncRemoveDevice(id); break;
      case "sync-delete-pair": syncDeleteSpace(); break;
      case "sync-copy": copyText(formatCode(sync.pair && sync.pair.code), "Код скопирован"); break;
      case "sync-share": shareSpace(); break;
      case "pwa-install":
        if (installEvent) {
          installEvent.prompt();
          installEvent = null;
          if (currentView() === "settings") render();
        }
        break;
      default: break;
    }
  });

  document.addEventListener("submit", event => {
    if (event.target.id !== "quickAdd") return;
    event.preventDefault();
    const input = event.target.elements.title;
    const title = input.value.trim();
    if (!title) return;
    const now = new Date().toISOString();
    state.tasks.push({
      id: C.uid("task"), title, note: "", dueDate: C.todayISO(), dueTime: "",
      priority: "normal", projectId: "", status: "todo", repeat: C.normalizeRepeat({}),
      reminderLead: -1, completedAt: "", createdAt: now, updatedAt: now
    });
    input.value = "";
    commit();
    const nextInput = $("#quickAdd input");
    if (nextInput) nextInput.focus();
  });

  document.addEventListener("input", event => {
    if (event.target.dataset.search !== "tasks") return;
    ui.taskQuery = event.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(paintTaskList, 120);
  });

  document.addEventListener("change", event => {
    const filter = event.target.dataset.filter;
    if (filter === "project") { ui.projectFilter = event.target.value; paintTaskList(); }
    if (filter === "priority") { ui.priorityFilter = event.target.value; paintTaskList(); }
    const setting = event.target.dataset.setting;
    if (setting) {
      if (setting === "defaultLead") state.settings.defaultLead = Number(event.target.value);
      else if (setting === "defaultTime") state.settings.defaultTime = event.target.value;
      else state.settings[setting] = event.target.type === "checkbox" ? event.target.checked : event.target.value;
      commit();
    }
    if (event.target.id === "importFile") importJSON(event.target.files[0]);
  });

  document.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      if (document.querySelector(".modal-backdrop")) closeModal();
      else closeMenu();
      return;
    }

  });

  window.addEventListener("hashchange", render);
  window.addEventListener("online", () => { renderShell(currentView()); if (sync.pair) syncRun(false); });
  window.addEventListener("offline", () => renderShell(currentView()));
  window.addEventListener("focus", () => { if (sync.pair) syncRun(false); });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      runLocalReminders();
      if (sync.pair) syncRun(false);
    }
  });
  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    installEvent = event;
    if (currentView() === "settings") render();
  });
  window.addEventListener("appinstalled", () => {
    installEvent = null;
    toast("Ритм установлен");
    if (currentView() === "settings") render();
  });

  const VIEWS = {
    today: renderToday,
    tasks: renderTasks,
    calendar: renderCalendar,
    projects: renderProjects,
    reminders: renderReminders,
    settings: renderSettings
  };

  /* ---------- запуск ---------- */
  const joinMatch = /^join=([A-Za-z0-9-]{4,16})$/i.exec((location.hash || "").replace(/^#/, ""));
  if (joinMatch) joinPrefill = joinMatch[1].replace(/[^A-Z0-9]/gi, "").toUpperCase();
  if (!location.hash || !TITLES[location.hash.replace("#", "")]) {
    try { history.replaceState(null, "", joinPrefill ? "#settings" : "#today"); }
    catch (error) { location.hash = joinPrefill ? "settings" : "today"; }
  }

  saveState(false);
  render();
  runLocalReminders();
  setInterval(runLocalReminders, 30000);
  if (sync.pair) setTimeout(() => syncRun(false), 2500);
  setInterval(() => syncRun(false), SYNC_POLL);
  if (pushState.endpoint) setTimeout(() => schedulePushReminders(4000), 7000);
})();
