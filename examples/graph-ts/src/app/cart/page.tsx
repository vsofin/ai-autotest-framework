export default function CartPage() {
    return (
        <section>
            <ul data-testid="cart-items" />
            <a data-testid="cart-product-link" href="/products/1">
                Keyboard
            </a>
            <button data-testid="cart-recommended-add">Add to cart</button>
            <button data-testid="cart-checkout">Checkout</button>
            <p data-testid="cart-empty">Your cart is empty.</p>
        </section>
    );
}
