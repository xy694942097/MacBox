import CryptoJS from 'crypto-js'

// Canonical TVBox rules commonly import crypto-js only for this global.
globalThis.CryptoJS = CryptoJS
export default CryptoJS
