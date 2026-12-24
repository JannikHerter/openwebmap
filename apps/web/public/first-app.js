// Loads the app where the page's inline scripts are blocked (src/first/app.ts does it otherwise).
const waiting = document.getElementById("first-app");
if (waiting && !window.__owmFirst) {
  waiting.remove();
  for (const tag of [...waiting.content.children]) {
    const copy = document.createElement(tag.localName);
    for (const { name, value } of tag.attributes) copy.setAttribute(name, value);
    document.head.append(copy);
  }
}
