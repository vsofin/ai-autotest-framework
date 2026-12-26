# table: orders.list.neg
title: Orders errors
node: orders
kind: negative
role: customer

## tc1: An unknown status shows an error [SHOP-ORDERS-02]
- select an unknown status | Data.text(8)
  => the status error is visible
