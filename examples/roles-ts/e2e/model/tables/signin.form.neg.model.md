# table: signin.form.neg
title: Sign in errors
node: signin
kind: negative
role: guest

## tc1: An empty password shows an error [AUTH-SIGNIN-02]
- fill the email field | Data.email()
- click the sign in button
  => the password error is visible
