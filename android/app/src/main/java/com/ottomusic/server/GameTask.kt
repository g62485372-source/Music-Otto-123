package com.ottomusic.server

/** Задание для агента-программиста: сделать игру, проверить её в настоящем браузере и только потом собирать APK. */
object GameTask {
    private const val TEMPLATE = """ЗАДАЧА: сделай мобильную игру «{TITLE}», папка projects/{NAME}/ (главный файл index.html). Пожелания хозяина: {DESC}
Если папка уже есть, это доработка: прочитай код и правь точечно через edit_file.

ТРЕБОВАНИЯ: всё в index.html без внешних библиотек и CDN; портретный экран, viewport meta, canvas с учётом devicePixelRatio; управление касанием (pointer events, кнопки не меньше 56 px, без hover), touch-action:none, user-select:none. Экраны: старт с большой настоящей кнопкой «Играть»; игра с кнопкой паузы; конец со счётом, рекордом (localStorage в try/catch) и кнопкой «Ещё раз». Кнопки поверх canvas, не под ним. Скорость через requestAnimationFrame и delta time, сложность растёт. «Ещё раз» полностью сбрасывает состояние и не запускает второй цикл.

ПРОВЕРКА: готовый скрипт, сам не пиши: python3 tools/check_game.py projects/{NAME}/index.html (мобильный браузер, проверяет кнопку «Играть», ход игры, конец, «Ещё раз», ошибки консоли). Пиши игру ЦЕЛИКОМ ОДНИМ вызовом write_file, запусти скрипт, исправь через edit_file то, что он покажет FAIL, повтори. Лишних чтений и проверок не делай. Закончи вызовом finish: 3–5 строк, как играть и что проверено; в memory 1 короткий урок."""

    fun make(name: String, title: String, desc: String): String =
        TEMPLATE.replace("{NAME}", name).replace("{TITLE}", title).replace("{DESC}", desc)
}
