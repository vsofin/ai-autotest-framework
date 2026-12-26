# table: users.list
title: Users
node: users
kind: positive
role: admin

## tc1: Search the users by email [ADMIN-USERS-01] @smoke
- fill the user search field | "user@example.com"
- submit the user search
  => the user list shows the found user
