const TOKEN = /<!--[\s\S]*?(?:-->|$)|<\?[\s\S]*?(?:\?>|$)|<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)|<!(?:[^<>[]|\[[^\]]{0,5000}\])*>|<(\/?)([\w:.-]+)((?:[^<>"']|"[^"]*"|'[^']*')*)>|[^<]+/g;
const ENTITIES = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

const decode = (text) =>
  text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, number, name) => {
    const code = hex ? parseInt(hex, 16) : Number(number);
    return name ? (ENTITIES[name] ?? all) : code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

/** Parses XML into { name, attrs, children, text, line } nodes. Returns null when it's broken. */
export function parseXml(source) {
  const root = { name: "", attrs: {}, children: [], text: "", line: 1 };
  const stack = [root];
  let line = 1;
  for (const [all, cdata, closing, name, rest] of source.matchAll(TOKEN)) {
    const parent = stack.at(-1);
    if (name === undefined) {
      if (!all.startsWith("<")) parent.text += decode(all);
      else if (cdata !== undefined) parent.text += cdata;
    } else if (closing) {
      if (parent.name !== name) return null;
      stack.pop();
    } else {
      const attrs = {};
      for (const [, key, , double, single] of rest.matchAll(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) attrs[key] = decode(double ?? single);
      const node = { name, attrs, children: [], text: "", line };
      parent.children.push(node);
      if (!rest.trimEnd().endsWith("/")) stack.push(node);
    }
    line += all.split("\n").length - 1;
  }
  return stack.length === 1 && root.children.length ? root.children[0] : null;
}

export function* walk(node) {
  yield node;
  for (const child of node.children) yield* walk(child);
}

/** Returns the value node that follows a <key> in a property list. */
export function plistValue(root, key) {
  for (const node of walk(root)) {
    const index = node.children.findIndex((child) => child.name === "key" && child.text.trim() === key);
    if (index >= 0) return node.children[index + 1] ?? null;
  }
  return null;
}
