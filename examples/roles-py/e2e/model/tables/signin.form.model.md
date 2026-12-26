# table: signin.form
title: Sign in
node: signin
kind: positive
role: guest

## tc1: Sign in with an email and a password [AUTH-SIGNIN-01] @smoke
- fill the email field | Data.email()
- fill the password field | "secret"
- click the sign in button
  => the user menu is visible
