# table: product.view
title: Product page
node: product
kind: positive
// Маршрут графа останавливается на каталоге: дальше шаг таблицы открывает товар.
route: catalog
role: customer

## tc1: Open a product from the catalog [SHOP-PRODUCT-01, SHOP-PRODUCT-04] @smoke
- open the first product
  // У каждого ожидания своё требование: доказательство не смешивается.
  => the product title is visible [SHOP-PRODUCT-01]
  => the product price is visible [SHOP-PRODUCT-04]

## tc2: Open a product from the cart [SHOP-PRODUCT-03]
// Кейс переопределяет маршрут таблицы: сюда приходят из корзины.
route: cart
- open the product from the cart
  => the product title is visible
