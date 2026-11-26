/* Собирает «Ритм» в отдельную папку PWA для публикации. */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const appDir = __dirname;
const outDir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(appDir, "PWA");
const files = ["app.js", "data.js", "config.js", "styles.css", "noir.css", "manifest.webmanifest"];

function read(dir, name) {
  return fs.readFileSync(path.join(dir, name), "utf8");
}

fs.rmSync(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
fs.mkdirSync(outDir, { recursive: true });
files.forEach(name => fs.copyFileSync(path.join(appDir, name), path.join(outDir, name)));
for (const name of ["CNAME", ".nojekyll"]) {
  const source = path.join(appDir, name);
  if (fs.existsSync(source)) fs.copyFileSync(source, path.join(outDir, name));
}

fs.mkdirSync(path.join(outDir, "icons"), { recursive: true });
for (const name of fs.readdirSync(path.join(appDir, "icons"))) {
  if (!name.endsWith(".png")) continue;
  fs.copyFileSync(path.join(appDir, "icons", name), path.join(outDir, "icons", name));
}
fs.mkdirSync(path.join(outDir, "fonts"), { recursive: true });
for (const name of fs.readdirSync(path.join(appDir, "fonts"))) {
  if (!name.endsWith(".woff2")) continue;
  fs.copyFileSync(path.join(appDir, "fonts", name), path.join(outDir, "fonts", name));
}

const hash = crypto.createHash("sha1");
files.forEach(name => hash.update(read(appDir, name)));
hash.update(read(appDir, "sw.js"));
for (const name of fs.readdirSync(path.join(appDir, "icons")).sort()) {
  if (name.endsWith(".png")) hash.update(fs.readFileSync(path.join(appDir, "icons", name)));
}
for (const name of fs.readdirSync(path.join(appDir, "fonts")).sort()) {
  if (name.endsWith(".woff2")) hash.update(fs.readFileSync(path.join(appDir, "fonts", name)));
}
const version = new Date().toISOString().slice(0, 10).replace(/-/g, "") + "-" + hash.digest("hex").slice(0, 8);
fs.writeFileSync(path.join(outDir, "sw.js"), read(appDir, "sw.js").replace("__VERSION__", version), "utf8");

let vapid = "";
const vapidPath = path.join(appDir, "vapid-public.json");
if (fs.existsSync(vapidPath)) {
  try {
    vapid = String(JSON.parse(fs.readFileSync(vapidPath, "utf8")).vapidPublicKey || "");
  } catch (error) {
    vapid = "";
  }
}

let html = read(appDir, "index.html");
html = html.replace(
  '<script src="app.js"></script>',
  (vapid ? `<script>window.RITM_VAPID=${JSON.stringify(vapid)};</script>\n` : "") + '<script src="app.js"></script>'
);
html = html.replace(
  "</head>",
  `<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" type="image/png" sizes="192x192" href="icons/icon-192.png">
<link rel="apple-touch-icon" href="icons/icon-180.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="Ритм">
</head>`
);
html = html.replace(
  "</body>",
  `<script>
(function () {
  if (!("serviceWorker" in navigator)) return;
  if (location.protocol !== "https:" && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") return;
  window.addEventListener("load", function () {
    navigator.serviceWorker.register("./sw.js").catch(function () {});
  });
})();
</script>
</body>`
);
fs.writeFileSync(path.join(outDir, "index.html"), html, "utf8");

fs.writeFileSync(path.join(outDir, "_headers"), [
  "/manifest.webmanifest",
  "  Content-Type: application/manifest+json",
  "",
  "/sw.js",
  "  Cache-Control: no-cache",
  "",
  "/index.html",
  "  Cache-Control: no-cache",
  "",
  "/*.js",
  "  Cache-Control: no-cache",
  "",
  "/fonts/*",
  "  Cache-Control: public, max-age=31536000, immutable",
  ""
].join("\n"), "utf8");

fs.writeFileSync(path.join(outDir, "robots.txt"), "User-agent: *\nDisallow: /\n", "utf8");
fs.writeFileSync(path.join(outDir, "ПРОЧТИ_МЕНЯ.txt"), [
  "РИТМ · повседневный планер · PWA",
  "",
  "Эта папка готова к публикации на статическом хостинге.",
  "Нужен HTTPS. Открывайте ссылку в Safari (iPhone) или Chrome (Android).",
  "",
  "Установка:",
  "• iPhone: Safari → «Поделиться» → «На экран Домой».",
  "• Android: меню Chrome → «Установить приложение».",
  "",
  "Синхронизация:",
  "• На первом устройстве: Настройки → «Создать пространство».",
  "• На втором: введите код или откройте ссылку с кодом.",
  "• В одном пространстве до двух устройств.",
  "",
  "Фоновые напоминания:",
  "• Установите PWA и подключите пространство.",
  "• Напоминания → «Включить фоновые уведомления».",
  "• На iPhone нужна установка на домашний экран и iOS 16.4+.",
  "",
  "Данные хранятся локально и синхронизируются в отдельном пространстве Supabase.",
  "Свадебное приложение «Двое» не использует эти данные."
].join("\r\n"), "utf8");

const size = fs.readdirSync(outDir).reduce((sum, name) => {
  const stat = fs.statSync(path.join(outDir, name));
  return sum + (stat.isFile() ? stat.size : 0);
}, 0);
console.log("Ритм PWA built:", outDir, "version", version, (size / 1024).toFixed(1) + " KB");
