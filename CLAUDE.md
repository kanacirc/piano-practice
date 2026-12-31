# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 這是什麼

「琴鍵闖關」：接電鋼琴（MIDI）照譜彈，彈完給 SSS～F 等級、六軸雷達圖和每小節明細。主要在 iPad 上用藍牙接 Roland FP-30X 彈。評分規則、檔案分工與匯入格式見 `README.md`。

線上版：https://kanacirc.github.io/piano-practice/ 。GitHub Pages 直接發布 `main` 分支的根目錄，推上 `main` 約一分鐘後就是使用者看到的版本。

## 溝通與寫作

- 回覆、介面文字、註解、commit 訊息都用繁體中文、台灣用語（程式碼、登入、函式、記憶體），技術名詞保留英文。
- 使用者多半用手機或 iPad 看回覆，畫面有改就附截圖。

## 指令

沒有建置步驟，也沒有相依套件要裝，改完重新整理就生效。

```bash
node --test test/core.test.js      # 核心邏輯測試，改 core.js 必跑
node --check app.js                # 沒有 linter，至少確認語法
python3 -m http.server 8000        # 本機預覽；直接用 file:// 開也可以
```

## 上線檢查

1. 核心測試全過，並用瀏覽器實際跑過改到的畫面。
2. 把 `index.html` 裡所有 `?v=` 換成新值（日期，同一天再改就加字母，例如 `20261231b`）。沒換的話，iPad 會拿到新舊混雜的檔案。
3. 推上 `main` 之後，確認線上的 `index.html` 已經是新的 `?v=`。

## 架構重點

- 用一般 `<script defer>` 載入，**不能改成 ES module**：那樣用 `file://` 開會被瀏覽器擋。各檔把自己掛在 `globalThis`：`PianoCore`、`PianoSongs`、`PianoInput`、`PianoStage`。
- `core.js` 不碰 DOM，瀏覽器和 Node 共用。評分、對譜、讀檔的邏輯都放這裡，才測得到。
- 跟拍和自由彈共用 `analyze()`，輸入不同：
  - **跟拍挑戰**：`TimedJudge`，譜的時間固定往前走。進歌後先空打節拍器，彈對第一個音才開始；`alignStart()` 決定要對齊拍點，還是以按下的時間為準。
  - **自由彈**：`Follower`，用 online Viterbi 靠音高找出彈到哪裡，容許停頓、漏音、退回重彈。彈的當下顯示的是暫定結果，成績以 `result()` 回溯整條路徑為準。
  - `Follower.state` 是目前最可能的位置，`pos` 是確認過的位置。畫面（游標、標色、捲動）只看 `pos`：遠距離的跳要連續幾個音都支持才跟過去，之前回傳 `unsure`，確認後用 `late` 補認。調 `COST`、`CONFIRM` 要同時看「誤跳」和「真的退回時跟得多快」，兩邊都有測試。
