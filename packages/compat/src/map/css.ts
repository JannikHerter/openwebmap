/**
 * The layer's own stylesheet. The names starting with `gm-` and `pac-` are the ones sites style in
 * their own CSS; ours start with `owm-`. Low specificity (`:where`), so that a site's rule wins.
 */
export const CSS = `
.owm-compat{position:absolute;inset:0;overflow:hidden;z-index:0;font:400 11px Roboto,Arial,sans-serif;background:#e8e6e0;direction:ltr;text-align:start}
.owm-compat .owm-base,.owm-compat .owm-surface{position:absolute;inset:0}
.owm-compat .owm-base{z-index:0}
.owm-compat .owm-panes{position:absolute;inset-block-start:0;left:0;width:100%;height:0;z-index:3;will-change:transform}
.owm-compat .owm-pane{position:absolute;left:0;top:0;width:100%;height:0}
.owm-compat .owm-mapPane{pointer-events:none}
.owm-compat .owm-overlayLayer>*{pointer-events:none}
.owm-compat .owm-shapes{position:absolute;left:0;top:0;width:1px;height:1px;overflow:visible;pointer-events:none}
.owm-compat .owm-marker{position:absolute;left:0;top:0;width:0;height:0;touch-action:none}
.owm-compat .owm-marker>*{position:absolute;max-width:none}
.owm-compat .owm-marker img,.owm-compat .owm-tiles img{max-width:none;max-height:none;border:0;padding:0;margin:0;user-select:none}
.owm-compat .owm-label{white-space:nowrap;transform:translate(-50%,-50%);pointer-events:none;line-height:1}
.owm-compat [data-clickable]{cursor:pointer}
@keyframes owm-drop{from{transform:translateY(-300px)}to{transform:none}}
@keyframes owm-bounce{from{transform:none}to{transform:translateY(-20px)}}
.owm-compat .owm-drop{animation:owm-drop .35s cubic-bezier(.3,0,.8,1)}
.owm-compat .owm-bounce{animation:owm-bounce .35s cubic-bezier(0,.5,.5,1) infinite alternate}
@media (prefers-reduced-motion:reduce){.owm-compat .owm-drop,.owm-compat .owm-bounce{animation:none}}
.owm-compat .owm-iw{position:absolute;left:0;top:0;width:0;height:0;cursor:auto}
.owm-compat .gm-style-iw-a{position:absolute;bottom:0;left:0;width:0}
.owm-compat .gm-style-iw-t{position:absolute;bottom:0;left:0;filter:drop-shadow(0 1px 5px rgba(0,0,0,.35))}
:where(.owm-compat .gm-style-iw-c){position:absolute;box-sizing:border-box;bottom:12px;left:0;transform:translateX(-50%);background:#fff;color:#202124;border-radius:8px;padding:0 0 12px 12px;min-width:80px;width:max-content;display:flex;flex-direction:column;overflow:hidden;font:400 13px/1.4 Roboto,Arial,sans-serif}
:where(.owm-compat .gm-style-iw-chr){display:flex;align-items:flex-start;min-height:28px}
:where(.owm-compat .gm-style-iw-ch){flex:1;padding-block-start:12px;font-weight:500;font-size:16px}
:where(.owm-compat .gm-style-iw-d){overflow:auto;padding-inline-end:12px;user-select:text;overflow-wrap:break-word}
.owm-compat .gm-style-iw-tc{position:absolute;bottom:0;left:0;width:24px;height:13px;transform:translateX(-50%)}
.owm-compat .gm-style-iw-tc::after{content:"";position:absolute;inset:0;background:#fff;clip-path:polygon(0 0,50% 100%,100% 0)}
.owm-compat button.gm-ui-hover-effect{box-sizing:border-box;min-width:0;min-height:0;border-radius:0;box-shadow:none;display:block;margin-inline-start:auto;width:32px;height:32px;padding:0;border:0;background:none;cursor:pointer;opacity:.6;color:#000;flex:none}
.owm-compat button.gm-ui-hover-effect:hover{background:none;opacity:1}
.owm-compat .owm-controls{position:absolute;inset:0;z-index:1000000;pointer-events:none}
.owm-compat .owm-corner{position:absolute;display:flex;pointer-events:none}
.owm-compat .owm-corner>*,.owm-compat .owm-controls>:not(.owm-corner){pointer-events:auto;flex:none}
.owm-compat .owm-ctl button{box-sizing:border-box;display:flex;align-items:center;justify-content:center;float:none;position:static;width:40px;min-width:0;max-width:none;height:40px;min-height:0;margin:0;padding:0;border:0;border-radius:0;box-shadow:none;background:#fff;color:#444;cursor:pointer;font:500 15px/1 Roboto,Arial,sans-serif;letter-spacing:normal;text-transform:none;text-shadow:none}
.owm-compat .owm-ctl button:hover,.owm-compat .owm-ctl button:focus{color:#000;background:#f4f4f4}
.owm-compat .owm-ctl{margin:10px;border-radius:4px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.3);background:#fff}
.owm-compat .gm-style-mtc{display:flex}
.owm-compat .gm-style-mtc[data-menu]{flex-direction:column;align-items:stretch}
.owm-compat .owm-ctl.gm-style-mtc button{width:auto;padding:0 14px}
.owm-compat .owm-ctl.gm-style-mtc button[aria-pressed=true]{font-weight:700;color:#000}
.owm-compat .owm-ctl.owm-zoom button+button{border-block-start:1px solid #e6e6e6}
.owm-compat .owm-camera-box{display:flex;flex-direction:column;align-items:flex-end}
.owm-compat .owm-camera{display:grid;grid-template-columns:repeat(3,40px);margin-block-end:0}
.owm-compat .owm-camera[hidden]{display:none}
.owm-compat .owm-credit{position:absolute;right:0;bottom:0;z-index:1000001;background:rgba(255,255,255,.75);color:#333;padding:1px 6px;font:400 10px/14px Roboto,Arial,sans-serif;max-width:100%;box-sizing:border-box}
.owm-compat .owm-credit a{color:inherit;text-decoration:none}
.owm-compat .owm-credit a:hover{text-decoration:underline}
.owm-compat .owm-scale{position:absolute;left:8px;bottom:6px;z-index:1000001;border:1px solid #444;border-block-start:0;padding:0 4px;font:400 10px/12px Roboto,Arial,sans-serif;color:#222;background:rgba(255,255,255,.6);box-sizing:border-box}
.owm-compat .owm-hint{position:absolute;inset:0;z-index:999999;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.5);color:#fff;font:400 20px/1.4 Roboto,Arial,sans-serif;text-align:center;padding:16px;pointer-events:none;opacity:0;transition:opacity .3s}
.owm-compat .owm-hint[data-on]{opacity:1}
.owm-compat .owm-problem{position:absolute;inset-inline:0;bottom:20px;z-index:1;text-align:center;color:#555;font:400 13px/18px Roboto,Arial,sans-serif;padding:0 16px}
.owm-compat .owm-handle{position:absolute;box-sizing:border-box;width:11px;height:11px;margin:-6px 0 0 -6px;border:1px solid #666;background:#fff;border-radius:50%;cursor:pointer;touch-action:none}
.owm-compat .owm-handle[data-mid]{opacity:.5}
.pac-container{position:absolute!important;z-index:1000;box-sizing:border-box;overflow:hidden;background:#fff;border-radius:2px;border-block-start:1px solid #d9d9d9;box-shadow:0 2px 6px rgba(0,0,0,.3);font-family:Arial,sans-serif;text-align:start}
.pac-item{cursor:default;padding:0 8px;text-overflow:ellipsis;overflow:hidden;white-space:nowrap;line-height:30px;border-block-start:1px solid #e6e6e6;font-size:11px;color:#515151}
.pac-item:hover,.pac-item-selected{background-color:#ebf2fe}
.pac-item-query{font-size:13px;padding-inline-end:3px;color:#000}
.pac-matched{font-weight:700}
.pac-icon{display:inline-block;width:15px;height:20px;margin-inline-end:7px;margin-block-start:6px;vertical-align:top;opacity:.6;background:no-repeat center/13px url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='%23555' d='M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.500a2.500 2.500 0 0 1 0 5z'/%3E%3C/svg%3E")}
.owm-credit-list{padding:2px 8px;text-align:end;font:400 10px/16px Arial,sans-serif;color:#777}
`;

const done = new WeakSet<Node>();

/** Into the document, or the shadow root the map is in. First in its place: the site's CSS comes after. */
export function addStyles(near: Node) {
  const root = near.getRootNode();
  const doc = near.ownerDocument ?? document;
  const home: Node =
    typeof ShadowRoot === "function" && root instanceof ShadowRoot ? root : doc.head;
  if (!home || done.has(home)) return;
  done.add(home);
  const style = doc.createElement("style");
  style.textContent = CSS;
  home.insertBefore(style, home.firstChild);
}
