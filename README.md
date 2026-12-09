# Q Cut（原名剪接高手）

在瀏覽器裡剪影片的網頁 App：時間軸剪接、自動字幕（沿用字幕稿產生器）、文字頁、疊字、轉場、調色、背景音樂、自動剪停頓、YouTube 章節、擷取封面、匯出 720p～4K MP4。

- 影片只在使用者自己的電腦上處理，不會上傳
- 剪接進度可以下載成 .qcut，也可以連結 Google 雲端硬碟自動同步（只存進度，不傳影片）
- 打包專案（進度檔＋影片＋XML 放進同一個資料夾）、每 10 分鐘自動保留舊版本
- 匯出 XML 給 Premiere Pro、DaVinci Resolve、Final Cut Pro
- 建議用電腦版 Chrome／Edge
- API 金鑰只存在使用者自己的瀏覽器裡

使用的開源元件：[Mediabunny](https://mediabunny.dev)（MPL-2.0）、Transformers.js、OpenCC、Google Fonts 免費字型。
- 安裝成電腦 App 後，雙擊 .qcut 進度檔就能用 Q Cut 打開
- 參考配色：貼上喜歡的畫面截圖（或從分頁擷取），自動算出調色數值
- 工作室範本：片頭、片尾、浮水印、調色、轉場、字幕、背景音樂一鍵套用到新影片
