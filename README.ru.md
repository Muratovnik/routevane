<p align="center">
  <img src="web/public/routevane-logo.svg" alt="" width="72">
</p>
<h1 align="center">Routevane</h1>
<p align="center">Списки маршрутизации для роутера или VPN-клиента, собранные на вашем компьютере.</p>
<p align="center"><a href="README.md">English</a> · <b>Русский</b></p>
<p align="center">
  <a href="https://github.com/Muratovnik/routevane/releases/latest"><img src="https://img.shields.io/github/v/release/Muratovnik/routevane?label=release&style=flat-square" alt="Последний релиз"></a>
  <a href="https://github.com/Muratovnik/routevane/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Muratovnik/routevane/ci.yml?branch=main&label=checks&style=flat-square" alt="Статус CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Muratovnik/routevane?style=flat-square" alt="Лицензия MIT"></a>
</p>

<p align="center"><a href="#скачать-и-запустить">Установка</a> · <a href="#собрать-первый-профиль">Первый профиль</a> · <a href="docs/ru/README.md">Документация</a></p>

Если роутер уже направляет трафик отдельных сервисов через VPN, Routevane
поможет собрать и обновлять списки назначений для этих правил. Например, для
роутера с KeeneticOS 5.0 или новее можно взять готовый список YouTube и выгрузить
группу DNS-маршрутов для действующей схемы маршрутизации.

Объедините готовые и свои списки в профиль, выгружайте его в форматах разных
устройств и обновляйте списки вручную или по расписанию. При неудачной сборке
по расписанию останется доступен последний корректный файл. Routevane
работает на вашем компьютере без учётной записи, а маршрутизацию через уже
настроенный VPN в этом примере выполняет роутер после импорта правил.

![Раздел «Списки» с примерами списков и категорий](docs/images/lists.png)

## Скачать и запустить

Скачайте установщик или ZIP из раздела **Assets** на
[странице последнего релиза](https://github.com/Muratovnik/routevane/releases/latest).
Файл `SHA256SUMS` из того же релиза поможет [проверить загрузку](docs/ru/installation.md#проверить-загрузку).
В пакетах есть всё необходимое для запуска Routevane.

### Настольное приложение (Windows)

На Windows x64 запустите `Routevane-X.Y.Z-x64-setup.exe`. Приложение установится
для текущего пользователя без прав администратора и откроется в своём окне.
SmartScreen может предупредить о неизвестном издателе, так как установщик
пока не подписан. [Установка и обновление приложения](docs/ru/installation.md#настольное-приложение-windows).

### Пакет CLI (Windows, Linux, macOS)

Распакуйте ZIP для своей платформы целиком. Есть пакеты для Windows и Linux
(x64 и ARM64) и для macOS 13 или новее (Apple silicon).
В Windows дважды щёлкните `start-routevane.cmd`. В Linux или macOS выполните
`sh ./start-routevane.sh` в распакованной папке. Если браузер не открылся,
перейдите на **http://127.0.0.1:8765**. Держите терминал открытым, пока работаете.
[Варианты запуска и резервные копии](docs/ru/installation.md#пакет-cli-windows-linux-macos).

## Собрать первый профиль

1. Откройте **«Профили → Собрать профиль»**. Назовите профиль **YouTube**
   и отметьте список **YouTube**.
2. В поле **«Формат»** выберите **«DNS-маршруты (группы FQDN)»**, затем нажмите
   **«Создать и подготовить»**.
3. Скачайте подготовленный файл `.txt` со страницы профиля. Его можно
   посмотреть без роутера. Как применить правила, описано в
   [руководстве по отправке на устройство](docs/ru/usage.md#применение-артефакта-к-устройству).

Ссылки подписки работают только на компьютере с запущенным Routevane.
Если вам нужна ссылка, сохраните её при появлении: секрет показывается
один раз. Автоматическую отправку правил на устройство можно отдельно
включить в разделе **«Подключения»**.

## Поддерживаемые форматы

Маршруты IPv4 и группы FQDN для Keenetic, sing-box, OpenWrt, MikroTik и
AmneziaVPN. Способы импорта и результаты проверок по платформам перечислены
в [руководстве по форматам](docs/ru/usage.md#поддерживаемые-форматы).

## Состояние проекта

Доставка на Keenetic покрыта тестами протокола. Пока не проверены работа на
физическом роутере Keenetic, интеграция с межсетевым экраном OpenWrt,
выполнение скрипта на MikroTik, импорт в AmneziaVPN и перезагрузка sing-box
на лету. [Ограничения и открытые задачи](docs/requirements.md#open-work-and-limits)
· [Журнал изменений](CHANGELOG.md) (англ.)

## Документация

[Установка, обновление и резервные копии](docs/ru/installation.md) ·
[CLI, свои списки и отправка на устройство](docs/ru/usage.md) ·
[Плагины](examples/plugins/README.md) и [SDK](sdk/routevaneplugin/README.md) ·
[Участие в разработке](CONTRIBUTING.md) (англ.) · [Все документы](docs/ru/README.md)

## Помощь

Сообщайте об ошибках в [GitHub Issues](https://github.com/Muratovnik/routevane/issues).
Укажите версию Routevane, операционную систему, тип пакета и точный текст ошибки.
Храните ссылки подписки, пароли и базы данных у себя.
Об уязвимостях сообщайте согласно [политике безопасности](SECURITY.md) (англ.).

## Лицензия

[MIT](LICENSE)
