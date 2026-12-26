# graph: customer
// Личный кабинет покупателя: список заказов и карточка заказа.
role: customer
start: orders

## node: orders
title: Orders
url: /orders
start: true
after-auth: true
// После авторизации покупатель сразу попадает на список заказов,
// поэтому на стартовом узле есть таблицы.
allow-start-tables: true

## node: order
// Динамический экран: маршрут графа остаётся на списке (route: orders),
// а конкретный заказ открывает шаг таблицы.
title: Order
url: /orders/:id
