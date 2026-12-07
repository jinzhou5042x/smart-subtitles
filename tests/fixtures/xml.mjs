// A small XML reader for these well-formed fixtures: what capture.js uses of DOMParser.
class Node {
  constructor(localName, attributes = {}, parent = null) { Object.assign(this, { localName, attributes, parentElement: parent, children: [], text: '' }); }
  getAttribute(name) { return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null; }
  hasAttribute(name) { return Object.hasOwn(this.attributes, name); }
  get textContent() { return this.text + this.children.map(c => c.textContent).join(''); }
  getElementsByTagName(name) { return this.children.flatMap(c => [...(c.localName === name ? [c] : []), ...c.getElementsByTagName(name)]); }
  querySelector(name) { return this.getElementsByTagName(name)[0] || null; }
}
export class DOMParser {
  parseFromString(xml) {
    const doc = new Node('#document'); let current = doc;
    for (const [, close, name, attrs, self, chars] of xml.replace(/<\?[^>]*\?>/g, '').matchAll(/<(\/)?([\w:-]+)([^>]*?)(\/)?>|([^<]+)/g)) {
      if (chars !== undefined) { current.text += chars.trim(); continue; }
      if (close) { current = current.parentElement; continue; }
      const node = new Node(name, Object.fromEntries([...attrs.matchAll(/([\w:-]+)="([^"]*)"/g)].map(m => [m[1], m[2]])), current);
      current.children.push(node); if (!self) current = node;
    }
    doc.documentElement = doc.children[0]; return doc;
  }
}
