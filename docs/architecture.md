# Архитектура и структура данных

Ответ на задание №1. Подробные решения с альтернативами описаны в [design.md](../openspec/changes/add-fifo-ledger-core/design.md), требования со сценариями — в [спеках](../openspec/changes/add-fifo-ledger-core/specs/).

## Схема системы

```mermaid
flowchart LR
  subgraph Sources[Источники]
    OZ[Ozon Seller API]
    WB[WB Statistics / Marketplace API]
    UI[Ручной ввод: поступления, продажи]
  end

  subgraph Ingest[Загрузка]
    AD[Адаптеры площадок<br/>расписание, курсор по дате изменения]
    RAW[(raw_events<br/>source + external_id UNIQUE<br/>payload_hash)]
  end

  subgraph Ledger[Учётное ядро]
    L[Ledger<br/>запись операций + классификация изменений]
    OPS[(purchases · sales · returns<br/>transfers · expenses)]
    Q[(recalc_queue<br/>товар × склад, dirty_from)]
    W[Обработчики пересчёта<br/>SKIP LOCKED, параллельно]
    FIFO[(stock_layers<br/>fifo_allocations)]
    PNL[(daily_pnl)]
  end

  subgraph Read[Чтение]
    REP[pnl_report.sql]
    DD[Детализация до операций]
    ST[Остатки на дату]
    API[API · дашборд · будущие модули]
  end

  OZ --> AD
  WB --> AD
  AD --> RAW --> L
  UI --> L
  L --> OPS
  L --> Q
  Q --> W
  W --> FIFO
  W --> PNL
  W -. каскад перемещений .-> Q
  PNL --> REP --> API
  FIFO --> DD --> API
  FIFO --> ST --> API
```

Первичные операции — единственный источник истины. Всё, что ниже очереди (`stock_layers.qty_remaining`, `fifo_allocations`, `daily_pnl`), — производные данные: их можно полностью пересчитать командой `pnpm recalc:full`.

## Структура БД

```mermaid
erDiagram
  products ||--o{ marketplace_listings : "идентификаторы на площадках"
  marketplaces ||--o{ marketplace_listings : ""
  marketplaces ||--o{ warehouses : "FBO-склады"
  products ||--o{ purchases : ""
  warehouses ||--o{ purchases : "склад поступления"
  products ||--o{ sales : ""
  marketplaces ||--o{ sales : ""
  warehouses ||--o{ sales : "склад отгрузки"
  sales ||--o{ returns : ""
  sales ||--o{ expenses : "комиссия, логистика, реклама"
  products ||--o{ transfers : "свой склад → FBO"
  purchases ||--o{ stock_layers : "origin_purchase_id"
  transfers ||--o{ stock_layers : "слои на складе назначения"
  stock_layers ||--o{ fifo_allocations : "что откуда списано"
  sales ||--o{ fifo_allocations : "consumer"
  returns ||--o{ fifo_allocations : "consumer, qty < 0"
  transfers ||--o{ fifo_allocations : "consumer"

  products { bigint id PK  text sku UK  text name }
  marketplaces { smallint id PK  text code UK }
  warehouses { bigint id PK  text code UK  text type "own|fbo"  smallint marketplace_id FK }
  marketplace_listings { smallint marketplace_id FK  text external_id  bigint product_id FK }
  purchases { bigint id PK  bigint product_id FK  bigint warehouse_id FK  int qty  bigint unit_cost  timestamptz occurred_at }
  sales { bigint id PK  smallint marketplace_id FK  bigint product_id FK  bigint warehouse_id FK  int qty  bigint unit_price  timestamptz occurred_at  bool uncovered }
  returns { bigint id PK  bigint sale_id FK  int qty  timestamptz occurred_at }
  transfers { bigint id PK  bigint product_id FK  bigint from_warehouse_id FK  bigint to_warehouse_id FK  int qty  timestamptz occurred_at }
  expenses { bigint id PK  bigint sale_id FK  text type  bigint amount  timestamptz occurred_at }
  stock_layers { bigint id PK  bigint origin_purchase_id FK  bigint purchase_id  bigint transfer_id  bigint unit_cost  timestamptz fifo_ts  int qty_in  int qty_remaining }
  fifo_allocations { bigint product_id PK  bigint id PK  text consumer_type  bigint consumer_id  bigint layer_id  int qty  bigint unit_cost  timestamptz order_ts }
  daily_pnl { date day PK  bigint product_id PK  smallint marketplace_id PK  bigint warehouse_id PK  bigint revenue  bigint cogs  bigint commission  bigint logistics  bigint ads }
  raw_events { text source  text external_id  jsonb payload  text payload_hash  text status }
  recalc_queue { bigint product_id PK  bigint warehouse_id PK  timestamptz fifo_dirty_from  timestamptz pnl_dirty_from  bigint version }
```

Полное SQL-описание — в [packages/core/migrations](../packages/core/migrations/). Отчётный запрос — [sql/pnl_report.sql](../packages/core/sql/pnl_report.sql).

## Как связаны поступления, товары, продажи и финансы

