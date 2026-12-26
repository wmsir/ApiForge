type Obj = Record<string, unknown>;

interface DomNode {
  tag: string;
  attrs: Record<string, string>;
  children: DomNode[];
  text: string;
}

const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);

function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (let m = re.exec(raw); m; m = re.exec(raw)) attrs[m[1]!] = m[2] ?? m[3] ?? m[4] ?? "";
  return attrs;
}

function parseMarkup(src: string, htmlMode: boolean): DomNode {
  const root: DomNode = { tag: "#root", attrs: {}, children: [], text: "" };
  const stack: DomNode[] = [root];
  const cleaned = src.replace(/<!--[\s\S]*?-->/g, "").replace(/<\?[\s\S]*?\?>/g, "").replace(/<!DOCTYPE[^>]*>/gi, "");
  const tokenRe = /<(\/)?([a-zA-Z0-9_:-]+)([^>]*?)(\/)?>|([^<]+)/g;
  for (let m = tokenRe.exec(cleaned); m; m = tokenRe.exec(cleaned)) {
    const parent = stack[stack.length - 1] ?? root;
    if (m[5] !== undefined) {
      if (m[5]) parent.text += m[5];
      continue;
    }
    const closing = Boolean(m[1]);
    const tag = htmlMode ? m[2]!.toLowerCase() : m[2]!;
    if (closing) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i]!.tag === tag) { stack.length = i; break; }
      }
      continue;
    }
    const node: DomNode = { tag, attrs: parseAttrs(m[3] ?? ""), children: [], text: "" };
    parent.children.push(node);
    const selfClose = Boolean(m[4]) || (htmlMode && VOID_TAGS.has(tag));
    if (!selfClose) stack.push(node);
  }
  return root;
}

function domNodeToXmlObj(node: DomNode, explicitArray: boolean): unknown {
  const hasAttrs = Object.keys(node.attrs).length > 0;
  const trimmed = node.text.trim();
  if (node.children.length === 0) {
    if (!hasAttrs) return trimmed;
    return trimmed ? { $: node.attrs, _: trimmed } : { $: node.attrs };
  }
  const obj: Obj = hasAttrs ? { $: node.attrs } : {};
  if (trimmed) obj._ = trimmed;
  for (const ch of node.children) {
    const val = domNodeToXmlObj(ch, explicitArray);
    if (ch.tag in obj) {
      const cur = obj[ch.tag];
      obj[ch.tag] = Array.isArray(cur) ? [...cur, val] : [cur, val];
    } else {
      obj[ch.tag] = explicitArray ? [val] : val;
    }
  }
  return obj;
}

export function createXml2JsShim() {
  const parseXml = (xml: string, opts?: { explicitArray?: boolean }): Obj => {
    const root = parseMarkup(xml, false);
    const explicitArray = opts?.explicitArray !== false;
    const out: Obj = {};
    for (const ch of root.children) out[ch.tag] = domNodeToXmlObj(ch, explicitArray);
    return out;
  };
  return {
    parseString: (xml: string, optsOrCb: unknown, maybeCb?: (err: Error | null, res?: Obj) => void) => {
      const cb = typeof optsOrCb === "function" ? (optsOrCb as (err: Error | null, res?: Obj) => void) : maybeCb;
      const opts = typeof optsOrCb === "object" && optsOrCb !== null ? (optsOrCb as { explicitArray?: boolean }) : undefined;
      try { const res = parseXml(xml, opts); cb?.(null, res); return res; }
      catch (err) { cb?.(err instanceof Error ? err : new Error(String(err))); return undefined; }
    },
    parseStringPromise: async (xml: string, opts?: { explicitArray?: boolean }) => parseXml(xml, opts),
  };
}

function matchesSimple(node: DomNode, sel: string): boolean {
  const attrM = /\[([a-zA-Z0-9_:-]+)(?:=["']?([^"'\]]*)["']?)?\]/.exec(sel);
  const core = sel.replace(/\[[^\]]+\]/g, "");
  const tagM = /^[a-zA-Z0-9_-]+/.exec(core);
  if (tagM && node.tag !== tagM[0]!.toLowerCase()) return false;
  const idM = /#([a-zA-Z0-9_-]+)/.exec(core);
  if (idM && node.attrs.id !== idM[1]) return false;
  const clsList = (node.attrs.class ?? "").split(/\s+/).filter(Boolean);
  for (const cm of core.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
    if (!clsList.includes(cm[1]!)) return false;
  }
  if (attrM) {
    if (!(attrM[1]! in node.attrs)) return false;
    if (attrM[2] !== undefined && node.attrs[attrM[1]!] !== attrM[2]) return false;
  }
  return true;
}

function collectText(node: DomNode): string {
  return node.text + node.children.map(collectText).join("");
}

function queryNodes(roots: DomNode[], selector: string): DomNode[] {
  const results: DomNode[] = [];
  const walkDesc = (n: DomNode, part: string, out: DomNode[]) => {
    for (const ch of n.children) {
      if (matchesSimple(ch, part)) out.push(ch);
      walkDesc(ch, part, out);
    }
  };
  for (const group of selector.split(",").map((s) => s.trim()).filter(Boolean)) {
    const tokens = group.replace(/\s*>\s*/g, " > ").split(/\s+/).filter(Boolean);
    let cur = roots;
    let directOnly = false;
    for (const tok of tokens) {
      if (tok === ">") { directOnly = true; continue; }
      const next: DomNode[] = [];
      for (const r of cur) {
        if (directOnly) {
          for (const ch of r.children) if (matchesSimple(ch, tok)) next.push(ch);
        } else {
          walkDesc(r, tok, next);
        }
      }
      cur = next;
      directOnly = false;
    }
    for (const item of cur) if (!results.includes(item)) results.push(item);
  }
  return results;
}

export function createCheerioShim() {
  return {
    load(html: string) {
      const root = parseMarkup(html, true);
      const wrap = (els: DomNode[]) => ({
        length: els.length,
        text: () => els.map(collectText).join(""),
        attr: (name: string) => els[0]?.attrs[name],
        val: () => els[0]?.attrs.value ?? els[0]?.text ?? "",
        first: () => wrap(els.slice(0, 1)),
        last: () => wrap(els.slice(-1)),
        eq: (i: number) => wrap(els[i] ? [els[i]!] : []),
        find: (sel: string) => wrap(queryNodes(els, sel)),
        each: (fn: (i: number, el: DomNode) => void) => { els.forEach((el, i) => fn(i, el)); },
        map: <T>(fn: (i: number, el: DomNode) => T) => ({ get: () => els.map((el, i) => fn(i, el)) }),
        hasClass: (cls: string) => (els[0]?.attrs.class ?? "").split(/\s+/).includes(cls),
      });
      return (sel: string | DomNode) =>
        typeof sel === "string" ? wrap(queryNodes([root], sel)) : wrap([sel]);
    },
  };
}
