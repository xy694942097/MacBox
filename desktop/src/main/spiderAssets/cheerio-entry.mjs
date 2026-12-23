import * as cheerio from 'cheerio'
import { JSONPath } from 'jsonpath-plus'
import nunjucks from 'nunjucks'

// drpy2 reads JSON APIs with JSONPath and builds filter URLs from Jinja templates.
// Both are reached as members of the cheerio object.
const query = (path, json) => JSONPath({ path: String(path ?? ''), json })
const jinja2 = (template, data) => nunjucks.renderString(String(template ?? ''), data)

// TVBox's built-in cheerio module is imported with a default import
// (`import cheerio from 'assets://js/lib/cheerio.min.js'`), and rules attach their
// own helpers such as `jp` and `jinja2` to that object. A module namespace cannot
// take extra properties, so the default export is a plain copy of the cheerio API.
const api = { ...cheerio, load: cheerio.load, jp: query, jinja2 }
export default api
export { load } from 'cheerio'
