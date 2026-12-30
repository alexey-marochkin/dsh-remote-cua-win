// Клиентский UI-модуль DeepSeek Harness для @devos-dsh/dsh-remote-cua-win.
// Регистрируется в «Настройки → Подключения» (слот settings.connections.item) и на странице плагина (plugins.bundle.config).

window.__ModuleLoader__.load({
  id: '@devos-dsh/dsh-remote-cua-win',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const PKG_ID = '@devos-dsh/dsh-remote-cua-win';
    const NS = 'remote-cua-win';
    const API_URL = 'api/remote-cua-win';
    const INSTALL_SCRIPT_URL = 'https://raw.githubusercontent.com/alexey-marochkin/dsh-remote-cua-win/main/install-host.ps1';

    const DEFAULT_SERVER_NAME = 'remote_cua';
    const DEFAULT_PIPE_PREFIX = 'devos-remote-cua';
    const DEFAULT_TASK_NAME = 'DevOS-RemoteCua-SessionHost';
    const DEFAULT_STARTUP_TIMEOUT_MS = 30000;
    const DEFAULT_TOOL_CALL_TIMEOUT_MS = 300000;
    const SERVER_NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;
    const PIPE_PREFIX_RE = /^[A-Za-z0-9_-]{1,48}$/;
    const CRED_PROFILE_RE = /^[A-Za-z0-9_.-]{1,64}$/;
    const AUTH_MODES = ['Negotiate', 'Kerberos', 'Basic', 'Credssp', 'Default'];
    const LINUX_AUTH_MODES = ['Kerberos', 'Negotiate', 'NTLM'];

    const ru = {
      title: 'Удалённое управление Windows',
      summary: 'Удалённые рабочие столы и серверы Windows по каналу WinRM/PSRP (включая Windows Server 2019 и отключённый RDP).',
      subtitle: 'Подключайте удалённые компьютеры и серверы Windows к DSH через WinRM/PSRP с политикой согласия и DPAPI-учётками.',
      notConfigured: 'Не настроено',
      hostsCountOne: '1 хост',
      hostsCountMany: 'Хостов: {count}',
      loading: 'Загрузка конфигурации…',
      loadError: 'Не удалось загрузить настройки: {error}',
      retry: 'Повторить',
      winOnlyNotice: 'Для WinRM/PSRP запустите DSH на Windows или Linux (текущая ОС: {platform}).',
      linuxSubtitle: 'На Linux по HTTP доступны Kerberos SSO и временная сессия в ОЗУ (без записи на диск) с шифрованием сообщений PSRP. Постоянные профили DSH Credentials требуют HTTPS.',
      linuxModeLabel: 'Способ авторизации на Linux',
      linuxModeRam: 'Временная сессия в ОЗУ (по таймеру, без записи на диск)',
      linuxModeSso: 'Kerberos SSO (действующий билет без пароля)',
      linuxModeDsh: 'Постоянный профиль DSH Credentials (только HTTPS)',
      linuxRamHint: 'Реквизиты живут только в оперативной памяти процесса DSH до истечения таймера и мгновенно стираются при первой ошибке входа.',
      linuxPath: 'Профиль DSH Credentials',
      linuxPlaceholder: 'ram, dsh:имя или пусто для Kerberos SSO',
      linuxSso: 'Будет использован действующий билет Kerberos на компьютере с DSH.',
      linuxProfileHint: 'Профиль привязан к адресу, порту, TLS, имени MCP-сервера и способу входа. Привязка проверяется при подключении.',
      linuxProfile: 'Имя профиля без префикса dsh:',
      linuxCreate: 'Сохранить реквизиты в DSH',
      linuxSaved: 'Профиль {path} сохранён в DSH. Сохраните изменения подключения, если они есть.',
      linuxUnavailable: 'Хранилище DSH недоступно. Используйте временную сессию в ОЗУ или Kerberos SSO.',
      linuxTls: 'Включите HTTPS для работы с постоянным профилем DSH.',
      linuxRestoreTls: 'Включить проверку сертификата и имени хоста',
      linuxRequired: 'Для Negotiate и NTLM выберите временную сессию в ОЗУ либо укажите профиль dsh:имя с HTTPS.',
      linuxInvalid: 'Выберите временную сессию в ОЗУ (ram), профиль dsh:имя (1–64 символа [A-Za-z0-9_.-]) или Kerberos SSO.',
      linuxAuth: 'Выберите Kerberos, Negotiate или NTLM.',
      linuxReplace: 'Заменить сохранённые реквизиты профиля «{profile}»',
      linuxUser: 'DOMAIN\\user или user@example.org',
      linuxForm: 'Укажите имя профиля (1–64 символа [A-Za-z0-9_.-]), пользователя и пароль.',
      ramPanelTitle: 'Временная сессия в ОЗУ',
      ramBadgeActive: 'ОЗУ: {mins} мин',
      ramBadgeClosed: 'ОЗУ: закрыта',
      ramActiveStatus: 'Сессия активна до {time} (осталось ~{mins} мин). По истечении срока или при завершении активные туннели разрываются.',
      ramSaveFirst: 'Сохраните настройки хоста ниже, чтобы открывать временные сессии в ОЗУ.',
      ramAuthFailed: 'Сервер отклонил учётные данные — пароль удалён из ОЗУ, повторные попытки остановлены.',
      ramExpiredNotice: 'Срок временной сессии в ОЗУ истёк, реквизиты очищены.',
      ramClosedNotice: 'Временная сессия завершена, реквизиты очищены из ОЗУ.',
      ramOpenedNotice: 'Временная сессия в ОЗУ открыта на {mins} мин.',
      ramTtlLabel: 'Срок действия',
      ramTtl15: '15 минут',
      ramTtl30: '30 минут',
      ramTtl60: '1 час',
      ramTtl120: '2 часа',
      ramTtl240: '4 часа',
      ramOpenBtn: 'Открыть сессию',
      ramOpeningBtn: 'Проверка и вход…',
      ramCloseBtn: 'Завершить сессию',
      ramClosingBtn: 'Завершение…',
      ramFormError: 'Укажите пользователя и пароль для открытия временной сессии.',
      cancel: 'Отмена',
      discardCredentials: 'Закрыть без сохранения реквизитов?',
      continueEditing: 'Продолжить редактирование',
      closeWithoutSaving: 'Закрыть без сохранения',
      readOnlyNotice: 'Профиль открыт в режиме только для чтения (configEditor недоступен для этой записи).',
      emptyTitle: 'Удалённые Windows-хосты ещё не добавлены',
      emptyHint: 'Добавьте хост, чтобы инструменты mcp__<serverName>__* появились в новых чатах.',
      addHost: '+ Добавить Windows-хост',
      hostUnnamed: 'Новый Windows-хост',
      configure: 'Настроить',
      collapse: 'Свернуть',
      testBtn: 'Проверить',
      testingBtn: 'Проверка…',
      removeBtn: 'Удалить',
      fieldHost: 'Адрес хоста (IP или FQDN)',
      fieldHostPlaceholder: 'win-srv-01.example.local',
      fieldServerName: 'Имя MCP-сервера',
      fieldServerNameHint: 'До 32 символов [A-Za-z0-9_-]. Инструменты: mcp__{name}__*',
      fieldTransport: 'Транспорт',
      fieldAuth: 'Аутентификация WinRM',
      fieldPort: 'Порт WinRM',
      fieldUseSsl: 'Использовать HTTPS / TLS (порт 5986)',
      fieldCredPath: 'Файл учётных данных DPAPI (XML)',
      fieldCredPlaceholder: 'Пусто = Kerberos / Negotiate SSO текущего пользователя',
      credStatusOk: 'Файл найден',
      credStatusMissing: 'Файл не найден по указанному пути',
      credStatusSso: 'Используется текущий вход Windows (SSO)',
      credQuickSelect: 'Сохранённые профили',
      credQuickNone: '— Выбрать сохранённый профиль —',
      credCreateToggle: 'Создать DPAPI-файл учётных данных',
      credProfile: 'Имя профиля файла',
      credUser: 'Пользователь Windows',
      credUserPlaceholder: 'DOMAIN\\user или .\\Admin',
      credPassword: 'Пароль',
      credSaveBtn: 'Зашифровать (DPAPI)',
      credSavingBtn: 'Шифрование…',
      credSavedNotice: 'Учётные данные зашифрованы через Windows DPAPI и сохранены в {path}.',
      advancedSummary: 'Расширенные параметры',
      fieldSkipCa: 'Пропускать проверку CA сертификата (самоподписанный HTTPS)',
      fieldSkipCn: 'Пропускать проверку CN имени сертификата',
      fieldPipePrefix: 'Префикс Named Pipe на удалённом хосте',
      fieldTaskName: 'Имя задачи Планировщика Windows',
      fieldPolicyPath: 'Свой путь к policy.json (пусто = стандартный)',
      fieldAuditPath: 'Свой путь к журналу аудита JSONL (пусто = стандартный)',
      effectivePaths: 'Фактические пути по умолчанию: политика — {policy}; аудит — {audit}',
      policySummary: 'Политика доступа к приложениям',
      policyRefresh: 'Обновить список',
      policyDefault: 'Режим по умолчанию: запрещать до явного разрешения (deny_until_granted).',
      policyAlwaysAllowed: 'Разрешено постоянно',
      policyAlwaysDenied: 'Запрещено постоянно',
      policyNone: 'Список пуст',
      policyRevoke: 'Отозвать',
      policyRevoked: 'Разрешение/запрет для «{app}» отозваны.',
      installSummary: 'Команда установки на удалённый хост',
      installHint: 'Выполните эту команду в PowerShell на целевом Windows-хосте под нужным пользователем:',
      copyBtn: 'Скопировать',
      copiedBtn: 'Скопировано',
      globalSummary: 'Общие параметры плагина',
      fieldToolLoading: 'Загрузка инструментов MCP',
      toolLoadingEager: 'eager — сразу при старте (рекомендуется для ACP)',
      toolLoadingOnDemand: 'on-demand — по запросу',
      fieldStartupTimeout: 'Таймаут запуска моста (мс)',
      fieldToolTimeout: 'Таймаут вызова инструмента (мс)',
      fieldFailOnStartup: 'Прерывать загрузку плагина при ошибке подключения к хосту',
      saveBtn: 'Сохранить',
      savingBtn: 'Сохранение…',
      discardBtn: 'Отменить изменения',
      savedNotice: 'Настройки сохранены и применены. Новые или переименованные MCP-серверы появятся при открытии нового чата.',
      unsavedHint: 'Есть несохранённые изменения.',
      statusOkActive: 'Подключён · Сеанс #{sessionId} · {wts}',
      statusOkDisconnected: 'Подключён · Отключённый RDP ({wts}) · Сеанс #{sessionId}',
      statusLocked: 'Сеанс #{sessionId} заблокирован ({wts})',
      statusHelperMissing: 'Подключён по WinRM, но helper не найден на удалённом хосте',
      statusFailed: 'Ошибка подключения: {error}',
      valHostRequired: 'Укажите адрес хоста (host) для записи #{index}.',
      valServerName: 'Некорректное имя MCP-сервера «{name}»: допустимы 1–32 символа [A-Za-z0-9_-].',
      valServerDup: 'Имя MCP-сервера «{name}» повторяется. У каждого хоста должно быть уникальное имя.',
      valPort: 'Порт WinRM должен быть целым числом от 1 до 65535.',
      valPipePrefix: 'Некорректный префикс Named Pipe «{prefix}»: допустимы 1–48 символов [A-Za-z0-9_-].',
      valTimeouts: 'Таймаут запуска должен быть 1000–300000 мс, таймаут вызова — 5000–900000 мс.',
      valCredForm: 'Для создания DPAPI-файла укажите имя профиля [A-Za-z0-9_.-], пользователя и пароль.',
    };

    const en = {
      title: 'Remote Windows Control',
      summary: 'Remote Windows desktops and servers over WinRM/PSRP (including Windows Server 2019 and disconnected RDP).',
      subtitle: 'Connect remote Windows PCs and servers to DSH over WinRM/PSRP with consent policy and DPAPI credentials.',
      notConfigured: 'Not configured',
      hostsCountOne: '1 host',
      hostsCountMany: '{count} hosts',
      loading: 'Loading configuration…',
      loadError: 'Failed to load settings: {error}',
      retry: 'Retry',
      winOnlyNotice: 'WinRM/PSRP requires DSH on Windows or Linux (current OS: {platform}).',
      linuxSubtitle: 'On Linux, HTTP supports Kerberos SSO and timed in-memory (RAM) sessions with PSRP message encryption. Persistent DSH Credentials profiles require HTTPS.',
      linuxModeLabel: 'Linux credential mode',
      linuxModeRam: 'Timed RAM session (in-memory only, no disk storage)',
      linuxModeSso: 'Kerberos SSO (active ticket without password)',
      linuxModeDsh: 'Persistent DSH Credentials profile (HTTPS only)',
      linuxRamHint: 'Credentials live only in DSH process RAM until the timer expires and are wiped immediately on the first auth failure.',
      linuxPath: 'DSH Credentials profile',
      linuxPlaceholder: 'ram, dsh:name or leave blank for Kerberos SSO',
      linuxSso: 'Uses the active Kerberos ticket on the DSH host.',
      linuxProfileHint: 'The profile is bound to the host, port, TLS, MCP server name and authentication method. The binding is checked when connecting.',
      linuxProfile: 'Profile name without the dsh: prefix',
      linuxCreate: 'Save credentials in DSH',
      linuxSaved: 'Saved {path} in DSH. Save any pending connection changes.',
      linuxUnavailable: 'DSH credential storage is unavailable. Use a timed RAM session or Kerberos SSO.',
      linuxTls: 'Enable HTTPS to use a persistent DSH profile.',
      linuxRestoreTls: 'Enable certificate and host name validation',
      linuxRequired: 'Negotiate and NTLM require either a timed RAM session or a dsh:name profile over HTTPS.',
      linuxInvalid: 'Select a timed RAM session (ram), enter dsh:name (1–64 chars [A-Za-z0-9_.-]), or use Kerberos SSO.',
      linuxAuth: 'Select Kerberos, Negotiate or NTLM.',
      linuxReplace: 'Replace saved credentials for profile “{profile}”',
      linuxUser: 'DOMAIN\\user or user@example.org',
      linuxForm: 'Enter the profile name (1–64 characters [A-Za-z0-9_.-]), username and password.',
      ramPanelTitle: 'Timed RAM Session',
      ramBadgeActive: 'RAM: {mins}m',
      ramBadgeClosed: 'RAM: closed',
      ramActiveStatus: 'Session active until {time} (~{mins} min left). Active tunnels close automatically when expired or ended.',
      ramSaveFirst: 'Save the host settings below before opening a timed RAM session.',
      ramAuthFailed: 'Authentication rejected by server — password wiped from RAM and retries stopped.',
      ramExpiredNotice: 'Timed RAM session expired and credentials were wiped.',
      ramClosedNotice: 'RAM session ended and credentials were wiped from memory.',
      ramOpenedNotice: 'Timed RAM session opened for {mins} min.',
      ramTtlLabel: 'Duration',
      ramTtl15: '15 minutes',
      ramTtl30: '30 minutes',
      ramTtl60: '1 hour',
      ramTtl120: '2 hours',
      ramTtl240: '4 hours',
      ramOpenBtn: 'Open session',
      ramOpeningBtn: 'Verifying…',
      ramCloseBtn: 'End session',
      ramClosingBtn: 'Ending…',
      ramFormError: 'Enter username and password to open a timed session.',
      cancel: 'Cancel',
      discardCredentials: 'Close without saving credentials?',
      continueEditing: 'Continue editing',
      closeWithoutSaving: 'Close without saving',
      readOnlyNotice: 'This profile entry is read-only (configEditor is unavailable).',
      emptyTitle: 'No remote Windows hosts configured yet',
      emptyHint: 'Add a host so mcp__<serverName>__* tools become available in new chats.',
      addHost: '+ Add Windows host',
      hostUnnamed: 'New Windows host',
      configure: 'Configure',
      collapse: 'Collapse',
      testBtn: 'Test',
      testingBtn: 'Testing…',
      removeBtn: 'Remove',
      fieldHost: 'Host address (IP or FQDN)',
      fieldHostPlaceholder: 'win-srv-01.example.local',
      fieldServerName: 'MCP server name',
      fieldServerNameHint: 'Up to 32 chars [A-Za-z0-9_-]. Tools: mcp__{name}__*',
      fieldTransport: 'Transport',
      fieldAuth: 'WinRM auth mode',
      fieldPort: 'WinRM port',
      fieldUseSsl: 'Use HTTPS / TLS (port 5986)',
      fieldCredPath: 'DPAPI credential file (XML)',
      fieldCredPlaceholder: 'Empty = current user Kerberos / Negotiate SSO',
      credStatusOk: 'File found',
      credStatusMissing: 'File not found at path',
      credStatusSso: 'Using current Windows logon (SSO)',
      credQuickSelect: 'Saved credential profiles',
      credQuickNone: '— Pick a saved profile —',
      credCreateToggle: 'Create DPAPI credential file',
      credProfile: 'Profile filename',
      credUser: 'Windows username',
      credUserPlaceholder: 'DOMAIN\\user or .\\Admin',
      credPassword: 'Password',
      credSaveBtn: 'Encrypt (DPAPI)',
      credSavingBtn: 'Encrypting…',
      credSavedNotice: 'Credentials encrypted via Windows DPAPI and saved to {path}.',
      advancedSummary: 'Advanced settings',
      fieldSkipCa: 'Skip certificate CA check (self-signed HTTPS)',
      fieldSkipCn: 'Skip certificate CN hostname check',
      fieldPipePrefix: 'Named Pipe prefix on remote host',
      fieldTaskName: 'Windows Scheduled Task name',
      fieldPolicyPath: 'Custom policy.json path (empty = default)',
      fieldAuditPath: 'Custom JSONL audit log path (empty = default)',
      effectivePaths: 'Effective default paths: policy — {policy}; audit — {audit}',
      policySummary: 'Application consent policy',
      policyRefresh: 'Refresh list',
      policyDefault: 'Default decision: deny until granted (deny_until_granted).',
      policyAlwaysAllowed: 'Always allowed',
      policyAlwaysDenied: 'Always denied',
      policyNone: 'Empty',
      policyRevoke: 'Revoke',
      policyRevoked: 'Policy entry for "{app}" revoked.',
      installSummary: 'Remote host install command',
      installHint: 'Run this command in PowerShell on the target Windows host inside the target user session:',
      copyBtn: 'Copy',
      copiedBtn: 'Copied',
      globalSummary: 'Plugin global settings',
      fieldToolLoading: 'MCP tool loading mode',
      toolLoadingEager: 'eager — load on startup (recommended for ACP)',
      toolLoadingOnDemand: 'on-demand — load when requested',
      fieldStartupTimeout: 'Bridge startup timeout (ms)',
      fieldToolTimeout: 'Tool call timeout (ms)',
      fieldFailOnStartup: 'Fail plugin loading if remote host is unreachable at startup',
      saveBtn: 'Save',
      savingBtn: 'Saving…',
      discardBtn: 'Discard changes',
      savedNotice: 'Settings saved and applied. New or renamed MCP servers appear when you open a new chat.',
      unsavedHint: 'You have unsaved changes.',
      statusOkActive: 'Connected · Session #{sessionId} · {wts}',
      statusOkDisconnected: 'Connected · Disconnected RDP ({wts}) · Session #{sessionId}',
      statusLocked: 'Session #{sessionId} is locked ({wts})',
      statusHelperMissing: 'WinRM reachable, but helper binary is missing on remote host',
      statusFailed: 'Connection failed: {error}',
      valHostRequired: 'Enter host address for entry #{index}.',
      valServerName: 'Invalid MCP server name "{name}": 1–32 chars [A-Za-z0-9_-] allowed.',
      valServerDup: 'Duplicate MCP server name "{name}". Every host must have a unique name.',
      valPort: 'WinRM port must be an integer between 1 and 65535.',
      valPipePrefix: 'Invalid Named Pipe prefix "{prefix}": 1–48 chars [A-Za-z0-9_-] allowed.',
      valTimeouts: 'Startup timeout must be 1000–300000 ms and tool timeout 5000–900000 ms.',
      valCredForm: 'Enter profile name [A-Za-z0-9_.-], username, and password to create DPAPI file.',
    };

    const CSS = `
      .rcua-root {
        box-sizing: border-box;
        width: 100%;
        color: var(--dsw-alias-label-primary, #16181d);
        font-size: 13px;
        line-height: 1.45;
      }
      .rcua-root *, .rcua-root *::before, .rcua-root *::after {
        box-sizing: border-box;
      }
      .rcua-trigger {
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        min-height: 42px;
        padding: 8px 12px;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color: inherit;
        font: inherit;
        cursor: pointer;
        text-align: start;
      }
      .rcua-trigger:hover {
        background-color: var(--dsw-alias-interactive-bg-hover, #f1f3f6);
      }
      .rcua-trigger:active,
      .rcua-trigger[aria-expanded="true"] {
        background-color: var(--dsw-alias-interactive-bg-active, #e8ebf0);
      }
      .rcua-trigger:focus-visible {
        outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb);
        outline-offset: -2px;
      }
      .rcua-trigger-icon {
        flex: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      .rcua-trigger-label {
        flex: 1 1 auto;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .rcua-trigger-status {
        flex: none;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary, #606873);
        max-width: 240px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .rcua-trigger-chevron {
        flex: none;
        font-size: 11px;
        color: var(--dsw-alias-label-secondary, #606873);
      }
      .rcua-panel {
        margin-top: 8px;
        padding: 14px;
        border: 1px solid var(--dsw-alias-border-l2, #e1e5eb);
        border-radius: 12px;
        background: var(--dsw-alias-bg-layer-1, #f7f8fa);
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .rcua-panel--embedded {
        margin-top: 0;
      }
      .rcua-head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
      }
      .rcua-head-copy {
        flex: 1 1 260px;
        min-width: 0;
      }
      .rcua-title {
        margin: 0;
        font-size: 14px;
        font-weight: 600;
        color: var(--dsw-alias-label-primary, #16181d);
      }
      .rcua-subtitle {
        margin: 2px 0 0;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary, #606873);
      }
      .rcua-banner {
        padding: 8px 10px;
        border-radius: 8px;
        font-size: 12px;
        line-height: 1.4;
        border: 1px solid var(--dsw-alias-border-l2, #e1e5eb);
        background: var(--dsw-alias-bg-layer-2, #fff);
        overflow-wrap: anywhere;
      }
      .rcua-banner--error {
        border-color: var(--dsw-alias-state-error-primary, #dc2626);
        color: var(--dsw-alias-state-error-primary, #dc2626);
      }
      .rcua-banner--ok {
        border-color: #16a34a;
        color: #15803d;
      }
      .rcua-banner--warn {
        border-color: #d97706;
        color: #b45309;
      }
      .rcua-hosts {
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .rcua-card {
        border: 1px solid var(--dsw-alias-border-l2, #e1e5eb);
        border-radius: 10px;
        background: var(--dsw-alias-bg-layer-2, #fff);
        padding: 12px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .rcua-card-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
      }
      .rcua-card-info {
        min-width: 0;
        flex: 1 1 200px;
      }
      .rcua-card-name {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        font-weight: 600;
        font-size: 13px;
      }
      .rcua-card-host {
        font-size: 12px;
        color: var(--dsw-alias-label-secondary, #606873);
        overflow-wrap: anywhere;
      }
      .rcua-card-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .rcua-badge {
        display: inline-flex;
        align-items: center;
        padding: 2px 7px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 500;
        border: 1px solid var(--dsw-alias-border-l2, #e1e5eb);
        background: var(--dsw-alias-bg-layer-1, #f7f8fa);
        color: var(--dsw-alias-label-secondary, #606873);
      }
      .rcua-badge--ok {
        border-color: rgb(22 163 74 / 35%);
        background: rgb(22 163 74 / 10%);
        color: #15803d;
      }
      .rcua-badge--warn {
        border-color: rgb(217 119 6 / 35%);
        background: rgb(217 119 6 / 10%);
        color: #b45309;
      }
      .rcua-badge--error {
        border-color: rgb(220 38 38 / 35%);
        background: rgb(220 38 38 / 10%);
        color: var(--dsw-alias-state-error-primary, #dc2626);
      }
      .rcua-status-line {
        font-size: 12px;
        padding: 6px 8px;
        border-radius: 6px;
        background: var(--dsw-alias-bg-layer-1, #f7f8fa);
        overflow-wrap: anywhere;
      }
      .rcua-status-line--ok { color: #15803d; }
      .rcua-status-line--warn { color: #b45309; }
      .rcua-status-line--error { color: var(--dsw-alias-state-error-primary, #dc2626); }
      .rcua-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 10px;
      }
      .rcua-field {
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-width: 0;
      }
      .rcua-field--full {
        grid-column: 1 / -1;
      }
      .rcua-label {
        font-size: 12px;
        font-weight: 500;
        color: var(--dsw-alias-label-primary, #16181d);
      }
      .rcua-hint {
        font-size: 11px;
        color: var(--dsw-alias-label-secondary, #606873);
        overflow-wrap: anywhere;
      }
      .rcua-input, .rcua-select {
        width: 100%;
        min-height: 32px;
        padding: 5px 9px;
        border: 1px solid var(--dsw-alias-border-l3, #cfd5dd);
        border-radius: 7px;
        background: var(--dsw-alias-bg-layer-2, #fff);
        color: var(--dsw-alias-label-primary, #16181d);
        font: inherit;
        font-size: 12px;
      }
      .rcua-input:focus, .rcua-select:focus {
        outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb);
        outline-offset: -1px;
      }
      .rcua-check {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        font-size: 12px;
        cursor: pointer;
        user-select: none;
      }
      .rcua-check input {
        margin: 0;
        width: 15px;
        height: 15px;
        accent-color: var(--dsw-alias-state-business-primary, #2563eb);
      }
      .rcua-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        min-height: 30px;
        padding: 4px 11px;
        border-radius: 7px;
        border: 1px solid var(--dsw-alias-border-l3, #cfd5dd);
        background: var(--dsw-alias-bg-layer-2, #fff);
        color: var(--dsw-alias-label-primary, #16181d);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
      }
      .rcua-btn:hover:not(:disabled) {
        background: var(--dsw-alias-interactive-bg-hover, #f1f3f6);
      }
      .rcua-btn:disabled {
        opacity: 0.55;
        cursor: not-allowed;
      }
      .rcua-btn--primary {
        border-color: var(--dsw-alias-state-business-primary, #2563eb);
        background: var(--dsw-alias-state-business-primary, #2563eb);
        color: #fff;
      }
      .rcua-btn--primary:hover:not(:disabled) {
        filter: brightness(0.94);
        background: var(--dsw-alias-state-business-primary, #2563eb);
      }
      .rcua-btn--danger {
        color: var(--dsw-alias-state-error-primary, #dc2626);
        border-color: rgb(220 38 38 / 35%);
      }
      .rcua-details {
        border-top: 1px solid var(--dsw-alias-border-l2, #e1e5eb);
        padding-top: 8px;
      }
      .rcua-details summary {
        cursor: pointer;
        font-size: 12px;
        font-weight: 500;
        color: var(--dsw-alias-label-secondary, #606873);
        user-select: none;
      }
      .rcua-details-body {
        margin-top: 8px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .rcua-dialog {
        width: min(460px, calc(100vw - 32px));
        max-height: calc(100dvh - 48px);
        overflow: auto;
        overscroll-behavior: contain;
        padding: 18px;
        border: 1px solid var(--dsw-alias-border-l2);
        border-radius: 12px;
        background: var(--dsw-alias-bg-overlay);
        font: inherit;
      }
      .rcua-dialog::backdrop { background: color-mix(in srgb, var(--dsw-alias-bg-base) 58%, transparent); }
      .rcua-dialog .rcua-btn, .rcua-dialog .rcua-check { min-height: 40px; }
      .rcua-dialog .rcua-card-actions { justify-content: flex-end; }
      .rcua-dialog .rcua-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary)); outline-offset: 2px; }
      @media (pointer: coarse) {
        .rcua-root .rcua-input, .rcua-root .rcua-select { font-size: 16px; }
        .rcua-root .rcua-btn { min-height: 40px; }
      }
      .rcua-codebox {
        display: flex;
        align-items: stretch;
        gap: 8px;
        flex-wrap: wrap;
      }
      .rcua-code {
        flex: 1 1 260px;
        margin: 0;
        padding: 8px;
        border-radius: 7px;
        border: 1px solid var(--dsw-alias-border-l2, #e1e5eb);
        background: var(--dsw-alias-bg-layer-2, #fff);
        font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
        font-size: 11px;
        line-height: 1.4;
        overflow-x: auto;
        white-space: pre-wrap;
        word-break: break-all;
      }
      .rcua-policy-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .rcua-policy-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 5px 8px;
        border-radius: 6px;
        background: var(--dsw-alias-bg-layer-1, #f7f8fa);
        font-size: 12px;
      }
      .rcua-ram-box {
        padding: 10px;
        border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l2, #e1e5eb);
        background: var(--dsw-alias-bg-layer-1, #f7f8fa);
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .rcua-ram-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
      }
      .rcua-ram-title {
        font-size: 12px;
        font-weight: 600;
      }
      .rcua-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        padding-top: 4px;
      }
      .rcua-footer-actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .rcua-empty {
        padding: 14px;
        border: 1px dashed var(--dsw-alias-border-l3, #cfd5dd);
        border-radius: 10px;
        background: var(--dsw-alias-bg-layer-2, #fff);
        text-align: center;
        display: flex;
        flex-direction: column;
        gap: 6px;
        align-items: center;
      }
      @media (max-width: 620px) {
        .rcua-grid {
          grid-template-columns: minmax(0, 1fr);
        }
        .rcua-trigger-status {
          display: none;
        }
      }
    `;

    function fmt(template, vars = {}) {
      return String(template).replace(/\{(\w+)\}/g, (_m, key) => (
        vars[key] !== undefined && vars[key] !== null ? String(vars[key]) : ''
      ));
    }

    function createEmptyHost(existingHosts = [], isLinux = false) {
      const used = new Set(existingHosts.map((item) => item.serverName));
      let serverName = DEFAULT_SERVER_NAME;
      let idx = 2;
      while (used.has(serverName)) {
        serverName = `remote_cua_${idx++}`;
      }
      return {
        _uid: `new-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        host: '',
        serverName,
        transport: 'winrm',
        port: 5985,
        useSsl: false,
        skipCaCheck: false,
        skipCnCheck: false,
        auth: isLinux ? 'Kerberos' : 'Negotiate',
        credentialPath: '',
        pipePrefix: DEFAULT_PIPE_PREFIX,
        taskName: DEFAULT_TASK_NAME,
        policyPath: '',
        auditLogPath: '',
        resolvedPolicyPath: '',
        resolvedAuditLogPath: '',
        credentialExists: false,
      };
    }

    function attachHostUids(hosts = []) {
      return hosts.map((item, idx) => ({
        ...item,
        _uid: item._uid || `${item.serverName || 'host'}-${idx}`,
      }));
    }

    function stripUiFieldsForHost(hostItem) {
      return {
        host: String(hostItem.host ?? '').trim(),
        serverName: String(hostItem.serverName ?? '').trim(),
        transport: hostItem.transport || 'winrm',
        port: Number(hostItem.port),
        useSsl: Boolean(hostItem.useSsl),
        skipCaCheck: Boolean(hostItem.skipCaCheck),
        skipCnCheck: Boolean(hostItem.skipCnCheck),
        auth: hostItem.auth || 'Negotiate',
        credentialPath: String(hostItem.credentialPath ?? '').trim(),
        pipePrefix: String(hostItem.pipePrefix ?? DEFAULT_PIPE_PREFIX).trim() || DEFAULT_PIPE_PREFIX,
        taskName: String(hostItem.taskName ?? DEFAULT_TASK_NAME).trim() || DEFAULT_TASK_NAME,
        policyPath: String(hostItem.policyPath ?? '').trim(),
        auditLogPath: String(hostItem.auditLogPath ?? '').trim(),
      };
    }

    function cloneDraft(config) {
      return {
        hosts: attachHostUids((config?.hosts || []).map((item) => ({ ...item }))),
        global: {
          toolLoading: config?.global?.toolLoading || 'eager',
          startupTimeoutMs: Number(config?.global?.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS),
          toolCallTimeoutMs: Number(config?.global?.toolCallTimeoutMs ?? DEFAULT_TOOL_CALL_TIMEOUT_MS),
          failOnStartupError: Boolean(config?.global?.failOnStartupError ?? false),
        },
      };
    }

    function serializeDraftForCompare(draft) {
      if (!draft) return '';
      return JSON.stringify({
        hosts: (draft.hosts || []).map(stripUiFieldsForHost),
        global: {
          toolLoading: draft.global?.toolLoading || 'eager',
          startupTimeoutMs: Number(draft.global?.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS),
          toolCallTimeoutMs: Number(draft.global?.toolCallTimeoutMs ?? DEFAULT_TOOL_CALL_TIMEOUT_MS),
          failOnStartupError: Boolean(draft.global?.failOnStartupError ?? false),
        },
      });
    }

    // Предупреждаем до отправки; окончательное решение принимает хост DSH.
    function linuxConnectionError(item, t) {
      if (!LINUX_AUTH_MODES.includes(item.auth)) return t('linuxAuth');
      if (item.skipCaCheck || item.skipCnCheck) return t('linuxRestoreTls');
      const cred = item.credentialPath.trim();
      if (cred === 'ram') return null;
      if (cred && !/^dsh:[A-Za-z0-9_.-]{1,64}$/.test(cred)) return t('linuxInvalid');
      if (item.auth !== 'Kerberos' && (!item.useSsl || !cred)) return t('linuxRequired');
      if (cred && !item.useSsl) return t('linuxTls');
      return null;
    }

    function validateDraft(draft, t, isLinux) {
      const seen = new Set();
      for (let i = 0; i < draft.hosts.length; i++) {
        const item = draft.hosts[i];
        if (!String(item.host ?? '').trim()) {
          return fmt(t('valHostRequired'), { index: i + 1 });
        }
        const srv = String(item.serverName ?? '').trim();
        if (!SERVER_NAME_RE.test(srv)) {
          return fmt(t('valServerName'), { name: srv || '(empty)' });
        }
        if (seen.has(srv)) {
          return fmt(t('valServerDup'), { name: srv });
        }
        seen.add(srv);

        const portNum = Number(item.port);
        if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
          return t('valPort');
        }
        const connectionError = isLinux && linuxConnectionError(item, t);
        if (connectionError) return connectionError;
        const pipePrefix = String(item.pipePrefix ?? DEFAULT_PIPE_PREFIX).trim() || DEFAULT_PIPE_PREFIX;
        if (!PIPE_PREFIX_RE.test(pipePrefix)) {
          return fmt(t('valPipePrefix'), { prefix: pipePrefix });
        }
      }

      const st = Number(draft.global.startupTimeoutMs);
      const tt = Number(draft.global.toolCallTimeoutMs);
      if (!Number.isInteger(st) || st < 1000 || st > 300000 || !Number.isInteger(tt) || tt < 5000 || tt > 900000) {
        return t('valTimeouts');
      }
      return null;
    }

    function buildInstallCommand(hostItem) {
      const pipePrefix = String(hostItem.pipePrefix || DEFAULT_PIPE_PREFIX).trim() || DEFAULT_PIPE_PREFIX;
      const taskName = String(hostItem.taskName || DEFAULT_TASK_NAME).trim() || DEFAULT_TASK_NAME;
      const extraArgs = [];
      if (pipePrefix !== DEFAULT_PIPE_PREFIX) {
        extraArgs.push(`-PipePrefix '${pipePrefix.replace(/'/g, "''")}'`);
      }
      if (taskName !== DEFAULT_TASK_NAME) {
        extraArgs.push(`-TaskName '${taskName.replace(/'/g, "''")}'`);
      }
      if (extraArgs.length === 0) {
        return `irm ${INSTALL_SCRIPT_URL} | iex`;
      }
      return `& ([scriptblock]::Create((irm ${INSTALL_SCRIPT_URL}))) ${extraArgs.join(' ')}`;
    }

    async function callApi(action, payload = {}) {
      const transport = globalThis.__DSH_TRANSPORT__?.fetch ?? globalThis.fetch.bind(globalThis);
      const response = await transport(API_URL, {
        method: 'POST',
        signal: AbortSignal.timeout(90000),
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, ...payload }),
      });
      let data = null;
      try {
        data = await response.json();
      } catch {
        const err = new Error(`HTTP ${response.status}`);
        err.status = response.status;
        throw err;
      }
      if (!response.ok || data?.ok !== true) {
        const err = new Error(typeof data?.error === 'string' ? data.error : `HTTP ${response.status}`);
        err.status = response.status;
        throw err;
      }
      return data;
    }

    async function copyToClipboard(text) {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return;
      }
      if (typeof document !== 'undefined') {
        const el = document.createElement('textarea');
        el.value = text;
        el.setAttribute('readonly', '');
        el.style.position = 'fixed';
        el.style.opacity = '0';
        document.body.appendChild(el);
        el.select();
        document.execCommand('copy');
        document.body.removeChild(el);
      }
    }

    function RemoteDesktopIcon() {
      return h('svg', {
        'aria-hidden': true,
        focusable: false,
        width: 18,
        height: 18,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }, [
        h('rect', { key: 'scr', x: 1.5, y: 2, width: 13, height: 9, rx: 1.5 }),
        h('path', { key: 'stand', d: 'M6 14h4M8 11v3' }),
        h('path', { key: 'remote', d: 'M5.5 5.5 7 7 5.5 8.5M8.5 8.5h2' }),
      ]);
    }

    function describeTestStatus(result, t) {
      if (!result) return null;
      if (result.ok === true) {
        if (result.sessionLocked) {
          return {
            tone: 'warn',
            text: fmt(t('statusLocked'), {
              sessionId: result.sessionId ?? '?',
              wts: result.wtsState || 'Unknown',
            }),
          };
        }
        if (result.helperExists === false) {
          return {
            tone: 'warn',
            text: t('statusHelperMissing'),
          };
        }
        const key = result.wtsState === 'WTSDisconnected' ? 'statusOkDisconnected' : 'statusOkActive';
        return {
          tone: 'ok',
          text: fmt(t(key), {
            sessionId: result.sessionId ?? '?',
            wts: result.wtsState || 'WTSActive',
          }),
        };
      }
      const errText = result.message || result.error || result.rawOutput || 'Unknown error';
      return {
        tone: 'error',
        text: fmt(t('statusFailed'), { error: errText }),
      };
    }

    function formatConnectionSummary(hosts, t) {
      if (!hosts || hosts.length === 0) return t('notConfigured');
      if (hosts.length === 1) {
        const first = hosts[0];
        return `${t('hostsCountOne')} · ${first.serverName || first.host}`;
      }
      return fmt(t('hostsCountMany'), { count: hosts.length });
    }

    function HostCard(props) {
      const {
        hostItem,
        index,
        isEditing,
        disabled,
        canWinDpapi,
        isLinux,
        canSaveCredential,
        isSavedRamHost,
        ramSession,
        nowMs,
        Portal,
        credentials,
        policy,
        testState,
        t,
        onToggleEdit,
        onUpdate,
        onRemove,
        onTest,
        onCredentialSaved,
        onPolicyAction,
        onOpenRamSession,
        onCloseRamSession,
      } = props;

      const [credOpen, setCredOpen] = React.useState(false);
      const [credProfile, setCredProfile] = React.useState(hostItem.serverName || 'default');
      const [credUser, setCredUser] = React.useState('');
      const [credPassword, setCredPassword] = React.useState('');
      const [credBusy, setCredBusy] = React.useState(false);
      const [credError, setCredError] = React.useState('');
      const [credNotice, setCredNotice] = React.useState('');
      const [replaceProfile, setReplaceProfile] = React.useState('');
      const [confirmDiscard, setConfirmDiscard] = React.useState(false);
      const [ramUser, setRamUser] = React.useState('');
      const [ramPassword, setRamPassword] = React.useState('');
      const [ramTtl, setRamTtl] = React.useState(60);
      const [ramBusy, setRamBusy] = React.useState(false);
      const [ramError, setRamError] = React.useState('');
      const [ramNotice, setRamNotice] = React.useState('');
      const dialogRef = React.useRef(null);
      const initialProfile = hostItem.credentialPath.startsWith('dsh:') ? hostItem.credentialPath.slice(4) : hostItem.serverName;
      const existingProfile = isLinux && credentials.some((c) => c.profile === credProfile.trim());
      const connectionError = isLinux && linuxConnectionError(hostItem, t);
      const authModes = isLinux ? LINUX_AUTH_MODES : AUTH_MODES;
      const [policyBusy, setPolicyBusy] = React.useState(false);
      const [copied, setCopied] = React.useState(false);

      const isRamMode = isLinux && hostItem.credentialPath.trim() === 'ram';
      const linuxCredMode = hostItem.credentialPath.trim() === 'ram'
        ? 'ram'
        : (!hostItem.credentialPath.trim() ? 'sso' : 'dsh');
      const ramActive = Boolean(isRamMode && ramSession?.active && ramSession.expiresAt > nowMs);
      const ramMinutesLeft = ramActive ? Math.max(1, Math.ceil((ramSession.expiresAt - nowMs) / 60000)) : 0;
      const ramUntilText = ramActive
        ? new Date(ramSession.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : '';
      const ramJustExpired = Boolean(isRamMode && ((ramSession?.active && ramSession.expiresAt <= nowMs) || ramSession?.lastReason === 'expired'));

      const statusInfo = describeTestStatus(testState?.result, t);
      const installCmd = buildInstallCommand(hostItem);
      const uid = hostItem._uid;
      const alwaysAllowed = Array.isArray(policy?.alwaysAllowed) ? policy.alwaysAllowed : [];
      const alwaysDenied = Array.isArray(policy?.alwaysDenied) ? policy.alwaysDenied : [];

      // Диалог блокирует изменение адреса до окончания записи и возвращает фокус при закрытии.
      React.useEffect(() => {
        if (!credOpen) return;
        const dialog = dialogRef.current;
        dialog.showModal();
        return () => dialog.close();
      }, [credOpen]);

      // Сбрасываем локальные поля после сохранения или явного отказа от черновика.
      const closeCredentials = () => {
        dialogRef.current?.close();
        setCredOpen(false);
        setCredUser('');
        setCredPassword('');
        setReplaceProfile('');
        setConfirmDiscard(false);
        setCredError('');
      };

      // Повторный Escape закрывает только подтверждение, не стирая введённый пароль.
      const requestClose = () => {
        if (credBusy) return;
        if (confirmDiscard) return setConfirmDiscard(false);
        if (credPassword || credUser || credProfile !== initialProfile) setConfirmDiscard(true);
        else closeCredentials();
      };

      const handleToggleSsl = (checked) => {
        const currentPort = Number(hostItem.port);
        const nextPort = checked
          ? (currentPort === 5985 || !currentPort ? 5986 : currentPort)
          : (currentPort === 5986 || !currentPort ? 5985 : currentPort);
        onUpdate({ useSsl: checked, port: nextPort });
      };

      const handleSaveCredential = async () => {
        if (credBusy || disabled) return;
        const cleanProfile = credProfile.trim();
        const cleanUser = credUser.trim();
        if (!CRED_PROFILE_RE.test(cleanProfile) || !cleanUser || !credPassword.trim()) {
          setCredError(t(isLinux ? 'linuxForm' : 'valCredForm'));
          const invalid = !CRED_PROFILE_RE.test(cleanProfile) ? 'cp' : !cleanUser ? 'cu' : 'cpw';
          dialogRef.current?.querySelector(`#rcua-${invalid}-${uid}`)?.focus();
          return;
        }
        setCredBusy(true);
        setCredError('');
        setCredNotice('');
        try {
          const res = await callApi('saveCredential', {
            profileName: cleanProfile,
            userName: cleanUser,
            password: credPassword,
            ...(isLinux ? { hostConfig: stripUiFieldsForHost(hostItem), replace: replaceProfile === cleanProfile } : {}),
          });
          closeCredentials();
          setCredNotice(fmt(t(isLinux ? 'linuxSaved' : 'credSavedNotice'), { path: res.credentialPath }));
          onUpdate({ credentialPath: res.credentialPath, credentialExists: true });
          onCredentialSaved({
            profile: res.profile,
            credentialPath: res.credentialPath,
            updatedAt: new Date().toISOString(),
          });
        } catch (err) {
          setCredError(err.message);
        } finally {
          setCredBusy(false);
        }
      };

      const handleCopyInstall = async () => {
        try {
          await copyToClipboard(installCmd);
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
        } catch {
          // Игнорируем ошибку буфера обмена в ограниченных контекстах.
        }
      };

      const handlePolicy = async (policyAction, appName) => {
        setPolicyBusy(true);
        try {
          await onPolicyAction(hostItem, policyAction, appName);
        } finally {
          setPolicyBusy(false);
        }
      };

      const handleOpenRam = async () => {
        if (ramBusy || !isSavedRamHost) return;
        const cleanUser = ramUser.trim();
        const rawPw = ramPassword;
        if (!cleanUser || !rawPw.trim()) {
          setRamError(t('ramFormError'));
          setRamNotice('');
          return;
        }
        setRamBusy(true);
        setRamError('');
        setRamNotice('');
        try {
          const res = await onOpenRamSession(hostItem, {
            userName: cleanUser,
            password: rawPw,
            ttlMinutes: Number(ramTtl) || 60,
          });
          setRamPassword('');
          if (res?.activated) {
            setRamUser('');
            setRamNotice(fmt(t('ramOpenedNotice'), { mins: Number(ramTtl) || 60 }));
          }
        } catch (err) {
          setRamPassword('');
          setRamError(err.message);
        } finally {
          setRamBusy(false);
        }
      };

      const handleCloseRam = async () => {
        if (ramBusy) return;
        setRamBusy(true);
        setRamError('');
        setRamNotice('');
        try {
          await onCloseRamSession(hostItem);
          setRamPassword('');
          setRamNotice(t('ramClosedNotice'));
        } catch (err) {
          setRamError(err.message);
        } finally {
          setRamBusy(false);
        }
      };

      const handleRamInputKeyDown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          handleOpenRam();
        }
      };

      const handleLinuxModeChange = (mode) => {
        setRamError('');
        setRamNotice('');
        if (mode === 'ram') {
          onUpdate({
            credentialPath: 'ram',
            credentialExists: ramActive,
            ...(hostItem.auth === 'Kerberos' ? { auth: 'Negotiate' } : {}),
          });
        } else if (mode === 'sso') {
          onUpdate({ credentialPath: '', auth: 'Kerberos', credentialExists: false });
        } else {
          const fallbackDsh = hostItem.credentialPath.startsWith('dsh:')
            ? hostItem.credentialPath
            : (credentials[0]?.credentialPath || `dsh:${initialProfile || 'default'}`);
          onUpdate({
            credentialPath: fallbackDsh,
            credentialExists: credentials.some((c) => c.credentialPath === fallbackDsh),
          });
        }
      };

      return h('div', { className: 'rcua-card', 'data-rcua-host': hostItem.serverName || String(index) }, [
        h('div', { key: 'head', className: 'rcua-card-head' }, [
          h('div', { key: 'info', className: 'rcua-card-info' }, [
            h('div', { key: 'name', className: 'rcua-card-name' }, [
              h('span', { key: 'srv' }, hostItem.serverName || t('hostUnnamed')),
              h('span', { key: 'proto', className: 'rcua-badge' }, `${hostItem.useSsl ? 'HTTPS' : 'HTTP'}:${hostItem.port || 5985}`),
              isRamMode
                ? h('span', {
                  key: 'ram',
                  className: `rcua-badge ${ramActive ? 'rcua-badge--ok' : 'rcua-badge--warn'}`,
                }, ramActive ? fmt(t('ramBadgeActive'), { mins: ramMinutesLeft }) : t('ramBadgeClosed'))
                : null,
              statusInfo
                ? h('span', {
                  key: 'st',
                  className: `rcua-badge ${statusInfo.tone === 'ok' ? 'rcua-badge--ok' : statusInfo.tone === 'warn' ? 'rcua-badge--warn' : 'rcua-badge--error'}`,
                }, statusInfo.tone === 'ok' ? 'OK' : statusInfo.tone === 'warn' ? '!' : 'ERR')
                : null,
            ]),
            h('div', { key: 'host', className: 'rcua-card-host' }, hostItem.host || t('fieldHostPlaceholder')),
          ]),
          h('div', { key: 'actions', className: 'rcua-card-actions' }, [
            h('button', {
              key: 'test',
              type: 'button',
              className: 'rcua-btn',
              disabled: disabled || testState?.busy || ramBusy || !String(hostItem.host || '').trim() || Boolean(connectionError),
              onClick: onTest,
            }, testState?.busy ? t('testingBtn') : t('testBtn')),
            h('button', {
              key: 'edit',
              type: 'button',
              className: 'rcua-btn',
              onClick: onToggleEdit,
            }, isEditing ? t('collapse') : t('configure')),
            h('button', {
              key: 'remove',
              type: 'button',
              className: 'rcua-btn rcua-btn--danger',
              disabled,
              onClick: onRemove,
            }, t('removeBtn')),
          ]),
        ]),

        statusInfo
          ? h('div', {
            key: 'statusLine',
            className: `rcua-status-line rcua-status-line--${statusInfo.tone}`,
          }, statusInfo.text)
          : null,

        testState?.error
          ? h('div', { key: 'testErr', role: 'alert', className: 'rcua-status-line rcua-status-line--error' }, testState.error)
          : null,
        connectionError ? h('div', { key: 'connectionErr', id: `rcua-err-${uid}`, className: 'rcua-status-line rcua-status-line--error', role: 'alert' }, connectionError) : null,

        isRamMode ? h('div', { key: 'ramPanel', className: 'rcua-ram-box' }, [
          h('div', { key: 'ramHead', className: 'rcua-ram-head' }, [
            h('span', { key: 'title', className: 'rcua-ram-title' }, t('ramPanelTitle')),
            ramActive ? h('button', {
              key: 'closeRam',
              type: 'button',
              className: 'rcua-btn rcua-btn--danger',
              disabled: ramBusy,
              onClick: handleCloseRam,
            }, ramBusy ? t('ramClosingBtn') : t('ramCloseBtn')) : null,
          ]),
          !isSavedRamHost
            ? h('span', { key: 'saveFirst', className: 'rcua-hint' }, t('ramSaveFirst'))
            : ramActive
              ? h('div', { key: 'activeMsg', className: 'rcua-status-line rcua-status-line--ok' }, fmt(t('ramActiveStatus'), {
                time: ramUntilText,
                mins: ramMinutesLeft,
              }))
              : h(React.Fragment, { key: 'openForm' }, [
                ramSession?.lastReason === 'auth_failed'
                  ? h('div', { key: 'authFail', role: 'alert', className: 'rcua-banner rcua-banner--error' }, t('ramAuthFailed'))
                  : (ramJustExpired ? h('div', { key: 'exp', className: 'rcua-banner rcua-banner--warn' }, t('ramExpiredNotice')) : null),
                h('div', { key: 'fields', className: 'rcua-grid' }, [
                  h('div', { key: 'u', className: 'rcua-field' }, [
                    h('label', { className: 'rcua-label', htmlFor: `rcua-ram-u-${uid}` }, t('credUser')),
                    h('input', {
                      id: `rcua-ram-u-${uid}`,
                      name: 'username',
                      className: 'rcua-input',
                      value: ramUser,
                      disabled: ramBusy,
                      placeholder: t('linuxUser'),
                      spellCheck: false,
                      autoComplete: 'username',
                      onKeyDown: handleRamInputKeyDown,
                      onChange: (e) => setRamUser(e.target.value),
                    }),
                  ]),
                  h('div', { key: 'pw', className: 'rcua-field' }, [
                    h('label', { className: 'rcua-label', htmlFor: `rcua-ram-pw-${uid}` }, t('credPassword')),
                    h('input', {
                      id: `rcua-ram-pw-${uid}`,
                      name: 'password',
                      type: 'password',
                      className: 'rcua-input',
                      value: ramPassword,
                      disabled: ramBusy,
                      autoComplete: 'current-password',
                      onKeyDown: handleRamInputKeyDown,
                      onChange: (e) => setRamPassword(e.target.value),
                    }),
                  ]),
                  h('div', { key: 'ttl', className: 'rcua-field' }, [
                    h('label', { className: 'rcua-label', htmlFor: `rcua-ram-ttl-${uid}` }, t('ramTtlLabel')),
                    h('select', {
                      id: `rcua-ram-ttl-${uid}`,
                      className: 'rcua-select',
                      value: String(ramTtl),
                      disabled: ramBusy,
                      onChange: (e) => setRamTtl(Number(e.target.value)),
                    }, [
                      h('option', { key: '15', value: '15' }, t('ramTtl15')),
                      h('option', { key: '30', value: '30' }, t('ramTtl30')),
                      h('option', { key: '60', value: '60' }, t('ramTtl60')),
                      h('option', { key: '120', value: '120' }, t('ramTtl120')),
                      h('option', { key: '240', value: '240' }, t('ramTtl240')),
                    ]),
                  ]),
                  h('div', { key: 'act', className: 'rcua-field', style: { justifyContent: 'flex-end' } }, [
                    h('button', {
                      type: 'button',
                      className: 'rcua-btn rcua-btn--primary',
                      disabled: ramBusy || Boolean(connectionError),
                      onClick: handleOpenRam,
                    }, ramBusy ? t('ramOpeningBtn') : t('ramOpenBtn')),
                  ]),
                ]),
              ]),
          ramError ? h('div', { key: 're', role: 'alert', className: 'rcua-banner rcua-banner--error' }, ramError) : null,
          ramNotice ? h('div', { key: 'rn', role: 'status', className: 'rcua-banner rcua-banner--ok' }, ramNotice) : null,
        ]) : null,

        isEditing ? h('div', { key: 'body', className: 'rcua-details-body' }, [
          h('div', { key: 'grid', className: 'rcua-grid' }, [
            h('div', { key: 'host', className: 'rcua-field' }, [
              h('label', { className: 'rcua-label', htmlFor: `rcua-host-${uid}` }, t('fieldHost')),
              h('input', {
                id: `rcua-host-${uid}`,
                className: 'rcua-input',
                value: hostItem.host,
                disabled,
                placeholder: t('fieldHostPlaceholder'),
                spellCheck: false,
                autoComplete: 'off',
                onChange: (e) => onUpdate({ host: e.target.value }),
              }),
            ]),
            h('div', { key: 'srv', className: 'rcua-field' }, [
              h('label', { className: 'rcua-label', htmlFor: `rcua-srv-${uid}` }, t('fieldServerName')),
              h('input', {
                id: `rcua-srv-${uid}`,
                className: 'rcua-input',
                value: hostItem.serverName,
                disabled,
                maxLength: 32,
                spellCheck: false,
                autoComplete: 'off',
                onChange: (e) => onUpdate({ serverName: e.target.value }),
              }),
              h('span', { className: 'rcua-hint' }, fmt(t('fieldServerNameHint'), { name: hostItem.serverName || DEFAULT_SERVER_NAME })),
            ]),
            h('div', { key: 'port', className: 'rcua-field' }, [
              h('label', { className: 'rcua-label', htmlFor: `rcua-port-${uid}` }, t('fieldPort')),
              h('input', {
                id: `rcua-port-${uid}`,
                className: 'rcua-input',
                type: 'number',
                min: 1,
                max: 65535,
                value: hostItem.port,
                disabled,
                onChange: (e) => onUpdate({ port: e.target.value === '' ? '' : Number(e.target.value) }),
              }),
            ]),
            h('div', { key: 'auth', className: 'rcua-field' }, [
              h('label', { className: 'rcua-label', htmlFor: `rcua-auth-${uid}` }, t('fieldAuth')),
              h('select', {
                id: `rcua-auth-${uid}`,
                className: 'rcua-select',
                value: hostItem.auth,
                disabled,
                onChange: (e) => onUpdate({ auth: e.target.value }),
              }, [
                !authModes.includes(hostItem.auth) ? h('option', { key: 'unsupported', value: hostItem.auth, disabled: true }, hostItem.auth) : null,
                ...authModes.map((mode) => h('option', { key: mode, value: mode }, mode)),
              ]),
            ]),
            h('div', { key: 'ssl', className: 'rcua-field rcua-field--full' }, [
              h('label', { className: 'rcua-check' }, [
                h('input', {
                  type: 'checkbox',
                  checked: Boolean(hostItem.useSsl),
                  disabled,
                  onChange: (e) => handleToggleSsl(e.target.checked),
                }),
                h('span', null, t('fieldUseSsl')),
              ]),
              isLinux && (hostItem.skipCaCheck || hostItem.skipCnCheck) ? h('button', {
                key: 'restoreTls', type: 'button', className: 'rcua-btn', disabled,
                onClick: () => onUpdate({ skipCaCheck: false, skipCnCheck: false }),
              }, t('linuxRestoreTls')) : null,
            ]),
            h('div', { key: 'cred', className: 'rcua-field rcua-field--full' }, isLinux ? [
              h('label', { key: 'modeLbl', className: 'rcua-label', htmlFor: `rcua-lmode-${uid}` }, t('linuxModeLabel')),
              h('select', {
                key: 'modeSel',
                id: `rcua-lmode-${uid}`,
                className: 'rcua-select',
                value: linuxCredMode,
                disabled,
                onChange: (e) => handleLinuxModeChange(e.target.value),
              }, [
                h('option', { key: 'ram', value: 'ram' }, t('linuxModeRam')),
                h('option', { key: 'sso', value: 'sso' }, t('linuxModeSso')),
                h('option', { key: 'dsh', value: 'dsh' }, t('linuxModeDsh')),
              ]),
              linuxCredMode === 'dsh' ? h('input', {
                key: 'dshInput',
                id: `rcua-cred-${uid}`,
                className: 'rcua-input',
                value: hostItem.credentialPath,
                disabled,
                placeholder: t('linuxPlaceholder'),
                'aria-invalid': Boolean(connectionError),
                'aria-describedby': connectionError ? `rcua-err-${uid}` : `rcua-hint-${uid}`,
                spellCheck: false,
                autoComplete: 'off',
                onChange: (e) => onUpdate({ credentialPath: e.target.value, credentialExists: false }),
              }) : null,
              h('span', { key: 'hint', id: `rcua-hint-${uid}`, className: 'rcua-hint' }, linuxCredMode === 'ram'
                ? t('linuxRamHint')
                : linuxCredMode === 'sso'
                  ? t('linuxSso')
                  : t(!canSaveCredential ? 'linuxUnavailable' : 'linuxProfileHint')),
              linuxCredMode === 'dsh' && credentials.length > 0 ? h('div', { key: 'quick', className: 'rcua-field' }, [
                h('select', {
                  className: 'rcua-select',
                  value: '',
                  disabled,
                  'aria-label': t('credQuickSelect'),
                  onChange: (e) => {
                    if (e.target.value) {
                      onUpdate({ credentialPath: e.target.value, credentialExists: true });
                    }
                  },
                }, [
                  h('option', { key: 'none', value: '' }, t('credQuickNone')),
                  ...credentials.map((c) => h('option', { key: c.credentialPath, value: c.credentialPath }, `${c.profile} (${c.credentialPath})`)),
                ]),
              ]) : null,
              linuxCredMode === 'dsh' && canSaveCredential ? h('div', { key: 'credBtnRow' }, [
                h('button', {
                  type: 'button',
                  className: 'rcua-btn',
                  disabled: disabled || !hostItem.useSsl || hostItem.skipCaCheck || hostItem.skipCnCheck || !hostItem.host.trim() || !authModes.includes(hostItem.auth),
                  onClick: () => {
                    setCredProfile(initialProfile);
                    setCredNotice('');
                    setCredOpen(true);
                  },
                }, t('linuxCreate')),
                !hostItem.useSsl ? h('div', { key: 'tls', className: 'rcua-hint' }, t('linuxTls')) : null,
                !hostItem.host.trim() ? h('div', { key: 'host', className: 'rcua-hint' }, fmt(t('valHostRequired'), { index: index + 1 })) : null,
              ]) : null,
              credNotice ? h('div', { key: 'cn', role: 'status', className: 'rcua-banner rcua-banner--ok' }, credNotice) : null,
            ] : [
              h('label', { className: 'rcua-label', htmlFor: `rcua-cred-${uid}` }, t('fieldCredPath')),
              h('input', {
                id: `rcua-cred-${uid}`,
                className: 'rcua-input',
                value: hostItem.credentialPath,
                disabled,
                placeholder: t('fieldCredPlaceholder'),
                spellCheck: false,
                autoComplete: 'off',
                onChange: (e) => onUpdate({ credentialPath: e.target.value, credentialExists: false }),
              }),
              h('span', { id: `rcua-hint-${uid}`, className: 'rcua-hint' }, t(hostItem.credentialPath
                ? (hostItem.credentialExists ? 'credStatusOk' : 'credStatusMissing')
                : 'credStatusSso')),
              credentials.length > 0 ? h('div', { key: 'quick', className: 'rcua-field' }, [
                h('select', {
                  className: 'rcua-select',
                  value: '',
                  disabled,
                  'aria-label': t('credQuickSelect'),
                  onChange: (e) => {
                    if (e.target.value) {
                      onUpdate({ credentialPath: e.target.value, credentialExists: true });
                    }
                  },
                }, [
                  h('option', { key: 'none', value: '' }, t('credQuickNone')),
                  ...credentials.map((c) => h('option', { key: c.credentialPath, value: c.credentialPath }, `${c.profile} (${c.credentialPath})`)),
                ]),
              ]) : null,
              canWinDpapi ? h('div', { key: 'credBtnRow' }, [
                h('button', {
                  type: 'button',
                  className: 'rcua-btn',
                  disabled,
                  onClick: () => {
                    setCredProfile(initialProfile);
                    setCredNotice('');
                    setCredOpen(true);
                  },
                }, t('credCreateToggle')),
              ]) : null,
              credNotice ? h('div', { key: 'cn', role: 'status', className: 'rcua-banner rcua-banner--ok' }, credNotice) : null,
            ]),
          ]),

          credOpen ? h(Portal, { key: 'credBox' }, h('dialog', {
            ref: dialogRef,
            className: 'rcua-root rcua-dialog',
            'aria-labelledby': `rcua-cred-title-${uid}`,
            onCancel: (e) => { e.preventDefault(); requestClose(); },
            onKeyDown: (e) => {
              if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.preventDefault();
              if (e.key === 'Escape') e.stopPropagation();
            },
          }, h('div', { className: 'rcua-details-body' }, [
            h('h3', { key: 'title', id: `rcua-cred-title-${uid}`, className: 'rcua-title' }, t(isLinux ? 'linuxCreate' : 'credCreateToggle')),
            isLinux ? h('span', { key: 'target', className: 'rcua-hint' }, `${hostItem.serverName} · ${hostItem.host}:${hostItem.port} · HTTPS · ${hostItem.auth}`) : null,
            h('div', { key: 'credGrid', className: 'rcua-grid' }, [
              h('div', { key: 'p', className: 'rcua-field' }, [
                h('label', { className: 'rcua-label', htmlFor: `rcua-cp-${uid}` }, t(isLinux ? 'linuxProfile' : 'credProfile')),
                h('input', {
                  id: `rcua-cp-${uid}`,
                  className: 'rcua-input',
                  value: credProfile,
                  disabled: credBusy || confirmDiscard,
                  autoComplete: 'off',
                  maxLength: 64,
                  spellCheck: false,
                  onChange: (e) => { setReplaceProfile(''); setCredProfile(e.target.value); },
                }),
              ]),
              h('div', { key: 'u', className: 'rcua-field' }, [
                h('label', { className: 'rcua-label', htmlFor: `rcua-cu-${uid}` }, t('credUser')),
                h('input', {
                  id: `rcua-cu-${uid}`,
                  className: 'rcua-input',
                  value: credUser,
                  disabled: credBusy || confirmDiscard,
                  placeholder: t(isLinux ? 'linuxUser' : 'credUserPlaceholder'),
                  spellCheck: false,
                  autoComplete: 'off',
                  onChange: (e) => setCredUser(e.target.value),
                }),
              ]),
              h('div', { key: 'pw', className: 'rcua-field rcua-field--full' }, [
                h('label', { className: 'rcua-label', htmlFor: `rcua-cpw-${uid}` }, t('credPassword')),
                h('input', {
                  id: `rcua-cpw-${uid}`,
                  className: 'rcua-input',
                  type: 'password',
                  value: credPassword,
                  disabled: credBusy || confirmDiscard,
                  autoComplete: 'new-password',
                  onChange: (e) => setCredPassword(e.target.value),
                }),
              ]),
            ]),
            existingProfile ? h('label', { key: 'replace', className: 'rcua-check' }, [
              h('input', { key: 'check', type: 'checkbox', disabled: credBusy || confirmDiscard,
                checked: replaceProfile === credProfile.trim(),
                onChange: (e) => setReplaceProfile(e.target.checked ? credProfile.trim() : ''),
              }), fmt(t('linuxReplace'), { profile: credProfile.trim() }),
            ]) : null,
            credError ? h('div', { key: 'ce', role: 'alert', className: 'rcua-banner rcua-banner--error' }, credError) : null,
            confirmDiscard ? h('div', { key: 'confirm', className: 'rcua-card-actions', role: 'alert' }, [
              t('discardCredentials'),
              h('button', { key: 'keep', type: 'button', className: 'rcua-btn', autoFocus: true, onClick: () => setConfirmDiscard(false) }, t('continueEditing')),
              h('button', { key: 'discard', type: 'button', className: 'rcua-btn rcua-btn--danger', onClick: closeCredentials }, t('closeWithoutSaving')),
            ]) : h('div', { key: 'credAct', className: 'rcua-card-actions' }, [
              h('button', { key: 'cancel', type: 'button', className: 'rcua-btn', disabled: credBusy, onClick: requestClose }, t('cancel')),
              h('button', {
                key: 'save',
                type: 'button',
                className: 'rcua-btn rcua-btn--primary',
                disabled: credBusy || (existingProfile && replaceProfile !== credProfile.trim()),
                onClick: handleSaveCredential,
              }, t(isLinux ? (credBusy ? 'savingBtn' : 'saveBtn') : (credBusy ? 'credSavingBtn' : 'credSaveBtn'))),
            ]),
          ]))) : null,

          h('details', { key: 'adv', className: 'rcua-details' }, [
            h('summary', { key: 's' }, t('advancedSummary')),
            h('div', { key: 'b', className: 'rcua-details-body' }, [
              !isLinux ? h('div', { key: 'checks', className: 'rcua-field' }, [
                h('label', { key: 'ca', className: 'rcua-check' }, [
                  h('input', {
                    type: 'checkbox',
                    checked: Boolean(hostItem.skipCaCheck),
                    disabled,
                    onChange: (e) => onUpdate({ skipCaCheck: e.target.checked }),
                  }),
                  h('span', null, t('fieldSkipCa')),
                ]),
                h('label', { key: 'cn', className: 'rcua-check' }, [
                  h('input', {
                    type: 'checkbox',
                    checked: Boolean(hostItem.skipCnCheck),
                    disabled,
                    onChange: (e) => onUpdate({ skipCnCheck: e.target.checked }),
                  }),
                  h('span', null, t('fieldSkipCn')),
                ]),
              ]) : null,
              h('div', { key: 'g', className: 'rcua-grid' }, [
                h('div', { key: 'pipe', className: 'rcua-field' }, [
                  h('label', { className: 'rcua-label', htmlFor: `rcua-pipe-${uid}` }, t('fieldPipePrefix')),
                  h('input', {
                    id: `rcua-pipe-${uid}`,
                    className: 'rcua-input',
                    value: hostItem.pipePrefix,
                    disabled,
                    spellCheck: false,
                    onChange: (e) => onUpdate({ pipePrefix: e.target.value }),
                  }),
                ]),
                h('div', { key: 'task', className: 'rcua-field' }, [
                  h('label', { className: 'rcua-label', htmlFor: `rcua-task-${uid}` }, t('fieldTaskName')),
                  h('input', {
                    id: `rcua-task-${uid}`,
                    className: 'rcua-input',
                    value: hostItem.taskName,
                    disabled,
                    spellCheck: false,
                    onChange: (e) => onUpdate({ taskName: e.target.value }),
                  }),
                ]),
                h('div', { key: 'pol', className: 'rcua-field' }, [
                  h('label', { className: 'rcua-label', htmlFor: `rcua-pol-${uid}` }, t('fieldPolicyPath')),
                  h('input', {
                    id: `rcua-pol-${uid}`,
                    className: 'rcua-input',
                    value: hostItem.policyPath,
                    disabled,
                    spellCheck: false,
                    onChange: (e) => onUpdate({ policyPath: e.target.value }),
                  }),
                ]),
                h('div', { key: 'aud', className: 'rcua-field' }, [
                  h('label', { className: 'rcua-label', htmlFor: `rcua-aud-${uid}` }, t('fieldAuditPath')),
                  h('input', {
                    id: `rcua-aud-${uid}`,
                    className: 'rcua-input',
                    value: hostItem.auditLogPath,
                    disabled,
                    spellCheck: false,
                    onChange: (e) => onUpdate({ auditLogPath: e.target.value }),
                  }),
                ]),
              ]),
              hostItem.resolvedPolicyPath ? h('span', { key: 'paths', className: 'rcua-hint' }, fmt(t('effectivePaths'), {
                policy: hostItem.resolvedPolicyPath,
                audit: hostItem.resolvedAuditLogPath,
              })) : null,
            ]),
          ]),

          h('details', { key: 'policy', className: 'rcua-details' }, [
            h('summary', { key: 's' }, t('policySummary')),
            h('div', { key: 'b', className: 'rcua-details-body' }, [
              h('div', { key: 'top', className: 'rcua-card-head' }, [
                h('span', { className: 'rcua-hint' }, t('policyDefault')),
                h('button', {
                  type: 'button',
                  className: 'rcua-btn',
                  disabled: policyBusy || !String(hostItem.host || '').trim(),
                  onClick: () => handlePolicy('list'),
                }, t('policyRefresh')),
              ]),
              h('div', { key: 'allowed', className: 'rcua-policy-list' }, [
                h('span', { className: 'rcua-label' }, `${t('policyAlwaysAllowed')} (${alwaysAllowed.length})`),
                alwaysAllowed.length === 0
                  ? h('span', { className: 'rcua-hint' }, t('policyNone'))
                  : alwaysAllowed.map((app) => h('div', { key: `a:${app}`, className: 'rcua-policy-row' }, [
                    h('span', null, app),
                    h('button', {
                      type: 'button',
                      className: 'rcua-btn rcua-btn--danger',
                      disabled: policyBusy,
                      onClick: () => handlePolicy('revoke', app),
                    }, t('policyRevoke')),
                  ])),
              ]),
              h('div', { key: 'denied', className: 'rcua-policy-list' }, [
                h('span', { className: 'rcua-label' }, `${t('policyAlwaysDenied')} (${alwaysDenied.length})`),
                alwaysDenied.length === 0
                  ? h('span', { className: 'rcua-hint' }, t('policyNone'))
                  : alwaysDenied.map((app) => h('div', { key: `d:${app}`, className: 'rcua-policy-row' }, [
                    h('span', null, app),
                    h('button', {
                      type: 'button',
                      className: 'rcua-btn',
                      disabled: policyBusy,
                      onClick: () => handlePolicy('revoke', app),
                    }, t('policyRevoke')),
                  ])),
              ]),
            ]),
          ]),

          h('details', { key: 'install', className: 'rcua-details' }, [
            h('summary', { key: 's' }, t('installSummary')),
            h('div', { key: 'b', className: 'rcua-details-body' }, [
              h('span', { key: 'h', className: 'rcua-hint' }, t('installHint')),
              h('div', { key: 'box', className: 'rcua-codebox' }, [
                h('pre', { key: 'cmd', className: 'rcua-code' }, installCmd),
                h('button', {
                  key: 'copy',
                  type: 'button',
                  className: 'rcua-btn',
                  onClick: handleCopyInstall,
                }, copied ? t('copiedBtn') : t('copyBtn')),
              ]),
            ]),
          ]),
        ]) : null,
      ]);
    }

    function RemoteCuaSettings(props) {
      const { t, embedded = false } = props;
      const Portal = props.useDocumentPortal?.() ?? React.Fragment;
      const [expanded, setExpanded] = React.useState(Boolean(embedded));
      const [loading, setLoading] = React.useState(true);
      const [saving, setSaving] = React.useState(false);
      const [loadError, setLoadError] = React.useState('');
      const [actionError, setActionError] = React.useState('');
      const [notice, setNotice] = React.useState('');

      const [serverMeta, setServerMeta] = React.useState({
        canEdit: true,
        platform: 'win32',
        version: '',
      });
      const [savedDraft, setSavedDraft] = React.useState(null);
      const [draft, setDraft] = React.useState(null);
      const [credentials, setCredentials] = React.useState([]);
      const [policies, setPolicies] = React.useState({});
      const [ramSessions, setRamSessions] = React.useState({});
      const [nowMs, setNowMs] = React.useState(() => Date.now());
      const [editingUids, setEditingUids] = React.useState(() => new Set());
      const [testResults, setTestResults] = React.useState({});

      const mountedRef = React.useRef(true);
      React.useEffect(() => {
        mountedRef.current = true;
        return () => {
          mountedRef.current = false;
        };
      }, []);

      const hasActiveRam = React.useMemo(
        () => Object.values(ramSessions).some((s) => s?.active && s.expiresAt > nowMs),
        [ramSessions, nowMs]
      );

      React.useEffect(() => {
        if (!hasActiveRam) return undefined;
        const id = setInterval(() => setNowMs(Date.now()), 15000);
        return () => clearInterval(id);
      }, [hasActiveRam]);

      const applyStateData = React.useCallback((data) => {
        const cloned = cloneDraft(data.config);
        setSavedDraft(cloned);
        setDraft(cloneDraft(data.config));
        setCredentials(Array.isArray(data.credentials) ? data.credentials : []);
        setPolicies(data.policies && typeof data.policies === 'object' ? data.policies : {});
        setRamSessions(data.ramSessions && typeof data.ramSessions === 'object' ? data.ramSessions : {});
        setNowMs(Date.now());
        setServerMeta({
          canEdit: Boolean(data.canEdit),
          canSaveCredential: Boolean(data.canSaveCredential),
          platform: data.platform || 'win32',
          version: data.version || '',
        });
      }, []);

      const loadState = React.useCallback(async (retries = 0) => {
        setLoading(true);
        setLoadError('');
        try {
          const data = await callApi('state');
          if (!mountedRef.current) return;
          applyStateData(data);
        } catch (err) {
          if (retries > 0 && err?.status === 404) {
            await new Promise((r) => setTimeout(r, 250));
            if (mountedRef.current) {
              return loadState(retries - 1);
            }
            return;
          }
          if (!mountedRef.current) return;
          setLoadError(err.message);
        } finally {
          if (mountedRef.current) setLoading(false);
        }
      }, [applyStateData]);

      React.useEffect(() => {
        loadState();
      }, [loadState]);

      const dirty = React.useMemo(() => {
        if (!draft || !savedDraft) return false;
        return serializeDraftForCompare(draft) !== serializeDraftForCompare(savedDraft);
      }, [draft, savedDraft]);

      const handleToggleTrigger = () => {
        setExpanded((prev) => {
          const next = !prev;
          if (next && !dirty) {
            loadState();
          }
          return next;
        });
      };

      const handleAddHost = () => {
        setDraft((prev) => {
          if (!prev) return prev;
          const nextHost = createEmptyHost(prev.hosts, isLinux);
          setEditingUids((uids) => new Set(uids).add(nextHost._uid));
          return { ...prev, hosts: [...prev.hosts, nextHost] };
        });
        setActionError('');
        setNotice('');
      };

      const handleUpdateHost = (uid, patch) => {
        setDraft((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            hosts: prev.hosts.map((item) => (item._uid === uid ? { ...item, ...patch } : item)),
          };
        });
        setActionError('');
      };

      const handleRemoveHost = (uid) => {
        setDraft((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            hosts: prev.hosts.filter((item) => item._uid !== uid),
          };
        });
        setEditingUids((prev) => {
          const next = new Set(prev);
          next.delete(uid);
          return next;
        });
        setActionError('');
        setNotice('');
      };

      const handleTestHost = async (hostItem) => {
        const uid = hostItem._uid;
        setTestResults((prev) => ({
          ...prev,
          [uid]: { busy: true, result: prev[uid]?.result, error: '' },
        }));
        try {
          const res = await callApi('testHost', { hostConfig: stripUiFieldsForHost(hostItem) });
          if (!mountedRef.current) return;
          setTestResults((prev) => ({
            ...prev,
            [uid]: { busy: false, result: res.status, error: '' },
          }));
          if (res.ramSession) {
            setNowMs(Date.now());
            setRamSessions((prev) => ({ ...prev, [hostItem.serverName]: res.ramSession }));
          }
        } catch (err) {
          if (!mountedRef.current) return;
          setTestResults((prev) => ({
            ...prev,
            [uid]: { busy: false, result: null, error: err.message },
          }));
        }
      };

      const handleOpenRamSession = async (hostItem, { userName, password, ttlMinutes }) => {
        const uid = hostItem._uid;
        const res = await callApi('openRamSession', {
          hostConfig: stripUiFieldsForHost(hostItem),
          userName,
          password,
          ttlMinutes,
        });
        if (!mountedRef.current) return res;
        setNowMs(Date.now());
        if (res.ramSession) {
          setRamSessions((prev) => ({ ...prev, [hostItem.serverName]: res.ramSession }));
        }
        if (res.status) {
          setTestResults((prev) => ({
            ...prev,
            [uid]: { busy: false, result: res.status, error: '' },
          }));
        }
        return res;
      };

      const handleCloseRamSession = async (hostItem) => {
        const uid = hostItem._uid;
        const res = await callApi('closeRamSession', { serverName: hostItem.serverName });
        if (!mountedRef.current) return res;
        setNowMs(Date.now());
        if (res.ramSession) {
          setRamSessions((prev) => ({ ...prev, [hostItem.serverName]: res.ramSession }));
        }
        setTestResults((prev) => {
          if (!prev[uid]) return prev;
          const next = { ...prev };
          delete next[uid];
          return next;
        });
        return res;
      };

      const handlePolicyAction = async (hostItem, policyAction, appName) => {
        setActionError('');
        try {
          const res = await callApi('policyAction', {
            hostConfig: stripUiFieldsForHost(hostItem),
            policyAction,
            appName,
          });
          if (!mountedRef.current) return;
          setPolicies((prev) => ({
            ...prev,
            [hostItem.serverName]: res.policy,
          }));
          if (policyAction === 'revoke' && appName) {
            setNotice(fmt(t('policyRevoked'), { app: appName }));
          }
        } catch (err) {
          if (!mountedRef.current) return;
          setActionError(err.message);
        }
      };

      const handleSave = async (event) => {
        if (event) event.preventDefault();
        if (!draft) return;
        const validationError = validateDraft(draft, t, isLinux);
        if (validationError) {
          setActionError(validationError);
          setNotice('');
          return;
        }
        setSaving(true);
        setActionError('');
        setNotice('');
        try {
          await callApi('saveConfig', {
            hosts: draft.hosts.map(stripUiFieldsForHost),
            global: {
              toolLoading: draft.global.toolLoading,
              startupTimeoutMs: Number(draft.global.startupTimeoutMs),
              toolCallTimeoutMs: Number(draft.global.toolCallTimeoutMs),
              failOnStartupError: Boolean(draft.global.failOnStartupError),
            },
          });
          if (!mountedRef.current) return;
          await loadState(3);
          if (!mountedRef.current) return;
          setNotice(t('savedNotice'));
        } catch (err) {
          if (!mountedRef.current) return;
          setActionError(err.message);
        } finally {
          if (mountedRef.current) setSaving(false);
        }
      };

      const handleDiscard = () => {
        if (!savedDraft) return;
        setDraft(cloneDraft(savedDraft));
        setActionError('');
        setNotice('');
      };

      const summaryText = formatConnectionSummary(savedDraft?.hosts || draft?.hosts || [], t);
      const readOnly = !serverMeta.canEdit;
      const canWinDpapi = serverMeta.platform === 'win32';
      const isLinux = serverMeta.platform === 'linux';
      const panelVisible = embedded || expanded;

      const panelContent = panelVisible ? h('form', {
        key: 'panel',
        className: `rcua-panel ${embedded ? 'rcua-panel--embedded' : ''}`,
        onSubmit: handleSave,
      }, [
        h('div', { key: 'head', className: 'rcua-head' }, [
          h('div', { key: 'copy', className: 'rcua-head-copy' }, [
            h('h3', { key: 'title', className: 'rcua-title' }, t('title')),
            h('p', { key: 'sub', className: 'rcua-subtitle' }, t(isLinux ? 'linuxSubtitle' : 'subtitle')),
          ]),
          h('button', {
            key: 'add',
            type: 'button',
            className: 'rcua-btn',
            disabled: loading || saving || readOnly,
            onClick: handleAddHost,
          }, t('addHost')),
        ]),

        !canWinDpapi && !isLinux
          ? h('div', { key: 'winOnly', className: 'rcua-banner rcua-banner--warn' }, fmt(t('winOnlyNotice'), { platform: serverMeta.platform }))
          : null,

        !loading && readOnly
          ? h('div', { key: 'ro', className: 'rcua-banner rcua-banner--warn' }, t('readOnlyNotice'))
          : null,

        loadError
          ? h('div', { key: 'loadErr', className: 'rcua-banner rcua-banner--error' }, [
            h('span', { key: 'msg' }, fmt(t('loadError'), { error: loadError })),
            ' ',
            h('button', { key: 'retry', type: 'button', className: 'rcua-btn', onClick: () => loadState() }, t('retry')),
          ])
          : null,

        loading && !draft
          ? h('div', { key: 'loading', className: 'rcua-hint' }, t('loading'))
          : null,

        draft && draft.hosts.length === 0
          ? h('div', { key: 'empty', className: 'rcua-empty' }, [
            h('strong', { key: 't' }, t('emptyTitle')),
            h('span', { key: 'h', className: 'rcua-hint' }, t('emptyHint')),
            h('button', {
              key: 'btn',
              type: 'button',
              className: 'rcua-btn rcua-btn--primary',
              disabled: saving || readOnly,
              onClick: handleAddHost,
            }, t('addHost')),
          ])
          : null,

        draft && draft.hosts.length > 0
          ? h('div', { key: 'hosts', className: 'rcua-hosts' }, draft.hosts.map((hostItem, idx) => {
            const cleanItem = stripUiFieldsForHost(hostItem);
            const isSavedRamHost = isLinux && cleanItem.credentialPath === 'ram' && Boolean(
              savedDraft?.hosts?.some((saved) => {
                const s = stripUiFieldsForHost(saved);
                return s.credentialPath === 'ram'
                  && s.serverName === cleanItem.serverName
                  && s.host === cleanItem.host
                  && s.port === cleanItem.port
                  && s.useSsl === cleanItem.useSsl
                  && s.auth === cleanItem.auth;
              })
            );
            return h(HostCard, {
              key: hostItem._uid,
              hostItem,
              index: idx,
              isEditing: editingUids.has(hostItem._uid),
              disabled: saving || readOnly,
              canWinDpapi,
              isLinux,
              canSaveCredential: serverMeta.canSaveCredential,
              isSavedRamHost,
              ramSession: ramSessions[hostItem.serverName],
              nowMs,
              Portal,
              credentials,
              policy: policies[hostItem.serverName],
              testState: testResults[hostItem._uid],
              t,
              onToggleEdit: () => setEditingUids((prev) => {
                const next = new Set(prev);
                if (next.has(hostItem._uid)) next.delete(hostItem._uid);
                else next.add(hostItem._uid);
                return next;
              }),
              onUpdate: (patch) => handleUpdateHost(hostItem._uid, patch),
              onRemove: () => handleRemoveHost(hostItem._uid),
              onTest: () => handleTestHost(hostItem),
              onCredentialSaved: (item) => setCredentials((prev) => {
                const filtered = prev.filter((x) => x.credentialPath !== item.credentialPath);
                return [...filtered, item].sort((a, b) => a.profile.localeCompare(b.profile));
              }),
              onPolicyAction: handlePolicyAction,
              onOpenRamSession: handleOpenRamSession,
              onCloseRamSession: handleCloseRamSession,
            });
          }))
          : null,

        draft ? h('details', { key: 'global', className: 'rcua-details' }, [
          h('summary', { key: 's' }, t('globalSummary')),
          h('div', { key: 'b', className: 'rcua-details-body' }, [
            h('div', { key: 'grid', className: 'rcua-grid' }, [
              h('div', { key: 'tl', className: 'rcua-field rcua-field--full' }, [
                h('label', { className: 'rcua-label', htmlFor: 'rcua-tool-loading' }, t('fieldToolLoading')),
                h('select', {
                  id: 'rcua-tool-loading',
                  className: 'rcua-select',
                  value: draft.global.toolLoading,
                  disabled: saving || readOnly,
                  onChange: (e) => setDraft((prev) => ({
                    ...prev,
                    global: { ...prev.global, toolLoading: e.target.value },
                  })),
                }, [
                  h('option', { key: 'eager', value: 'eager' }, t('toolLoadingEager')),
                  h('option', { key: 'on-demand', value: 'on-demand' }, t('toolLoadingOnDemand')),
                ]),
              ]),
              h('div', { key: 'st', className: 'rcua-field' }, [
                h('label', { className: 'rcua-label', htmlFor: 'rcua-startup-timeout' }, t('fieldStartupTimeout')),
                h('input', {
                  id: 'rcua-startup-timeout',
                  className: 'rcua-input',
                  type: 'number',
                  min: 1000,
                  max: 300000,
                  value: draft.global.startupTimeoutMs,
                  disabled: saving || readOnly,
                  onChange: (e) => setDraft((prev) => ({
                    ...prev,
                    global: {
                      ...prev.global,
                      startupTimeoutMs: e.target.value === '' ? '' : Number(e.target.value),
                    },
                  })),
                }),
              ]),
              h('div', { key: 'tt', className: 'rcua-field' }, [
                h('label', { className: 'rcua-label', htmlFor: 'rcua-tool-timeout' }, t('fieldToolTimeout')),
                h('input', {
                  id: 'rcua-tool-timeout',
                  className: 'rcua-input',
                  type: 'number',
                  min: 5000,
                  max: 900000,
                  value: draft.global.toolCallTimeoutMs,
                  disabled: saving || readOnly,
                  onChange: (e) => setDraft((prev) => ({
                    ...prev,
                    global: {
                      ...prev.global,
                      toolCallTimeoutMs: e.target.value === '' ? '' : Number(e.target.value),
                    },
                  })),
                }),
              ]),
            ]),
            h('label', { key: 'fail', className: 'rcua-check' }, [
              h('input', {
                type: 'checkbox',
                checked: Boolean(draft.global.failOnStartupError),
                disabled: saving || readOnly,
                onChange: (e) => setDraft((prev) => ({
                  ...prev,
                  global: { ...prev.global, failOnStartupError: e.target.checked },
                })),
              }),
              h('span', null, t('fieldFailOnStartup')),
            ]),
          ]),
        ]) : null,

        actionError ? h('div', { key: 'actErr', className: 'rcua-banner rcua-banner--error', role: 'alert' }, actionError) : null,
        notice ? h('div', { key: 'notice', className: 'rcua-banner rcua-banner--ok' }, notice) : null,

        draft ? h('div', { key: 'footer', className: 'rcua-footer' }, [
          h('span', { key: 'dirty', className: 'rcua-hint' }, dirty
            ? t('unsavedHint')
            : (serverMeta.version ? `v${serverMeta.version}` : '')),
          h('div', { key: 'btns', className: 'rcua-footer-actions' }, [
            dirty ? h('button', {
              key: 'discard',
              type: 'button',
              className: 'rcua-btn',
              disabled: saving,
              onClick: handleDiscard,
            }, t('discardBtn')) : null,
            h('button', {
              key: 'save',
              type: 'submit',
              className: 'rcua-btn rcua-btn--primary',
              disabled: saving || readOnly || !dirty,
            }, saving ? t('savingBtn') : t('saveBtn')),
          ]),
        ]) : null,
      ]) : null;

      return h('div', { className: 'rcua-root' }, [
        h('style', { key: 'css' }, CSS),
        !embedded ? h('button', {
          key: 'trigger',
          type: 'button',
          className: 'rcua-trigger',
          'aria-expanded': expanded,
          title: t('title'),
          onClick: handleToggleTrigger,
        }, [
          h('span', { key: 'ic', className: 'rcua-trigger-icon' }, h(RemoteDesktopIcon)),
          h('span', { key: 'lbl', className: 'rcua-trigger-label' }, t('title')),
          h('span', { key: 'st', className: 'rcua-trigger-status' }, summaryText),
          h('span', { key: 'chv', className: 'rcua-trigger-chevron', 'aria-hidden': true }, expanded ? '▾' : '▸'),
        ]) : null,
        panelContent,
      ]);
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { ru, en }), 'remote-cua-win: locale');
      const t = ctx.locale.bind(NS);

      ctx.effect(
        () => ctx.slots.inject('settings.connections.item', () => ctx.slots.register({
          name: 'settings.connections.item',
          id: 'remote-cua-win',
          order: 20,
          label: () => t('title'),
          locale: NS,
        }, (props) => h(RemoteCuaSettings, { t, embedded: false, useDocumentPortal: props?.useDocumentPortal }))),
        'remote-cua-win: settings.connections.item'
      );

      ctx.effect(
        () => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: PKG_ID,
          locale: NS,
        }, (props) => (props?.view === 'summary'
          ? t('summary')
          : h(RemoteCuaSettings, { t, embedded: true, useDocumentPortal: props?.useDocumentPortal })))),
        'remote-cua-win: plugins.bundle.config'
      );
    }

    return {
      inject: ['slots', 'locale'],
      apply,
    };
  },
});
