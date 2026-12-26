# table: search.query
title: Search
node: search
kind: positive
// Публичный поиск доступен и гостю, и покупателю. Роли таблицы совпадают
// с ролями двух графов, поэтому граф задаётся явно: graph: guest.
role: guest, customer
graph: guest

## tc1: Search by a product name [SHOP-SEARCH-01] @smoke
- fill the search field | "Keyboard"
- submit the search
  => the search results show the found product
