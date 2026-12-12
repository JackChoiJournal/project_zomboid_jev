# Jev 玩 Project Zomboid

讓 Jev 操控 Project Zomboid（Build 42，單人）裡的角色。目前是 **M2：手動指令**：
- Lua mod 每秒把角色狀態寫成 `state.json`，bridge 讀到後印在終端機；
- 用 `npm run cmd -- <技能>` 手動下指令，mod 每 250 ms 讀 `action.txt`，執行 `flee`／`fight`／`loot`／`eat`／`wait`。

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

載入存檔後，mod 每 1 秒（真實時間）覆寫一次 `Zomboid/Lua/JevPlays/state.json`，每 250 ms 讀一次 `Zomboid/Lua/JevPlays/action.txt`。遊戲的 `console.txt` 會出現 `[JevPlays] loaded`。

更新 mod 時，在 `bridge/` 跑 `npm run deploy`：它會把 `mod/JevPlays` 複製到 `ZOMBOID_DIR/mods/`，蓋掉舊的，並寫一個 `Build.lua`，裡面是 git commit。

**然後要把遊戲整個關掉（回到桌面）再開。** 遊戲只在啟動時讀 mod 的 Lua；回主選單再載入存檔，跑的還是舊程式。開好後 `console.txt` 會出現 `[JevPlays] loaded build <commit>`，對一下是不是剛部署的那個。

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

M1、M2 不呼叫 Jev，不需要 API key。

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

技能或狀態一變，前面會多印一行 `[skill]`：

