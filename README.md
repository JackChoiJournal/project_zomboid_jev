# Jev 玩 Project Zomboid

讓 Jev 操控 Project Zomboid（Build 42，單人）裡的角色。目前是 **M1：狀態輸出**。Lua mod 每秒把角色狀態寫成 `state.json`，bridge 讀到後印在終端機。

| 目錄 | 內容 |
| --- | --- |
| `mod/JevPlays/` | Lua mod（B42 目錄結構：`common/` + `42/`） |
| `bridge/` | TypeScript bridge `jev-zomboid-bridge`（Node 22+、ESM、tsx） |

## 1. 安裝 mod

1. 先開一次遊戲，讓它建立 Zomboid 使用者資料夾：
   - Windows：`C:\Users\<你>\Zomboid`
   - Linux/macOS：`~/Zomboid`
2. 把 `mod/JevPlays` 整個資料夾複製到 `Zomboid/mods/`，例如在 WSL 裡：

   ```bash
   mkdir -p /mnt/c/Users/<你>/Zomboid/mods
   cp -r mod/JevPlays /mnt/c/Users/<你>/Zomboid/mods/
   ```

   複製完的結構應該是 `Zomboid/mods/JevPlays/42/mod.info`，旁邊還有一個 `common/` 資料夾。
3. 在遊戲主選單點 **Mods**，啟用 **Jev Plays**。
4. 開新遊戲時，在存檔的 mod 清單確認 **Jev Plays** 有勾選。

載入存檔後，mod 每 1 秒（真實時間）覆寫一次 `Zomboid/Lua/JevPlays/state.json`。遊戲的 `console.txt` 會出現 `[JevPlays] loaded`。

## 2. 跑 bridge

```bash
cd bridge
npm install
cp .env.example .env    # 填 ZOMBOID_DIR
npm start
```

`.env` 的設定：

| 名稱 | 說明 |
| --- | --- |
| `ZOMBOID_DIR` | Zomboid 使用者資料夾。WSL 裡跑、遊戲在 Windows：`/mnt/c/Users/<你>/Zomboid`。留空就用 `~/Zomboid`。 |
| `WATCH_POLLING` | `auto`（預設）、`true` 或 `false`。WSL 讀 `/mnt/c` 收不到檔案事件，必須輪詢。`auto` 遇到 `/mnt/` 開頭的路徑會自動輪詢。 |
| `POLL_INTERVAL_MS` | 輪詢間隔，預設 250。 |

M1 不呼叫 Jev，不需要 API key。

找不到 `ZOMBOID_DIR` 時，bridge 會印出原因並結束（exit code 1）。讀到的 state 檔有這幾種情況會被跳過：
- 空的；
- 寫一半，或不是合法 JSON；
- 不符合 schema；
- `seq` 跟上次一樣。

`seq` 變小代表遊戲重開了，這種 state 照樣接受。

每個新的 state 印一行：

```
#12 | hp  90% hun  20% thi  10% fat  30% pan  40% | @10602,9800,0 indoors | zeds 2 [3.0N 6.1NE] | food 1 drink 0 weapon Baseball Bat 70% | 13h containers 2 | skill wait/running 12s
```

## 3. 驗收 M1（遊戲內）

1. 照第 1 節裝好 mod，用 Muldraugh 開新遊戲，載入後讓角色站著。
2. 另開終端機跑 `cd bridge && npm start`。預期每秒印一行，`#` 後面的數字一直加 1。
3. 走動。預期 `@x,y,z` 跟著變；進到屋內時 `outside` 會變成 `indoors`。
4. 讓殭屍靠近。預期 `zeds` 的數量增加，`[...]` 裡的距離變小，方向對得上（N = 往地圖上方）。
5. 拿起武器。預期 `weapon` 顯示武器名稱和耐久百分比。

如果終端機一直沒有輸出：
- 確認 `Zomboid/Lua/JevPlays/state.json` 有在更新；
- 查看 `Zomboid/console.txt` 裡有沒有 `[JevPlays]` 開頭的錯誤。

## 開發

```bash
cd bridge
npm test          # vitest：bridge + 用 fengari 跑 mod 的 Json.lua
npm run typecheck
```
