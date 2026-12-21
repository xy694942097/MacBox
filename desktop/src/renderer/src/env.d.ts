/// <reference types="vite/client" />

import type { MacBoxBridge } from '../../shared/ipc'

declare global {
  interface Window {
    macbox: MacBoxBridge
  }
}

export {}
