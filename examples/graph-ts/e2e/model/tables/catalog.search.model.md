# table: catalog.search
title: Catalog search
node: catalog
kind: positive
role: customer

## tc1: Search by a product name [SHOP-CATALOG-01] @smoke
- fill the search field | "Keyboard"
- submit the search
  => the product list shows the found product
