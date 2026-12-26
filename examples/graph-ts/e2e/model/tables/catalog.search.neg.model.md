# table: catalog.search.neg
title: Catalog search errors
node: catalog
kind: negative
role: customer

## tc1: An empty search query shows a message [SHOP-CATALOG-02]
- submit the search without a query
  => the empty query message is visible

## tc2: A 41 character name is rejected [SHOP-CATALOG-03]
// Граница из требования «from 2 to 40» проверяется значением 41 из генератора.
- fill the search field | Data.text(41)
- submit the search
  => the name length error is visible
