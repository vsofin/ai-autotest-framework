# table: cart.view
title: Cart
node: cart
kind: positive
role: customer

## tc1: Add a product to the cart [SHOP-CART-01] @smoke
- add the first recommended product to the cart
  => the cart shows the added product
// Сценарий продолжается на экране оплаты: генератор соберёт цепочку runChain.
-> link: checkout | checkout.pay.tc1
