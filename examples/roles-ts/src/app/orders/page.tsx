export default function OrdersPage() {
    return (
        <section>
            <input data-testid="orders-status" list="order-statuses" />
            <datalist id="order-statuses">
                <option value="paid" />
            </datalist>
            <ul data-testid="orders-list">
                <li>
                    <a data-testid="orders-order-link" href="/orders/1">
                        Order 1
                    </a>
                </li>
            </ul>
            <p data-testid="orders-status-error">Unknown status.</p>
        </section>
    );
}
