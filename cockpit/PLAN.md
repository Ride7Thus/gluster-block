# План: cockpit-gluster-block

Ветка `cockpit-plugin` (от master 0.5.33). Модуль Cockpit для управления
gluster-block, отдельный RPM-пакет `cockpit-gluster-block`.

Статус: апрув получен 2026-11-26. Готово: этапы 0–3 (§8, отметки «готово»),
следующий шаг — точка ревью UI этапа 3.

## 0. Термины

| В задаче | В gluster-block | Команда CLI |
|---|---|---|
| volume (создать/удалить/ресайз) | блок `<volname>/<blockname>` | `create`, `delete`, `modify ... size` |
| volume (статус хостов, maintenance) | block hosting volume `<volname>` | `hosts <volname>`, `hosts ... maintenance` |
| вес path'а | ALUA-группа LUN на хосте: `ao` (prio path) / `ano` | `modify ... prio-path`, `hosts ... rebalance` |

Сейчас «вес» бинарный: у каждого блока ровно один prio-хост (AO), остальные
ANO. Числового веса нет и в этой ветке не будет (В3). Идея веса хоста для
rebalance записана в BACKLOG.md.

## 1. Архитектура

```
Браузер ── cockpit-ws ── cockpit-bridge ─┐ cockpit.http({unix: ...})
                                          ▼
k8s оператор / CSI ──HTTPS (mTLS/токен)──> gluster-block-apid ── unix socket (RPC GLUSTER_BLOCK_CLI) ──> gluster-blockd
curl, скрипты ───────────────────────────┘   (каждый узел)                                                │ RPC 24010
gluster-block CLI ──────────── unix socket (как сейчас) ─────────────────────────────────────────────> │
                                                                                         gluster-blockd других хостов
```

- Между клиентами и демоном стоит новый сервис **`gluster-block-apid`**
  (§1a), это HTTP-мост к RPC. Cockpit-плагин работает только через него, без
  `cockpit.spawn` и shell.
- Плагин — только UI. Вся логика (проверки, async, rollback) остаётся в
  gluster-blockd.
- Плагин открывается на **любом** узле кластера и управляет всеми хостами
  томов через локальный apid → локальный демон. Мультихостовый Cockpit (ssh)
  не нужен.
- Список block hosting volumes: `GET /api/v1/volumes` (§1a).
- Автообновление: 10 с (настраивается), пауза при скрытой вкладке.

## 1a. gluster-block-apid: HTTP API

### Почему отдельный сервис, а не HTTP внутри gluster-blockd

- Демон остаётся маленьким: TLS, аутентификация и HTTP-парсер не попадают в
  процесс, который правит LIO и метаданные. Падение или рестарт apid не
  трогает демон (а демон и так не в I/O-пути).
- apid можно не ставить или не открывать наружу: по умолчанию слушает только
  unix socket.
- Демон уже отдаёт готовый JSON (`json_resp`), а CLI — тонкий клиент
  RPC `GLUSTER_BLOCK_CLI` через `clntunix_create`. apid делает то же самое:
  переиспользует rpcgen-стабы (`block_clnt.c`) и общий код CLI вынесем в
  `libgbclient` (внутренняя статическая библиотека). Новый RPC не нужен.

### Реализация

- C, **libmicrohttpd** (есть в EL8/EL9 и Debian/Ubuntu) + json-c + GnuTLS
  (через libmicrohttpd). Пул потоков, таймаут запроса к демону
  (`GB_CLI_TIMEOUT`).
  Go или Python отпадают: для Go нет нормального ONC RPC/XDR, а Python
  вернул бы нас к вызову CLI через shell.
- Слушает:
  - `unix:/run/gluster-block/api.sock` (по умолчанию, `0600 root:root`, В9)
    — для Cockpit (bridge с superuser) и локальных скриптов root, без
    дополнительной аутентификации;
  - `tcp` (выключено по умолчанию) — только TLS; аутентификация (В11)
    по клиентскому сертификату (mTLS, для оператора) **и** по bearer-токену
    (для скриптов) из файла `/etc/gluster-block/api-tokens` (`0600`, хэши,
    роль `admin`/`read`). Для mTLS роль задаёт сопоставление CN → роль в том
    же файле.
- Настройки в `/etc/sysconfig/gluster-block-apid` (по образцу gluster-blockd):
  `GB_API_LISTEN`, `GB_API_TLS_CERT/KEY/CA`, `GB_API_TOKENS_FILE`.
- systemd `gluster-block-apid.service` (`After/Wants=gluster-blockd`), может
  стартовать через socket activation. Логи в `/var/log/gluster-block/apid.log`,
  аудит: кто (CN сертификата / имя токена) и какую мутирующую операцию вызвал.
- Подпакет `gluster-block-api` из **этого же** дерева (autotools, тот же spec),
  ему нужны rpc-стабы. Cockpit-плагин требует `gluster-block-api`.

### API v1 (OpenAPI в `docs/api/openapi.yaml`)

| Метод и путь | Команда |
|---|---|
| `GET /api/v1/volumes` | список gluster-томов + признак block hosting |
| `GET /api/v1/volumes/{vol}/blocks` | `list` (+ `info` с `?detail=1`) |
| `POST /api/v1/volumes/{vol}/blocks` | `create` → `202` + operation |
| `GET /api/v1/volumes/{vol}/blocks/{blk}` | `info` |
| `PATCH /api/v1/volumes/{vol}/blocks/{blk}` | `modify` size → `202` / auth / `prio_path` |
| `DELETE /api/v1/volumes/{vol}/blocks/{blk}` | `delete` (`?unlink_storage=`, `?force=`) |
| `GET /api/v1/volumes/{vol}/hosts[/{host}]` | `hosts` |
| `POST /api/v1/volumes/{vol}/rebalance` | `rebalance` (`dry_run`) → `202` |
| `POST /api/v1/volumes/{vol}/hosts/{host}/maintenance` | `maintenance start\|stop` → `202` |
| `GET /api/v1/volumes/{vol}/operations[/{id}]` | `status` |
| `GET /api/v1/volumes/{vol}/hosts/{host}/metrics` | `BLOCK_HOST_METRICS` (§4) |
| `GET /api/v1/version`, `/healthz` | версия apid, демона, capabilities |

- Асинхронные операции: `202 Accepted` + `Location: .../operations/{id}`; клиент
  опрашивает. Позже можно добавить `GET .../operations/{id}?wait=30`
  (long-poll).
- Запросы с подтверждением (`GB_CONFIRM_REQUIRED`): `409` с текстом демона и
  `confirm_token`; клиент повторяет запрос с `"confirm": true` (аналог `--yes`).
- Ошибки: `{"error": {"code", "message", "hosts": [...]}}`, HTTP-коды:
  `400/404/409/423` (том занят `meta.lock`) `/502` (хост не отвечает).
- **Идемпотентность для оператора/CSI**: create с тем же именем и
  параметрами → `200` с существующим блоком, с другими → `409`; delete
  отсутствующего → `204`. Необязательный заголовок `Idempotency-Key`.
- Схема ответа: свой стабильный JSON v1 (lowercase-ключи, числа, размеры в
  байтах). Его собирает apid из JSON демона. Так CLI-формат (`READ-MB`,
  строки) может меняться, а API нет (В10). Преобразование покрыто тестами на
  фикстурах JSON демона (§7.3).

### Для k8s

