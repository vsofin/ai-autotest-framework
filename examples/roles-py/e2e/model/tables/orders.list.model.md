# table: orders.list
title: Orders
node: orders
kind: positive
role: customer

## tc1: Filter the orders by status [SHOP-ORDERS-01] @smoke
- select the paid status
  => the order list shows the paid order
// Сценарий продолжается на карточке заказа: генератор соберёт цепочку.
-> link: order | order.view.tc1
