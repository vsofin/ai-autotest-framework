# table: cart.view.neg
title: Cart errors
node: cart
kind: negative
role: customer

## tc1: An empty cart does not allow checkout [SHOP-CART-02]
- click the checkout button
  => the empty cart message is visible
