# @devos-dsh/dsh-remote-cua-win — Удалённый Computer Use для Windows в DeepSeek Harness

Подключает удалённые серверы и рабочие станции **Windows** (включая **Windows Server 2019 / 2022 / 2025** и **Windows 10 / 11**, в том числе в отключённых RDP-сеансах **`WTSDisconnected`**) к вашему локальному **DeepSeek Harness (DSH)** без замены и без поломки встроенного локального Computer Use.

Работает в режиме **2-в-1**:
1. **Как плагин DSH** (из каталога [Developer OS](https://devos.aicent.ru/dsh-plugins/dsh-remote-cua-win/) или через `npm`) — с графическими настройками в интерфейсе DSH и поддержкой подключения сразу нескольких удалённых хостов (`additionalHosts`).
2. **Как standalone MCP stdio-сервер** (`npx -y @devos-dsh/dsh-remote-cua-win`) — для ручного добавления в разделе **Плагины → Коннекторы → Пользовательские MCP-серверы**, в `cordis.patch.yml` или в любой другой MCP-клиент.

---

## Содержание

- [Архитектура и особенности](#архитектура-и-особенности)
- [Совместимость с ОС](#совместимость-с-ос)
- [Шаг 1. Установка на удалённую Windows-машину (одной командой)](#шаг-1-установка-на-удалённую-windows-машину-одной-командой)
- [Шаг 2. Проверка WinRM и подготовка учётных данных на клиенте](#шаг-2-проверка-winrm-и-подготовка-учётных-данных-на-клиенте)
- [Шаг 3. Подключение в DeepSeek Harness](#шаг-3-подключение-в-deepseek-harness)
  - [Способ А: Установка как плагин DSH (рекомендуется)](#способ-а-установка-как-плагин-dsh-рекомендуется)
  - [Способ Б: Добавление вручную как пользовательский MCP-сервер](#способ-б-добавление-вручную-как-пользовательский-mcp-сервер)
  - [Способ В: Профиль cordis.patch.yml вручную](#способ-в-профиль-cordispatchyml-вручную)
- [Оффлайн-развёртывание для серверов без интернета](#оффлайн-развёртывание-для-серверов-без-интернета)
- [Доступные инструменты и политика согласия](#доступные-инструменты-и-политика-согласия)
- [Ограничения WTSDisconnected и браузерные/Electron-приложения](#ограничения-wtsdisconnected-и-браузерныеelectron-приложения)
- [Диагностика и частые ошибки](#диагностика-и-частые-ошибки)
- [Удаление с удалённой машины](#удаление-с-удалённой-машины)

---

## Архитектура и особенности

```text
Локальный Windows ПК (DeepSeek Harness)
  └─ Плагин @devos-dsh/dsh-remote-cua-win (или ручной MCP-сервер в «Коннекторах»)
       └─ MCP stdio-мост (политика согласия deny_until_granted + аудит без секретов)
            └─ WinRM / PSRP полнодуплексный туннель (Kerberos SSO или DPAPI XML)
                 └─ Удалённая Windows: \\.\pipe\devos-remote-cua-<SID владельца>
                      └─ remote-cua-host.exe (в интерактивном сеансе SessionId > 0)
                           └─ portable Node.js 24 LTS -> dsh --profile cua-mcp (MIT)
                                └─ helperPath -> remote-cua-helper.exe (.NET Framework 4.8)
                                     ├─ PrintWindow(PW_RENDERFULLCONTENT = 2) + проверка кадра + DPI crop
                                     ├─ Постоянный STA-диспетчер UI Automation
                                     └─ Фоновый ввод через PostMessage без перехвата курсора
```

### Ключевые возможности
- **Работает на Windows Server 2019 (17763+) и в отключённом RDP (`WTSDisconnected`):** штатный локальный хелпер Windows 11 падает на Server 2019 и считает отключённый RDP заблокированным. Наш `.NET Framework 4.8` хелпер `remote-cua-helper.exe` корректно захватывает окна через `PrintWindow(2)` с учётом `Per-Monitor DPI V2`, различает `WTSDisconnected` и реальную блокировку экрана (`Win+L` → `SESSION_LOCKED`), а для приостановленных Chromium-окон в `WTSDisconnected` возвращает диагностический код `SWAPCHAIN_SUSPENDED`.
- **Чистая установка из интернета без системных правок:** инсталлятор `install-host.ps1` ставит изолированный портативный `Node.js 24 LTS` (с проверкой SHA-256) и официальные MIT-пакеты `@deepseek-ai/dsh`, `@deepseek-ai/dsh-cua-mcp`, `@deepseek-ai/dsh-cua-windows` в пользовательский каталог `%LOCALAPPDATA%\DevOS\remote-cua`, не изменяя системный `Node.js` и `PATH`.
- **Изоляция на многопользовательских терминальных серверах:** каталог и Named Pipe защищены строгим NTFS/Pipe ACL (только владелец и `SYSTEM`), а поиск процессов и окон фильтруется по `SessionId` текущего пользователя.
- **Безопасность по умолчанию (`deny_until_granted`):** удалённый профиль запускается с `DSH_CUA_CONSENT=elicit` и `DSH_PERMISSION_MODE=workspace-write`; доступ к каждому новому приложению требует подтверждения через инструмент `remote_cua_access`.
- **Чистый журнал аудита:** в `%LOCALAPPDATA%\DevOS\remote-cua\logs\<serverName>-audit.jsonl` пишутся только временные метки, имена инструментов, длительность и решения политики — без паролей, текста полей и скриншотов.

---

## Совместимость с ОС

| Компонент | Поддерживаемые ОС | Примечание |
| --- | --- | --- |
| **Клиент (где запущен DSH)** | **Windows 10 / 11 / Server 2019+** | Транспорт v1 (`WinRM / PSRP` + `DPAPI`) использует стандартный стек Windows PowerShell. |
| **Удалённая целевая машина** | **Windows 10 / 11 / Server 2019 / 2022 / 2025 (x64)** | Используются UI Automation, `PrintWindow(2)` и `.NET Framework 4.8`. |
| **Linux-клиент (с 0.3.0, ОЗУ-сессии с 0.4.0)** | Python 3.10+, Node 22+, DSH с `createMcpToolDefinition` | Транспорт `pypsrp`. Целевая ОС остаётся Windows. macOS-клиент не поддерживается. |

### Настройка на Linux

На машине с DSH под пользователем службы создайте окружение. Для сборки Kerberos в Debian/Ubuntu нужны `python3-venv`, `python3-dev`, `gcc`, `libc6-dev` и `libkrb5-dev` либо готовые колёса для вашей ОС. Из каталога пакета:

```bash
v="$HOME/.local/share/dsh-remote-cua/venv"
python3 -m venv "$v"
"$v/bin/python" -m pip install -r scripts/requirements-linux.txt
"$v/bin/python" -m pip check
```

Другой интерпретатор задаётся абсолютным путём `REMOTE_CUA_PYTHON` в окружении службы DSH. В «Настройки → Подключения» задайте DNS-имя Windows-хоста. На Linux поддерживаются три способа авторизации:
- **Временная сессия в ОЗУ (`ram`, с 0.4.0)** — без записи пароля на диск: реквизиты вводятся в веб-интерфейсе (поддерживается мобильное автозаполнение по биометрии), хранятся только в оперативной памяти процесса DSH до истечения выбранного таймера (`15 мин` – `4 ч`), поддерживают `Negotiate` / `Kerberos` / `NTLM` по HTTP/5985 с обязательным шифрованием сообщений PSRP (`encryption=always`) и по HTTPS/5986. При истечении срока, ручном завершении или первой ошибке входа (`401`) память мгновенно затирается нулями, а активные туннели закрываются.
- **Kerberos SSO (пустое поле)** — использует действующий системный билет Kerberos пользователя службы с обязательным шифрованием сообщений (HTTP/5985 или HTTPS/5986).
- **Постоянный профиль DSH Credentials (`dsh:имя`)** — требует HTTPS/5986 с доверенным сертификатом.

Basic, CredSSP, постоянное хранение пароля для HTTP и пропуск проверки сертификата не поддерживаются. Для автономного CLI используйте `--auth Kerberos` без профиля. Linux-регистрация инструментов в DSH непосредственная, без отложенной загрузки.

Windows-хост устанавливается как прежде. Учётная запись WinRM должна соответствовать владельцу сессии и Named Pipe; для туннеля нужны два одновременных сеанса WinRM. Кнопка проверки может запустить уже установленную задачу CUA. Для выдачи разрешений из чата требуется подтверждение DSH. В версии 0.3.0 проверены протокол на тестовых данных и клиентские компоненты; сквозной сеанс Linux → Windows не подтверждён. Плагин не предоставляет произвольную удалённую оболочку PowerShell.

---

## Шаг 1. Установка на удалённую Windows-машину (одной командой)

Зайдите на удалённую Windows-машину под тем **пользователем, от имени которого должен работать GUI-контур** (через RDP, чтобы у пользователя был интерактивный сеанс). Для регистрации задачи Планировщика с уровнем `Highest` рекомендуется запускать PowerShell **от имени администратора** в этом же пользовательском сеансе (без прав администратора инсталлятор автоматически создаст задачу с уровнем `Limited`).

Выполните в PowerShell:

```powershell
irm https://raw.githubusercontent.com/alexey-marochkin/dsh-remote-cua-win/main/install-host.ps1 | iex
```

Что сделает скрипт автоматически:
1. Создаст каталог `%LOCALAPPDATA%\DevOS\remote-cua` со строгим ACL (только текущий пользователь и `SYSTEM`).
2. Скачает официальный portable **Node.js 24 LTS** (проверяет SHA-256 по `SHASUMS256.txt`).
3. Установит официальные MIT-пакеты `@deepseek-ai/dsh@0.3.0-rc.1`, `@deepseek-ai/dsh-cua-mcp@0.3.0-rc.1`, `@deepseek-ai/dsh-cua-windows@0.3.0-rc.1`.
4. Скачает `remote-cua-helper.exe` и `remote-cua-host.exe` из GitHub Releases (с проверкой SHA-256) **или** скомпилирует их на месте встроенным компилятором `.NET Framework 4.8 csc.exe`, если релиз недоступен или передан флаг `-BuildFromSource`.
5. Настроит профиль `cua-mcp`, зарегистрирует и запустит задачу Планировщика `DevOS-RemoteCua-SessionHost`, проверит живой Named Pipe и статус службы `WinRM`.

### Вариант с пользовательскими параметрами

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/alexey-marochkin/dsh-remote-cua-win/main/install-host.ps1))) `
  -InstallDir 'D:\Tools\remote-cua' `
  -BuildFromSource
```

Доступные параметры `install-host.ps1`:
- `-InstallDir <путь>` — каталог установки (по умолчанию `%LOCALAPPDATA%\DevOS\remote-cua`);
- `-BuildFromSource` — принудительно скомпилировать C#-бинарники локальным `.NET 4.8 csc.exe` вместо загрузки из Releases;
- `-PipePrefix <имя>` — префикс Named Pipe (по умолчанию `devos-remote-cua`);
- `-TaskName <имя>` — имя задачи Планировщика (по умолчанию `DevOS-RemoteCua-SessionHost`);
- `-NodeVersion <v24.x.y>` — фиксированная версия Node.js (по умолчанию `auto` — последняя 24 LTS `>= 24.22.3`);
- `-DshVersion <ver>` — версия пакетов DSH (по умолчанию `0.3.0-rc.1`).

Все параметры также можно задавать через переменные окружения (`REMOTE_CUA_INSTALL_DIR`, `REMOTE_CUA_BUILD_FROM_SOURCE=1`, `REMOTE_CUA_PIPE_PREFIX`, `REMOTE_CUA_TASK_NAME` и т.д.).

---

## Шаг 2. Проверка WinRM и подготовка учётных данных на клиенте

### 2.1. На удалённой Windows-машине (если WinRM ещё не включён)
От имени администратора выполните:

```powershell
Enable-PSRemoting -Force
```

> В корпоративном домене Active Directory при подключении по FQDN имени хоста работает **Kerberos/Negotiate SSO** — сохранять пароль на клиенте не обязательно.
> В рабочей группе (без домена) или при подключении по IP-адресу либо настройте **WinRM HTTPS** (`winrm quickconfig -transport:https` + `-UseSsl`), либо на клиентском ПК добавьте хост в `TrustedHosts` (в PowerShell от администратора):
> ```powershell
> Set-Item WSMan:\localhost\Client\TrustedHosts -Value '192.0.2.10' -Concatenate -Force
> ```

### 2.2. На клиентском ПК Windows (опционально: сохранение учётных данных в DPAPI)

Если для подключения к удалённому серверу нужен отдельный логин/пароль (отличный от текущей сессии Windows), сохраните его в защищённое хранилище **Windows DPAPI** (расшифровывается только вашим текущим пользователем на этом ПК):

```powershell
npx -y --package=@devos-dsh/dsh-remote-cua-win dsh-remote-cua-cred save --name prod01 --user DOMAIN\AdminUser
```

После ввода пароля в системном окне Windows утилита сохранит зашифрованный файл в `%LOCALAPPDATA%\DevOS\remote-cua\credentials\prod01.xml` со строгим ACL и выведет готовый путь.

Проверить соединение сразу после сохранения можно командой:

```powershell
npx -y --package=@devos-dsh/dsh-remote-cua-win dsh-remote-cua-cred test --name prod01 --host win-srv-01.example.local
```

Ожидаемый ответ — JSON с `"ok": true`, `sessionId`, `wtsState` (`WTSActive` или `WTSDisconnected`) и `"sessionLocked": false`.

Другие команды утилиты:
- `dsh-remote-cua-cred list` — список сохранённых профилей DPAPI;
- `dsh-remote-cua-cred remove --name prod01` — удалить профиль.

---

## Шаг 3. Подключение в DeepSeek Harness

### Способ А: Установка как плагин DSH (рекомендуется)

1. Откройте в DSH **Плагины → Магазин плагинов (или Источники)**.
2. Убедитесь, что подключён каталог Developer OS: `https://devos.aicent.ru/dsh-plugins/index.json` (или `https://devos.aicent.ru/dsh-plugins/dshmarket.json`).
3. Найдите **«Удалённый Computer Use (Windows)»** (`@devos-dsh/dsh-remote-cua-win`) и нажмите **Установить**.
   - Либо установите из CLI: `dsh plugin install @devos-dsh/dsh-remote-cua-win`
4. Откройте **Настройки → Подключения → Удалённое управление Windows** (или карточку плагина в **Плагины → Установленные → `@devos-dsh/dsh-remote-cua-win`**) и добавьте хост:
   - **Адрес хоста (`host`)**: IP или FQDN удалённой Windows-машины (например, `win-srv-01.example.local`);
   - **Имя MCP-сервера (`serverName`)**: латинское имя до 32 символов (по умолчанию `remote_cua`);
   - **Файл учётных данных DPAPI (`credentialPath`)**: можно выбрать готовый XML-профиль, зашифровать новый прямо в UI через **Создать DPAPI-файл учётных данных** или оставить пустым для Kerberos SSO;
   - **Порт / HTTPS / Auth**: параметры WinRM (по умолчанию HTTP `5985`, `Negotiate`).
   - В этой же форме доступны кнопка **Проверить** (живая диагностика WinRM, `SessionId` и `WTSActive`/`WTSDisconnected`), управление политикой доступа к приложениям, команда установки на удалённый хост и добавление нескольких хостов (**+ Добавить Windows-хост**).
5. Нажмите **Сохранить** и проверьте статус в новом чате (набор MCP-инструментов фиксируется при старте сессии): *«Проверь статус remote_cua через remote_cua_status»*.

---

### Способ Б: Добавление вручную как пользовательский MCP-сервер

Если вы хотите добавить удалённый сервер без установки полного плагина — через стандартную вкладку **Плагины → Коннекторы → Пользовательские MCP-серверы → + Добавить MCP-сервер**:

1. Установите пакет один раз глобально на клиентском ПК (или запускайте через `npx`):
   ```powershell
   npm install -g @devos-dsh/dsh-remote-cua-win
   ```
   После глобальной установки в системе появится команда `dsh-remote-cua-mcp`.
2. В форме **Добавить MCP-сервер** в DSH укажите:
   - **Имя сервера (`serverName`)**: например `win_srv01` (только `[A-Za-z0-9_-]`, до 32 символов)
   - **Транспорт**: `stdio`
   - **Команда (`command`)**: `node` (или полный путь к `node.exe`, например `C:\Program Files\nodejs\node.exe`)
   - **Аргументы (`args`)** (если установлено глобально — путь к `dsh-remote-cua-mcp.mjs`, либо через `npx`):
     - Вариант через `npx` (без глобальной установки):
       - **Команда**: `npx.cmd`
       - **Аргументы**: `-y`, `--package=@devos-dsh/dsh-remote-cua-win`, `dsh-remote-cua-mcp`, `--host`, `win-srv-01.example.local`, `--server-name`, `win_srv01`, `--cred`, `%LOCALAPPDATA%\DevOS\remote-cua\credentials\prod01.xml`
     - Вариант через локальный Node (быстрее старт, без обращения к npm при каждом запуске):
       - **Команда**: `C:\Program Files\nodejs\node.exe`
       - **Аргументы**: `%APPDATA%\npm\node_modules\@devos-dsh\dsh-remote-cua-win\bin\dsh-remote-cua-mcp.mjs`, `--host`, `win-srv-01.example.local`, `--server-name`, `win_srv01`, `--cred`, `%LOCALAPPDATA%\DevOS\remote-cua\credentials\prod01.xml`
   - **Режим загрузки инструментов (`toolLoading`)**: **`eager`** *(важно для провайдеров вроде Antigravity ACP, которые фиксируют список инструментов при старте сессии)*.
   - **Таймаут запуска (`startupTimeoutMs`)**: `30000`
   - **Таймаут вызова (`toolCallTimeoutMs`)**: `300000`

---

### Способ В: Профиль `cordis.patch.yml` вручную

Для продвинутой ручной настройки добавьте блок `insert` в `%USERPROFILE%\.dsh\profiles\<профиль>\cordis.patch.yml`:

```yaml
- insert:
    - id: mcp-server-win_srv01
      name: "@deepseek-ai/dsh-mcp-manager/server"
      config:
        serverName: win_srv01
        transport: stdio
        command: C:\Program Files\nodejs\node.exe
        args:
          - C:\Users\<USER>\AppData\Roaming\npm\node_modules\@devos-dsh\dsh-remote-cua-win\bin\dsh-remote-cua-mcp.mjs
          - --host
          - win-srv-01.example.local
          - --server-name
          - win_srv01
          - --cred
          - "%LOCALAPPDATA%\\DevOS\\remote-cua\\credentials\\prod01.xml"
        startupTimeoutMs: 30000
        toolCallTimeoutMs: 300000
        toolLoading: eager
```

---

## Оффлайн-развёртывание для серверов без интернета

Если на целевом сервере Windows закрыт доступ к интернету, соберите готовый архив на машине с интернетом и перенесите его по WinRM:

```powershell
# 1. На машине с интернетом: скачивает Node 24, пакеты DSH из npm и компилирует C# бинарники в один ZIP
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\host\build-offline-bundle.ps1

# 2. Развёртывание на целевой закрытый сервер по WinRM с проверкой SHA-256
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\host\deploy-offline.ps1 `
  -TargetHost '10.20.30.40' `
  -ZipPath '.\host\dist\offline-bundle.zip' `
  -CredentialPath "$env:LOCALAPPDATA\DevOS\remote-cua\credentials\prod01.xml"
```

---

## Доступные инструменты и политика согласия

Каждый подключённый сервер `<serverName>` регистрирует в DSH 5 инструментов `mcp__<serverName>__*`:

| Инструмент | Назначение |
| --- | --- |
| `remote_cua_status` | Диагностика подключения WinRM, состояния Named Pipe, `SessionId`, статуса RDP (`WTSActive` / `WTSDisconnected` / `Locked`) и текущей политики доступа к приложениям. |
| `remote_cua_access` | Управление белым/чёрным списком приложений (`list`, `allow_session`, `allow_always`, `deny_always`, `revoke`). Вызывается после подтверждения пользователя. |
| `cua_get_api_reference` | Возвращает актуальную справку API объекта `cua` с удалённой машины. Вызывается один раз перед первым `cua_run_code`. |
| `cua_run_code` | Выполняет TypeScript-код против глобального объекта `cua` на удалённой Windows-машине (дерево UI Automation, скриншоты `PrintWindow(2)`, ввод `PostMessage`, `inspect(...)`). |
| `cua_reset` | Сбрасывает состояние `cua_run_code` и отпускает удерживаемые клавиши/кнопки мыши (не закрывая сами приложения). |

### Как работает защита приложений (`deny_until_granted`)
- При первой попытке агента обратиться к любому приложению (например, `Notepad` или `1cv8`) мост перехватывает MCP-запрос `elicitation/create`, отклоняет его и возвращает агенту уведомление о необходимости запросить разрешение пользователя.
- После вашего подтверждения агент (или вы вручную) выдаёт доступ через `remote_cua_access` (`allow_session` — только на время работы моста, `allow_always` — с сохранением в JSON-файл политики).

---

## Ограничения WTSDisconnected и браузерные/Electron-приложения

- В отключённом RDP-сеансе (`WTSDisconnected`) обычные Win32, WPF, WinForms, 1С-толстый/тонкий клиент и стандартные окна Windows полностью доступны для снимков `PrintWindow(2)`, дерева UI Automation и фонового ввода `PostMessage`.
- Для **Chromium / Edge / Chrome / Electron-приложений** (включая веб-клиент 1С в браузере), когда пользовательская RDP-сессия отключена (`WTSDisconnected`), GPU-композитор приостанавливает DirectComposition swapchain. В этом случае `remote-cua-helper.exe` детектирует чёрный/статичный кадр и возвращает явный код **`SWAPCHAIN_SUSPENDED`** — для таких веб-приложений используйте браузерный контур (CDP / Playwright) или активный RDP-сеанс.
- При реальной блокировке рабочего стола (`Win+L`) возвращается **`SESSION_LOCKED`** — в соответствии с правилами безопасности CUA в заблокированном сеансе UI-операции запрещены.

---

## Диагностика и частые ошибки

| Ошибка / Симптом | Причина | Что делать |
| --- | --- | --- |
| `NO_USER_SESSION` | На удалённом сервере нет ни активного, ни отключённого (`WTSDisconnected`) интерактивного сеанса пользователя | Войдите на сервер по RDP под нужным пользователем хотя бы один раз (после входа окно RDP можно просто закрыть крестиком — сеанс перейдёт в `WTSDisconnected`). |
| `HOST_UNREACHABLE` | Не запущен `remote-cua-host.exe` в пользовательском сеансе | Запустите на целевой машине задачу Планировщика `DevOS-RemoteCua-SessionHost` или переустановите через `install-host.ps1`. |
| Ошибка WinRM `Access is denied` / `WinRM cannot process the request` | Не включён WinRM, не указан `TrustedHosts` для IP/workgroup или неверные учётные данные | Включите `Enable-PSRemoting -Force` на сервере; проверьте `dsh-remote-cua-cred test --host ...`; для IP/workgroup настройте WinRM HTTPS или `TrustedHosts`. |
| `SESSION_LOCKED` | Экран на удалённой машине заблокирован через `Win+L` | Разблокируйте экран на сервере или перейдите в `WTSDisconnected` (закройте RDP-клиент вместо нажатия `Win+L`). |
| Инструменты не видны модели в `antigravity-acp` | При ручном добавлении в Коннекторах выбрано `on-demand` вместо `eager` | Установите `toolLoading: eager` в настройках сервера/плагина и начните новый чат. |

---

## Удаление с удалённой машины

Выполните на удалённой Windows-машине в PowerShell:

```powershell
irm https://raw.githubusercontent.com/alexey-marochkin/dsh-remote-cua-win/main/uninstall-host.ps1 | iex
```

Для сохранения логов добавьте `-KeepLogs`:

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/alexey-marochkin/dsh-remote-cua-win/main/uninstall-host.ps1))) -KeepLogs
```
