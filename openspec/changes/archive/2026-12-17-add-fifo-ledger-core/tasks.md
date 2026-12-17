## 1. Инфраструктура

- [x] 1.1 Монорепо pnpm (`pnpm-workspace.yaml`, `packages/core`), TypeScript strict, ESLint, vitest
- [x] 1.2 `docker-compose.yml` с Postgres 16, `.env.example`, скрипты `db:up`, `db:migrate`, `db:seed`, `db:reset`
- [x] 1.3 Подключение к БД и хелпер транзакций в `packages/core/src/db`

## 2. Схема БД

- [x] 2.1 Миграция справочников: `products`, `marketplaces`, `warehouses` (type `own`/`fbo`), `marketplace_listings` с уникальностью `(marketplace_id, external_id)`
- [x] 2.2 Миграция первичных операций: `purchases`, `sales`, `returns`, `transfers`, `expenses` (деньги — `bigint` копейки) и индексы по `(product_id, warehouse_id, occurred_at)`
- [x] 2.3 Миграция `raw_events` (`source`, `external_id`, `payload`, `payload_hash`, `status`) с уникальностью `(source, external_id)`
- [x] 2.4 Миграция `stock_layers` и `fifo_allocations` (HASH-партиции по `product_id`, индексы `(product_id, warehouse_id, order_key)` и `(consumer_type, consumer_id)`)
- [x] 2.5 Миграция `recalc_queue` и `daily_pnl` (RANGE-партиции по месяцу)

## 3. Учётный слой

- [x] 3.1 Вычисление `order_key` `(occurred_at, kind_rank, id)` и бизнес-дня в Europe/Moscow
- [x] 3.2 `Ledger` (record*/update*): запись операции, классификация изменения (D5) и пометка в `recalc_queue` в одной транзакции
- [x] 3.3 Валидации: возврат не больше проданного, ручная продажа не больше текущего остатка
- [x] 3.4 Загрузка `raw_events`: идемпотентность по `payload_hash`, маппинг через `marketplace_listings`, статус `unmapped`

## 4. Движок FIFO

- [x] 4.1 Восстановление остатков слоёв на момент T по `fifo_allocations` (D3)
- [x] 4.2 Потоковый replay хвоста: входящие, исходящие, uncovered, пакетная запись распределений (D4)
- [x] 4.3 Возвраты: восстановление в слои исходной продажи (LIFO внутри продажи), отрицательные распределения
- [x] 4.4 Перемещения: upsert слоёв назначения по `(transfer_id, origin_purchase_id)`, каскадная пометка при изменении состава
- [x] 4.5 Reprice: обновление `unit_cost` слоёв и распределений по `origin_purchase_id`, выставление `pnl_dirty_from`
- [x] 4.6 Обновление `stock_layers.qty_remaining` и функция остатков на дату

## 5. Очередь и агрегаты

- [x] 5.1 Обработчик очереди: claim-аренда через `SKIP LOCKED` + `version`, упорядоченные `pg_advisory_xact_lock` по паре и складам назначения, повтор при deadlock (D6)
- [x] 5.2 `drainQueue()` для синхронного режима и CLI `recalc --full` для полной сверки
- [x] 5.3 Пересборка `daily_pnl` пары за дни `≥ T`
- [x] 5.4 `sql/pnl_report.sql` с `GROUPING SETS` и обёртка `getPnlReport(from, to)` с признаком актуальности
- [x] 5.5 Запросы детализации: продажи и возвраты среза, их распределения со ссылкой на поступление, расходы

## 6. Данные

- [x] 6.1 Фикстуры задания в `fixtures/assignment.json` (FBS, «Свой склад», 2026 год, листинги Ozon/WB) и `db:seed`
- [x] 6.2 Фикстура сценария FBO (склад «Ozon FBO», перемещение 04.12)

## 7. Автотесты FIFO и расчёта прибыли

- [x] 7.1 Тестовая обвязка vitest на реальном Postgres с изоляцией каждого теста
- [x] 7.2 Эталон задания: себестоимость продаж, остатки 2 800 ₽, отчёт (прибыль 1 610 ₽, маржа 23,3%) и фильтр 06.12–07.12
- [x] 7.3 Пересчёт задним числом: продажа 04.12 WB, неизменность распределений до T и пар других товаров
- [x] 7.4 Reprice 800→900, возврат 08.12, uncovered после уменьшения поступления
- [x] 7.5 Каскад FBO: исправление поступления 01.12 меняет себестоимость продажи с «Ozon FBO» на 1 600 ₽
- [x] 7.6 Идемпотентность `raw_events` и схлопывание пометок в очереди
- [x] 7.7 Property-тест: инкрементальный пересчёт после случайных изменений совпадает с полным

## 8. Объём и документация

- [x] 8.1 Скрипт `bench`: генерация порядка 1 млн продаж и 1 000 SKU, замер пересчёта хвоста и отчёта за год, результаты в README
- [x] 8.2 `docs/architecture.md`: схема сущностей (Mermaid ER), поток данных, обоснование решений (задание №1)
- [x] 8.3 README: запуск, команды, где лежит отчётный SQL, ограничения