```
поступление 01.12 (А, 1 × 800) ──▶ слой L1 ─┐
поступление 03.12 (А, 3 × 1000) ─▶ слой L2 ─┤
                                            ├─▶ fifo_allocations ──▶ себестоимость продажи
продажа 05.12 Ozon (А, 2 × 1500) ───────────┘    L1: 1 × 800           = 1 800 ₽
                                                 L2: 1 × 1000
расходы продажи: комиссия 300 + логистика 100 + реклама 150 = 550 ₽
                                   │
                                   ▼
daily_pnl (05.12, А, Ozon): выручка 3 000, себестоимость 1 800, расходы 550 → прибыль 650
```

Любая цифра отчёта раскрывается в обратную сторону: `daily_pnl` → продажи и возвраты дня → их `fifo_allocations` → слой → поступление.

## Ключевые решения

| Решение | Почему |
|---|---|
| FIFO в разрезе **(товар, склад)** | Остатки на FBO-складах Ozon и WB физически раздельны. Тестовые данные задания — FBS со «Своего склада», поэтому цифры совпадают с условием. |
| **Слои стоимости** вместо «остатка партии» | Перемещение на FBO переносит слой с исходной ценой и датой закупки. Правка цены закупки — один `UPDATE` по `origin_purchase_id` на всех складах. |
| **Инкрементальный пересчёт с даты изменения** | Распределения продаж до T не зависят от событий после T. Пересчитывается только хвост одной пары, его стоимость не зависит от размера базы. |
| **Очередь с `LEAST(dirty_from)`** | 500 исправлений по товару схлопываются в один пересчёт. Параллельность — по парам (`SKIP LOCKED`). |
| **`daily_pnl`** вместо агрегации распределений на лету | Отчёт за год — это сумма дней × срезов, а не миллионы строк. Пересобираются только дни ≥ T. |
| **Партиции**: `fifo_allocations` — HASH по товару, `daily_pnl` — RANGE по месяцу | Пересчёт всегда работает в одной партиции товара. Отчёт отсекает месяцы вне периода. |
| **Деньги в копейках (`bigint`)** | Без ошибок округления float. Маржа считается при чтении. |
| **Postgres, без ORM** | Ядро — это SQL: оконные агрегаты, upsert с `LEAST`, `GROUPING SETS`, advisory-локи. |

## Интеграция с API Ozon и Wildberries

1. **Адаптер на площадку** опрашивает API по расписанию, используя курсор по дате изменения. Отчёты о реализации, отправления и финансовые операции запрашиваются с перекрытием окна в несколько дней: площадки дописывают данные задним числом.
2. Каждое событие кладётся в **`raw_events`** с ключом `(source, external_id)`: `posting_number` / `operation_id` у Ozon, `srid` / `rrd_id` у WB.
   - Тот же `payload_hash` означает, что событие уже есть, и ничего не делается. Повторная загрузка безопасна.
   - Изменённый хэш означает, что площадка исправила данные. Нормализованная операция обновляется, а пересчёт помечается с `MIN(старый, новый момент)`.
3. **Маппинг товара** идёт через `marketplace_listings (marketplace_id, external_id)`: `offer_id` / SKU у Ozon, `nmID` у WB. Событие с неизвестным идентификатором получает статус `unmapped` и не попадает в учёт до создания листинга. Так ошибки маппинга видны, а не превращаются в искажённые цифры.
4. В прототипе адаптеры заменены фикстурой в формате нормализованного события `MarketplaceEvent` ([ingest.ts](../packages/core/src/ledger/ingest.ts)). Реальный клиент API должен только выдавать такие события.

## Как подключать новые модули без переработки основы

- **Модуль читает производные данные и публикует первичные операции.** Например, модуль закупок пишет `purchases` через `Ledger`, а пересчёт и отчёты подхватывают их автоматически.
- **Новый вид операции** (списание брака, инвентаризация, перемещение между FBO) — это новая таблица, новый `kind` в потоке событий пересчёта и новый ранг в ключе порядка. Существующие таблицы не меняются.
- **Новый вид расхода** (хранение, штрафы, эквайринг) — значение `expenses.type` плюс колонка или строка в агрегате.
- **Новые площадки** — строка в `marketplaces` и адаптер. Ядро не знает про конкретные API.
- **Новые отчёты** (оборачиваемость, ABC, unit-экономика) строятся над `daily_pnl`, `fifo_allocations` и `stock_layers` без изменения записи.
- **ИИ-ассистенты и агенты** работают через тот же read-слой и детализацию: каждая цифра, которую называет агент, имеет ссылку на операции.

## Ограничения прототипа

- Закрытые периоды и корректировки не реализованы, описаны в ответе на задание №3. Сейчас исправление задним числом переписывает прошлые месяцы.
- Нет удаления операций и изменения перемещений (только запись). Отмена операции реализуется как сторнирующая операция.
- Расходы привязаны к продаже. Распределение периодных расходов (реклама за месяц) — следующий шаг.
- Выручка возврата берётся по цене исходной продажи. Логистика возврата — отдельный расход, если площадка его присылает.
