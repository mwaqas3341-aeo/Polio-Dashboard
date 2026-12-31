// Helpers shared by the tests: reading inline <script> blocks out of an HTML file and
// pulling individual definitions (functions/consts) out of the larger browser scripts.
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");

/** Every inline <script> block of an HTML file (script tags with a src= are skipped). */
function inlineScripts(htmlFile) {
  const html = fs.readFileSync(path.resolve(ROOT, htmlFile), "utf8");
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  const out = [];
  let m;
  while ((m = re.exec(html))) out.push(m[1]);
  return out;
}

/** All inline script text of a page joined together. */
const inlineScript = (htmlFile) => inlineScripts(htmlFile).join("\n");

/** The source text of a single top-level definition, e.g. definition("assets/js/forms.js", /^FS\.rv = .*$/m). */
function definition(file, regex) {
  const src = fs.readFileSync(path.resolve(ROOT, file), "utf8");
  const m = src.match(regex);
  if (!m) throw new Error(`definition not found in ${file}: ${regex}`);
  return m[0];
}

/** Evaluates definition snippets inside a fresh function scope and returns the object they filled. */
function build(names, code) {
  const body = names.map(n => `const ${n} = {};`).join("\n") + "\n" + code + "\nreturn { " + names.join(", ") + " };";
  return new Function(body)();
}

/** Runs code with a tiny fake DOM: element ids map to { value, textContent, innerHTML, style }. */
function withDom(ids, code) {
  const els = {};
  for (const id of ids) els[id] = { id, value: "", textContent: "", innerHTML: "", style: {}, addEventListener() {} };
  const document = { getElementById: (id) => els[id] || null, querySelector: () => null };
  return new Function("document", "els", code)(document, els);
}

module.exports = { ROOT, inlineScript, inlineScripts, definition, build, withDom };