Этот API закрывает контроллерную часть CSI: CreateVolume / DeleteVolume /
ControllerExpandVolume / GetCapacity / ListVolumes. Оператор (или CSI
controller) получает список endpoint'ов apid (любой узел, координацию
делает демон) или VIP. Узловая часть (iSCSI login + multipath на k8s-нодах) —
забота CSI node plugin, не API. Сам оператор/CSI-драйвер — **не в этой
ветке**, отметить в BACKLOG.

### Технологии плагина (В1)

**React + PatternFly 5**, сборка esbuild по образцу
`cockpit-project/starter-kit` (так сделаны cockpit-podman,
cockpit-machines). Интерфейс на английском и русском (В7): gettext `po/`,
`cockpit.gettext`.

- Сборка JS только в CI / `make dist`; в RPM идёт готовый `dist/`, `rpmbuild`
  не требует node и сети (spec как у cockpit-podman: `Source0` = tarball с dist).
- Пакет `noarch`, файлы в `/usr/share/cockpit/gluster-block/`
  (`manifest.json`, `index.html`, `index.js`, `index.css`, `po.*.js`).

## 2. Размещение в репозитории

```
cockpit/
  PLAN.md                       этот файл (удалю/перенесу в BACKLOG по готовности)
  package.json, build.js        esbuild, eslint
  Makefile                      dist, rpm, devel-install (~/.local/share/cockpit)
  cockpit-gluster-block.spec.in
  src/
    manifest.json               меню "Storage" → "Gluster Block"
    index.html, app.jsx
    api.js                      клиент HTTP API v1 (cockpit.http, unix socket), ошибки, 202/409
    volumes.jsx, blocks.jsx, hosts.jsx, operations.jsx, metrics.jsx
    dialogs/ create, delete, resize, prio-path, maintenance, confirm
    prom.js                     парсер Prometheus text format (для метрик)
  test/                         unit-тесты api.js/prom.js на JSON-фикстурах
  test/mock-apid/               mock API v1 со сценариями для ручной проверки (§7.6)
  test/devel/                   dev-shim cockpit.js, Dockerfile стенда уровня 2
  po/                           переводы (en, ru)
```

- Версия пакета = версия gluster-block из `version-gen.sh` (тот же тег).
- `Requires: cockpit-bridge >= 264` (EL8.8+, EL9), `gluster-block-api >=
  <версия этой ветки>`.
- apid и `libgbclient` (§1a) лежат в дереве gluster-block (`api/`, `rpc/`),
  а не в `cockpit/`.
- `extras/make_rpms.sh` собирает и этот RPM; CI `rpm-build.yml` — новый шаг
  (node + `make dist` + rpmbuild).
- Только EL (В6): `gluster-block-api` и `cockpit-gluster-block` собираются как
  RPM. В Debian-пакете gluster-block apid пока не ставится, отметка в BACKLOG.

## 3. Функции UI

Главная страница: список block hosting volumes (имя, тип gluster-тома,
блоков, хостов, хосты в maintenance, проблемы, бейдж HEALTHY). Клик → страница
тома с вкладками.

### 3.1 Блоки: создать / удалить (п.1)

- Таблица: имя, размер, HA, хосты, prio-хост, состояние по хостам
  (`info --json`: CONFIGURED / *FAIL), GBID.
- **Создать**: диалог — имя, размер, хосты (мультивыбор из пиров gluster +
  хосты тома), HA (по числу хостов), `prealloc` (для dispersed принудительно
  `full`, как требует README), `ring-buffer`, `block-size`, `io-timeout`,
  auth (CHAP). Проверка имени/размера до отправки.
- `GB_CONFIRM_REQUIRED` (например thin на dispersed): показать текст демона и
  кнопку «Продолжить» → повтор с `--yes`.
- **Статус исполнения**: create асинхронный — ответ `IN-PROGRESS` + id
  операции; плагин опрашивает `status <vol> <id> --json` (1–2 с) и показывает
  фазу/шаг/прогресс в диалоге и в списке операций; диалог можно закрыть,
  операция видна во вкладке «Операции».
- **Удалить**: подтверждение вводом имени блока, опции `unlink-storage`,
  `force`. Delete становится асинхронным в демоне (В4, §6 п.3a): API отвечает
  `202` + операция, плагин показывает прогресс по хостам, как у create.

### 3.2 Изменить размер (п.2)

- Диалог: новый размер (единицы KiB…TiB), уменьшение только с `force` и явным
  предупреждением о потере данных (демон уже требует `force`).
- Асинхронно, прогресс через `status` (как create). После успеха — подсказка
  для инициатора (`iscsiadm -m node -R`, `multipathd resize map`).

### 3.3 Статус хостов тома (п.3)

- Вкладка «Хосты»: `hosts <vol> --json` — STATE (ONLINE / MAINTENANCE /
  ENTERING / LEAVING / DOWN / old-version), BLOCKS, LOADED, ENABLED, PRIO,
  версии демона, tcmu-runner, gluster-block-target, PROBLEMS.
- Раскрытие строки: `hosts <vol> <host> --json` — по каждому блоку бэкстор,
  TPG и enabled, ALUA, сессии инициаторов, SCSI-CMDS, READ/WRITE-MB.

### 3.4 Веса path'ов (п.4, п.6)

- Матрица «блок × хост» для тома: ячейка = AO (prio) / ANO / disabled /
  нет пути, с расхождением между метаданными (`PRIOPATH`) и configfs.
- Итог по хосту: число prio-путей (счётчики `prio.info`) и отклонение от
  равномерного.
- **Задать**: в ячейке или в диалоге блока — «сделать prio-путём»
  → `modify <vol>/<blk> prio-path <host> [force]` (с объяснением force при
  недоступных хостах).
- **Rebalance** тома: сначала `rebalance dry-run --json` — показать план
  перемещений, затем запуск с прогрессом через `status`.
- Числовых весов нет (В3, идея в BACKLOG).

### 3.5 Maintenance (п.5)

- В строке хоста: «Вывести в maintenance» / «Вернуть».
- Start: сначала без `force`; при отказе показать причины демона (последний
  рабочий путь, хост недоступен, занятые LUN/инициаторы по таймауту).
  `force` — отдельная кнопка с перечнем того, что пропускается
  (`GB_CONFIRM_REQUIRED` → `--yes`).
- Stop: опции `force`, `rebalance`; показать блоки с ошибками на хосте.
- Прогресс (ENTERING: перенос prio → ожидание простоя I/O → disable TPG) через
  `status`.

### 3.6 Операции

- Вкладка: `status <vol> --json` — текущая и последние операции
  (тип, начало, фаза, шаг, прогресс, результат, ошибка).

## 4. Метрики tcmu-runner по хостам (п.7)

Как сейчас в форке tcmu-runner (`feature/metrics`): поток-экспортёр пишет
`tcmu_runner.prom` (Prometheus text, атомарно через `.tmp` + rename) каждые
`metrics_interval` с; путь — `metrics_file` в `/etc/tcmu/tcmu.conf`; читает
node_exporter textfile collector. Плюс `lio-stats.sh` (timer) → `lio.prom`.
HTTP в tcmu-runner нет.

Файл лежит **на каждом хосте**, плагин работает на одном. Решение (В2):

**Через gluster-blockd.** Новая удалённая процедура
`BLOCK_HOST_METRICS` (новая, существующие структуры не трогаем) + capability
`host_metrics`. Хост читает свои `.prom` (пути: из `tcmu.conf`
`metrics_file`, `GB_METRICS_FILE`, опционально `lio.prom`), отдаёт текст,
отфильтрованный по блокам тома. CLI:
`gluster-block hosts <vol> [<host>] metrics [--json]`, API:
`GET .../hosts/{host}/metrics`. Работает через уже открытый порт 24010, без
node_exporter и ssh; хост без процедуры → `old-version`, без файла →
«метрики выключены».

