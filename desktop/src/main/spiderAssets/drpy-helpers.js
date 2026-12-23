import cheerio from "assets://js/lib/cheerio.min.js";

// drpy2 expects the host app to provide pdfh, pdfa and pd. A rule such as
// "ul.list&&li&&a&&title" is a chain: every "&&" part selects inside the result of
// the previous part, and the last part of pdfh/pd names what to read (Text, Html or
// an attribute). The behaviour follows TVBox's HtmlParser so existing rules parse
// the same way as in the apps they were written for.

// A step that already picks elements itself is not narrowed to its first match.
const OWN_INDEX = /:eq|:lt|:gt|:first|:last|^body$|^#/;
const URL_IN_STYLE = /url\((.*?)\)/;
// Attributes that hold a link, so a relative value is completed with the page URL.
const LINK_ATTRIBUTE = /(url|src|href|-original|-src|-play|-url|style)$/i;
const SPECIAL_LINK = /^(ftp|magnet|thunder|ws):/i;

// "div--span" or "div:eq(-1)--span": the selector, the optional :eq index and the
// selectors to remove from the result.
function parseStep(step) {
  let selector = step;
  let index = null;
  let excludes = [];
  if (step.includes(":eq")) {
    selector = step.slice(0, step.indexOf(":eq"));
    let position = step.slice(step.indexOf(":eq") + 1);
    if (position.includes("--")) {
      const parts = position.split("--");
      excludes = parts.slice(1);
      position = parts[0];
    }
    if (selector.includes("--")) {
      const parts = selector.split("--");
      excludes = parts.slice(1);
      selector = parts[0];
    }
    const parsed = Number.parseInt(position.replace("eq(", "").replace(")", ""), 10);
    index = Number.isNaN(parsed) ? 0 : parsed;
  } else if (step.includes("--")) {
    const parts = step.split("--");
    excludes = parts.slice(1);
    selector = parts[0];
  }
  return { selector, index, excludes };
}

// Steps of a chain are narrowed to their first match, except the last step of a
// list rule, which must return every match.
function addImplicitIndex(rule, narrowLastStep) {
  if (!rule.includes("&&")) {
    const last = rule.split(" ").pop();
    return !OWN_INDEX.test(last) && narrowLastStep ? rule + ":eq(0)" : rule;
  }
  return rule.split("&&").map((part, position, parts) => {
    const last = part.split(" ").pop();
    const keepAll = !narrowLastStep && position >= parts.length - 1;
    return !OWN_INDEX.test(last) && !keepAll ? part + ":eq(0)" : part;
  }).join(" ");
}

function runSteps($, rule, narrowLastStep) {
  let nodes = null;
  for (const step of addImplicitIndex(rule, narrowLastStep).split(" ")) {
    const { selector, index, excludes } = parseStep(step);
    nodes = nodes ? nodes.find(selector) : $(selector);
    if (index !== null) {
      nodes = nodes.eq(index < 0 ? nodes.length + index : index);
    }
    if (excludes.length > 0 && nodes.length > 0) {
      // Remove from a copy: the caller may read the same elements again.
      nodes = nodes.clone();
      for (const excluded of excludes) nodes.find(excluded).remove();
    }
    if (nodes.length === 0) break;
  }
  return nodes;
}

function firstAttribute(nodes, name) {
  for (const element of nodes.toArray()) {
    if (element.attribs[name] !== undefined) return element.attribs[name];
  }
  return "";
}

function readHtml(html, rule, pageUrl) {
  const $ = cheerio.load(String(html ?? ""));
  if (rule === "body&&Text" || rule === "Text") return $.root().text();
  if (rule === "body&&Html" || rule === "Html") return $.root().html();
  let option = "";
  if (rule.includes("&&")) {
    const parts = rule.split("&&");
    option = parts[parts.length - 1];
    rule = parts.slice(0, -1).join("&&");
  }
  const nodes = runSteps($, rule, true);
  if (!nodes || nodes.length === 0) return "";
  if (option === "Text") {
    // Jsoup collapses whitespace in Element.text(); rules were written against that.
    return nodes.text().replace(/\s+/g, " ").trim();
  }
  if (option === "Html") return nodes.html();
  if (!option) return nodes.first().toString();
  let result = firstAttribute(nodes, option);
  if (/style/i.test(option) && result.includes("url(")) {
    const url = URL_IN_STYLE.exec(result);
    if (url) result = url[1].replace(/^['"](.*)['"]$/, "$1");
  }
  if (result && pageUrl && LINK_ATTRIBUTE.test(option) && !SPECIAL_LINK.test(result)) {
    if (result.includes("http")) result = result.slice(result.indexOf("http"));
    else result = joinUrl(pageUrl, result);
  }
  return result;
}

function readList(html, rule) {
  const $ = cheerio.load(String(html ?? ""));
  const nodes = runSteps($, rule, false);
  return nodes ? nodes.toArray().map((element) => $.html(element)) : [];
}

globalThis.pdfh = function(html, rule) {
  return readHtml(html, rule, "");
};
globalThis.pdfa = function(html, rule) {
  return readList(html, rule);
};
globalThis.pd = function(html, rule, pageUrl) {
  return readHtml(html, rule, pageUrl || globalThis.MY_URL || "");
};
