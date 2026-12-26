export default function AdminUsersPage() {
    return (
        <section>
            <input data-testid="users-search" />
            <button data-testid="users-search-submit">Search</button>
            <ul data-testid="users-list">
                <li>user@example.com</li>
            </ul>
            <p data-testid="users-blocked-row">blocked@example.com</p>
        </section>
    );
}
