# table: order.view
title: Order
node: order
kind: positive
route: orders
role: customer

## tc1: Open the first order [SHOP-ORDER-01] @smoke
- open the first order
  => the order number is visible
  => the order total is visible
