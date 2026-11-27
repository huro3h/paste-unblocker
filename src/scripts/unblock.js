(() => {
  "use strict";

  const DEFAULTS = { active: true, unlockContextMenu: true };
  let settings = { ...DEFAULTS };

  document.addEventListener("pu:settings", event => {
    settings = { ...DEFAULTS, ...event.detail };
  });
  document.dispatchEvent(new CustomEvent("pu:requestSettings"));

  const counts = Object.create(null);
  function report(kind) {
    counts[kind] = (counts[kind] || 0) + 1;
    document.dispatchEvent(new CustomEvent("pu:unblocked", { detail: { kind } }));
  }

  const TEXTUAL_TYPES = new Set([
    "text", "password", "search", "tel", "url", "email", "number",
  ]);

  function plainField(node) {
    if (node instanceof HTMLTextAreaElement) return node;
    if (node instanceof HTMLInputElement && TEXTUAL_TYPES.has(node.type)) return node;
    return null;
  }

  const RICH_EDITOR_SELECTOR = [
    '[contenteditable=""]', '[contenteditable="true"]',
    ".CodeMirror", ".cm-editor", ".monaco-editor", ".ace_editor",
  ].join(",");

  function inRichEditor(node) {
    const el = node instanceof Element ? node : node?.parentElement;
    return !!el?.closest?.(RICH_EDITOR_SELECTOR);
  }

  const REPAIRED_TYPES = new Set(["paste", "cut", "drop"]);

  let snapshot = null;

  function snapshotTarget(event) {
    const field = plainField(event.target);
    snapshot = field ? { field, value: field.value } : null;
  }

  for (const type of ["paste", "drop"]) {
    window.addEventListener(type, snapshotTarget, true);
  }

  function insertText(field, text) {
    const before = field.value;
    try {
      if (document.execCommand("insertText", false, text) && field.value !== before) return;
    } catch {
    }

    const start = field.selectionStart;
    if (start !== null && typeof field.setRangeText === "function") {
      field.setRangeText(text, start, field.selectionEnd, "end");
    } else {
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

  function blocksRepair(event) {
    if (inRichEditor(event.target)) return false;
    if (event.type === "copy") return true;
    return REPAIRED_TYPES.has(event.type) && !!plainField(event.target);
  }

  function shouldIgnorePreventDefault(event) {
    const type = event.type;
    if (ALWAYS_NEUTRALIZED.has(type)) return true;

    if (type === "keydown" || type === "keypress") {
      return isClipboardShortcut(event) && !!plainField(event.target);
    }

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

  for (const name of ["stopPropagation", "stopImmediatePropagation"]) {
    const native = Event.prototype[name];
    Event.prototype[name] = function () {
      if (settings.active && blocksRepair(this)) return;
      return native.apply(this, arguments);
    };
  }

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
