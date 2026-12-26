# graph: guest
// Публичная часть магазина: стартовый лендинг, вход и поиск.
role: guest
start: home

## node: home
title: Home
url: /
start: true
allow-start-tables: true
allow-single-kind: true

## node: signin
title: Sign in
url: /signin
menu: Sign in

## node: search
title: Search
url: /search
menu: Search
// Поиск покрыт только положительной таблицей: негативные сценарии входа
// закрыты таблицами узла signin.
allow-single-kind: true
