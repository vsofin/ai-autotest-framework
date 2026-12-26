# graph: shop
// Один общий граф состояний: узлы (экраны) и переходы между ними.
// Таблицы решений привязываются к узлам через node: + kind:.

start: home

## node: home
title: Home
url: /
start: true
// На стартовом лендинге есть таблица, поэтому оба флага обязательны.
allow-start-tables: true
allow-single-kind: true

## node: catalog
title: Catalog
url: /catalog
menu: Catalog

## node: product
// Динамический экран: маршрут графа доходит до статического предшественника
// (route: catalog в таблицах), а конкретный товар открывает шаг таблицы.
title: Product
url: /products/:id

## node: cart
title: Cart
url: /cart
menu: Cart

## node: checkout
title: Checkout
url: /checkout
// Оплата описана только положительной таблицей: отказ карты проверяет провайдер.
allow-single-kind: true

## edge: cart-to-checkout
from: cart
to: checkout
- proceed to checkout
  => the checkout summary is visible
