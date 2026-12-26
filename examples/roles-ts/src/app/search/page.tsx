export default function SearchPage() {
    return (
        <section>
            <input data-testid="search-query" />
            <button data-testid="search-submit">Search</button>
            <ul data-testid="search-results">
                <li>Keyboard</li>
            </ul>
        </section>
    );
}
