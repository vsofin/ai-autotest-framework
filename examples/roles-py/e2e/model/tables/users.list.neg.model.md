# table: users.list.neg
title: Users errors
node: users
kind: negative
role: admin

## tc1: A blocked user is not in the list [ADMIN-USERS-02]
- fill the user search field | "blocked@example.com"
- submit the user search
  => the blocked user is not in the list
