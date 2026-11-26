/* Интеграционный тест Supabase: создаёт временное пространство и удаляет его. */
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const config = fs.readFileSync(path.join(__dirname, "config.js"), "utf8");
const SYNC_URL = (config.match(/apiUrl:\s*"([^"]+)"/) || [])[1];
const SYNC_ANON = (config.match(/apiKey:\s*"([^"]+)"/) || [])[1];
if (!SYNC_URL || !SYNC_ANON) throw new Error("Не найден публичный конфиг Supabase");

async function signup() {
  const response = await fetch(SYNC_URL + "/auth/v1/signup", {
    method: "POST",
    headers: { apikey: SYNC_ANON, "Content-Type": "application/json" },
    body: JSON.stringify({ data: {}, gotrue_meta_security: {} })
  });
  const data = await response.json();
  assert.ok(response.ok && data.access_token && data.user && data.user.id, "anonymous signup failed");
  return { token: data.access_token, userId: data.user.id };
}

async function rpc(session, name, body) {
  const response = await fetch(SYNC_URL + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: {
      apikey: SYNC_ANON,
      Authorization: "Bearer " + session.token,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body || {})
  });
  const data = await response.json();
  assert.ok(response.ok, name + ": " + JSON.stringify(data));
  return data;
}

(async () => {
  let owner = null;
  let pairId = "";
  try {
    owner = await signup();
    const created = await rpc(owner, "create_pair", {});
    pairId = created.pair_id;
    assert.ok(pairId && created.code, "create_pair failed");
    console.log("PASS создано временное пространство");

    const task = {
      id: "sync-test-task",
      title: "Проверка синхронизации",
      note: "",
      dueDate: "2026-11-26",
      dueTime: "10:00",
      priority: "normal",
      projectId: "",
      status: "todo",
      repeat: { type: "none", interval: 2, days: [] },
      reminderLead: -1,
      completedAt: "",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    const rows = [
      { kind: "settings", id: "settings", data: { notifications: true, defaultLead: 15, defaultTime: "09:00", weekStartsMonday: true, showCompleted: true }, deleted: false, client_ts: new Date().toISOString() },
      { kind: "tasks", id: task.id, data: task, deleted: false, client_ts: new Date().toISOString() }
    ];
    await rpc(owner, "push_entities", { p_pair: pairId, p_rows: rows });
    console.log("PASS отправлены задачи и настройки");

    const guest = await signup();
    const joined = await rpc(guest, "join_pair", { p_code: created.code });
    assert.ok(joined.ok && joined.pair_id === pairId, "join_pair failed");
    const pulled = await rpc(guest, "pull_entities", { p_pair: pairId, p_since: 0 });
    assert.ok(pulled.some(row => row.kind === "tasks" && row.id === task.id && !row.deleted), "guest did not receive task");
    console.log("PASS второе устройство получило данные");

    task.title = "Проверка синхронизации — обновлено";
    task.updatedAt = new Date(Date.now() + 1000).toISOString();
    await rpc(guest, "push_entities", {
      p_pair: pairId,
      p_rows: [{ kind: "tasks", id: task.id, data: task, deleted: false, client_ts: task.updatedAt }]
    });
    const ownerRows = await rpc(owner, "pull_entities", { p_pair: pairId, p_since: 0 });
    const updated = ownerRows.find(row => row.kind === "tasks" && row.id === task.id);
    assert.ok(updated && updated.data.title === task.title, "owner did not receive update");
    console.log("PASS обновление вернулось на первое устройство");

    await rpc(owner, "set_reminders", {
      p_pair: pairId,
      p_items: [{ key: "sync-test", at: new Date(Date.now() + 60000).toISOString(), title: "Тест", body: "Временное напоминание" }]
    });
    console.log("PASS очередь напоминаний принимает данные приложения");
  } finally {
    if (owner && pairId) {
      try { await rpc(owner, "delete_pair", {}); } catch (error) { console.error("Не удалось удалить тестовое пространство:", pairId); }
    }
  }
  console.log("Интеграционный тест синхронизации пройден");
})().catch(error => {
  console.error(error);
  process.exit(1);
});
