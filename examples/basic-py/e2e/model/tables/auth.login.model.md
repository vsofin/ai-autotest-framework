# table: auth.login
title: Sign-in
role: guest
path: Login (/login) -> Dashboard (/dashboard)

## tc1: Successful sign-in [AUTH-LOGIN-01] @smoke
- open the login page
- fill the email field | "user@example.com"
- fill the password field | "secret"
- click the sign-in button
  => the dashboard is visible [AUTH-LOGIN-01]
