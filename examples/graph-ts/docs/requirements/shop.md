# Shop

## Home

| Code | Requirement | Role | Screen | Check | Visibility |
| --- | --- | --- | --- | --- | --- |
| `SHOP-HOME-01` | A customer opens the home page. | customer | / | UI | customer |

## Catalog

| Code | Requirement | Role | Screen | Check | Visibility |
| --- | --- | --- | --- | --- | --- |
| `SHOP-CATALOG-01` | A customer searches the catalog by a product name. | customer | /catalog | UI | customer |
| `SHOP-CATALOG-02` | The catalog does not show products for an empty search query. | customer | /catalog | UI | customer |
| `SHOP-CATALOG-03` | A product name has from 2 to 40 characters. | customer | /catalog | UI | customer |

## Product

| Code | Requirement | Role | Screen | Check | Visibility |
| --- | --- | --- | --- | --- | --- |
| `SHOP-PRODUCT-01` | A customer opens a product page from the catalog. | customer | /products/:id | UI | customer |
| `SHOP-PRODUCT-02` | The product page shows an error for an unknown product. | customer | /products/:id | UI | customer |
| `SHOP-PRODUCT-03` | A customer opens a product page from the cart. | customer | /products/:id | UI | customer |
| `SHOP-PRODUCT-04` | The product page shows the price with a currency sign. | customer | /products/:id | UI | customer |

## Cart

| Code | Requirement | Role | Screen | Check | Visibility |
| --- | --- | --- | --- | --- | --- |
| `SHOP-CART-01` | A customer adds a product to the cart. | customer | /cart | UI | customer |
| `SHOP-CART-02` | The cart does not allow checkout when the cart is empty. | customer | /cart | UI | customer |

## Checkout

| Code | Requirement | Role | Screen | Check | Visibility |
| --- | --- | --- | --- | --- | --- |
| `SHOP-CHECKOUT-01` | A customer pays for the order if the cart is not empty. | customer | /checkout | UI | customer |

## Pricing

| Code | Requirement | Role | Screen | Check | Visibility |
| --- | --- | --- | --- | --- | --- |
| `SHOP-PRICE-01` | The price calculation uses integer cents. | customer | - | reference | customer |
