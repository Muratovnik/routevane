import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  protocol,
  powerMonitor,
  session,
  shell,
  Tray,
} from 'electron'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import electronUpdater from 'electron-updater'
import { createUpdates } from './updates.mjs'
import { createRecovery } from './recovery.mjs'
import { startBackend } from './backend.mjs'
import { appURL, createTransport, externalURL, isAppURL } from './transport.mjs'

app.setName('Routevane')
app.setAppUserModelId('io.routevane.desktop')
// Overrides are explicit developer/test inputs, never inferred from cwd.
if (process.env.ROUTEVANE_DESKTOP_PROFILE) {
  app.setPath('userData', resolve(process.env.ROUTEVANE_DESKTOP_PROFILE))
}
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'routevane',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
])

let window
let tray
let backend
let quitting = false
let stopped = false
let failed = false
let requestedExitCode = 0
let updates
let unsavedComposition = false
let updateTimer
const recovery = createRecovery()

function ownsWindowRequest(event) {
  return (
    event.sender === window?.webContents &&
    event.senderFrame === event.sender.mainFrame &&
    isAppURL(event.senderFrame?.url)
  )
}
ipcMain.on('composition:dirty', (event, dirty) => {
  if (ownsWindowRequest(event) && typeof dirty === 'boolean')
    unsavedComposition = dirty
})

function confirmDiscard() {
  if (!unsavedComposition || !window || window.isDestroyed()) return true
  const ru = app.getLocale().startsWith('ru')
  foreground()
  return (
    dialog.showMessageBoxSync(window, {
      type: 'question',
      title: 'Routevane',
      message: ru
        ? 'Выйти из Routevane? Несохранённые изменения могут быть потеряны.'
        : 'Leave Routevane? Unsaved changes may be lost.',
      buttons: ru ? ['Остаться', 'Уйти'] : ['Stay', 'Leave'],
      defaultId: 0,
      cancelId: 0,
    }) === 1
  )
}
ipcMain.handle('updates:state', (event, ...args) => {
  if (!ownsWindowRequest(event) || args.length)
    throw new Error('request_rejected')
  return updates?.snapshot() ?? { status: 'disabled' }
})
ipcMain.handle('updates:apply', (event, ...args) => {
  if (!ownsWindowRequest(event) || args.length)
    throw new Error('request_rejected')
  void updates?.apply()
})

