import { t } from "@/i18n";
const passiveDocumentTags = new Set([
  "a", "article", "b", "blockquote", "br", "caption", "code", "dd", "del", "div", "dl", "dt", "em", "figcaption",
  "figure", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "kbd", "li", "ol", "p", "pre", "s", "section",
  "span", "strong", "sub", "sup", "table", "tbody", "td", "th", "thead", "tr", "u", "ul",
]);
const excludedTags = new Set(["button", "embed", "iframe", "noscript", "object", "script", "style", "template"]);

function isElement(node: Node): node is Element {
  return node.nodeType === Node.ELEMENT_NODE;
}

function snapshotPreview(preview: HTMLElement, doc: Document) {
  const snapshot = doc.createElement("main");
  const append = (node: Node, parent: HTMLElement): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      parent.append(doc.createTextNode(node.nodeValue ?? ""));
      return;
    }
    if (!isElement(node)) return;
    const element = node;
    const tag = element.localName;
    if (excludedTags.has(tag) || element.matches("[hidden], .sr-only, .katex-mathml, [data-openwork-mermaid-status]")) return;
    if (tag === "img") {
      const altText = element.getAttribute("alt");
      if (altText) parent.append(altText);
      return;
    }
    if (tag === "input" && element.getAttribute("type") === "checkbox") {
      parent.append(element.hasAttribute("checked") ? "☑ " : "☐ ");
      return;
    }
    if (element.namespaceURI !== "http://www.w3.org/1999/xhtml") return;
    if (element.hasAttribute("data-openwork-mermaid")) {
      const label = doc.createElement("p");
      label.textContent = "[Mermaid diagram]";
      parent.append(label);
      return;
    }
    const copy = passiveDocumentTags.has(tag) ? doc.createElement(tag) : parent;
    for (const attribute of tag === "ol" ? ["start"] : tag === "td" || tag === "th" ? ["colspan", "rowspan"] : []) {
      const value = element.getAttribute(attribute);
      if (value && /^\d{1,6}$/.test(value)) copy.setAttribute(attribute, value);
    }
    for (const child of element.childNodes) append(child, copy);
    if (copy !== parent) parent.append(copy);
  };
  for (const child of preview.childNodes) append(child, snapshot);
  return snapshot;
}

const paragraphTags = /^(h[1-6]|p|pre|blockquote|section|caption|dl)$/;

export function renderedMarkdownText(preview: HTMLElement): string {
  const snapshot = snapshotPreview(preview, preview.ownerDocument);
  const text = (node: Node, depth = 0): string => {
    if (node.nodeType === Node.TEXT_NODE) return (node.nodeValue ?? "").replace(/\s+/g, " ");
    if (!isElement(node)) return "";
    const element = node;
    const tag = element.localName;
    if (tag === "br") return "\n";
    if (tag === "hr") return "\n\n";
    if (tag === "pre") return `\n\n${element.textContent?.replace(/\n$/, "") ?? ""}\n\n`;
    if (tag === "tr") return `${Array.from(element.children, (cell) => text(cell).trim()).join("\t")}\n`;
    if (tag === "ol" || tag === "ul") {
      const start = Number(element.getAttribute("start") ?? 1);
      const lines = Array.from(element.children, (item, index) => {
        const bullet = tag === "ol" ? `${start + index}.` : "•";
        return `${"  ".repeat(depth)}${bullet} ${text(item, depth + 1).trimEnd().replace(/^\s+/, "")}`;
      });
      return `\n${lines.join("\n")}\n`;
    }
    const children = Array.from(element.childNodes, (child) => text(child, depth)).join("");
    if (paragraphTags.test(tag) || tag === "table") return `\n\n${children.trim()}\n\n`;
    return children.trim() === "" && tag === "div" ? "" : children;
  };
  return Array.from(snapshot.childNodes, (node) => text(node).replace(/^\n+|\n+$/g, ""))
    .filter((block) => block.trim() !== "").join("\n\n");
}

export function canPrintMarkdownDocument(platform: "web" | "desktop"): boolean {
  return platform === "web" && typeof window !== "undefined" && typeof window.print === "function";
}

const printStyles = `
  @page { margin: 16mm; }
  body { font: 11pt/1.5 system-ui, sans-serif; overflow-wrap: anywhere; }
  h1, h2, h3, h4, h5, h6 { break-after: avoid; }
  pre { white-space: pre-wrap; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid; padding: 0.3em 0.5em; text-align: start; }
  tr { break-inside: avoid; }
  blockquote { border-inline-start: 2px solid; padding-inline-start: 1em; margin-inline-start: 0; }
`;

export function printMarkdownDocument(preview: HTMLElement, title: string): void {
  const doc = preview.ownerDocument;
  const frame = doc.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin allow-modals");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = "position: fixed; inset-inline-start: -10000px; width: 1px; height: 1px; border: 0";
  try {
    doc.body.append(frame);
    const printWindow = frame.contentWindow;
    const printDocument = frame.contentDocument;
    if (!printWindow || printWindow === doc.defaultView || !printDocument || typeof printWindow.print !== "function") {
      throw new Error(t("session.document_printing_is_unavailable_in_this"));
    }
    const style = printDocument.createElement("style");
    style.textContent = printStyles;
    printDocument.head.append(style);
    printDocument.title = title;
    printDocument.body.replaceChildren(snapshotPreview(preview, printDocument));
    printWindow.addEventListener("afterprint", () => frame.remove(), { once: true });
    printWindow.print();
  } catch (error) {
    frame.remove();
    throw error;
  }
}