Отклонено: читать node_exporter каждого хоста (`:9100`) — нужен node_exporter
везде и доступ к порту с узла с Cockpit.

UI (вкладка «Метрики», выбор хост / блок):
- по хосту и блоку: IOPS и MB/s read/write (дельта `tcmu_commands_total`,
  `tcmu_bytes_total` между опросами), латентность p50/p99 из дельты
  гистограммы `tcmu_command_duration_seconds`, inflight,
  ошибки по статусам (`hardware_error`, `read/write_error`, `timeout`),
  `tcmu_glfs_errors_total` по op/errno, `tcmu_in_recovery`, lock state,
  `tcmu_alua_access_state`, `tcmu_cmd_timed_out_total`, `tcmu_conn_lost_total`;
- свежесть: `tcmu_metrics_timestamp_seconds` (предупреждение, если старше
  3 интервалов), версия tcmu-runner;
- спарклайны за время открытой страницы (история только в браузере,
  долговременная — в Prometheus/Grafana, ссылку можно задать в настройках).

## 5. Собственные метрики gluster-blockd (п.8)

Та же схема, что в tcmu-runner: отдельный поток-экспортёр,
счётчики — атомарные инкременты, запись `<file>.tmp` + rename, удаление файла
при остановке, ошибки экспорта не фатальны. Настройки в
`/etc/sysconfig/gluster-blockd`:

```
#GB_METRICS_FILE="/var/lib/node_exporter/textfile_collector/gluster_block.prom"
#GB_METRICS_INTERVAL=15
```

Пусто — экспорт выключен. Метки: `volume`, `block` (+ `instance` от Prometheus).

### 5.1 Экспортёр и демон

| Метрика | Тип | Смысл |
|---|---|---|
| `gluster_block_info{version}` | gauge | 1, версия демона |
| `gluster_block_start_time_seconds` | gauge | время старта (рестарты) |
| `gluster_block_metrics_timestamp_seconds` | gauge | время записи файла |
| `gluster_block_metrics_write_errors_total` | counter | ошибки записи файла |
| `gluster_block_service_up{service}` | gauge | tcmu-runner, gluster-block-target, rpcbind, glusterd |

### 5.2 RPC и операции

| Метрика | Тип | Смысл |
|---|---|---|
| `gluster_block_requests_total{op,source,result}` | counter | запросы: `source`=cli/remote, `result`=ok/fail/confirm |
| `gluster_block_request_duration_seconds{op,source}` | histogram | длительность обработки |
| `gluster_block_remote_calls_total{peer,result}` | counter | вызовы других хостов: ok/fail/timeout/unreachable |
| `gluster_block_operations_running{op}` | gauge | идущие async-операции (create, modify_size, rebalance, maintenance) |
| `gluster_block_operations_total{op,result}` | counter | завершённые async-операции |
| `gluster_block_operation_duration_seconds{op}` | histogram | длительность async-операций |
| `gluster_block_targetcli_runs_total{result}` | counter | запуски targetcli |
| `gluster_block_targetcli_duration_seconds` | histogram | самое медленное место настройки LIO |

### 5.3 Метаданные и gluster

| Метрика | Тип | Смысл |
|---|---|---|
| `gluster_block_meta_lock_wait_seconds{volume}` | histogram | ожидание `meta.lock` (конкуренция узлов) |
| `gluster_block_meta_errors_total{volume,op}` | counter | ошибки gfapi по метаданным (read/write/lock/xattr) |
| `gluster_block_glfs_cache_total{result}` | counter | LRU кэш glfs: hit/miss/evict |
| `gluster_block_glfs_init_errors_total{volume}` | counter | ошибки подключения к тому |

### 5.4 Состояние тома и блоков на этом хосте

Читаются экспортёром из configfs и xattr (`hosts.info`, `prio.info`), не
через RPC; метаданные блоков — раз в `GB_METRICS_META_INTERVAL` (60 с), только
томов с блоками на хосте.

