---
name: paste-unblocker
description: paste-unblocker(コピペ禁止・右クリック禁止を解除するChrome拡張)の実装を変更・デバッグするときに使う。3層構造の設計意図、誤動作を避けるための線引き、E2Eテストの回し方を扱う。
---

# paste-unblocker の実装メモ

## ファイル構成

- `src/scripts/unblock.js` — **MAIN world / document_start**。本体。ページの realm の
  `Event.prototype` とイベントハンドラプロパティに触るため、ISOLATED world では成立しない
- `src/scripts/bridge.js` — ISOLATED world。`chrome.storage` を読んで `CustomEvent` で
  MAIN world に渡す。`user-select` 上書き用の `<style>` 注入と解除件数の集計も担当
- `src/popup/` — 全体/サイト別のオンオフ、2つのオプション、解除件数の表示
- `test/blocked-form.html` — 妨害パターン 7 種のテストページ。case7 だけは
  「解除してはいけない例」（サニタイズ）

world 間ブリッジのイベント名は `pu:settings` / `pu:requestSettings` / `pu:unblocked`。
初期化順の取りこぼし対策で MAIN 側から `pu:requestSettings` を投げる形は
`yt-auto-quality-lite` と同じ。

## 設計の中心: 「潰す」のではなく「やり直す」

最初に検討して**却下した**のが「`Event.prototype.preventDefault` を全面的に no-op にする」案。
貼り付けをキャンセルしてから自前で整形して挿入する正常なページ（サニタイズ、CodeMirror などの
リッチテキストエディタ）が二重挿入で壊れる。

採用したのは、伝播の最後尾（`window` のバブルフェーズ）で `defaultPrevented` を見てから
**同じ操作を自分で実行し直す**方式。妨害の手口を問わず効くのが最大の利点で、
インライン属性でも `addEventListener` でも `return false` でも同じコードで解除できる。

ブロックと正常処理の判別は**値のスナップショット比較**で行う:
`window` のキャプチャフェーズ（伝播の最先頭）で `field.value` を控え、バブルフェーズで
変化していたら「ページが独自に書き込んだ＝ブロックではない」と判断して手を出さない。
これが case7 を壊さないための要。

## 3層の役割分担

| 層 | 対象 | 手段 |
|---|---|---|
| 1 | paste / copy / cut / drop | 事後に自分でやり直す |
| 2 | contextmenu / selectstart / dragstart / keydown / beforeinput | `preventDefault` を no-op 化 |
| 3 | インライン属性の `return false` | 属性削除 + プロパティ代入の包み替え |

**レイヤー2が必要な理由**: やり直しの効かない妨害がある。

- `contextmenu` — キャンセルされたネイティブメニューを後から JS で開く方法はない
- `keydown` で Ctrl+V を潰す実装 — `paste` イベントが**そもそも発生しない**のでレイヤー1が動かない
- `beforeinput` の `inputType === "insertFromPaste"` 判定 — `paste` 自体はキャンセルされないため
  `defaultPrevented` が false のままで、レイヤー1の条件に引っかからない（実装初期に見落として
  E2E で落ちた箇所）

**レイヤー3が必要な理由**: `oncontextmenu="return false"` のようなインライン属性は
`preventDefault` を経由せず内部的にキャンセルするので、レイヤー2のパッチでは捕まえられない。
属性は MutationObserver で削除し、`el.oncontextmenu = fn` のプロパティ代入は
「`false` を返したら `undefined` に置き換える」ラッパーで包む。

## 誤動作を避けるためのガード（安易に外さないこと）

- `inRichEditor()` — `contenteditable` の中では一切介入しない
- `plainField()` — `input`（テキスト系 type）と `textarea` のみ対象。
  `email` と `number` は Chrome で `selectionStart` が null になるので、
  `setRangeText` ではなく値の丸ごと差し替えにフォールバックする
- keydown の解除は**フォーム部品にフォーカスがあるときだけ**。
  Cmd+A / Cmd+C を独自ショートカットに割り当てた Web アプリ（Gmail、Figma 等）を壊さないため
- contextmenu の解除は**入力欄・画像・選択中テキストの上だけ**。
  独自コンテキストメニューを持つ Web アプリと二重表示になるのを避けるため
- copy の修復は `clipboardData` が**空のときだけ**。出典URL付与などの独自処理は尊重する

## 値の書き込み方（React 対策）

`insertText()` は 3 段構え。

1. `document.execCommand("insertText")` — 通ればアンドゥ履歴も `inputType` 付きの
   `input` イベントもブラウザ標準どおりに揃うので最優先。非推奨 API だが Chrome では動く
2. `setRangeText()` — ネイティブメソッドなので React の `_valueTracker` を素通りする。
   結果として React も変更を検知できる
3. `HTMLInputElement.prototype` の **value setter を直接呼ぶ** — インスタンス側の setter は
   React がトラッカーで包んでおり、そこを通すと「値は変わっていない」と判定されて
   再描画で巻き戻る。プロトタイプ側の setter を `call` するのが定石

## E2E テスト

`~/.claude/skills/browser-testing` の方針どおり Playwright + Brave Browser Nightly。
拡張機能なので `launchPersistentContext` + `--load-extension` が必要。

**注意点**: コンテンツスクリプトは `file://` では動かない。テストスクリプト側で
`http.createServer` を立てて `test/blocked-form.html` を配信すること。

テストは「拡張なし」「拡張あり」の 2 回ブラウザを起動して差分を見る形にしてある。
拡張なしで全ケースが空になることまで確認しないと、テストページ自体が壊れていても気づけない。

## バージョニング

`CHANGELOG.md`（Keep a Changelog）+ SemVer。リリース時に `[Unreleased]` を繰り上げ、
`manifest.json` の `version` を合わせてから注釈付きタグ（`v` なしの数字のみ）を打つ。
