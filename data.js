/* ============================================================
   «Ритм» · чистая модель данных, даты и повторения
   Работает и в браузере, и в Node.js для тестов.
   ============================================================ */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DailyCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня",
    "июля", "августа", "сентября", "октября", "ноября", "декабря"];
  const MONTHS_SHORT = ["янв", "фев", "мар", "апр", "май", "июн",
    "июл", "авг", "сен", "окт", "ноя", "дек"];
  const WEEKDAYS = ["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"];
  const WEEKDAYS_SHORT = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
  const WEEKDAYS_TINY = ["П", "В", "С", "Ч", "П", "С", "В"];

  const STATUSES = [
    { value: "todo", label: "Не начато" },
    { value: "doing", label: "В работе" },
    { value: "done", label: "Сделано" }
  ];
  const PRIORITIES = [
    { value: "high", label: "Высокий", color: "#A8453E" },
    { value: "normal", label: "Обычный", color: "#B08A52" },
    { value: "low", label: "Низкий", color: "#6E7A63" }
  ];
  const REPEAT_TYPES = [
    { value: "none", label: "Не повторять" },
    { value: "daily", label: "Каждый день" },
    { value: "weekdays", label: "По будням" },
    { value: "weekly", label: "Раз в неделю" },
    { value: "selected", label: "По выбранным дням" },
    { value: "interval", label: "Через каждые N дней" }
  ];
  const LEAD_OPTIONS = [
    { value: 0, label: "В срок" },
    { value: 5, label: "За 5 минут" },
    { value: 15, label: "За 15 минут" },
    { value: 30, label: "За 30 минут" },
    { value: 60, label: "За 1 час" },
    { value: 120, label: "За 2 часа" },
    { value: 1440, label: "За 1 день" }
  ];
  const PROJECT_COLORS = ["#4E6247", "#B08A52", "#7A3E4A", "#477A86", "#8A6BB0", "#C17445", "#65727A"];

  function pad(value) {
    return String(value).padStart(2, "0");
  }

  function isoDate(date) {
    if (!(date instanceof Date) || isNaN(date.getTime())) return "";
    return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
  }

  function parseISO(value) {
    const text = String(value || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
    const parts = text.split("-").map(Number);
    const date = new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0, 0);
    if (date.getFullYear() !== parts[0] || date.getMonth() !== parts[1] - 1 || date.getDate() !== parts[2]) return null;
    return date;
  }

  function todayISO(date) {
    return isoDate(date || new Date());
  }

  function addDays(value, days) {
    const date = parseISO(value);
    if (!date) return "";
    date.setDate(date.getDate() + Number(days || 0));
    return isoDate(date);
  }

  function diffDays(from, to) {
    const a = parseISO(from);
    const b = parseISO(to);
    if (!a || !b) return 0;
    return Math.round((b.getTime() - a.getTime()) / 86400000);
  }

  function formatDate(value) {
    const date = parseISO(value);
    return date ? pad(date.getDate()) + "." + pad(date.getMonth() + 1) + "." + date.getFullYear() : "—";
  }

  function formatShort(value) {
    const date = parseISO(value);
    return date ? date.getDate() + " " + MONTHS_SHORT[date.getMonth()] : "—";
  }

  function formatLong(value) {
    const date = parseISO(value);
    return date ? date.getDate() + " " + MONTHS[date.getMonth()] + " " + date.getFullYear() : "дата не указана";
  }

  function formatMoment(value) {
    const date = value instanceof Date ? value : new Date(value || "");
    if (isNaN(date.getTime())) return "—";
    return pad(date.getDate()) + "." + pad(date.getMonth() + 1) + "." + date.getFullYear() +
      ", " + pad(date.getHours()) + ":" + pad(date.getMinutes());
  }

  function plural(value, one, few, many) {
    const abs = Math.abs(Number(value) || 0) % 100;
    const last = abs % 10;
    if (abs > 10 && abs < 20) return many;
    if (last > 1 && last < 5) return few;
    if (last === 1) return one;
    return many;
  }

  function uid(prefix) {
    const random = Math.random().toString(36).slice(2, 8);
    return (prefix || "id") + "-" + Date.now().toString(36) + "-" + random;
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function cleanText(value, max) {
    return String(value == null ? "" : value).trim().slice(0, max || 4000);
  }

  function normalizeRepeat(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const allowed = REPEAT_TYPES.map(item => item.value);
    const type = allowed.indexOf(src.type) >= 0 ? src.type : "none";
    const interval = clamp(Math.round(Number(src.interval) || 2), 1, 365);
    const days = Array.isArray(src.days)
      ? Array.from(new Set(src.days.map(Number).filter(day => Number.isInteger(day) && day >= 0 && day <= 6))).sort((a, b) => a - b)
      : [];
    return { type, interval, days };
  }

  function normalizeSettings(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const lead = Number(src.defaultLead);
    return {
      notifications: src.notifications !== false,
      defaultLead: LEAD_OPTIONS.some(item => item.value === lead) ? lead : 15,
      defaultTime: /^\d{2}:\d{2}$/.test(String(src.defaultTime || "")) ? src.defaultTime : "09:00",
      weekStartsMonday: src.weekStartsMonday !== false,
      showCompleted: src.showCompleted !== false
    };
  }

  function createSeed() {
    return {
      version: 1,
      settings: normalizeSettings({}),
      projects: [],
      tasks: [],
      history: []
    };
  }

  function normalizeState(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const now = new Date().toISOString();
    const projects = (Array.isArray(src.projects) ? src.projects : [])
      .filter(item => item && item.id)
      .map(item => ({
        id: String(item.id),
        name: cleanText(item.name, 80) || "Без названия",
        color: PROJECT_COLORS.indexOf(item.color) >= 0 ? item.color : PROJECT_COLORS[0],
        archived: item.archived === true,
        createdAt: cleanText(item.createdAt, 40) || now,
        updatedAt: cleanText(item.updatedAt, 40) || now
      }));
    const tasks = (Array.isArray(src.tasks) ? src.tasks : [])
      .filter(item => item && item.id)
      .map(item => {
        const lead = Number(item.reminderLead);
        return {
          id: String(item.id),
          title: cleanText(item.title, 300),
          note: cleanText(item.note, 5000),
          dueDate: parseISO(item.dueDate) ? String(item.dueDate) : "",
          dueTime: /^\d{2}:\d{2}$/.test(String(item.dueTime || "")) ? item.dueTime : "",
          priority: PRIORITIES.some(p => p.value === item.priority) ? item.priority : "normal",
          projectId: cleanText(item.projectId, 80),
          status: STATUSES.some(s => s.value === item.status) ? item.status : "todo",
          repeat: normalizeRepeat(item.repeat),
          reminderLead: lead === -1 || LEAD_OPTIONS.some(option => option.value === lead) ? lead : -1,
          completedAt: cleanText(item.completedAt, 40),
          createdAt: cleanText(item.createdAt, 40) || now,
          updatedAt: cleanText(item.updatedAt, 40) || now
        };
      })
      .filter(item => item.title);
    const history = (Array.isArray(src.history) ? src.history : [])
      .filter(item => item && item.id && item.taskId)
      .map(item => ({
        id: String(item.id),
        taskId: String(item.taskId),
        title: cleanText(item.title, 300),
        occurrenceDate: parseISO(item.occurrenceDate) ? String(item.occurrenceDate) : "",
        previousDueDate: parseISO(item.previousDueDate) ? String(item.previousDueDate) : "",
        completedAt: cleanText(item.completedAt, 40) || now
      }))
      .filter(item => item.occurrenceDate);
    return {
      version: 1,
      settings: normalizeSettings(src.settings),
      projects,
      tasks,
      history
    };
  }

  function nextOccurrence(task, afterISO) {
    const repeat = normalizeRepeat(task && task.repeat);
    if (repeat.type === "none") return "";
    const after = parseISO(afterISO);
    if (!after) return "";
    if (repeat.type === "daily") return addDays(isoDate(after), 1);
    if (repeat.type === "interval") return addDays(isoDate(after), repeat.interval);
    if (repeat.type === "weekly") return addDays(isoDate(after), 7);
    if (repeat.type === "weekdays") {
      for (let i = 1; i <= 7; i += 1) {
        const candidate = addDays(isoDate(after), i);
        const day = parseISO(candidate).getDay();
        if (day >= 1 && day <= 5) return candidate;
      }
      return "";
    }
    if (repeat.type === "selected") {
      if (!repeat.days.length) return "";
      for (let i = 1; i <= 7; i += 1) {
        const candidate = addDays(isoDate(after), i);
        if (repeat.days.indexOf(parseISO(candidate).getDay()) >= 0) return candidate;
      }
    }
    return "";
  }

  function occurrencesForTask(task, fromISO, days) {
    const start = parseISO(task && task.dueDate);
    if (!start) return [];
    const from = parseISO(fromISO);
    if (!from) return [];
    const end = addDays(fromISO, Math.max(0, Number(days) || 1) - 1);
    const repeat = normalizeRepeat(task.repeat);
    let cursor = isoDate(start);
    const distance = diffDays(cursor, fromISO);

    if (distance > 0) {
      if (repeat.type === "none") return [];
      if (repeat.type === "daily") cursor = addDays(cursor, distance);
      else if (repeat.type === "interval") {
        const steps = Math.ceil(distance / repeat.interval);
        cursor = addDays(cursor, steps * repeat.interval);
      } else if (repeat.type === "weekly") {
        cursor = addDays(cursor, Math.ceil(distance / 7) * 7);
      } else {
        cursor = addDays(cursor, Math.max(0, Math.floor(distance / 7) * 7 - 7));
        let guard = 0;
        while (diffDays(cursor, fromISO) < 0 && guard < 21) {
          cursor = nextOccurrence({ repeat }, cursor);
          guard += 1;
          if (!cursor) return [];
        }
      }
    }

    const dates = [];
    let guard = 0;
    while (cursor && diffDays(cursor, end) >= 0 && guard < 400) {
      dates.push(cursor);
      if (repeat.type === "none") break;
      cursor = nextOccurrence({ repeat }, cursor);
      guard += 1;
    }
    return dates;
  }

  function completedOccurrence(task, date, history) {
    if (!task) return false;
    if (normalizeRepeat(task.repeat).type === "none") {
      return task.status === "done" && (!date || !task.dueDate || task.dueDate === date);
    }
    if (!date) return false;
    return (Array.isArray(history) ? history : []).some(item => item.taskId === task.id && item.occurrenceDate === date);
  }

  function buildReminders(state, now, days) {
    const current = now instanceof Date ? now : new Date(now || Date.now());
    const today = todayISO(current);
    const end = addDays(today, Math.max(1, Number(days) || 30) - 1);
    const items = [];
    const settings = normalizeSettings(state && state.settings);
    const history = Array.isArray(state && state.history) ? state.history : [];

    (Array.isArray(state && state.tasks) ? state.tasks : []).forEach(task => {
      if (!task.dueDate) return;
      const dates = occurrencesForTask(task, today, diffDays(today, end) + 1);
      dates.forEach(date => {
        if (completedOccurrence(task, date, history)) return;
        const due = parseISO(date);
        const time = task.dueTime || settings.defaultTime;
        const parts = String(time).split(":").map(Number);
        due.setHours(parts[0] || 0, parts[1] || 0, 0, 0);
        const lead = Number(task.reminderLead) >= 0 ? Number(task.reminderLead) : settings.defaultLead;
        const at = new Date(due.getTime() - lead * 60000);
        if (at.getTime() < current.getTime() - 5 * 60000) return;
        const key = "daily:" + task.id + ":" + date + ":" + time + ":" + lead;
        items.push({
          key,
          at,
          taskId: task.id,
          date,
          title: task.title,
          body: (date === today ? "Сегодня" : formatLong(date)) + " в " + time
        });
      });
    });

    return items.sort((a, b) => a.at.getTime() - b.at.getTime());
  }

  function calendarMonth(year, month, mondayFirst) {
    const first = new Date(Number(year), Number(month), 1, 12, 0, 0, 0);
    const offset = mondayFirst === false ? first.getDay() : (first.getDay() + 6) % 7;
    const start = addDays(isoDate(first), -offset);
    const cells = [];
    for (let i = 0; i < 42; i += 1) {
      const value = addDays(start, i);
      const date = parseISO(value);
      cells.push({
        value,
        day: date.getDate(),
        inMonth: date.getMonth() === Number(month),
        isToday: value === todayISO()
      });
    }
    return cells;
  }

  function stableStringify(value) {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
    return "{" + Object.keys(value).sort()
      .filter(key => value[key] !== undefined)
      .map(key => JSON.stringify(key) + ":" + stableStringify(value[key]))
      .join(",") + "}";
  }

  function hashRecord(value) {
    const text = stableStringify(value);
    let hash = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36) + ":" + text.length;
  }

  return {
    MONTHS, MONTHS_SHORT, WEEKDAYS, WEEKDAYS_SHORT, WEEKDAYS_TINY,
    STATUSES, PRIORITIES, REPEAT_TYPES, LEAD_OPTIONS, PROJECT_COLORS,
    isoDate, parseISO, todayISO, addDays, diffDays, formatDate, formatShort,
    formatLong, formatMoment, plural, uid, normalizeRepeat, normalizeSettings,
    createSeed, normalizeState, nextOccurrence, occurrencesForTask,
    completedOccurrence, buildReminders, calendarMonth, stableStringify, hashRecord
  };
});