| Метрика | Тип | Смысл |
|---|---|---|
| `gluster_block_blocks{volume}` | gauge | блоков тома на хосте |
| `gluster_block_block_info{volume,block,gbid,ha}` | gauge | 1 на блок |
| `gluster_block_block_size_bytes{volume,block}` | gauge | размер |
| `gluster_block_block_prio{volume,block}` | gauge | 1 — prio-путь (AO) на этом хосте |
| `gluster_block_block_tpg_enabled{volume,block}` | gauge | TPG хоста включён |
| `gluster_block_block_loaded{volume,block}` | gauge | бэкстор загружен в tcmu-runner |
| `gluster_block_block_sessions{volume,block}` | gauge | залогиненные инициаторы |
| `gluster_block_block_meta_state{volume,block,state}` | gauge | состояние хоста в метаданных (CONFIGURED/*FAIL) |
| `gluster_block_block_hosts_failed{volume,block}` | gauge | хостов блока в *FAIL по метаданным |
| `gluster_block_host_maintenance{volume,state}` | gauge | NONE/ENTERING/MAINTENANCE/LEAVING этого хоста |
| `gluster_block_prio_paths{volume}` | gauge | prio-путей на хосте |
| `gluster_block_peer_up{volume,peer}` | gauge | пир тома отвечает на 24010 (проба 3 с) — основа для алертов и будущего автофейловера |

Дополнительно (как в tcmu-runner): `extras/monitoring/gluster-block.rules.yml`
(алерты: демон/tcmu-runner down, метрики устарели, блок без prio-пути,
пир недоступен, хост в maintenance дольше N часов, *FAIL в метаданных,
рост ошибок targetcli/meta), `extras/monitoring/prometheus.yml` (пример
scrape) и раздел в `docs/monitoring.md`.

Grafana сразу (В5): `extras/monitoring/gluster-block-dashboard.json`:
- обзор кластера: демоны и пиры up/down, хосты в maintenance, блоки с *FAIL,
  блоки без prio-пути, распределение prio-путей по хостам;
- операции: идущие и завершённые async-операции, длительность, ошибки;
  RPC и targetcli — частота, латентность, ошибки; ожидание `meta.lock`;
- по тому и блоку: состояние на хостах, сессии, prio; переменные
  `volume`, `block`, `instance`, со ссылкой на дашборд tcmu-runner с теми же
  фильтрами (метка `device` = блок).

Файлы мониторинга ставятся в `/usr/share/gluster-block/monitoring/`.

## 6. Изменения в gluster-block (демон/CLI)

Нужны для API, п.7, п.8 и В4:
1. `libgbclient`: вынести из `cli/gluster-block.c` подключение к сокету и
   вызовы `GLUSTER_BLOCK_CLI`; CLI и apid используют её.
2. `gluster-block-apid` (§1a): `api/`, systemd unit, sysconfig, подпакет
   `gluster-block-api` в spec, OpenAPI, README.
3. Новая CLI-процедура `volumes` (список gluster-томов с признаком block
   hosting: демон вызывает `gluster volume list --xml` и проверяет
   `/block-meta`). Она нужна API, а CLI получит `gluster-block volumes`.
3a. Асинхронный delete (В4): координатор проверяет синхронно, потом
   `gbAsyncRun()`, фазы и шаги по хостам в `status`. Межузловой
   `BLOCK_DELETE` не меняется, новая capability не нужна. Решение 2026-11-26:
   CLI `delete` в фоне по умолчанию, как `create` (`IN-PROGRESS` + id),
   `--wait` ждёт; отдельного `--no-wait` нет. API отвечает `202`.
   Демон 0.5.33 на координаторе в окне не участвует: apid всегда говорит с
   демоном той же версии (§7.5).
4. `BLOCK_VERSION_CLI` (§7.2): версия, `cli_rpc_rev`, capabilities по хостам.
4a. Проверки совместимости (§7.3): эталоны RPC, JSON-схемы, oasdiff,
   смешанный кластер в CI.
4b. Экспортёр метрик (§5): `daemon/` + `utils/metrics.{c,h}`, sysconfig, README.
5. `BLOCK_HOST_METRICS` + capability `host_metrics` + `hosts ... metrics` (§4 А).
6. Проверить, что все нужные команды дают полный `--json`
   (`list`, `info`, `status`, `hosts`, `rebalance dry-run`, ошибки и
   CONFIRM) — дополнить, где не хватает полей для API.
7. README, help CLI, NEWS, `%changelog`, `BASE_VERSION`.

## 7. Тесты и совместимость

### 7.1 Где может сломаться

```
плагин ──(1) HTTP API v1──> apid ──(2) RPC GLUSTER_BLOCK_CLI + JSON демона──> gluster-blockd ──(3) RPC GLUSTER_BLOCK──> другие хосты
```

| Стык | Что обновляется отдельно | Чем защищаемся |
|---|---|---|
| (1) плагин ↔ apid | `cockpit-gluster-block` и `gluster-block-api` — разные RPM | контракт OpenAPI v1 + диапазон версий в RPM + проверка версии в рантайме |
| (2) apid ↔ локальный демон | один spec, но работающий демон может быть старым, пока его не перезапустили | `Requires: gluster-block = %{version}-%{release}` + handshake при старте apid |
| (3) демон ↔ демоны других хостов | хосты кластера обновляются по одному | правило «не менять существующие структуры» + capabilities, теперь с проверкой в CI |

### 7.2 Рантайм: версия вместо падения

- Новая CLI-процедура `BLOCK_VERSION_CLI` (`= 15`). Она возвращает версию
  демона, `cli_rpc_rev` (ревизию схемы CLI-RPC), capabilities локального
  демона и **минимальные capabilities по хостам каждого тома** (из того, что
  уже собирает `hosts`).
- apid вызывает её при старте и после каждой ошибки соединения (демон
  перезапустился). Если ревизия неизвестна, `GET /healthz` отдаёт
  `503 daemon-incompatible`, мутирующие запросы — `503` с понятным текстом.
- `GET /api/v1/version` возвращает `api_version` (`1.<minor>`), версии apid и
  демона, список `features` (например `prio_path`, `host_maintenance`,
  `host_metrics`, `volumes`) с учётом всех хостов тома.
- Плагин при загрузке читает `/version`:
  - другой major API → баннер «несовместимая версия gluster-block-api»,
    только чтение;
  - нет нужного `feature` (старый хост в томе) → кнопка неактивна с
    подсказкой «хост X: gluster-block 0.5.27, нужно ≥ 0.5.33». Без
    исключений в JS.
- Неизвестные поля в ответах плагин игнорирует, а отсутствующие
  необязательные поля переживает. Это проверяется тестами 7.4.

### 7.3 CI gluster-block: RPC и JSON не ломаются молча

1. **Снимок RPC-схемы** (`tests/compat/rpc/`): скрипт
   `tests/compat/rpc-check.sh` разбирает `rpc/rpcl/block.x` и сравнивает с
   эталонами, которые лежат по одному на каждый релиз:
   - существующие процедуры (номер, аргумент, результат) и **все поля их
     структур** обеих программ не меняются. Можно добавлять новые процедуры
     и структуры;
   - если меняется CLI-структура, нужен явный новый
     `GLUSTER_BLOCK_CLI_VERS` или новая процедура, и тогда тест требует
     обновить эталон и `cli_rpc_rev`;
   - плюс XDR-проверка: бинарь, собранный из эталонного `block.x`,
     кодирует запрос, текущий декодирует (и наоборот). Так ловятся
     изменения типов, которые парсер мог пропустить.
2. **JSON-схемы ответов демона** (`tests/compat/json/*.schema.json`) для
   `list`, `info`, `status`, `hosts`, `rebalance dry-run`, `volumes`,
   `metrics`, ошибок и CONFIRM. Удалять или переименовывать поле и менять
   тип нельзя, добавлять можно.
3. **Контракт API**: `docs/api/openapi.yaml` + `oasdiff breaking` против
   OpenAPI последнего релиза. Ломающее изменение v1 = красный CI.
4. **Функциональный тест в контейнере** (Rocky, fake configfs, netns-хосты,
   как в CLAUDE.md): поднимаются демон и apid, прогоняются create /
   resize / delete / prio-path / rebalance / maintenance через HTTP. Каждый
   ответ проверяется по OpenAPI, сырой JSON демона — по схемам из п.2.
   Заодно ответы пишутся в фикстуры для плагина (7.4).
5. **Смешанный кластер**: в тех же netns один «хост» запускается с
   gluster-blockd **минимальной поддерживаемой версии 0.5.33** (В13) и один
   с **0.5.27** (ниже окна). Оба собираются в job из тегов `v0.5.33` /
   `v0.5.27` (В14), сборки кэшируются в CI по тегу. Проверяется, что вся
   функциональность плагина работает с хостом 0.5.33, хост 0.5.27 виден как
   old-version, `/version` убирает недоступные `features`, а новые операции
   отказывают до изменений (capabilities), а не падают посередине. Когда
   появятся новые релизы, в матрицу добавляется ещё последний.

### 7.4 CI плагина: каждая сборка против нескольких версий API

- **Матрица версий gluster-block**: `min` (первый релиз с apid, указанный в
  `Requires` плагина), `latest` (последний тег) и `master`. Каждая версия
  собирается в job из своего тега (В14, с кэшем по тегу). Из неё берутся
  `openapi.yaml`, а фикстуры снимаются функциональным тестом (7.3 п.4) этой
  же версии. Пока релиз с apid один, `min` = `latest`.
- **Unit-тесты** `api.js`/`prom.js` (node, без браузера) гоняются на
  фикстурах каждой версии матрицы; ответы проверяются по OpenAPI этой версии.
- **Mock-сервер из OpenAPI** (prism) для каждой версии матрицы; UI-смоук в
  Playwright против cockpit-ws в контейнере. Каждая страница открывается,
  а действия, которых нет у старой версии, неактивны и не дают ошибок в
  консоли.
- **E2E**: тот же контейнер, что в 7.3 п.4, с реальными демоном и apid для
  `latest` и `master`. Playwright проходит create → resize (с прогрессом) →
  prio-path → maintenance start/stop → delete.
- Если `master` gluster-block ломает плагин, CI плагина краснеет, и
  ломается это до релиза gluster-block. Поэтому job плагина также
  запускается в CI gluster-block на каждом PR (плагин в том же репозитории).

### 7.5 Упаковка

- `gluster-block-api`: `Requires: gluster-block = %{version}-%{release}` (apid и
  демон из одного дерева, рассинхрона на одном хосте нет). При upgrade
  `%systemd_postun_with_restart` перезапускает оба сервиса.
- `cockpit-gluster-block`: `Requires: gluster-block-api >= <min>` и
  `Conflicts: gluster-block-api >= <следующий major API>`. Диапазон тот же,
  что `min`/`master` в матрице 7.4.
- Окно совместимости (В13): плагин работает с API текущего major, а на
  других хостах тома — с gluster-blockd **>= 0.5.33**. Более старые хосты
  видны как old-version, управление ими заблокировано.

### 7.6 Ручная проверка UI/UX

Три уровня стенда, от быстрого к реальному. Все запускаются из `cockpit/Makefile`.

**1. `make dev` — браузер на Mac, без Cockpit и кластера (секунды).**
- esbuild в режиме watch + `test/mock-apid/` — небольшой node-сервер,
  который реализует API v1 по OpenAPI на данных из фикстур (§7.3 п.4).
- Shim `cockpit.js` для dev: `cockpit.http` → `fetch` к mock-серверу,
  `cockpit.gettext` и переключение языка en/ru, светлая/тёмная тема
  PatternFly. В RPM shim не попадает.
- **Сценарии** выбираются в выпадающем dev-меню или через `?scenario=`:
  - `healthy`: 2 тома, 3 хоста, 20 блоков;
  - `big`: 500 блоков, 8 хостов, для таблиц, матрицы путей и производительности;
  - `host-down`: хост не отвечает, блоки без prio-пути;
  - `maintenance`: хост в ENTERING с прогрессом, отказ по busy LUN, CONFIRM
    при force;
  - `mixed-versions`: хост 0.5.27 old-version, неактивные кнопки;
  - `errors`: 409/423/502/503, apid недоступен, демон несовместим;
  - `slow`: задержки 2–5 с, проверка спиннеров и таймаутов.
- В mock **живые асинхронные операции**: create, resize, delete, rebalance и
  maintenance идут по фазам во времени, можно отменить сценарий посередине
  или «уронить» хост кнопкой. Метрики — синтетические `.prom`, счётчики растут.
- Изменения в коде видны сразу (live reload).

**2. `make devel-container` — настоящий Cockpit в docker (минуты).**
- Rocky 9 (arm64 и x86_64) с `cockpit-ws`, `cockpit-bridge`, плагином из
  `dist/` (bind mount, пересборка без перезапуска) и mock-apid на
  unix-сокете `/run/gluster-block/api.sock`. Открывается
  `https://localhost:9090`, пользователь `admin`.
- Проверяется то, чего нет в уровне 1: меню и оболочка Cockpit, superuser,
  переходы, реальный `cockpit.http` через unix-сокет, sandbox и CSP Cockpit.
- Флаг `BACKEND=fake-cluster` вместо mock поднимает настоящие gluster-blockd +
  apid на fake configfs с netns-хостами (стенд функционального теста
  §7.3 п.4). Тогда операции выполняет настоящий демон.

**3. `make devel-install` / `RSYNC=<node> make watch` — ваш кластер.**
- `devel-install` ставит ссылку на `dist/` в `~/.local/share/cockpit/gluster-block`
  на узле. Cockpit берёт плагин из домашнего каталога раньше системного,
  RPM не нужен.
- `RSYNC=<node> make watch` (как в starter-kit) после каждой сборки
  копирует `dist/` на узел. Обновляете страницу и видите реальные данные.
- `make devel-uninstall` убирает ссылку и возвращает версию из RPM.

**Скриншоты на каждый PR.** Playwright-смоук (§7.4) сохраняет скриншоты
каждого экрана и диалога во всех сценариях уровня 1, в en/ru и светлой/тёмной
теме. Их можно посмотреть в артефакте CI, не запуская стенд. Сравнение с
прошлым PR показывает, что изменилось визуально (без падения CI, только для
ревью).

**Точки ревью UI** (стоп-кадры в этапах §8): после этапа 3 (каркас и экраны
чтения на mock) и после этапов 4 и 5 (диалоги). На каждой точке вы смотрите
стенд уровней 1–2, даёте замечания, я правлю в том же коммите этапа до перехода
к следующему.

### 7.7 Остальное

- `-Werror` сборка, eslint, unit-тесты `prom.js` на `.prom` фикстурах с
  реального кластера (tcmu-runner `feature/metrics` и gluster-blockd).
- Финал — 3-узловой кластер пользователя: create/resize с прогрессом,
  prio-path, rebalance, maintenance start/stop под нагрузкой, метрики,
  обновление одного хоста на новую версию при работающем плагине.
- CI: сборка RPM `gluster-block-api` и `cockpit-gluster-block` на
  Rocky/Alma 8/9, CS9.

## 8. Этапы и коммиты

Для этой ветки — **один коммит на этап** (В12, исключение из правила «одна
ветка = один коммит»). Каждый коммит собирается с `-Werror`, проходит CI и
обновляет README/help своих команд. Версия (`BASE_VERSION`, NEWS,
`%changelog`) поднимается в последнем коммите, по числу решённых проблем.

0. `tests: RPC compatibility check` — эталон `block.x` текущего релиза 0.5.33,
   `rpc-check.sh`, XDR-проверка, job в CI (§7.3 п.1). До любых изменений RPC.
   **Готово:** эталоны v0.5.27 и v0.5.33 (из тегов), XDR сравнивается по
   функциям, которые генерирует rpcgen, `--self-test` на 13 случаях, `make check` во всех
   CI-сборках.
1. `api: gluster-block-apid with read-only API` — `libgbclient`, `volumes`,
   `BLOCK_VERSION_CLI`, apid на unix-сокете, эндпоинты чтения, `/version`,
   v1 JSON, OpenAPI, JSON-схемы, подпакет `gluster-block-api`, функциональный
   тест в контейнере, oasdiff.
   **Готово.** Уточнения по ходу работы:
   - `gluster-block version` без аргументов печатает версию CLI, как раньше,
     а `version --json` и `version <vol>` опрашивают демон (`CLI-RPC-REV` = 16).
   - В JSON `info` добавлены `SIZE-BYTES`, `PRIO-PATH`, `RING-BUFFER-MB`, `BLOCK-SIZE`,
     `IO-TIMEOUT-SEC`, `PREALLOC`, `ENTRY`, `HOST-STATES`: без них v1 не построить.
   - Все команды, кроме `create`, создавали `/block-meta` и `meta.lock` на
     томе, о котором их спросили (`list`, `info`, `hosts`, `delete`...). Исправлено:
     метаданные создаёт только `create` (`glusterBlockOpenMetaLockFile`), `list` и
     `hosts` на таком томе пусты, остальные отвечают ENOENT. apid ещё отвечает
     404 `not_block_hosting`, чтобы клиент отличал такой том от пустого.
   - На томе одна долгая операция за раз, остальные получают EBUSY → 423
     `volume_busy`.
   - CLI-сервер демона однопоточный, параллельные запросы apid ждут друг
     друга (как команды CLI). `volumes` кэшируется на 15 с.
   - Стенд `tests/functional/` (`run.sh`): glusterd, 3 хоста в netns, у каждого
     свой configfs, который строит заглушка targetcli. В CI это отдельный workflow
     `functional.yml` (+ job `API contract`). GitLab без privileged — там его нет.
2. `api: write operations, async delete, TLS` — мутирующие эндпоинты,
   202/операции, 409/confirm, идемпотентность, асинхронный delete в демоне
   (CLI как у create: в фоне, `--wait` ждёт), TCP + TLS + mTLS/токены, аудит.
   **Готово.** API 1.1:
   - delete — новая CLI-процедура `BLOCK_DELETE_ASYNC_CLI` (17), `GB_CLI_RPC_REV` 17;
   - уменьшение размера без `force` → 409 `force_required` (проверяет apid);
   - rebalance, которому нечего двигать, отвечает 200 сразу;
   - `Idempotency-Key` не сделан: create с теми же параметрами и delete
     несуществующего и так идемпотентны;
   - GitLab по-прежнему без функционального теста.

   **Безопасность ввода (ревью 2026-11-26, в этом же коммите этапа 2):**
   - apid: URL не декодируется (`%2F`, `%00` не меняют путь и имя, `%`
     не проходит проверку имён); тело — строгий JSON (json-c STRICT, UTF-8
     где json-c умеет, глубина 8, ничего после объекта, без NUL-байтов, до
     64 KiB → 413), `Content-Type` не JSON → 415; строки с `\u0000`
     отклоняются; `size_bytes` ≤ 2^60 (json-c молча зажимает числы > int64);
     `storage` — только `[A-Za-z0-9._-]`, без `.` и `..`; тексты ошибок —
     печатный ASCII (раньше невалидный UTF-8 из URL ломал JSON ответа);
     `/version?volume=` несуществующего тома → 404 (gfapi отвечал ENOMEM →
     500, нашёл фаззер);
   - лимиты: unix 64 соединения; TLS 256, 16 на IP, простой 60 с;
   - тесты: `test_api_input.py` (18 тестов: сломанный JSON, байты, вложенность,
     размер, NUL, числа, shell и пути в полях, Content-Type/Length, chunked,
     экранирование и `..` в путях, query, длинные URL и заголовки, методы,
     протокол, медленные и параллельные клиенты), `test_fuzz.py` (мутационный
     фаззер, `GB_FUZZ_SEC`/`GB_FUZZ_SEED`, инварианты: нет 5xx, ошибки —
     валидный JSON, apid жив), лимит соединений на IP в `test_api_tls.py`;
   - стенд: `GB_TEST_SANITIZE=1` собирает apid с ASan+UBSan, отчёты
     валят прогон (в CI включено, фаззинг 120 с);
   - найдено и записано в BACKLOG (решение — отдельной веткой): heredoc
     `<<EOF` без кавычек + имена из RPC без проверки в демоне + порт 24010
     без аутентификации → вероятно RCE от root.

   Итог прогона: 71 тест + фаззинг 180 с (2134 запроса), без отчётов
   санитайзеров; сборки EL8/EL9/Debian 12, `make check`, oasdiff — ок.

**Пауза (2026-11-26):** этапы 0–2 готовы, коммит безопасности внесён в
коммит этапа 2 (amend, на GitHub старая версия до force-push).
3. `cockpit: plugin skeleton and read-only views` — каркас React/PF5, RPM
   `cockpit-gluster-block`, CI, матрица версий (§7.4), тома и блоки,
   переводы en/ru, dev-стенды уровней 1–3 с mock-apid и сценариями (§7.6),
   скриншоты в CI. **Точка ревью UI.**
   **Готово (2026-11-27).** Решение пользователя: ничего не ставить на Mac,
   всё с node — в контейнерах (`cockpit/run.sh`, node_modules в docker volume).
   - экраны: тома → том с вкладками «Блочные устройства» (раскрытие: IQN,
     порталы, хосты, CHAP...), «Хосты» (раскрытие: пути каждого блока на хосте
     с ALUA ao/ano, TPG, инициаторы, I/O), «Операции» (прогресс, ошибка);
     предупреждения о хостах со старым gluster-blockd и недоступных; без
     прав администратора — подсказка и повтор каждые 3 с;
   - переводы: свои `po/*.po` → `po.<lang>.js` (формат Cockpit), тест полноты;
   - mock-apid: 8 сценариев (§7.6) + unit-тест, что каждый ответ во всех
     сценариях проходит `openapi.yaml` строго (сразу поймал расхождение);
   - стенд 1: `make dev` (shim cockpit.js, dev-панель сценарий/язык/тема);
     стенд 2: `make devel-container` — Rocky 9 с systemd (privileged),
     настоящий вход, административный доступ через sudo, mock на root-only
     сокете (без systemd cockpit-ws не пускает: нет cockpit-session и D-Bus);
     стенд 3: `devel-install`, `watch RSYNC=`;
   - CI: `cockpit.yml` (lint, unit, RPM, скриншоты Playwright 12 прогонов ×
     страницы), в `functional.yml` — unit-тесты плагина на фикстурах
     настоящего apid (`GB_FIXTURES`);
   - матрица версий (§7.4) пока из одной версии: релиза с apid ещё нет.

   **Ревью UI (2026-11-27), сделано в этом же коммите:**
   - тома: вместо bricks — число блочных устройств; место тома (демон
     `volumes` отдаёт `SIZE-BYTES`/`USED-BYTES`/`FREE-BYTES` через
     `glfs_statvfs`, API `size_bytes`/`used_bytes`/`free_bytes`, CLI — колонки
     SIZE и FREE); клик по заголовку «Место» переключает полосу и текст
     (запоминается в браузере);
   - блоки: «Пути» — все хосты через запятую, prio жирным; число инициаторов;
     в раскрытии IQN target, инициаторы, порталы, график скорости по времени
     и столбчатый ввод-вывод по путям одной ширины, таблица путей;
   - скорость (МБ/с, команды/с) — из разницы счётчиков LIO между опросами
     (5 с, пока что-то раскрыто, иначе 10 с); история живёт, пока открыта
     страница, при переходе между вкладками сохраняется, замеры ближе 4 с
     отбрасываются (счётчики в целых МБ). Маленькие графики в колонке I/O
     блоков и хостов; в раскрытом хосте — три линии (команды, чтение, запись),
     заголовок переключает график и числа;
   - цвета рядов — слоты 1–3 проверенной палитры, отдельные шаги для тёмной
     темы, легенда, подсказки, числовое представление;
   - перевод статусов и уточнения ru от ревью;
   - mock: сценарий `maintenance` (хост в обслуживании и выводимый,
     prio-путей на них нет, TPG выключены), `wide` (5 хостов, блоки на 2–5
     хостах, до 4 инициаторов; инициаторы входят через все включённые пути);
     скриншоты — 14 прогонов.
4. `cockpit: create, delete and resize with progress` — диалоги, confirm,
   вкладка операций, Playwright-сценарии. **Точка ревью UI.**
   **Сделано (2026-11-28), ждёт ревью UI:**
   - кнопка «Создать блочное устройство» и меню строки (изменить размер,
     удалить) — только если все хосты тома поддерживают действие
     (`features` из `/version?volume`); пока на томе идёт операция, кнопки
     неактивны и рядом сказано, какая операция идёт, со ссылкой на вкладку
     «Операции»; операция видна в строке блока («удаляется 40%»);
   - создание: имя, размер с единицами, хосты (хосты тома + хосты бриков,
     неотвечающие недоступны, HA = число хостов), полное/тонкое
     предвыделение (на dispersed — предупреждение), дополнительно CHAP,
     кольцевой буфер, размер блока, тайм-аут; ошибки ввода — до отправки;
     `confirm_required` демона — его текст и «Всё равно создать»;
     вместо «принудительно full на dispersed» (§3.1) — выбор остаётся, демон
     спрашивает подтверждение, как в CLI;
   - изменение размера: уменьшение — предупреждение, сколько отрежется, и
     флажок «понимаю» (`force`); после — подсказка пересканировать на
     инициаторах;
   - удаление: ввод имени, «удалить и файл» (`unlink_storage`), `force`
     только если хосты блока не отвечают, предупреждение со списком
     подключённых инициаторов;
   - прогресс в диалоге по `GET operations/<id>` (1,5 с), диалог можно
     закрыть — операция идёт дальше;
   - mock: запись (`write()`): операции идут во времени и меняют кластер,
     одна на том (423), confirm на dispersed (`wide` теперь dispersed 4+1),
     409 `force_required`/`already_exists`, 502 при недоступном хосте,
     изменения хранятся по сценарию и сессии (`X-GB-Session`, `/mock/reset`);
     unit-тест: ответы записи по контракту и их действие во времени;
   - Playwright `dialogs.spec.mjs`: создание → проверка ввода → confirm →
     прогресс → готово, уменьшение/увеличение, удаление с закрытием окна,
     занятый том; 17 прогонов скриншотов.
5. `cockpit: hosts, prio paths and maintenance` — хосты, матрица путей,
   prio-path, rebalance, maintenance start/stop. **Точка ревью UI.**
   **Сделано (2026-11-28), ждёт ревью UI:**
   - вкладка «Основные пути» (по ревью — таблица, не матрица): блок, под
     ним строки его хостов, Priority — ALUA-состояние по configfs хоста
     (prio / ano / выключен / не отвечает / ошибка / нет пути, без чисел),
     расхождение с `PRIOPATH` метаданных помечено; над таблицей отдельный
     блок «Основные пути по хостам» (хост — число, отклонение от
     равномерного подсвечено), пояснение prio/ano — под таблицей; клик
     по ano — диалог переноса prio-пути (`force`, если хосты блока не
     отвечают);
   - «Перебалансировать»: сначала `dry_run` — переносы и prio-пути по хостам
     до/после, неучаствующие хосты; затем запуск с прогрессом;
   - «Хосты»: меню строки — вывести в обслуживание (шаги, prio-пути на хосте,
     `force`), вернуть (`rebalance` по умолчанию, `force` только если
     tcmu-runner не работает); для ENTERING — оба действия; отказ демона —
     с причиной и подсказкой про force; force → текст демона и «Всё равно
     начать»;
   - apid (API 1.2): `EBUSY` демона — это и блокировка тома, и отказ
     (хост в обслуживании, последний путь блока, tcmu-runner); раньше оба
     давали 423 `volume_busy`, теперь отказ — 409 `refused` с причиной,
     423 — только «Volume X is busy»; `no_space` (507) добавлен в контракт;
     функциональный тест на 409 `refused`;
   - mock: prio-path, rebalance (план как у демона), maintenance start/stop с
     отказами, confirm и состояниями во времени; в сценарии `maintenance`
     старт ждёт 90 с после запуска mock и падает (хост остаётся ENTERING);
   - общие `useVolumeOps`/`BusyNote`/`WaitTip`: все вкладки ждут текущую
     операцию одинаково; Playwright `hosts.spec.mjs`, 19 прогонов.
6. `daemon: Prometheus metrics of gluster-blockd` — экспортёр (§5), правила
   алертов, Grafana-дашборд, `docs/monitoring.md`.
   **Сделано (2026-11-28):**
   - демон — два процесса (cli и server после fork): реестр в общей памяти
     (mmap до fork, robust pshared mutex, таблица серий с открытой адресацией,
     до 16384 серий), файл пишет поток в cli-процессе; без `GB_METRICS_FILE`
     ничего не считается;
   - метрики §5.1–5.4 как в плане, плюс `metrics_collect_duration_seconds`;
     `op` запросов — имя RPC-процедуры (`create`, `create_v2`, `delete_async`),
     `source` cli/remote; удалённые вызовы ok/error/rpc_error/unreachable;
   - состояние томов и блоков: свои glfs-объекты коллектора между чтениями
     (новый — секунды), том без блоков проверяется раз в 4 чтения; «этот
     хост» — по адресам интерфейсов (getifaddrs); нужен glusterd на хосте;
   - `extras/monitoring/`: 15 алертов, пример prometheus.yml, дашборд
     Grafana (обзор, запросы и операции, состояние блоков по хостам, ссылка
     на дашборд tcmu-runner); ставятся в `/usr/share/gluster-block/monitoring/`
     (RPM и deb);
   - проверки: `tests/functional/test_metrics.py` (строгий разбор формата,
     счётчики create/delete на трёх хостах, состояние блока, отказ),
     `tests/compat/monitoring-check.sh` в контейнерах: promtool check/test
     rules (`tests/compat/monitoring/rules.test.yml`), check config, дашборд
     только с существующими метриками, promtool check metrics на файлах
     настоящего демона — шаг в `functional.yml`.
7. `metrics: per host tcmu-runner and gluster-blockd metrics` —
   `BLOCK_HOST_METRICS` + capability, `hosts ... metrics`, эндпоинт API,
   вкладка метрик в плагине, тест смешанного кластера (§7.3 п.5).
   **Сделано (2026-11-28), ждёт ревью UI:**
   - RPC: `BLOCK_HOST_METRICS(blockHostStatus) = 12` (хосты),
     `BLOCK_HOST_METRICS_CLI(blockHostsCli) = 18` (`GB_CLI_RPC_REV` 18),
     существующие структуры; capability `host_metrics`;
   - хост читает `metrics_file` из `/etc/tcmu/tcmu.conf`, свой
     `GB_METRICS_FILE`, `lio.prom` рядом с файлом tcmu-runner; оставляет
     строки блоков тома (`device`, `block`, `target` с gbid, `volume`) и
     хоста, HELP/TYPE только у семейств с образцами; секции
     `## SOURCE <name> ok|off|absent|unreadable <age> <path>`;
   - CLI `hosts <vol> [<host>] metrics [--json]` (хосты параллельно, JSON с
     разобранными образцами), API 1.3 `GET .../hosts/{host}/metrics`,
     feature `host_metrics`, контракт и схема JSON демона;
   - попутно: отказ по capability был `-1` → 500; теперь `ENOTSUP` →
     409 `not_supported` (контракт); строки лога apid — печатный ASCII
     (сырые байты метода из запроса ломали AUDIT, нашёл случайный ввод);
   - смешанный кластер: `GB_TEST_OLD="v0.5.33 v0.5.27"` (по умолчанию в
     run.sh и CI, кэш по тегу): хосты собираются из тегов, `test_mixed.py`
     — 0.5.33: блоки и prio-path работают, метрики old-version, feature
     `host_metrics` убрана; 0.5.27: old-version в hosts и metrics,
     prio_path/rebalance/maintenance убраны, prio-path → 409
     `not_supported` без изменений, resize работает;
   - плагин: вкладка «Метрики» — хост, состояние файлов (возраст,
     устаревший, не настроен, нет файла), по блокам IOPS, МБ/с, p99
     задержки, в обработке, ошибки I/O, блокировка (обслуживает I/O /
     резерв), восстановление; для выбранного блока графики скорости,
     команд и p99 и ошибки (статусы, ошибки gluster, тайм-ауты, потери
     соединения/блокировки); карточка gluster-blockd; старый и
     недоступный хост; `src/prom.js` (снимок на запись файла, скорости по
     его времени, квантили как histogram_quantile) с unit-тестами, в т.ч.
     на фикстуре настоящего apid.

   **Ревью UI (2026-11-28), в этом же коммите:**
   - вкладки: «Блочные устройства ⌄» (Устройства, Метрики), «Хосты ⌄»
     (Хосты, Основные пути), «Операции»; меню при наведении (ArrowDown,
     Esc с клавиатуры), клик по вкладке — первый раздел, меню остаётся,
     пока указатель над вкладкой; у второго раздела заголовок; адреса
     `?tab=` прежние;
   - основные пути сгруппированы по хостам: хост → его блоки и приоритет,
     меню переноса в каждой строке;
   - скриншоты: `test-results/screenshots/<lang>/<theme>/<scenario>/<form>.png`
     (`test/ui/shots.mjs`).
7a. `tests: upgrade regression of gluster-blockd` — §10: обновление с
   прежних релизов на работающих томах не меняет IQN, LIO и tcmu-runner;
   правило старшей версии. **Сделано** (§10.5).
8. `release: 0.5.N` — README/docs итог, BACKLOG, удаление этого PLAN.md,
   версия. Перед ним — проверка на 3-узловом кластере.

## 9. Решения ревью (2026-11-26)

| | Вопрос | Решение |
|---|---|---|
| В1 | Фреймворк плагина | React + PatternFly 5 + esbuild, node только для dist |
| В2 | Метрики с других хостов | через gluster-blockd: `BLOCK_HOST_METRICS` |
| В3 | Веса путей | бинарная модель AO/ANO; числовой вес хоста — в BACKLOG |
| В4 | Delete | асинхронный, с прогрессом |
| В5 | Grafana-дашборд gluster-blockd | в этой ветке |
| В6 | Debian | пока только EL |
| В7 | Переводы | en + ru |
| В8 | Демон в той же ветке | снят, см. В12 |
| В9 | Доступ к unix-сокету apid | только root (Cockpit с superuser) |
| В10 | Схема API | свой стабильный JSON v1 из JSON демона |
| В11 | Аутентификация TCP | mTLS (оператор) + токены (скрипты) |
| В12 | Объём ветки | всё в `cockpit-plugin`, коммит на этап (§8) |
| В13 | Окно совместимости | хосты gluster-blockd >= 0.5.33 |
| В14 | Старые версии для CI | собирать из тега в job |

## 10. Регрессия обновлений gluster-blockd (этап 7a)

Цель: на production обновление gluster-block (пакет или только демон), даже
случайное, не трогает то, через что идёт I/O. tcmu-runner пока не
обновляется, проверяется только gluster-blockd и пакет gluster-block.

### 10.1 Обещание обновления (инварианты)

В пределах одной старшей версии обновление и запуск новой версии на томах,
созданных прежней:

1. **IQN не меняется**: target каждого блока в configfs и `GBID`/IQN в
   метаданных те же.
2. **Конфигурация LIO не меняется**: снимок configfs (targets, TPG и их
   `enable`, порталы, LUN, backstore и его атрибуты, ALUA-группы и
   состояния, ACL/CHAP, `cmd_time_out`, ring buffer) до и после совпадает.
3. **Нет изменяющих вызовов targetcli/targetctl**: за время обновления,
   запуска демона и чтения (`list`, `info`, `hosts`, `status`, `volumes`,
   `version`, метрики) — только чтение (`ls`, `get`). Разрешён
   `targetcli set global …` (настройки самого targetcli, не LIO) — явный
   список.
4. **tcmu-runner не трогается**: тот же PID, без сигналов, его unit не
   перезапускается.
5. **gluster-block-target не перезапускается и не останавливается**: его
   stop делает `targetctl clear`.
6. **Метаданные не переписываются при чтении**: файлы `/block-meta/*` и
   xattr `hosts.info`/`prio.info` побайтно те же после запуска нового демона
   и чтения; меняет только явная операция.
7. **Управление продолжает работать**: на старых блоках новой версией —
   `info`, resize, prio-path, delete; создание нового; во время поэтапного
   обновления (часть хостов старые) — то же, что уже проверяет
   `test_mixed.py`.

### 10.2 Тесты

1. **Демон, поэтапное обновление** (`tests/functional/test_upgrade.py`, стенд
   в контейнере): кластер из 3 хостов целиком на старом релизе
   (`build_old`), блоки разных видов (ha 1/2/3, CHAP, prealloc no, ring
   buffer, io timeout, block size, prio-path на разных хостах, один хост в
   обслуживании). Снимок: configfs каждого хоста (заглушка targetcli
   строит его как настоящий), метаданные, IQN, PID tcmu-runner, журнал
   вызовов targetcli. Затем хосты по одному переводятся на текущую сборку
   (стоп демона → новый бинарь → старт) — после каждого шага и в конце
   инварианты 1–6, затем операции из п.7. Заглушка targetcli пишет каждый
   вызов в журнал и помечает изменяющие команды.
2. **Пакеты** (`tests/upgrade/packages.sh`, systemd-контейнеры): Rocky 9 —
   RPM прежнего релиза, затем `dnf upgrade` на текущие; Debian 12 — то же
   с deb. Юниты tcmu-runner и target — заглушки с журналом запусков и
   остановок, `targetctl`/`targetcli` — обёртки с журналом. Проверка:
   `gluster-block-target` и tcmu-runner не перезапускались
   (`ExecMainStartTimestamp` и PID те же, в журнале нет `clear`/`restore`),
   gluster-blockd перезапущен новой версией, `saveconfig.json` не изменён,
   `upgrade_activities.sh` не запускался.
3. **Матрица**: из каждого поддерживаемого релиза в HEAD (см. 10.4 —
   какие); сборки по тегу в кэше CI (как `GB_TEST_OLD`).

### 10.3 Правило старшей версии

- Изменение, нарушающее 10.1, выпускается только со сменой старшей версии
  (средняя цифра, см. 10.4), с разделом миграции в NEWS. Тест обновления берёт
  старшую версию текущей сборки (`version-gen.sh`) и для релизов с
  меньшей старшей версией инварианты 1–6 не требует (их нарушение
  объявлено), операции п.7 — требует.
- Записать в CLAUDE.md (Conventions) и README («Обновление»): что
  гарантируется в пределах старшей версии.
- Если тест обновления падает, решение — исправить код или поднять старшую
  версию, а не править эталон.

### 10.4 Решения ревью (2026-11-28)

1. Обновление проверяется с двух последних релизов (сейчас 0.5.27 и
   0.5.33; тест берёт два последних тега `vX.Y.Z` сам).
2. Пакетный тест (RPM и deb) — в этом этапе.
3. Старшая версия — средняя цифра: `5` в `0.5.N`. Изменение, нарушающее
   10.1, выходит как `0.6.0`.

### 10.5 Сделано

- `test_upgrade.py`: для 0.5.27 и 0.5.33 — свой том (uv1, uv2), 3 хоста
  на старом релизе, блоки a–d (ha 1–3, CHAP, prealloc, ring buffer, block
  size; для 0.5.33 ещё prio-path и хост в обслуживании). Поэтапный перевод
  хостов, после каждого — configfs, метаданные, IQN, PID tcmu-runner,
  журнал targetcli; чтение (`list`, `hosts`, `hosts <ip>`, `hosts metrics`,
  `status`, `version`); затем resize, prio-path, maintenance stop, create,
  delete. `test_90` — демон, меняющий атрибут LIO при старте, ловится.
  `volumes` не проверяется: на netns-хостах нет glusterd.
- `packages.sh`: el9 (RPM) и deb12 (deb), 0.5.27 → HEAD и 0.5.33 → HEAD —
  все 4 проходят: target и tcmu-runner не перезапущены, targetctl не
  вызывался, LIO и `saveconfig.json` не менялись, gluster-blockd
  перезапущен новой версией; в RPM drop-in `%pre` снят. `%postun` 0.5.27
  (`%systemd_postun_with_restart gluster-block-target`) гасится
  RefuseManualStop из `%pre` новой версии. Самопроверка: намеренный
  restart target виден.
- CI: `test_upgrade.py` в job функциональных тестов (ключ кэша старых
  сборок сменён: нужен и cli), job `Package upgrade` с кэшем пакетов
  релизов.