function foreground() {
  if (!window || window.isDestroyed()) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

function failure() {
  if (failed || quitting) return
  failed = true
  const ru = app.getLocale().startsWith('ru')
  dialog.showErrorBox(
    'Routevane',
    ru
      ? 'Не удалось запустить Routevane или связь с приложением прервалась. Проверьте, не заняты ли каталог данных или порт другим приложением, затем запустите Routevane снова.'
      : 'Routevane could not start or its backend stopped. Check whether another application is using its data folder or port, then start Routevane again.',
  )
  requestedExitCode = 1
  app.quit()
}

async function openExternal(value) {
  const url = externalURL(value)
  if (!url) return
  const ru = app.getLocale().startsWith('ru')
  const result = await dialog.showMessageBox(window, {
    type: 'question',
    title: 'Routevane',
    message: ru
      ? 'Открыть ссылку в браузере?'
      : 'Open this link in your browser?',
    detail: url,
    buttons: ru ? ['Отмена', 'Открыть'] : ['Cancel', 'Open'],
    defaultId: 0,
    cancelId: 0,
  })
  if (result.response === 1) await shell.openExternal(url)
}

// A window the operator cannot see is a window that cannot carry a question.
async function ask(message, buttons) {
  foreground()
  if (!window || window.isDestroyed()) return undefined
  const { response } = await dialog.showMessageBox(window, {
    type: 'warning',
    title: 'Routevane',
    message,
    buttons,
    defaultId: 0,
    cancelId: 0,
  })
  return response
}

// A load can fail on a start-up race or a transport that dropped one document,
// and succeed on the next attempt. The operator decides; the attempts are
// counted so a reload that keeps failing ends instead of asking forever.
async function recoverLoad() {
  const ru = app.getLocale().startsWith('ru')
  const answer = await ask(
    ru
      ? 'Не удалось открыть интерфейс Routevane.'
      : 'Routevane could not open its interface.',
    ru ? ['Повторить', 'Выйти'] : ['Retry', 'Quit'],
  )
  if (answer === 1) app.quit()
  else if (
    answer === 0 &&
    recovery.retried() &&
    window?.isDestroyed() === false
  )
    await window.loadURL(appURL)
}

// Waiting is the operator's call. Nothing here kills the window on a timer.
async function recoverHang() {
  const ru = app.getLocale().startsWith('ru')
  const answer = await ask(
    ru ? 'Routevane не отвечает.' : 'Routevane is not responding.',
    ru ? ['Подождать', 'Выйти'] : ['Wait', 'Quit'],
  )
  if (answer === 1) app.quit()
}

async function start() {
  const here = fileURLToPath(new URL('.', import.meta.url))
  const root = resolve(here, '../..')
  const resources = app.isPackaged
    ? process.resourcesPath
    : join(root, '../.cache/build')
  const assets = app.isPackaged
    ? join(app.getAppPath(), 'assets')
    : join(root, '../.cache/desktop/assets')
  const binary = join(
    resources,
    process.platform === 'win32' ? 'routevane.exe' : 'routevane',
  )
  const catalog = app.isPackaged
    ? join(resources, 'catalog')
    : join(root, '../catalog')
  const data = process.env.ROUTEVANE_DESKTOP_DATA
    ? resolve(process.env.ROUTEVANE_DESKTOP_DATA)
    : join(app.getPath('userData'), 'data')
  await mkdir(data, { recursive: true })
  if (quitting) return
  const origin = await connectBackend({ binary, catalog, data })
  if (quitting || !origin) return
  const identity = await fetch(origin, {
    headers: { 'X-Routevane-Desktop': backend.token },
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
  })
  await identity.body?.cancel()
  if (
    !identity.ok ||
    !/^sha256-[a-f0-9]{64}$/.test(
      identity.headers.get('X-Routevane-UI-Digest') ?? '',
    )
  ) {
    throw new Error('embedded_ui_unavailable')
  }
  const ses = session.defaultSession
  ses.protocol.handle('routevane', createTransport(origin, backend.token))
  const canWriteClipboard = (contents, permission, origin) =>
    permission === 'clipboard-sanitized-write' &&
    contents === window?.webContents &&
    isAppURL(origin)
  ses.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(canWriteClipboard(contents, permission, details.requestingUrl)),
  )
  ses.setPermissionCheckHandler(canWriteClipboard)
  ses.webRequest.onBeforeRequest((details, callback) => {
    callback({
      cancel:
        !isAppURL(details.url) &&
        !details.url.startsWith('blob:routevane://app/'),
    })
  })
  window = new BrowserWindow({
    title: 'Routevane',
    width: 1440,
    height: 960,
    show: false,
    autoHideMenuBar: true,
    icon: join(assets, 'icon.png'),
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      additionalArguments: [`--routevane-origin=${origin}`],
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
    },
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isAppURL(url)) void window.loadURL(url)
    else void openExternal(url).catch(() => {})
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAppURL(url)) {
      event.preventDefault()
      void openExternal(url).catch(() => {})
    }
  })
  window.webContents.on('will-attach-webview', (event) =>
    event.preventDefault(),
  )
  window.webContents.on('will-prevent-unload', (event) => {
    if (quitting || confirmDiscard()) event.preventDefault()
  })
  window.webContents.on('render-process-gone', () => {
    unsavedComposition = false
    failure()
  })
  window.webContents.on('did-navigate', () => {
    unsavedComposition = false
  })
  window.webContents.on('did-finish-load', () => recovery.loaded())
  window.webContents.on(
    'did-fail-load',
    (event, errorCode, description, url, isMainFrame) => {
      if (failed || quitting) return
      const action = recovery.failed({ isMainFrame, errorCode })
      if (action === 'stop') failure()
      else if (action === 'retry') void recoverLoad().catch(() => {})
    },
  )
  window.on('unresponsive', () => {
    if (!failed && !quitting && recovery.unresponsive())
      void recoverHang().catch(() => {})
  })
  window.on('responsive', () => recovery.responsive())
  const ru = app.getLocale().startsWith('ru')
  const trayImage = nativeImage
    .createFromPath(
      join(
        assets,
        process.platform === 'darwin' ? 'trayTemplate.png' : 'icon.png',
      ),
    )
    .resize({ width: 20, height: 20 })
  if (process.platform === 'darwin') trayImage.setTemplateImage(true)
  tray = new Tray(trayImage)
  tray.setToolTip('Routevane')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: ru ? 'Открыть Routevane' : 'Open Routevane', click: foreground },
      { type: 'separator' },
      { id: 'quit', label: ru ? 'Выйти' : 'Quit', click: () => app.quit() },
    ]),
  )
  tray.on('click', foreground)
  let notified = false
  window.on('close', (event) => {
    if (quitting || !tray || tray.isDestroyed()) return
    event.preventDefault()
    window.hide()
    if (!notified && Notification.isSupported()) {
      notified = true
      new Notification({
        title: 'Routevane',
        body: ru
          ? 'Приложение продолжает работать в трее. Чтобы завершить работу, выберите «Выйти».'
          : 'Routevane is still running in the tray. Choose Quit there to stop it.',
      }).show()
    }
  })
  window.on('closed', () => {
    window = undefined
    app.quit()
  })
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
      { role: 'fileMenu', submenu: [{ role: 'quit' }] },
      { role: 'editMenu' },
      {
        role: 'viewMenu',
        submenu: [
          { role: 'reload' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { role: 'togglefullscreen' },
        ],
      },
    ]),
  )
  // A first load that fails is answered by the recovery question above, not by
  // the fatal path: the operator still gets a window and another attempt.
  await window.loadURL(appURL).catch(() => {})
  if (quitting) return
  foreground()
  if (
    app.isPackaged &&
    process.platform === 'win32' &&
    existsSync(join(resources, 'desktop-installed'))
  ) {
    const { autoUpdater } = electronUpdater
    updates = createUpdates({
      updater: autoUpdater,
      notify: (state) => {
        if (window && !window.isDestroyed())
          window.webContents.send('updates:state', state)
      },
      install: async () => {
        // Stop owned work BEFORE NSIS may replace the Go executable or files.
        // Normal Quit never installs a cached update without a fresh click.
        if (!confirmDiscard()) return false
        quitting = true
        await backend.stop()
        stopped = true
        autoUpdater.once('error', () => {
          // If the installer cannot start, reopen the unchanged application.
          app.relaunch()
          app.exit(1)
        })
        autoUpdater.quitAndInstall(true, true)
      },
    })
    setTimeout(() => void updates.check(), 3000).unref()
    updateTimer = setInterval(() => void updates.check(), 4 * 60 * 60 * 1000)
    updateTimer.unref()
    powerMonitor.on('resume', () => void updates.check())
  }
}

