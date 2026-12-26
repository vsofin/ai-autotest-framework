# Shop

## Home

| Code | Requirement | Role | Screen | Check | Visibility |
| --- | --- | --- | --- | --- | --- |
| `SHOP-HOME-01` | A guest opens the home page. | guest | / | UI | guest |

## Search

| Code | Requirement | Role | Screen | Check | Visibility |
| --- | --- | --- | --- | --- | --- |
| `SHOP-SEARCH-01` | A guest searches the catalog by a product name. | guest | /search | UI | guest, customer |

## Orders

| Code | Requirement | Role | Screen | Check | Visibility |
| --- | --- | --- | --- | --- | --- |
| `SHOP-ORDERS-01` | A customer filters the order list by status. | customer | /orders | UI | customer |
| `SHOP-ORDERS-02` | The order list shows an error for an unknown status. | customer | /orders | UI | customer |

## Order

| Code | Requirement | Role | Screen | Check | Visibility |
| --- | --- | --- | --- | --- | --- |
| `SHOP-ORDER-01` | A customer opens an order from the order list. | customer | /orders/:id | UI | customer |
| `SHOP-ORDER-02` | A customer cannot open an order of another customer. | customer | /orders/:id | UI | customer |
