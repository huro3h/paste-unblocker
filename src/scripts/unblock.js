// MAIN world / document_start:
// ページ側のスクリプトより先に走り、Event.prototype とイベントハンドラプロパティに
// パッチを当てる。ISOLATED world では page realm の Event.prototype に触れないため、
// この処理は MAIN world でなければ成立しない。
(() => {
  "use strict";

  const DEFAULTS = { active: true, unlockContextMenu: true };
  let settings = { ...DEFAULTS };

  document.addEventListener("pu:settings", event => {
    settings = { ...DEFAULTS, ...event.detail };
  });
  // bridge.js の初回配信より先に初期化された場合の取りこぼしに備えて再送を要求する
  document.dispatchEvent(new CustomEvent("pu:requestSettings"));

  const counts = Object.create(null);
  function report(kind) {
    counts[kind] = (counts[kind] || 0) + 1;
    document.dispatchEvent(new CustomEvent("pu:unblocked", { detail: { kind } }));
  }

  // ---------------------------------------------------------------------------
  // 対象要素の判定
  // ---------------------------------------------------------------------------

  // setRangeText / selectionStart が使える input type だけを「素のテキスト欄」とみなす。
  // email と number は Chrome では selectionStart が null になるため、値の丸ごと差し替えで扱う。
  const TEXTUAL_TYPES = new Set([
    "text", "password", "search", "tel", "url", "email", "number",
  ]);

  function plainField(node) {
    if (node instanceof HTMLTextAreaElement) return node;
    if (node instanceof HTMLInputElement && TEXTUAL_TYPES.has(node.type)) return node;
    return null;
  }

  // リッチテキストエディタ(CodeMirror, Quill, Google Docs など)は paste を
  // preventDefault してから自前で内容を組み立てるのが正常動作なので、一切介入しない。
  // ここを守らないと「妨害の解除」ではなく「二重挿入」になる。
  // CodeMirror 5 / Ace などは contenteditable ではなく隠し textarea で入力を受けるため、
  // エディタのルート要素でも判定する。
  const RICH_EDITOR_SELECTOR = [
    '[contenteditable=""]', '[contenteditable="true"]',
    ".CodeMirror", ".cm-editor", ".monaco-editor", ".ace_editor",
  ].join(",");

  function inRichEditor(node) {
    const el = node instanceof Element ? node : node?.parentElement;
    return !!el?.closest?.(RICH_EDITOR_SELECTOR);
  }

  // ---------------------------------------------------------------------------
  // レイヤー1: 「妨害されたら自分でやり直す」修復
  //
  // preventDefault を封じるのではなく、伝播の最後尾(window のバブルフェーズ)で
  // defaultPrevented を見てから同じ操作を実行し直す。妨害の手口(インライン属性・
  // addEventListener・return false のいずれか)を問わず効くのが利点。
  // ---------------------------------------------------------------------------

  const REPAIRED_TYPES = new Set(["paste", "cut", "drop"]);

  // ページ側が独自に値を書き込んだ場合(サニタイズ目的の preventDefault)と
  // 単なるブロックを区別するため、伝播の先頭で値を控える。
  let snapshot = null;

  function snapshotTarget(event) {
    const field = plainField(event.target);
    snapshot = field ? { field, value: field.value } : null;
  }

  for (const type of ["paste", "drop"]) {
    window.addEventListener(type, snapshotTarget, true);
  }

  function insertText(field, text) {
    // execCommand が通ればアンドゥ履歴と inputType 付きの input イベントまで
    // ブラウザ標準どおりに揃うので最優先で試す。
    const before = field.value;
    try {
      if (document.execCommand("insertText", false, text) && field.value !== before) return;
    } catch {
      // 一部のページでは execCommand が例外を投げるため下のフォールバックに任せる
    }

    const start = field.selectionStart;
    if (start !== null && typeof field.setRangeText === "function") {
      field.setRangeText(text, start, field.selectionEnd, "end");
    } else {
      // React などは value プロパティを自前のトラッカーで包む。インスタンス側の
      // setter を通すと「値は変わっていない」と判定されて再描画で巻き戻るため、
      // プロトタイプ側のネイティブ setter を直接呼ぶ。
      const proto = field instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(field, text);
    }
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function repairInsertion(event, text) {
    const field = plainField(event.target);
    if (!field || field.readOnly || field.disabled) return false;
    if (!snapshot || snapshot.field !== field) return false;
    // ページ側が既に何か書き込んでいる = ブロックではなく独自処理。触らない。
    if (field.value !== snapshot.value) return false;
    if (!text) return false;
    insertText(field, text);
    return true;
  }

  window.addEventListener("paste", event => {
    if (!settings.active || !event.defaultPrevented || inRichEditor(event.target)) return;
    const text = event.clipboardData?.getData("text/plain");
    if (repairInsertion(event, text)) report("paste");
  }, false);

  window.addEventListener("drop", event => {
    if (!settings.active || !event.defaultPrevented || inRichEditor(event.target)) return;
    const text = event.dataTransfer?.getData("text/plain");
    if (repairInsertion(event, text)) report("drop");
  }, false);

  function selectedText(event) {
    const field = plainField(event.target);
    if (field && field.selectionStart !== null) {
      return field.value.slice(field.selectionStart, field.selectionEnd);
    }
    return String(window.getSelection() || "");
  }

  window.addEventListener("copy", event => {
    if (!settings.active || !event.defaultPrevented || inRichEditor(event.target)) return;
    const data = event.clipboardData;
    if (!data) return;
    // ページが出典URLの付与などで独自の内容を入れている場合は尊重する。
    // 空のまま preventDefault されているものだけが「コピー禁止」。
    if (data.getData("text/plain")) return;
    const text = selectedText(event);
    if (!text) return;
    data.setData("text/plain", text);
    report("copy");
  }, false);

  window.addEventListener("cut", event => {
    if (!settings.active || !event.defaultPrevented || inRichEditor(event.target)) return;
    const data = event.clipboardData;
    if (!data || data.getData("text/plain")) return;
    const text = selectedText(event);
    if (!text) return;
    data.setData("text/plain", text);
    const field = plainField(event.target);
    if (field && !field.readOnly && !field.disabled && field.selectionStart !== null) {
      field.setRangeText("", field.selectionStart, field.selectionEnd, "end");
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
    }
    report("cut");
  }, false);

  // ---------------------------------------------------------------------------
  // レイヤー2: やり直しの効かない妨害だけ preventDefault を無効化する
  //
  // コンテキストメニューや選択開始はキャンセルされると後から再現できないので、
  // こちらは事前に潰すしかない。対象を絞らないと独自メニューを持つWebアプリを
  // 壊すため、判定は shouldIgnore() に集約する。
  // ---------------------------------------------------------------------------

  const ALWAYS_NEUTRALIZED = new Set([
    "selectstart", "select", "dragstart",
    "beforecopy", "beforecut", "beforepaste",
  ]);

  function isClipboardShortcut(event) {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return false;
    const key = typeof event.key === "string" ? event.key.toLowerCase() : "";
    return key === "v" || key === "c" || key === "x" || key === "a";
  }

  function hasTextSelection() {
    return String(window.getSelection() || "").trim().length > 0;
  }

  // 伝播を止められるとレイヤー1の修復が走らなくなる型かどうか。
  // copy は選択範囲を拾えれば要素を問わず救えるが、それ以外は素のフォーム部品に限る。
  function blocksRepair(event) {
    if (inRichEditor(event.target)) return false;
    if (event.type === "copy") return true;
    return REPAIRED_TYPES.has(event.type) && !!plainField(event.target);
  }

  function shouldIgnorePreventDefault(event) {
    const type = event.type;
    if (ALWAYS_NEUTRALIZED.has(type)) return true;

    // keydown 段階で Ctrl+V を潰す実装は paste イベント自体を発生させないので、
    // レイヤー1では救えない。ただし Cmd+A / Cmd+C を独自ショートカットに割り当てた
    // Webアプリを壊さないよう、フォーム部品にフォーカスがある場合だけに限定する。
    if (type === "keydown" || type === "keypress") {
      return isClipboardShortcut(event) && !!plainField(event.target);
    }

    // 貼り付けを paste ではなく beforeinput の inputType で弾く実装。
    // paste 自体はキャンセルされないためレイヤー1の修復条件に引っかからない。
    if (type === "beforeinput") {
      const inputType = event.inputType;
      const pasted =
        inputType === "insertFromPaste" ||
        inputType === "insertFromPasteAsQuotation" ||
        inputType === "insertFromDrop" ||
        inputType === "deleteByCut";
      return pasted && !!plainField(event.target);
    }

    if (type === "contextmenu") {
      if (!settings.unlockContextMenu) return false;
      // 独自コンテキストメニューを持つWebアプリを壊さないよう、
      // 右クリック禁止の実際の標的(入力欄・画像・選択中テキスト)だけに限定する。
      const target = event.target;
      if (plainField(target) || target instanceof HTMLImageElement) return true;
      return hasTextSelection();
    }
    return false;
  }

  const nativePreventDefault = Event.prototype.preventDefault;
  Event.prototype.preventDefault = function preventDefault() {
    if (settings.active && shouldIgnorePreventDefault(this)) {
      report(this.type);
      return;
    }
    return nativePreventDefault.call(this);
  };

  // レイヤー1は window のバブルフェーズに依存するので、途中で伝播を止められると
  // 修復の機会そのものが消える。素のフォーム部品に対してだけ伝播停止を無視する。
  for (const name of ["stopPropagation", "stopImmediatePropagation"]) {
    const native = Event.prototype[name];
    Event.prototype[name] = function () {
      if (settings.active && blocksRepair(this)) return;
      return native.apply(this, arguments);
    };
  }

  // ---------------------------------------------------------------------------
  // レイヤー3: インラインハンドラの return false
  //
  // oncontextmenu="return false" のような書き方は preventDefault を経由せず
  // 内部的にキャンセルするので、レイヤー2のパッチでは捕まえられない。
  // 属性は削除し、プロパティ代入は false を返さない関数に包み替える。
  // ---------------------------------------------------------------------------

  const HANDLER_PROPS = [
    "onpaste", "oncopy", "oncut", "ondrop",
    "oncontextmenu", "onselectstart", "onselect", "ondragstart",
    "onbeforecopy", "onbeforecut", "onbeforepaste",
  ];
  const HANDLER_SELECTOR = HANDLER_PROPS.map(name => `[${name}]`).join(",");

  function stripAttributes(root) {
    if (!settings.active) return;
    if (root.nodeType === Node.ELEMENT_NODE) {
      for (const name of HANDLER_PROPS) {
        if (root.hasAttribute(name)) {
          root.removeAttribute(name);
          report(name);
        }
      }
    }
    if (typeof root.querySelectorAll !== "function") return;
    for (const el of root.querySelectorAll(HANDLER_SELECTOR)) stripAttributes(el);
  }

  function neutralizeReturnFalse(handler) {
    if (typeof handler !== "function") return handler;
    return function (...args) {
      const result = handler.apply(this, args);
      return result === false ? undefined : result;
    };
  }

  for (const target of [HTMLElement.prototype, Document.prototype, Window.prototype]) {
    for (const name of HANDLER_PROPS) {
      const desc = Object.getOwnPropertyDescriptor(target, name);
      if (!desc?.set || !desc.configurable) continue;
      Object.defineProperty(target, name, {
        configurable: true,
        enumerable: desc.enumerable,
        get: desc.get,
        set(value) {
          desc.set.call(this, settings.active ? neutralizeReturnFalse(value) : value);
        },
      });
    }
  }

  new MutationObserver(records => {
    for (const record of records) {
      if (record.type === "attributes") {
        stripAttributes(record.target);
      } else {
        for (const node of record.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE) stripAttributes(node);
        }
      }
    }
  }).observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: HANDLER_PROPS,
  });

  stripAttributes(document.documentElement);
  document.addEventListener("DOMContentLoaded", () => stripAttributes(document.documentElement));
})();