async function connectBackend(options) {
  let recoverPort = false
  for (;;) {
    backend = startBackend({ ...options, recoverPort })
    try {
      const origin = await backend.ready
      void backend.exited.then(() => {
        if (!quitting) failure()
      })
      return origin
    } catch (error) {
      await backend.stop()
      if (quitting) return
      if (error.message !== 'desktop_port_unavailable' || recoverPort)
        throw error
      const ru = app.getLocale().startsWith('ru')
      const { response } = await dialog.showMessageBox({
        type: 'warning',
        title: 'Routevane',
        message: ru
          ? 'Локальный адрес Routevane недоступен.'
          : 'Routevane’s local address is unavailable.',
        detail: ru
          ? 'Выбор нового порта восстановит запуск. Данные и токены подписок сохранятся, но во всех ранее скопированных ссылках подписок нужно будет заменить номер порта. Другие приложения продолжат работать.'
          : 'Choosing a new port restores startup. Your data and subscription tokens stay intact, but you must update the port in every previously copied subscription address. Other applications keep running.',
        buttons: ru
          ? ['Выйти', 'Выбрать новый порт']
          : ['Quit', 'Choose new port'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      if (quitting) return
      if (response !== 1) {
        app.quit()
        return
      }
      recoverPort = true
    }
  }
}

app.on('before-quit', (event) => {
  if (stopped) return
  event.preventDefault()
  if (quitting || !confirmDiscard()) return
  quitting = true
  updates?.close()
  clearInterval(updateTimer)
  if (window && !window.isDestroyed()) window.hide()
  if (tray && !tray.isDestroyed()) {
    const ru = app.getLocale().startsWith('ru')
    tray.setToolTip(
      ru ? 'Routevane — завершение работы' : 'Routevane — shutting down',
    )
    tray.setContextMenu(
      Menu.buildFromTemplate([
        {
          label: ru ? 'Завершаем операции…' : 'Finishing operations…',
          enabled: false,
        },
      ]),
    )
  }
  void (async () => {
    await backend?.stop()
    tray?.destroy()
    stopped = true
    app.exit(requestedExitCode)
  })()
})
app.on('window-all-closed', () => app.quit())
app.on('activate', foreground)
app.on('second-instance', foreground)
process.on('SIGINT', () => app.quit())
process.on('SIGTERM', () => app.quit())

if (!app.requestSingleInstanceLock()) {
  stopped = true
  app.quit()
} else {
  void app.whenReady().then(start).catch(failure)
}
