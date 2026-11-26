/* Автотесты чистой модели «Ритм». */
const assert = require("assert");
const C = require("./data.js");

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log("PASS", name);
}

test("даты переходят через границу месяца", () => {
  assert.strictEqual(C.addDays("2026-01-31", 1), "2026-02-01");
  assert.strictEqual(C.diffDays("2026-01-31", "2026-02-01"), 1);
  assert.strictEqual(C.parseISO("2026-02-30"), null);
});

test("ежедневное повторение", () => {
  const task = { repeat: { type: "daily" } };
  assert.strictEqual(C.nextOccurrence(task, "2026-11-26"), "2026-11-27");
});

test("повторение по будням учитывает выходные", () => {
  const task = { repeat: { type: "weekdays" } };
  assert.strictEqual(C.nextOccurrence(task, "2026-11-27"), "2026-11-30");
  assert.strictEqual(C.nextOccurrence(task, "2026-11-28"), "2026-11-30");
});

test("повторение по выбранным дням", () => {
  const task = { repeat: { type: "selected", days: [1, 3] } };
  assert.strictEqual(C.nextOccurrence(task, "2026-11-24"), "2026-11-25");
});

test("интервальное повторение", () => {
  const task = { repeat: { type: "interval", interval: 3 } };
  assert.strictEqual(C.nextOccurrence(task, "2026-11-26"), "2026-11-29");
});

test("недельные occurrence не попадают в прошлое", () => {
  const task = { dueDate: "2026-01-01", repeat: { type: "weekly" } };
  assert.deepStrictEqual(C.occurrencesForTask(task, "2026-01-10", 14), ["2026-01-15", "2026-01-22"]);
});

test("задача без срока корректно отмечается выполненной", () => {
  const task = { id: "t1", dueDate: "", status: "done", repeat: { type: "none" } };
  assert.strictEqual(C.completedOccurrence(task, "", []), true);
});

test("нормализация повторения и настроек", () => {
  const state = C.normalizeState({
    settings: { defaultLead: 999, defaultTime: "bad" },
    tasks: [{ id: "t1", title: "Тест", repeat: { type: "selected", days: [1, 1, 8, -1] } }]
  });
  assert.strictEqual(state.settings.defaultLead, 15);
  assert.strictEqual(state.settings.defaultTime, "09:00");
  assert.deepStrictEqual(state.tasks[0].repeat.days, [1]);
});

test("календарь всегда содержит 42 дня", () => {
  const cells = C.calendarMonth(2026, 10, true);
  assert.strictEqual(cells.length, 42);
  assert.strictEqual(cells[0].value, "2026-10-26");
  assert.strictEqual(cells[41].value, "2026-12-06");
});

test("выполненное повторение не создаёт напоминание", () => {
  const now = new Date(2026, 10, 26, 8, 0, 0);
  const state = {
    settings: C.normalizeSettings({ defaultLead: 15, defaultTime: "09:00" }),
    tasks: [{ id: "t1", title: "Тест", dueDate: "2026-11-26", dueTime: "09:00", status: "todo", reminderLead: -1, repeat: { type: "daily" } }],
    history: [{ id: "h1", taskId: "t1", occurrenceDate: "2026-11-26", completedAt: "2026-11-26T07:00:00.000Z" }]
  };
  const reminders = C.buildReminders(state, now, 2);
  assert.strictEqual(reminders.some(item => item.date === "2026-11-26"), false);
  assert.strictEqual(reminders.some(item => item.date === "2026-11-27"), true);
});

test("хеш записи стабилен", () => {
  assert.strictEqual(C.hashRecord({ b: 2, a: 1 }), C.hashRecord({ a: 1, b: 2 }));
});

console.log("Все тесты пройдены:", passed);
