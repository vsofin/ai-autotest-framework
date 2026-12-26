# table: checkout.pay
title: Checkout
node: checkout
kind: positive
role: customer

## tc1: Pay for the order [SHOP-CHECKOUT-01] @smoke
- check that the cart is not empty
- pay with a test card | Data.env("card", "4242 4242 4242 4242")
  => the order confirmation is visible