- 五線譜捲動：正在彈的那行放在第二行，上一行留著，一次捲一行（`scrollToLine`）；`fitSheet()` 會縮小譜讓兩行放得下，設定裡的大小是上限。
- 自由彈（使用者指定）只判斷音有沒有彈對：總分＝音準，每個音的判定只有 `OK`、`MISS`，畫面不顯示早晚；節奏、流暢等軸照算，只給參考。
- 自由彈開節拍器（`prefs.freeMetro`）時，拍點固定往前走、時間 0 是某一下拍點，跟譜上的位置無關；`result.beats` 交給 `analyze()`，只看每個音離拍點多遠（`offBeat`），接在拍點上的重彈和停頓不扣「節奏、流暢」這兩個參考軸。
- 自由彈點譜換位置是 `Follower.seek()`：不算退回，跳過沒彈的不算漏音（`analyze()` 的 `parts`）。點到的那行看得到就不能捲動畫面（`holdLine`）。
- 看譜模式不建立 `game`，狀態在 `reader`；整頁翻、用 `clipPath` 遮掉上下頁露出的半截。給不能接 MIDI 的鋼琴用，不能要求先連接。
- 節拍器開關每種玩法各自記（`METRO`）。`Sound.alive()` 檢查聲音是否被系統中斷；重開 `AudioContext` 只能在使用者點擊當下做。
- 速度存的是「相對原譜的倍率」（`prefs.tempo[曲目 id]`），畫面一律用 BPM。中途變速的曲子才會等比例跟著變。
- 五線譜標色靠 `小節:拍位:音高` 對應 OSMD 畫出來的符頭（`stage.js` 的 `keyOf` 與 `Sheet.index()`）。改讀譜邏輯後，要確認每個音都還找得到（`sheet.where(note)`）。
- 給 OSMD 的一定是 `Document`，不是字串：它會把不像 XML 的短字串當成網址去抓。
- 匯入的檔案當成不可信的輸入：解析要一次掃過、有長度上限、壞檔要很快報錯，不能卡住。測試裡有對應案例。
- 樂譜存在 IndexedDB（`piano-quest`），設定與成績存在 localStorage（`pq.prefs`、`pq.records`）。改格式要相容舊資料，使用者的成績不能不見；`prefs.v` 用來做一次性的升級。

## 不接琴怎麼測

`globalThis.PQ` 有 `start()`、`setBpm()`、`game`、`report`、`prefs`、`section`、`importFiles()`。在頁面載入**之前**注入假的 MIDI 裝置，就能走完整流程：

```js
window.__in = { name: 'FP-30X MIDI 1', state: 'connected' };
navigator.requestMIDIAccess = async () => ({ inputs: new Map([['a', window.__in]]), outputs: new Map() });
window.__midi = (d) => window.__in.onmidimessage({ data: new Uint8Array(d), timeStamp: performance.now() });
```

- 先按「連接鋼琴」，再用 `__midi([0x90, 60, 80])` 送音、`__midi([0x80, 60, 0])` 放開。
- 要模擬不同程度的彈奏，用 `PianoCore.simulate(piece, { jitter, spread, miss, wrong, velSd, restarts, stalls })`，再依時間送出。
- 跟拍模式要等 `PQ.game.waiting` 時送出第一個音，歌才會開始。
- 版面至少看這幾種大小：1180×820、820×1180（iPad 橫直）、390×844（手機）。

## 設計偏好（使用者指定，不要改回去）

- 風格參考 osview：藍黑底、青色光邊面板、左側亮條標示選取、底線分頁籤、等寬數字。色票是 `style.css` 的 `:root`。
- 五線譜是例外，要像紙：底色 `--paper`（偏灰黃，不要純白），黑字。
- 預設畫面是五線譜；速度用 BPM 輸入；節拍器可調音量、音色，以及第一拍要不要加重。
- 右手橘、左手青。譜上標色（`MARK`）是藍＝對、土黃＝早晚、暗紅＝漏錯，在紙色底上驗證過色盲辨識度，換色要重新驗證。
- 畫布上的光暈用半透明粗線畫，不用 `shadowBlur`，iPad 會掉幀。

## 界線

- 這個 repo 是公開的。只放公版曲（`songs.js`）；使用者匯入或轉譜得到的課本曲子多半有版權，不能放進 repo、測試資料或 commit 訊息。
- 不要寫入使用者的個人資料。commit 用 GitHub 的 noreply 信箱。

## 目前狀態

- iPad 加 MIDIWeb Browser 用藍牙接 FP-30X，使用者已實測可以連、可以彈。
- 評分鬆緊是用模擬彈奏調的，還沒用真人彈奏校正。成績頁的「下載這次的彈奏紀錄」是 JSON，可以拿來調。
- 還沒做：踏板列入評分（目前只記錄 CC64）、較寬鬆的評分模式、在網頁內直接拍照轉譜。
