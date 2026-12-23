import * as cheerio from 'cheerio'

// TVBox's built-in cheerio module is imported with a default import
// (`import cheerio from 'assets://js/lib/cheerio.min.js'`), and rules attach their
// own helpers such as `jp` and `jinja2` to that object. A module namespace cannot
// take extra properties, so the default export is a plain copy of the cheerio API.
const api = { ...cheerio, load: cheerio.load }
export default api
export { load } from 'cheerio'
