/**
 * Loads the app: the tags of its files, which first-plugin.ts has put into a template. In
 * public/first-app.js is the same for a page whose inline scripts are blocked.
 *
 * The app itself starts when the start map has been on the screen for a frame. With its files on
 * the device it would start right behind the drawing, and keep that frame back until it is done.
 */
export function loadApp(): void {
  const waiting = document.getElementById("first-app") as HTMLTemplateElement | null;
  if (!waiting) return;
  waiting.remove();
  const tags = [...document.importNode(waiting.content, true).children] as HTMLElement[];
  const styles = tags.filter((tag) => tag.matches("[rel=stylesheet]"));
  const run = (script: HTMLScriptElement) => {
    const copy = document.createElement("script");
    copy.type = "module";
    copy.src = script.src;
    document.head.append(copy);
  };
  const scripts = tags.filter((tag) => tag instanceof HTMLScriptElement);
  const main = scripts.filter((script) => !script.async);
  // the app without its styles would be seen
  let missing = styles.length;
  const ready = () => {
    if (--missing > 0) return;
    const start = () => main.forEach(run);
    const first = window.__owmFirst;
    // a tab in the background has no frames
    if (first && !first.painted && !document.hidden)
      requestAnimationFrame(() => {
        setTimeout(start);
      });
    else start();
  };
  for (const style of styles) style.onload = style.onerror = ready;
  for (const { src } of main) {
    const early = document.createElement("link");
    early.rel = "modulepreload";
    early.href = src;
    document.head.append(early);
  }
  document.head.append(...tags.filter((tag) => tag instanceof HTMLLinkElement));
  for (const script of scripts) if (script.async) run(script);
  if (!styles.length) ready();
}
