export default function SignInPage() {
    return (
        <form>
            <input data-testid="signin-email" />
            <input data-testid="signin-password" type="password" />
            <button data-testid="signin-submit">Sign in</button>
            <p data-testid="signin-password-error">Enter a password.</p>
        </form>
    );
}
