# table: order.view.neg
title: Order errors
node: order
kind: negative
route: orders
role: customer

## tc1: An order of another customer is denied [SHOP-ORDER-02]
- open an order of another customer
  => the access denied message is visible
