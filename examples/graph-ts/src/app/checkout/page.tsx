export default function CheckoutPage() {
    return (
        <section>
            <p data-testid="checkout-cart-summary">1 item</p>
            <input data-testid="checkout-card" />
            <button data-testid="checkout-pay">Pay</button>
            <h2 data-testid="checkout-confirmation">Order confirmed</h2>
        </section>
    );
}