```
[skill] wait/running -> flee/running
[skill] flee: running -> done after 6s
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

## 4. 手動下指令（M2）

bridge 開著的時候，另開一個終端機：

```bash
cd bridge
npm run cmd -- flee     # 或 fight、loot、eat、wait
```

- 會印出 `[cmd] seq=<數字> skill=flee -> .../action.txt`。
- 寫法是先寫 `action.txt.tmp` 再 rename，mod 不會讀到寫一半的檔。
- `seq` 接著現有的 `action.txt` 加 1；沒有這個檔就用現在的毫秒時間戳，所以重開 bridge 也一定比上一次大。
- mod 只處理 `seq` 比上次大的指令。載入存檔時已經存在的 `action.txt` 不會執行，要等下一個新指令。

| 技能 | 做什麼 | 什麼時候結束 |
| --- | --- | --- |
| `flee` | 開跑，往殭屍的反方向找 10–15 格外可以站的格子，用遊戲尋路走過去 | 抵達（`done`）、20 格內沒有殭屍（`done`）、超過 15 秒（`failed`） |
| `fight` | 照 `Skills.WEAPON_ORDER`（預設 `{'melee'}`，在 `Skills.lua` 開頭）依序試。**槍先關掉**（Jack 在 tsk_19 選的）：用鍵盤滑鼠時，遊戲每一格都照真的游標算槍口，mod 改不了，要用槍就得搶游標。槍的程式還在，把 `'firearm'` 加回清單就會打開：有子彈（或能換彈）的槍就裝備、瞄準 6 格內最近的殭屍開槍。近戰武器：殭屍在武器打不到的地方就用遊戲尋路走過去，打得到才揮擊。倒地或爬行的殭屍用近戰武器打，沒有就踩。站著的殭屍又沒有能用的武器時 `failed: no usable weapon (...)`。範圍是 `Skills.FIGHT_RANGE`（預設 6，在 `Skills.lua` 開頭） | 6 格內沒有殭屍（`done`）、超過 20 秒（`failed`） |
| `loot` | 走到 8 格內最近、還沒搜過的容器，把食物、飲料、近戰武器拿進背包 | 搜完一個容器（`done`，記進已搜清單）、走不到（`failed`）、超過 30 秒（`failed`） |
| `eat` | 口渴比飢餓高就喝，否則吃背包裡最能降低飢餓的食物 | 吃喝動作做完（`done`）、背包沒有可吃喝的東西或動作沒開始（`failed`）、超過 60 秒（`failed`） |
| `wait` | 什麼都不做 | 收到新指令 |

打斷規則：
- 新指令的技能跟目前不同，就清空動作佇列，改做新的。`flee` 因此隨時可以打斷其他技能。
- 跟目前相同、而且還在跑，就繼續跑，不重來。前一個已經 `done` 或 `failed`，就重新開始。

state 的 `skill` 欄位會回報目前技能的 `name`、`status`（`running`／`done`／`failed`）和 `elapsedSec`。技能結束後，`elapsedSec` 停在結束那一刻。

## 5. 驗收 M2（遊戲內）

驗收標準：每個技能各手動測 5 次，都會結束、會回報狀態，不會卡住。

準備：
1. 照第 1 節重新複製 mod（M2 改了 mod）。
2. 用 Muldraugh 開新遊戲。遊戲速度保持 1 倍：快轉時遊戲會取消走路的動作。
3. 終端機 A 跑 `cd bridge && npm start`，終端機 B 用來下指令。
4. 測的時候不要碰鍵盤：玩家一移動，遊戲會取消正在走的路。滑鼠不用管：遊戲沒暫停時，mod 在畫面上蓋一層看不見的 UI，把左右鍵和移動都吃掉（`MouseGuard.lua`），點了不會攻擊、瞄準或開選單；暫停時（空白鍵或 Esc）滑鼠照常可用。滾輪縮放保留。

每個技能測 5 次：

| 技能 | 情境 | 下指令 | 該看到 |
| --- | --- | --- | --- |
| `flee` | 讓 1–3 隻殭屍走到 10 格內 | `npm run cmd -- flee` | 角色往殭屍的反方向跑開；15 秒內出現 `[skill] flee: running -> done`（或逾時 `failed`）。|
| `fight` | 手上或背包裡有近戰武器，殭屍在 6 格內（用 testkit 拿武器，見下一節） | `npm run cmd -- fight` | 殭屍打不到時角色先走過去，打得到才揮擊；倒地的用近戰武器打，沒有就踩。槍不會用（見上表）。殭屍倒地或離開 6 格後 `done`，最多 20 秒。|
| `loot` | 站在有櫃子、冰箱的屋子裡，`containers` 大於 0 | `npm run cmd -- loot` | 角色走到最近的容器，把食物、飲料、武器拿進背包，`food`／`drink` 數字增加；`done` 後 `containers` 少 1。再下一次會去下一個容器。|
| `eat` | 背包裡有食物或水瓶 | `npm run cmd -- eat` | 角色開始吃或喝，`hun` 或 `thi` 下降；動作做完後 `done`。背包空的時候立刻 `failed`。|
| `wait` | 任何技能跑到一半 | `npm run cmd -- wait` | 原本的動作停下，`[skill] ... -> wait/running`。|

另外測打斷：`loot` 走到一半時下 `flee`，預期角色立刻改成逃跑，終端機出現 `[skill] loot/running -> flee/running`。

最沒把握、要特別看的兩點：
- `fight`：近戰用 `DoAttack(0)` 揮擊；開槍呼叫遊戲自己的攻擊 hook `ISReloadWeaponAction.attackHook`，換彈用遊戲按 R 的 `BeginAutomaticReload`，上膛用 `ISRackFirearm`。開槍前會先瞄準 0.6 秒，等遊戲建好 BallisticsController；2 秒內沒建好就放棄槍改用近戰。如果角色只瞄準不開槍，回報這一點。
- `fight` 近戰走近：用 `ISWalkToTimedAction` 走到殭屍那一格，進到武器範圍就停下來揮。殭屍移動超過 1.5 格會重新尋路。如果角色站著不走，或走到旁邊還不揮，回報這一點。
- `flee`：mod 每個 tick 設定跑步。如果角色用走的不是用跑的，回報這一點。

卡住時看哪裡：
- `Zomboid/console.txt` 搜 `[JevPlays]`：
  - 每個技能的開始，例如 `skill flee started (seq ...)`；
  - 結束和原因，例如 `skill loot failed after 30 s: timeout after 30 s`、`could not reach the container`、`nothing to eat or drink`、`error: ...`。
- 終端機 A 的 `skill` 欄位一直是 `running`、秒數超過逾時還在加：mod 沒在更新技能。到 `console.txt` 找 `skill update failed`。
- 下了指令，`skill` 欄位沒變：
  - 確認 `Zomboid/Lua/JevPlays/action.txt` 有更新；
  - 在 `console.txt` 找 `failed to read action`，或 `left from before`（存檔載入前就寫好的指令不會執行，再下一次即可）。
- 角色卡在原地、動作條不動：下 `npm run cmd -- wait` 會清空動作佇列。記下當時的技能和 `console.txt` 的最後幾行 `[JevPlays]`。

## 測試用：把武器放進背包（testkit）

**只給測試用。** testkit 不是技能：它不在技能清單裡，之後接 Jev 時 Jev 也選不到，只能從 bridge 的指令下。

bridge 開著的時候：

```bash
cd bridge
npm run cmd -- testkit all     # 或 gun、emptygun、melee、clear
```

| 組合 | 放進背包的東西 |
| --- | --- |
| `gun` | 9mm 手槍（`Base.Pistol`），彈匣裝滿 15 發、膛內 1 發，再加一盒 9mm 子彈（`Base.Bullets9mmBox`） |
| `emptygun` | 空的左輪（`Base.Revolver`，.357），背包不放對的子彈 |
| `melee` | 球棒（`Base.BaseballBat`） |
| `all` | 上面全部 |
| `clear` | 拿走 testkit 加過的東西，手上拿著的也會拿走 |

- 指令寫進 `Zomboid/Lua/JevPlays/testkit.txt`（寫法跟 `action.txt` 一樣：`seq` 加 1、先寫 tmp 再 rename）。存檔載入前就在的 `testkit.txt` 不會執行。
- testkit 加的每樣東西都在 modData 做記號（`JevPlaysTestkit`），`clear` 只拿走有記號的，不碰你自己的東西。子彈盒拆開後變成的散裝子彈沒有記號，`clear` 不會拿走。
- 結果在 `console.txt` 印一行 `[JevPlays] testkit: …`，例如 `[JevPlays] testkit: gun added M9 Pistol (16 rounds), Box of 9x19mm Rounds`；bridge 終端機也印同一行。

## 測試用：一個指令跑一個技能情境（scenario）

**只給測試用。** scenario 不是技能：它不在技能清單裡，之後接 Jev 時 Jev 也選不到，只能從 bridge 的指令下。

**它會在存檔裡生成殭屍。請用另一個存檔測**（例如新開一個 Muldraugh 遊戲），站在空曠、附近沒有其他殭屍的地方。背包裡不要帶自己的武器：fight 會用它們，fight 的 scenario 會直接 `SKIP`。

bridge 開著的時候：

```bash
cd bridge
npm run cmd -- scenario all       # 或下面任何一個名稱
npm run cmd -- scenario flee 5    # 同一個情境連跑 5 次（1 到 20），最後印 `scenario flee x5: <PASS 數>/5 PASS`
```

每個 scenario 依序：
1. 清場：移除之前 scenario 生成的殭屍（有記號 `JevPlaysScenario`）和 10 格內其他活的殭屍，再 `testkit clear`；
2. 角色回滿血，開 god mode（遊戲不允許時 console 會說，殭屍就會咬人）；
3. 用 testkit 放武器，或放食物、設飢餓口渴、放一個箱子；
4. 用遊戲的 `addZombiesInOutfit`（爬行、倒地的參數）在角色附近生成殭屍，位置要是空的、跟角色之間沒有牆；
5. 下那個情境的技能，等它 `done` 或 `failed`，最多 30 秒（loot 40 秒，eat／drink 70 秒；idle 跑滿 10 秒就判）；
6. 印一行 `[JevPlays] scenario <名稱>: PASS/FAIL (<原因>; <看到的事>)`，bridge 終端機也印同一行。

結束後移除還活著的、有記號的殭屍和 scenario 放的箱子，`testkit clear`（scenario 放的食物、水、箱子裡的東西都有 testkit 記號，拿進背包的也會收走），god mode 回到原來的狀態。死掉的殭屍屍體會留下。飢餓口渴不會調回去。

| 名稱 | 武器 | 殭屍 | PASS 的條件 |
| --- | --- | --- | --- |
| `gun` | 只有手槍，有子彈 | 站著的，5 格 | 槍關掉了：`failed: no usable weapon`，沒開槍 |
| `melee-walk` | 球棒 | 站著的，5 格 | 用近戰、有走過去、有打中 |
| `emptygun` | 空的左輪 | 站著的，5 格 | `failed: no usable weapon`，沒開槍 |
| `downed-mixed` | 球棒 | 倒地的 1.5 格，站著的 4 格 | 先打站著的，也打了倒地的，全死才 `done` |
| `downed-only` | 球棒 | 倒地的，3 格 | 打了它，它死了，`done` |
| `crawler` | 球棒 | 爬行的 2.5 格，站著的 5 格 | 第一下打爬行的 |
| `stomp` | 只有手槍 | 倒地的，2 格 | 有踩，沒開槍，它死了，`done` |
| `door` | 球棒 | 5 格內找一扇門關上，殭屍在門後 | 沒攻擊它，它還活著，`done`。附近沒有門就 `SKIP` |
| `flee` | | 站著的 3 隻：3 格，4 格（左右各偏 40 度） | 下 `flee`：`done`，離原地至少 8 格，最近的殭屍比開始時遠，沒被咬 |
| `loot` | | 沒有；3 格外放一個木箱，裝蘋果、水瓶、球棒、破布條 | 下 `loot`：`done`，有走過去，蘋果、水瓶、球棒進背包，破布條留在箱子裡。跑的時候附近其他容器先當作搜過，結束後還原 |
| `eat` | 背包放一顆蘋果 | 沒有；飢餓設 0.5、口渴 0.05 | 下 `eat`：選了吃（不是喝），`done`，飢餓至少降 0.05 |
| `drink` | 背包放一瓶水 | 沒有；飢餓 0.05、口渴 0.5 | 下 `eat`：選了喝，`done`，口渴至少降 0.05 |
| `idle` | | 沒有 | 下 `wait`，跑 10 秒：沒自己結束、角色移動不到 0.5 格、沒排任何動作 |
| `all` | | | 依序跑上面全部，最後印 `scenario all: <PASS 數>/<跑的數> PASS` |

- 指令寫進 `Zomboid/Lua/JevPlays/scenario.txt`（寫法跟 `testkit.txt` 一樣）。存檔載入前就在的 `scenario.txt` 不會執行。新的 scenario 會停掉正在跑的。
- 「打中」看遊戲的 `OnWeaponHitCharacter` 事件打到哪隻有記號的殭屍；「踩」看 fight 有沒有踩（`stomps`）。倒地的殭屍幾秒後會自己站起來，這時 fight 照站著的打，結果會寫在原因裡。

## 開發

```bash
cd bridge
npm test          # vitest：bridge + 用 fengari 跑 mod 的 Lua（Json、Action、Skills、Main）
npm run typecheck
```
