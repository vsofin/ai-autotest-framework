# table: product.view.neg
title: Product page errors
node: product
kind: negative
route: catalog
role: customer

## tc1: An unknown product shows an error [SHOP-PRODUCT-02]
- open a product with an unknown id
  => the not found error is visible
