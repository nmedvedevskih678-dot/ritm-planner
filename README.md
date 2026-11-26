# Ритм — повседневный планер

Независимый проект планировщика. Исходники находятся в этой папке, готовая PWA — в `PWA/`.

## Возможности

- быстрый список дел на сегодня;
- задачи с датой, временем, приоритетом, проектом и заметкой;
- календарь месяца;
- повторения: ежедневно, по будням, по выбранным дням, еженедельно и через N дней;
- история выполнения повторяющихся задач;
- массовый перенос просроченных задач на сегодня;
- локальные и фоновые напоминания;
- индикатор офлайн-режима;
- офлайн-работа и резервная копия JSON;
- синхронизация до двух устройств по коду пространства через Supabase;
- установка как PWA на iPhone и Android.

## Структура

- `index.html`, `app.js`, `data.js`, `styles.css` — исходники приложения;
- `icons/` — исходные иконки;
- `PWA/` — готовая сборка для публикации;
- `vapid-public.json` — публичный ключ push-уведомлений;
- `wrangler.jsonc` — резервный деплой в Cloudflare Worker;
- `.github/workflows/deploy.yml` — автоматическая публикация через GitHub Pages;
- `CNAME` — адрес `ritm.dvoe.dpdns.org`.

## Локальный запуск

```powershell
python -m http.server 8080
```

Открыть `http://localhost:8080/`.

Для проверки готовой PWA:

```powershell
python -m http.server 8080 --directory PWA
```

## Тесты и сборка

```powershell
node test_core.js
python make_icons.py
node build.js

# Опционально: проверить облако на двух временных устройствах.
node test_sync.js
```

Сборка обновляет папку `PWA/`.

## Автоматическая публикация через GitHub Pages

После подключения репозитория к GitHub workflow `.github/workflows/deploy.yml`:

1. запускает тесты;
2. собирает PWA;
3. публикует её на GitHub Pages;
4. обновляет сайт при каждом push в ветку `main`.

В настройках репозитория нужно выбрать **Pages → GitHub Actions**.

## Свой домен

В DNS-панели `dvoe.dpdns.org` добавьте запись:

```text
Тип:   CNAME
Имя:   ritm
Value: <ваш-логин>.github.io
```

Точный target GitHub показывает в **Settings → Pages** после первой публикации. Для project-репозитория обычно используется `<ваш-логин>.github.io` без пути. Файл `PWA/CNAME` уже содержит `ritm.dvoe.dpdns.org`.

## Резервный Cloudflare-деплой

```powershell
npm run deploy
```

Конфигурация `wrangler.jsonc` публикует папку `PWA` в Worker `ritm-planner`.

## Синхронизация

Используется Supabase и RPC `create_pair`, `join_pair`, `push_entities`, `pull_entities`, `set_reminders`. У приложения собственные ключи `localStorage`, service worker и пространство, поэтому данные «Двое» и «Ритм» не смешиваются.

Фоновые push работают в установленной PWA по HTTPS. На iPhone требуется добавить приложение на домашний экран (iOS 16.4+).
