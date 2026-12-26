export default function CatalogPage() {
    return (
        <section>
            <input data-testid="catalog-search" />
            <button data-testid="catalog-search-submit">Search</button>
            <ul data-testid="catalog-results">
                <li>
                    <a data-testid="catalog-product-link" href="/products/1">
                        Keyboard
                    </a>
                </li>
            </ul>
            <p data-testid="catalog-empty-query">Enter a product name.</p>
            <p data-testid="catalog-name-error">The name is too long.</p>
        </section>
    );
}
