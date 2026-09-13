const DEFAULTS = {
  enabled: true,
  disabledOrigins: [],
  unlockSelection: true,
  unlockContextMenu: true,
};

// 内部イベント名/属性名を、ポップアップに出す日本語ラベルへ寄せる
const LABELS = {
  paste: "貼り付け",
  copy: "コピー",
  cut: "切り取り",
  drop: "ドラッグ&ドロップ",
  contextmenu: "右クリック",
  keydown: "ショートカットキー",
  keypress: "ショートカットキー",
  selectstart: "テキスト選択",
  select: "テキスト選択",
  dragstart: "ドラッグ開始",
};

function labelFor(kind) {
  if (LABELS[kind]) return LABELS[kind];
  if (kind.startsWith("on")) return `${LABELS[kind.slice(2)] || kind.slice(2)}(インライン属性)`;
  return kind;
}

const fields = ["enabled", "unlockSelection", "unlockContextMenu"];
let origin = null;

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function renderStats(counts) {
  const entries = Object.entries(counts || {}).sort((a, b) => b[1] - a[1]);
  const stats = document.getElementById("stats");
  if (entries.length === 0) {
    stats.textContent = "このページでの解除実績なし";
    return;
  }
  stats.innerHTML = "このページで解除:<br />" +
    entries.map(([kind, n]) => `${labelFor(kind)} <b>${n}</b> 件`).join("<br />");
}

async function load() {
  const stored = await chrome.storage.sync.get(DEFAULTS);
  for (const name of fields) {
    document.getElementById(name).checked = stored[name];
  }

  const tab = await activeTab();
  const siteCheckbox = document.getElementById("siteEnabled");
  try {
    origin = new URL(tab.url).origin;
  } catch {
    origin = null;
  }

  if (!origin || !/^https?:/.test(origin)) {
    // chrome:// や拡張機能のページなどコンテンツスクリプトが動かない場所
    siteCheckbox.checked = false;
    siteCheckbox.disabled = true;
    document.getElementById("origin").textContent = "このページでは動作しません";
    document.getElementById("stats").textContent = "";
    return;
  }

  siteCheckbox.checked = !stored.disabledOrigins.includes(origin);
  document.getElementById("origin").textContent = origin;

  try {
    const response = await chrome.tabs.sendMessage(tab.id, { type: "pu:getStats" });
    renderStats(response?.counts);
  } catch {
    // 拡張機能の読み込み前から開かれているタブにはブリッジがいない
    document.getElementById("stats").textContent = "再読み込みすると有効になります";
  }
}

for (const name of fields) {
  document.getElementById(name).addEventListener("change", event => {
    chrome.storage.sync.set({ [name]: event.target.checked });
  });
}

document.getElementById("siteEnabled").addEventListener("change", async event => {
  if (!origin) return;
  const { disabledOrigins } = await chrome.storage.sync.get(DEFAULTS);
  const next = event.target.checked
    ? disabledOrigins.filter(item => item !== origin)
    : [...new Set([...disabledOrigins, origin])];
  await chrome.storage.sync.set({ disabledOrigins: next });
});

load();
