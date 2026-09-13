// ISOLATED world: chrome.storage にアクセスできる唯一のスクリプト。
// 設定を CustomEvent で MAIN world の unblock.js へ渡し、
// 解除件数を逆方向に受け取ってポップアップからの問い合わせに答える。
const DEFAULTS = {
  enabled: true,
  disabledOrigins: [],
  unlockSelection: true,
  unlockContextMenu: true,
};

const STYLE_ID = "paste-unblocker-selection";
const counts = Object.create(null);

function resolve(stored) {
  const origin = location.origin;
  return {
    active: stored.enabled && !stored.disabledOrigins.includes(origin),
    unlockSelection: stored.unlockSelection,
    unlockContextMenu: stored.unlockContextMenu,
  };
}

// user-select: none による選択禁止はイベントではなくCSSなので、
// 同じ手(スタイルシート)で上書きするしかない。
function applySelectionStyle(on) {
  const existing = document.getElementById(STYLE_ID);
  if (!on) {
    existing?.remove();
    return;
  }
  if (existing) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent =
    "*, *::before, *::after {" +
    "  -webkit-user-select: text !important;" +
    "  user-select: text !important;" +
    "  -webkit-touch-callout: default !important;" +
    "}";
  // document_start では head がまだ存在しないことがある
  (document.head || document.documentElement).appendChild(style);
}

function push() {
  chrome.storage.sync.get(DEFAULTS, stored => {
    const settings = resolve(stored);
    document.dispatchEvent(new CustomEvent("pu:settings", { detail: settings }));
    applySelectionStyle(settings.active && settings.unlockSelection);
  });
}

document.addEventListener("pu:requestSettings", push);

document.addEventListener("pu:unblocked", event => {
  const kind = event.detail?.kind;
  if (typeof kind === "string") counts[kind] = (counts[kind] || 0) + 1;
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync") push();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "pu:getStats") {
    sendResponse({ origin: location.origin, counts });
  }
});

push();
