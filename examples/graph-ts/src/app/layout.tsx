import type { ReactNode } from "react";

// Каркас приложения: главное меню и футер. Адреса data-testid читает
// extractTsTestIds, поэтому тесты и гейт видят один и тот же список.
export default function RootLayout({ children }: { children: ReactNode }) {
    return (
        <html lang="en">
            <body>
                <nav>
                    <a data-testid="menu-catalog" href="/catalog">
                        Catalog
                    </a>
                    <a data-testid="menu-cart" href="/cart">
                        Cart
                    </a>
                </nav>
                <main>{children}</main>
                <footer data-testid="footer-legal">Shop</footer>
            </body>
        </html>
    );
}
