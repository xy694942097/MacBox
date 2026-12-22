import { app, BrowserWindow, nativeTheme, session, shell } from 'electron'
import * as os from 'node:os'
import * as path from 'node:path'
import { StateStore } from './store'
import { registerIpcHandlers } from './ipc'
import { CMSCache } from './cmsCache'
import { configureConfigNetwork, createConfigHttpClient } from './configNetwork'

// Keep business data and Electron's runtime/cache files in the same portable
// data root. StateStore still discovers the conventional old userData path via
// appData + app name for the one-time, non-destructive migration.
app.setName('MacBox')
app.setPath(
  'userData',
  process.env.MACBOX_STATE_DIR
    ? path.resolve(process.env.MACBOX_STATE_DIR)
    : path.join(os.homedir(), '.macbox')
)

// Media playback can autoplay after an explicit episode click / automation.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

let mainWindow: BrowserWindow | null = null

function isAllowedExternalURL(raw: string): boolean {
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

function createWindow(): void {
  const isMac = process.platform === 'darwin'
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#101215',
    title: 'MacBox',
    ...(isMac ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 18, y: 18 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false
    }
  })

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show()
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // External links never open inside the app; only explicit https/http links
    // go to the system browser, and the app does not expose shell execution.
    if (isAllowedExternalURL(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const current = mainWindow?.webContents.getURL() ?? ''
    if (url !== current) {
      event.preventDefault()
    }
  })

  const devURL = process.env.ELECTRON_RENDERER_URL
  if (devURL) {
    void mainWindow.loadURL(devURL)
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

app.whenReady().then(async () => {
  // Only element-fullscreen for the local player stage is allowed; every
  // other web permission (media devices, notifications, geolocation, etc.)
  // stays denied.
  const allowedPlaybackPermissions = new Set(['fullscreen'])
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(allowedPlaybackPermissions.has(permission))
  })
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) =>
    allowedPlaybackPermissions.has(permission)
  )

  await configureConfigNetwork()
  const store = new StateStore(createConfigHttpClient)
  await store.init()
  const cache = new CMSCache({
    cacheDir: store.getCacheDir(),
    onWarning: (message) => console.warn('[macbox] cache:', message)
  })
  await cache.init()
  nativeTheme.themeSource = store.getPreferences().appearanceMode
  registerIpcHandlers(store, () => mainWindow, cache)
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
