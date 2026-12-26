import type { ReactNode } from "react";

// Каркас приложения: публичное меню и меню авторизованного пользователя.
export default function RootLayout({ children }: { children: ReactNode }) {
    return (
        <html lang="en">
            <body>
                <nav>
                    <a data-testid="menu-signin" href="/signin">
                        Sign in
                    </a>
                    <a data-testid="menu-search" href="/search">
                        Search
                    </a>
                    <span data-testid="user-menu">Account</span>
                </nav>
                <main>{children}</main>
            </body>
        </html>
    );
}
