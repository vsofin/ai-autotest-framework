// Page Object графа customer: явных переходов нет. Таблицы стартового узла
// выполняются сразу на списке заказов, а карточку заказа открывает шаг таблицы
// (route: orders). Файл оставлен, чтобы структура проекта была одинаковой
// для всех ролей.

import { definePage } from "ai-autotest-framework/runtime";

export const { actions, checks, action, check } = definePage();
