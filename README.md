# 琴鍵闖關

接上電鋼琴（MIDI），照譜彈，彈完給等級、六軸雷達圖和每小節明細。純網頁，不用安裝，資料都留在瀏覽器裡。介面風格參考 osview。

## 開啟

- **電腦**：用 Chrome 或 Edge 直接開 `index.html`，按右上角「連接鋼琴」。
- **iPad、iPhone**：Safari 和 Chrome 讀不到 MIDI，要用支援 Web MIDI 的瀏覽器 app（例如 MIDIWeb Browser），並把整個資料夾放到 HTTPS 網址上再開。

跟拍挑戰會先空打節拍器，彈下第一個音才開始走譜。

樂譜可匯入 MusicXML（`.musicxml`、`.xml`、`.mxl`）或 MIDI（`.mid`）。

## 評分

| 軸 | 權重 | 看什麼 |
|---|---|---|
| 音準 | 35 | 彈對、漏掉、多彈的音 |
| 節奏 | 20 | 每個音離該出現的時間多遠 |
| 流暢 | 15 | 停頓、退回重彈、中斷 |
| 穩定 | 10 | 速度忽快忽慢 |
| 齊奏 | 10 | 和弦與兩手有沒有同時下鍵 |
| 力度 | 10 | 輕重平均、有沒有跟上強弱記號 |

SSS 98、SS 95、S 90、A 80、B 70、C 60、D 50，以下為 F。總分不會超過「音準 + 10」和「流暢 + 35」。沒有資料的軸不列入。

要調鬆緊，改 `core.js` 的 `AXES`、`GRADES` 與 `analyze()`。

## 檔案

- `core.js` 讀譜、跟譜、評分（不碰畫面）
- `songs.js` 內建曲
- `input.js` MIDI 與聲音
- `stage.js` 落下音符、鍵盤、五線譜
- `app.js` 畫面流程
- `vendor/` OpenSheetMusicDisplay（BSD-3-Clause）、JetBrains Mono 字型（OFL-1.1）

測試：`node --test test/core.test.js`

改版後把 `index.html` 裡的 `?v=` 換成新的日期，避免瀏覽器拿到新舊混雜的檔案。
