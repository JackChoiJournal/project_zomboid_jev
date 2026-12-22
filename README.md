# Jev 玩 Project Zomboid

讓 Jev 操控 Project Zomboid（Build 42，單人）裡的角色。目前是 **M5：調校**（M3 接上 Jev、M4 觀戰面板之後）：
- Lua mod 每秒把角色狀態寫成 `state.json`；
- bridge（`npm start`）每收到一個新的 state，就問 Jev 下一個技能是 `flee`／`fight`／`loot`／`eat`／`sneak`，照規則寫進 `action.txt`，每次決策記在 `bridge/logs/decisions.jsonl`（第 6 節）；
- mod 每 250 ms 讀 `action.txt`，執行技能。用 `npm run cmd -- <技能>` 手動下指令照樣可以（第 4 節）；
- **M4：觀戰面板**：`npm start` 同時開一個本機網頁 `http://localhost:5173`，即時顯示技能、Jev 的機率、狀態和最近的決策，可以當 OBS 的瀏覽器來源疊在遊戲上（第 8 節）。
- **M5：調校**：剛立刻失敗的技能冷卻 30 秒（不再 eat／loot 來回互換，沒得選就 `wait`）；技能在跑時只有 state 明顯變了才問 Jev，不然 5 秒一次（殭屍逼近照樣立刻逃）；描述多說哪些技能在冷卻、連續逃了幾次、殭屍是不是都很遠（第 6 節）。
- **殭屍有沒有發現角色、潛行（tsk_45，Jack 在 cnv_146 選「A+B」）**：state 說每隻殭屍有沒有發現角色（遊戲裡殭屍的目標是不是玩家）。沒有殭屍發現、最近的也在 5 格外時，`flee` 算用不上；搜刮會挑離殭屍遠的容器；新增第 5 個技能 `sneak`：蹲著繞過沒發現角色的殭屍，走到要搜的容器旁。被發現時馬上逃或打（第 4、6 節）。
- **睡覺（tsk_48，Jack 在 cnv_155 選 A）**：第 6 個技能 `sleep`。疲勞到遊戲的「Tired」圖示（0.7）以上、20 格內沒有殭屍時，Jev 可以選它：走到 20 格內最近的床或沙發，用遊戲本身的睡覺躺下（沒有就睡地上），睡到遊戲叫醒為止；殭屍進到 10 格內或發現角色時叫醒，改逃或打。睡覺時遊戲會自己快轉時間（第 4、6 節）。
- **探索（tsk_46，Jack 在 cnv_132 msg_24 提的）**：附近什麼都用不上、20 格內也沒殭屍時，不再站著 `wait`，改下 `explore`：往一個隨機方向一段一段（每段 30 格）一直走，走到有容器、水源或殭屍時 Jev 照常選技能（第 6 節）。
- **探索往房子、馬路走（tsk_49，Jack 在 cnv_164 選「A->B->C」）**：探索不再純隨機。A：先往最近、還沒進去過的房子走（遊戲地圖的房子清單，畫面外的也知道，300 格內）；B：沒有就沿著附近的馬路走，方向保持不回頭；C：都沒有才照舊隨機方向。面板和決策紀錄寫出這次是哪一種（第 4、6 節）。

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

載入存檔後，mod 每 1 秒（真實時間）覆寫一次 `Zomboid/mod_storage/jevplays/JevPlays/state.json`，每 250 ms 讀一次 `Zomboid/mod_storage/jevplays/JevPlays/action.txt`。遊戲的 `console.txt` 會出現 `[JevPlays] loaded`。

遊戲 42.23 起，mod 的 `getFileWriter` 會寫到 `Zomboid/mod_storage/jevplays/`（`getFileReader` 先讀這裡、再讀舊的 `Zomboid/Lua/`）。bridge 看到 `Zomboid/mod_storage/` 或 `version.txt` 是 42.23 以上就用 `mod_storage/jevplays/JevPlays/`，否則用舊的 `Lua/JevPlays/`；啟動時印出的 `[bridge] watching ...` 就是它用的路徑。

更新 mod 時，在 `bridge/` 跑 `npm run deploy`：它會把 `mod/JevPlays` 複製到 `ZOMBOID_DIR/mods/`，蓋掉舊的，並寫一個 `Build.lua`，裡面是 git commit。

**然後要把遊戲整個關掉（回到桌面）再開。** 遊戲只在啟動時讀 mod 的 Lua；回主選單再載入存檔，跑的還是舊程式。開好後 `console.txt` 會出現 `[JevPlays] loaded build <commit>`，對一下是不是剛部署的那個。

## 2. 跑 bridge

```bash
cd bridge
npm install
cp .env.example .env    # 填 ZOMBOID_DIR
npm start          # 自動模式：問 Jev（要 TYPESAFE_API_KEY）
npm run watch      # 只印 state，不問 Jev（M1、M2 的模式）
```

`.env` 的設定：

| 名稱 | 說明 |
| --- | --- |
| `ZOMBOID_DIR` | Zomboid 使用者資料夾。WSL 裡跑、遊戲在 Windows：`/mnt/c/Users/<你>/Zomboid`。留空就用 `~/Zomboid`。 |
| `WATCH_POLLING` | `auto`（預設）、`true` 或 `false`。WSL 讀 `/mnt/c` 收不到檔案事件，必須輪詢。`auto` 遇到 `/mnt/` 開頭的路徑會自動輪詢。 |
| `POLL_INTERVAL_MS` | 輪詢間隔，預設 250。 |
| `TYPESAFE_API_KEY` | Jev 的 API key。`npm start` 一定要有；`npm run watch` 和 `npm run cmd` 不用。bridge 不會印出它。 |

自動模式的其他設定見第 6 節。

找不到 `ZOMBOID_DIR`，或 `npm start` 時沒有 `TYPESAFE_API_KEY`，bridge 會印出缺什麼並結束（exit code 1）。讀到的 state 檔有這幾種情況會被跳過：
- 空的；
- 寫一半，或不是合法 JSON；
- 不符合 schema；
- `seq` 跟上次一樣。

`seq` 變小代表遊戲重開了，這種 state 照樣接受。

`npm run watch` 每個新的 state 印一行（`npm start` 改印 Jev 的決策，見第 6 節）：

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
- 確認 `Zomboid/mod_storage/jevplays/JevPlays/state.json` 有在更新；
- 查看 `Zomboid/console.txt` 裡有沒有 `[JevPlays]` 開頭的錯誤。

## 4. 手動下指令（M2）

bridge 開著的時候，另開一個終端機：

```bash
cd bridge
npm run cmd -- flee     # 或 fight、loot、eat、sneak、sleep、wait、explore
```

- 會印出 `[cmd] seq=<數字> skill=flee -> .../action.txt`。
- 寫法是先寫 `action.txt.tmp` 再 rename，mod 不會讀到寫一半的檔。
- `seq` 接著現有的 `action.txt` 加 1；沒有這個檔就用現在的毫秒時間戳，所以重開 bridge 也一定比上一次大。
- mod 只處理 `seq` 比上次大的指令。載入存檔時已經存在的 `action.txt` 不會執行，要等下一個新指令。

| 技能 | 做什麼 | 什麼時候結束 |
| --- | --- | --- |
| `flee` | 開跑，往殭屍的反方向找 10–15 格外可以站的格子，用遊戲尋路走過去 | 抵達（`done`）、20 格內沒有殭屍（`done`）、超過 15 秒（`failed`） |
| `fight` | 照 `Skills.WEAPON_ORDER`（預設 `{'melee'}`，在 `Skills.lua` 開頭）依序試。**槍先關掉**（Jack 在 tsk_19 選的）：用鍵盤滑鼠時，遊戲每一格都照真的游標算槍口，mod 改不了，要用槍就得搶游標。槍的程式還在，把 `'firearm'` 加回清單就會打開：有子彈（或能換彈）的槍就裝備、瞄準 6 格內最近的殭屍開槍。近戰武器：殭屍在武器打不到的地方就用遊戲尋路走過去，打得到才揮擊。倒地或爬行的殭屍用近戰武器打，沒有就踩。站著的殭屍又沒有能用的武器時 `failed: no usable weapon (...)`。範圍是 `Skills.FIGHT_RANGE`（預設 6，在 `Skills.lua` 開頭） | 6 格內沒有殭屍（`done`）、超過 20 秒（`failed`） |
| `loot` | 走到最近、還沒搜過的容器，把食物、飲料、近戰武器拿進背包（先搬食物飲料，再搬武器）。先找 8 格內；8 格內沒有就找 40 格內最近的，飢餓或口渴超過 0.25 時找 100 格內（只算遊戲已載入的格子；cnv_154：在戶外 40 格內什麼都沒有時，角色又餓又渴卻一直站著）（走路用遊戲尋路，走不到的容器這次遊戲不再算、不再去）。飢餓或口渴超過 0.25（遊戲出現「Hungry」「Thirsty」圖示）時，冰箱、冷凍櫃、廚房或食品店裡的容器當作近 10 格，先去那裡。tsk_45：容器 8 格內有站著的殭屍時，殭屍每近容器 1 格就把容器當作遠 1.5 格（殭屍貼在旁邊約遠 12 格），所以差不多近的兩個容器會挑沒殭屍的那個，最近的容器旁有殭屍時可能改去別的（`Skills.LOOT_ZOMBIE_AVOID`、`LOOT_ZOMBIE_PENALTY`，在 `Skills.lua`） | 搜完一個容器（`done`，記進已搜清單）、走不到：tsk_47 起不再馬上 `failed`，這個容器記成走不到（state 的容器數、最近距離也不再算它），同一次 `loot` 直接改去下一個最近的（console：`loot: could not reach the container; trying the next one`），最多再試 3 個（`Skills.REACH_RETRIES`），都走不到才 `failed: could not reach the container (4 tried)`，沒有下一個時是 `failed: could not reach the container; no reachable container within N tiles`、逾時（`failed`，換目標時已過的時間加在新目標的逾時上）：8 格內是 30 秒；更遠是 15 秒＋每格 1.5 秒（直線距離），至少 30、最多 165 秒，例如 25 格 52 秒、40 格 75 秒、100 格 165 秒 |
| `eat` | 口渴比飢餓高就喝，否則吃背包裡最能降低飢餓的食物。背包沒有飲料、口渴超過 0.12（遊戲第一個口渴圖示）時，走到 20 格內（飢餓或口渴超過 0.25 時 60 格內）最近的乾淨水源（水槽、水龍頭、浴缸、雨水桶；不喝受污染的水、水坑、河）喝到不渴，跟遊戲右鍵「Drink」一樣 | 吃喝動作做完（`done`）、背包沒有可吃喝的東西又沒有水源、動作沒開始、走不到水源（這個水源這次遊戲不再算；tsk_47 起同一次 `eat` 改去下一個最近的水源，最多再試 3 個，沒有別的水源時喝背包的或吃東西，都沒有才 `failed: could not reach the water source`）、超過 60 秒（`failed`；走去水源時是 30 秒＋每格 1.5 秒，至少 60 秒，例如 60 格 120 秒） |
| `sneak`（tsk_45） | 蹲下（遊戲的潛行，`setSneaking`，跟蹲下鍵同一個開關），走到 `loot` 會去的那個容器旁（同樣避開有殭屍的容器）。直線路上 5 格內（`Skills.SNEAK_CLEARANCE`）有沒發現角色的殭屍時，先走到那隻殭屍側邊 6 格的點，再走去容器。結束時站起來 | 走到容器旁（`done: next to the container, not noticed`，接著 Jev 通常選 `loot` 搜它）、20 格內沒有殭屍（`done`）、有殭屍發現角色（`failed: noticed by a zombie N tiles away`；一開始就被發現則 `failed` 並冷卻）、沒有容器可去或走不到（`failed`）、逾時（`failed`：20 秒＋每格 3 秒，30–180 秒） |
| `sleep`（tsk_48） | 找 20 格內（`Skills.SLEEP_BED_TILES`）、同一層最近的床或沙發（有遊戲「bed」旗標的物件，跟右鍵「Sleep」找床一樣），走到旁邊，用遊戲本身的睡覺（`ISWorldObjectContextMenu.onSleepWalkToComplete`：遊戲依疲勞和床的好壞決定睡多久，睡著時時間會快轉）躺下。沒有床、或走不到床（走路 30 秒＋每格 1.5 秒）時就地睡地上 | 遊戲叫醒角色（`done: woke up rested`）、殭屍在 10 格內（`Skills.SLEEP_WAKE_TILES`）或有殭屍發現角色（叫醒角色，`failed: woken by a zombie N tiles away`；一開始就有則 `failed: a zombie N tiles away`）、遊戲不讓睡（看得到殭屍、恐慌、疼痛；`failed: the game would not let the survivor sleep ...`）、bridge 送 `flee` 或 `fight`（停下時叫醒角色）、逾時 20 分鐘 |
| `wait` | 什麼都不做 | 收到新指令 |
| `explore`（tsk_46） | 不是 Jev 的選項，由 bridge 在「全部用不上、20 格內沒殭屍」時代替 `wait` 送出（第 6 節）。用遊戲尋路往 `heading=`（羅盤角度，0 北、90 東）走一段 `leg=` 格（預設 30，限 8–60；手動下沒帶 `heading` 就隨機）。終點不能站（水、牆、還沒載入）就稍微轉向（±20、40、60、90 度），都不行再縮短成 2/3、2/5。走 4 秒沒有更接近就換一條路，一段最多試 4 次。用走的，不跑 | 走到這段終點（`done: walked N tiles toward the east`）、試了 4 次都到不了或一開始就沒有能走的格子（`failed`）、超過 60 秒（`failed`） |

**探索往哪走（tsk_49，Jack 在 cnv_164 選「A->B->C」）**：`explore` 開始時 mod 自己決定方向，依序退（`State.exploreTarget`，最多每 10 秒重找一次）：

- **A：最近、還沒進去過的房子。** 用遊戲地圖的房子清單：`getWorld():getMetaGrid():getBuildingsIntersecting(x, y, w, h, list)`，回傳 `BuildingDef`（`getX/getY/getX2/getY2`、`getID`、`isAllExplored`），涵蓋還沒載入的範圍。找玩家周圍 300 格（`State.EXPLORE_HOUSE_TILES`，正方形 600×600 格內、圓心距離 300 以內）。角色站進一棟房子就記成去過（`player:getCurrentSquare():getBuilding():getDef()`），遊戲標成全部探索過的（`isAllExplored`）也跳過。往房子中心走一段（最多到房子那麼遠）；走到附近、容器出現時照常交給 `loot`。連續 3 段（`State.EXPLORE_HOUSE_STUCK_LEGS`）沒有比之前近 5 格以上（或那段 `failed`），那棟房子這次遊戲就記成走不到、跳過（`gave up on a house N tiles away`）。
- **B：沿著馬路。** 沒有可去的房子時，找已載入的 30 格內（`State.EXPLORE_ROAD_TILES`）、至少 10 格外的馬路格（地板 sprite 名字有 `street` 的，例如 `blends_street_01_*`），選跟上一段馬路方向最一致的（差超過 100 度的不選，所以不會掉頭），同樣一致時選遠的。
- **C：隨機。** 都沒有時照 tsk_46，用 bridge 送的 `heading=`。

console 會寫 `explore: walking 30 tiles toward the nearest house not visited, 85 tiles to the east`、`... toward the road, 22 tiles to the west` 或 `... toward the south-west (heading 225, random)`。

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
| `loot` | 站在有櫃子、冰箱的屋子裡，`containers` 大於 0 | `npm run cmd -- loot` | 角色走到最近的容器，把食物、飲料、武器拿進背包，`food`／`drink` 數字增加；`done` 後 `containers` 少 1。再下一次會去下一個容器。8 格內都搜完時，`containers` 是 40 格內的數目，描述會說最近的在幾格外，角色會走過去（console 有 `loot: nothing within 8 tiles; walking to a container ...`）。|
| `eat` | 背包裡有現在能吃的食物（不是壞掉、冷凍、生的危險食物、要開罐器的罐頭；`food` 只算這些）或水瓶 | `npm run cmd -- eat` | 角色開始吃或喝，`hun` 或 `thi` 下降；動作做完後 `done`。背包空的時候立刻 `failed`。|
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
  - 確認 `Zomboid/mod_storage/jevplays/JevPlays/action.txt` 有更新；
  - 在 `console.txt` 找 `failed to read action`，或 `left from before`（存檔載入前就寫好的指令不會執行，再下一次即可）。
- 角色卡在原地、動作條不動：下 `npm run cmd -- wait` 會清空動作佇列。記下當時的技能和 `console.txt` 的最後幾行 `[JevPlays]`。

## 6. 自動模式（M3）

`npm start` 就是自動模式。每收到一個新的 state（mod 每秒寫一次）：

1. 用 zod 驗證，`seq` 沒變或壞掉就跳過；
2. 把 state 轉成幾行英文描述（`src/describe.ts`），例如：
   ```
   Health: 30% (injured, not bitten).
   Zombies: 14 zombies within 20 tiles. Nearest: 2.1 tiles north, 2.8 tiles north-east, ... 2 zombies within 3 tiles.
   Weapon: Baseball Bat in hand, condition 15% (almost broken).
   Hunger 10% (not hungry), thirst 10% (not thirsty), tiredness 20%, panic 80%.
   Carrying 1 food item and 1 drink.
   Outdoors, 14:00. 3 unsearched containers nearby, the nearest 4 tiles away.
   Current skill: fight, running for 6 s.
   ```
   飢餓、口渴的字跟遊戲圖示的門檻一樣（B42 `MoodleStat`）：飢餓超過 0.15 peckish、0.25 hungry、0.45 very hungry、0.7 starving；口渴超過 0.12 slightly thirsty、0.25 thirsty、0.7 parched、0.84 dying of thirst。超過 0.25 又身上沒有吃的／喝的，會多一行 `Hungry and carrying no food; thirsty and carrying no drink.`；口渴超過 0.12 又沒有飲料，再說 20 格內（餓或渴超過 0.25 時 60 格內）最近的乾淨水源在幾格外（或沒有）。沒搜過的容器也一樣，餓或渴時說的是 100 格內。state.json 的 `containerSearchTiles`、`waterSearchTiles` 是這次找了多遠（平常 40、20；餓或渴時 100、60），100 格和 60 格的範圍最多每 10 秒掃一次。
   **殭屍有沒有發現角色（tsk_45）**：state.json 的 `threats` 多兩個欄位：`noticedCount`（20 格內目標是玩家、也就是已經發現角色在追的殭屍數）和 `nearest[i].noticed`（那隻有沒有發現）。判斷用遊戲自己的：`IsoZombie.getTarget()` 是不是玩家（殭屍看到人時設的；只是往聲音走的殭屍沒有目標）。描述會分開寫，例如 `Zombies: 3 zombies within 20 tiles, none has noticed the survivor. Nearest: 9.0 tiles north, ...`，或 `Zombies: 2 zombies within 20 tiles. 1 has noticed the survivor and is coming: 4.0 tiles south. 1 has not noticed it: 9.0 tiles north.`。舊版 mod 沒有這兩個欄位時照舊寫。
   **探索往哪走（tsk_49）**：state.json 多一個 `explore`：`{ "kind": "house", "tiles": 85, "heading": 90 }`（A：最近的房子幾格、往哪個羅盤角度）、`{ "kind": "road", ... }`（B）或 `{ "kind": "random" }`（C）。bridge 送 `explore` 時把它記進決策紀錄的 `explore`（`kind`、`tiles`），終端機寫 `-> explore to the nearest house 85 tiles`、`-> explore along the road` 或 `-> explore heading 225 (random)`，面板寫「探索 → 最近的房子 85 格」「探索 → 沿馬路」「探索 → 隨機」。舊版 mod 沒有這個欄位時當作隨機。
   M5 起最後可能多兩行 bridge 才知道的事，最近一個殭屍超過 12 格時 Zombies 那行也會加一句 `All of them are far away (more than 12 tiles).`：
   ```
   Just failed at once, so it will not be run for now: eat (28 s), loot (4 s).
   Has fled 4 times in a row and the zombies are still within 20 tiles.
   ```
   第二行在連續 3 次以上逃跑、殭屍還在 20 格內時才出現（20 格內沒有殭屍就歸零）。
3. 呼叫 Jev（`@typesafe-ai/sdk`，`jev-latest`），一次問兩個問題：
   - `skill`（Choice）：下一個技能是 `flee`、`fight`、`loot`、`eat`、`sneak`、`sleep`（tsk_45 起五個、tsk_48 起六個，都是 Jack 的決定）；
   - `danger`（Noul）：角色是不是處於立即危險。**只記錄**，給 M4 面板用，不影響決策；
4. 決定要不要下新指令（`src/decide.ts`）：
   - 目前技能 `done` 或 `failed` → 採用 Jev 的選擇（同一個技能也會重下一次）；
   - **冷卻（M5）**：一開始就 `failed` 的技能（2 秒內，例如太飽吃不下、附近沒有容器、沒有武器）冷卻 `SKILL_COOLDOWN_SEC`（30）秒。Jev 選到冷卻中的技能 → 改下 Jev 機率最高、沒在冷卻、機率 ≥ `FALLBACK_MIN_PROBABILITY`（0.2）的技能；一個都沒有就下 `wait`。正在跑的技能不會為了 `wait` 被停掉；
   - **用不上的技能（M5）**：Jev 選的技能現在沒東西可做（20 格內沒殭屍卻選 `flee`／`fight`、40 格內（餓或渴時 100 格內）沒有還沒搜過、走得到的容器卻選 `loot`、身上沒吃沒喝、也沒有「口渴超過 0.12 且 20 格內（餓或渴時 60 格內）有乾淨水源」卻選 `eat`）→ 跟冷卻一樣改下替代技能或 `wait`，原因記 `unusable`；
   - **沒發現角色的殭屍（tsk_45）**：20 格內的殭屍都沒發現角色、最近的又在 `UNNOTICED_SAFE_TILES`（5）格外時，`flee` 算用不上（Jev 選了就改下替代技能，通常是 `loot` 或 `sneak`）。有殭屍發現角色、或沒發現的殭屍在 5 格內時照舊可以逃或打。`sneak` 在 20 格內沒有殭屍、有殭屍已經發現角色、沒有沒搜過的容器，或 mod 是舊版（state 沒有 `threats.noticedCount`，不會潛行）時算用不上。舊版 mod 沒有發現與否的欄位，`flee` 照舊：例如 d974826 上一隻在 17–20 格的殭屍會讓 `loot` 走過去、`flee` 跑 1 秒就出了 20 格、又換回 `loot`，大約 8 秒一輪（Jack，cnv_132 msg_28–29）；22d42ea 起那隻殭屍沒發現角色時 `flee` 用不上，`loot` 就繼續走。`sneak` 跑到一半有殭屍發現角色時當作閒著，Jev 選的 `flee` 或 `fight` 不必過 confidence 門檻就立刻接手（mod 那邊也會自己結束 `sneak`）；
   - **睡覺（tsk_48）**：疲勞低於 `SLEEP_FATIGUE_MIN`（0.7，遊戲的「Tired」圖示），或 20 格內有殭屍時，`sleep` 算用不上。`sleep` 跑著時只有 `flee`、`fight` 能接手（不必過 confidence 門檻，原因記成 `wake`），其他技能都不送（原因 `asleep`），角色睡到遊戲叫醒或被殭屍吵醒。疲勞夠、可以睡時 `sleep` 不是用不上，所以不會送 `explore`。給 Jev 的描述用遊戲圖示的說法寫疲勞：0.6 以上 drowsy、0.7 tired、0.8 very tired、0.9 ridiculously tired；
   - **探索（tsk_46）**：上面幾條的結果是 `wait`，而且 20 格內沒有殭屍（tsk_45 起：或殭屍都沒發現角色、最近的在 5 格外，這時 `fight` 不算）、其他技能都用不上或在冷卻 → 改下 `explore`，原因記 `explore`，`action.txt` 多帶 `heading=`（羅盤角度）和 `leg=`（`EXPLORE_LEG_TILES`，30）。bridge 記住方向，每段走完（`explore` `done`）再問 Jev 一次，還是都用不上就同一個方向再走一段。換新方向（跟舊的差 90 度以上的隨機方向）的時機：從這個方向的起點直線走了 `EXPLORE_HEADING_TILES`（150）格、這個方向用了 `EXPLORE_HEADING_SEC`（300）秒、或上一段 `explore` `failed`（那個方向過不去）。`explore` 被別的技能打斷後回來，方向不變；
   - 目前是 `wait` 或 `explore`（mod 一開始就是 `wait`，它不會自己結束；`explore` 只是 `wait` 的代替）→ 當作閒著，採用 Jev 的選擇。所以探索途中 40 格內（餓或渴時 100 格）出現沒搜過的容器、有乾淨水源可喝，或殭屍進到 20 格內，Jev 選的 `loot`／`eat`／`flee`／`fight` 立刻接手，不必過 confidence 門檻；
   - Jev 選 `flee` → 一律立刻執行；
   - 目前技能還在跑 → 只有 Jev 選了**不同**的技能、而且 confidence ≥ `SWITCH_CONFIDENCE`（預設 0.6）才換；
5. 要換就寫 `action.txt`（先寫 tmp 再 rename，`seq` 接著現有的加 1），多帶 `confidence=` 和 `source=jev`；
6. 每次 Jev 回答（或失敗）都在 `bridge/logs/decisions.jsonl` 加一行，終端機也印一行。

fight 只管打，不會自己改成逃跑：殭屍多、血少、武器快壞時，要不要逃由 Jev 看描述自己選。

Jev 回傳的 `confidence` 是它另外報的一個數字，不等於選中那個技能的機率（例如 loot 機率 0.47、confidence 0.29）。換技能的門檻照計畫用 `confidence`。

終端機每個決策一行：

```
[jev] #812 hp 30% zeds 14 (2.1) Baseball Bat 15% | flee .89 fight .05 loot .04 eat .02 | danger .66 | 203 ms | fight/running -> flee (flee) seq 1765467000456
[jev] #813 hp 30% zeds 14 (2.4) Baseball Bat 15% | flee .91 fight .04 loot .03 eat .02 | danger .70 | 188 ms | flee/running kept (same)
```

有殭屍發現角色時，`zeds` 後面多一段 `N noticed`（tsk_45）。最後一段是做了什麼：`<原本技能>/<狀態> -> <新技能> (<原因>) seq <n>`，或 `kept (<原因>)`。原因：`idle`（原本的結束了或是 wait）、`flee`、`switch`（夠有把握）、`same`（跟現在一樣）、`low-confidence`（不夠有把握）、`cooldown`（Jev 選的技能在冷卻，改下別的或 `wait`，或因此維持）、`unusable`（Jev 選的技能現在用不上，同上）、`explore`（都用不上、沒殭屍，下 `explore`；這時那行會多 `heading <角度>`）。M5 以前的紀錄裡還有 `failed-at-once`（舊的「改下第二名」）。

`decisions.jsonl` 每行一個 JSON：

| 欄位 | 內容 |
| --- | --- |
| `time` | ISO 時間 |
| `kind` | `decision`（Jev 有回答）、`error`（逾時或失敗）、`fallback`（連續失敗，寫了 `wait`） |
| `state` | 摘要：`seq`、`health`、`bitten`、`hunger`、`thirst`、`zombies`（20 格內）、`noticed`（其中發現角色的，tsk_45）、`nearest`（最近距離）、`weapon`、`weaponCondition`、`meleeWeapons`（背包裡其他近戰武器）、`food`、`drinks`、`containers`、`skill`（`名稱/狀態`） |
| `description` | 送給 Jev 的描述全文 |
| `jev` | `choice`、`confidence`、`probabilities`（六個技能；tsk_48 以前五個、tsk_45 以前四個）、`danger`、`model`、`inputTokens`；失敗時是 `null` |
| `error` | 失敗原因，成功時是 `null` |
| `decision` | `{ act, skill, reason }`，失敗時是 `null` |
| `action` | 寫進 `action.txt` 的 `{ seq, skill }`；沒寫是 `null` |
| `latencyMs` | Jev 的延遲 |
| `failuresInARow` | 目前連續失敗幾次 |
| `heading` | 只有寫了 `explore` 時才有：送出的羅盤角度 |

### 什麼時候不問 Jev

- **同時只有一個請求**，而且兩次請求至少隔 500 ms（每秒最多 2 次）。
- **bridge 剛啟動時檔案裡已經有的 state 不問**：它可能是幾小時前留下的。等遊戲寫出下一個。
- **state.json 超過 5 秒沒變**（遊戲暫停、在主選單或關掉了）：不問，終端機說一次 `state.json has not changed for 5 s`。state 又開始變就繼續。
- **scenario 在跑**（state 的 `scenarioRunning`）：scenario 自己控制角色，不問。
- **有人手動下了技能**（`npm run cmd -- <技能>`）：之後 `MANUAL_HOLD_SEC`（預設 30）秒不問，讓手動的技能跑完。bridge 看 `action.txt` 裡的 `seq` 是不是它自己寫的來判斷。
- **剛下了新指令**：等 state 顯示 mod 已經換成那個技能（最多 2.5 秒），才再問。
- **技能正在跑、state 沒什麼變（M5）**：`REASK_SEC`（5）秒才問一次，`wait` 和 `explore` 時 `WAIT_REASK_SEC`（10）秒。下列任何一項變了就**馬上**問（仍受 500 ms 限制），所以殭屍逼近時照樣能立即逃跑：
  - 技能名稱或狀態；
  - 20 格內殭屍數從 0 變有（或反過來），或差 3 隻以上；
  - 最近的殭屍跨過 3 / 6 / 10 / 20 格，或比上次問時近了 2 格以上；
  - 血少了 5% 以上、剛受傷或被咬、手上的武器變了；
  - 發現角色的殭屍從 0 變有（或反過來）（tsk_45）；
  - 沒搜過的容器從 0 變有（或反過來）、乾淨水源從沒有變有（或反過來）（tsk_46：探索途中找到東西馬上問）。

  技能 `done` 或 `failed` 時照舊每個 state 都問。

### 出錯時

- Jev 2 秒內沒回答，或回錯誤 → 不寫新指令，角色繼續目前的技能；`decisions.jsonl` 記一行 `error`。
- 連續失敗 5 次 → 寫一次 `wait`（`source=jev-fallback`），記一行 `fallback`。之後繼續問，成功一次就歸零。
- SDK 的自動重試關掉了：重試會超過 2 秒，下一個 state 本來就會再問。

### 設定（`bridge/.env`）

| 名稱 | 預設 | 說明 |
| --- | --- | --- |
| `JEV_MODEL` | `jev-latest` | Jev 模型 |
| `SWITCH_CONFIDENCE` | `0.6` | 技能還在跑時，換技能要的最低 confidence |
| `JEV_TIMEOUT_MS` | `2000` | 一次請求最多等多久 |
| `JEV_MIN_INTERVAL_MS` | `500` | 兩次請求最少隔多久（不能小於 500） |
| `JEV_MAX_FAILURES` | `5` | 連續失敗幾次寫 `wait` |
| `STATE_STALE_MS` | `5000` | state 多久沒變就停止問 |
| `MANUAL_HOLD_SEC` | `30` | 手動下技能後幾秒不問 Jev |
| `DECISIONS_LOG` | `logs/decisions.jsonl` | 決策紀錄的位置（相對於 `bridge/`） |
| `SKILL_COOLDOWN_SEC` | `30` | M5：一開始就失敗的技能幾秒內不再下 |
| `FALLBACK_MIN_PROBABILITY` | `0.2` | M5：Jev 選的技能在冷卻時，替代技能最少要的機率；沒有就 `wait` |
| `REASK_SEC` | `5` | M5：技能在跑、state 沒明顯變化時，多久再問一次 |
| `WAIT_REASK_SEC` | `10` | M5：同上，目前是 `wait` 或 `explore` 時 |
| `UNNOTICED_SAFE_TILES` | `5` | tsk_45：殭屍都沒發現角色時，最近的殭屍在幾格外 `flee` 就算用不上 |
| `SLEEP_FATIGUE_MIN` | `0.7` | tsk_48：疲勞到多少 `sleep` 才用得上（遊戲的「Tired」圖示） |
| `EXPLORE_LEG_TILES` | `30` | tsk_46：`explore` 一段走幾格（8–60） |
| `EXPLORE_HEADING_TILES` | `150` | tsk_46：同一個方向直線走了幾格就換方向 |
| `EXPLORE_HEADING_SEC` | `300` | tsk_46：同一個方向用了幾秒就換方向 |

### 手動指令和自動模式一起用

- 除錯時想完全自己來：跑 `npm run watch`，不會問 Jev。
- 自動模式下也能手動下技能，Jev 會讓出 30 秒；`scenario` 跑的時候 Jev 也會讓出。`testkit`、`revive`、`clearzombies`、`horde` 不是技能，Jev 不會因此讓出。

### 檢查 Jev 的 API

```bash
cd bridge
npm run smoke     # 用 3 個固定情境各問一次真的 Jev（3 次呼叫），印出選擇、機率和延遲
```

## 7. 驗收 M3（遊戲內）

驗收標準（計畫文件 M3）：角色在 Muldraugh 自動存活 30 分鐘遊戲內時間以上，或至少死得有道理。另外（Jack 的 M3 需求）：附近殭屍很多時，Jev 自己選逃跑。

準備：
1. 在 `bridge/` 跑 `npm run deploy`，然後**整個關掉遊戲再開**，確認 `console.txt` 有 `[JevPlays] loaded build <commit>`。
2. 用測試存檔（例如新開的 Muldraugh 遊戲），遊戲速度 1 倍，不要碰鍵盤。
3. bridge 用 `npm start` 跑。

情境 A，自動玩：載入後什麼都不做，讓它自己玩 30 分鐘遊戲內時間（1 倍速大約真實 1 小時以內，看沙盒設定）。

情境 B，殭屍很多：
```bash
npm run cmd -- testkit melee
npm run cmd -- horde 15
```
預期：殭屍走近後，決策行出現 `-> flee`；殭屍少（例如 `horde 1`）時多半選 `fight`。

結果看 `bridge/logs/decisions.jsonl` 和 `console.txt`。

## 8. 觀戰面板（M4）

`npm start`（自動模式）同時開觀戰面板，終端機會印：

```
[panel] spectator panel on http://localhost:5173 (127.0.0.1 only; add it to OBS as a browser source)
```

![觀戰面板（假資料）](docs/m4-panel.png)

| 區塊 | 內容 |
| --- | --- |
| 目前技能 | 技能（`explore` 顯示「探索」）、狀態（執行中／完成／失敗）、已執行秒數。右上角 `● 即時` 表示連著 bridge；斷了會每秒自己重連 |
| Jev 的選擇機率 | 最新一次回答的六個技能（逃跑、戰鬥、搜刮、吃喝、潛行、睡覺）機率長條，`◀` 是 Jev 選的那個。Jev 沒回答時保留上一次的 |
| 立即危險 | Noul 問題「是否處於立即危險」的機率（M3 的 `danger`），只顯示，不影響決策 |
| 角色狀態 | 血量、飢餓、口渴、20 格內殭屍數。血量低於 40%、殭屍 5 隻以上變紅 |
| 最近 10 筆決策 | 新的在上面：時間、Jev 選的技能和它的機率、`→ 新技能`（寫了 `action.txt`）或「維持」「信心不足，維持」；都用不上、改去探索時是「（附近都用不上）→ 探索」；**黃底加 ⇄ 的是真的換了技能**（同一個技能結束後重下不算）。Jev 沒回應的那次是紅字 |
| 最下面 | 最新一次 Jev 延遲、這次 `npm start` 以來的呼叫次數（括號是失敗次數）、估算費用 |

- 估算費用 = 累計輸入 token × 0.042 美金／百萬 token，輸出免費（計畫文件的價格）。token 數用 Jev 回傳的 `usage.input_tokens`。重開 bridge 從 0 算起。
- 長期目標和理由（why）是 M6 的，現在那個位置是空的、不顯示。
- 面板只聽 `127.0.0.1`，別台電腦連不到。bridge 在 WSL 跑時，Windows 上的瀏覽器和 OBS 用 `http://localhost:5173` 連得到（WSL 會轉送 localhost）。
- 面板掛了不影響主迴圈：port 被占用、面板出錯，終端機印一行 `[panel] ...`，bridge 照樣問 Jev、寫 `action.txt`。
- `npm run watch` 不開面板。

### 用 OBS 疊在遊戲上（驗收 M4）

1. 照第 7 節開遊戲、跑 `npm start`，確認終端機有上面那行 `[panel] spectator panel on http://localhost:5173`。
2. OBS 裡已經有遊戲的來源（「遊戲擷取」或「視窗擷取」）。在下方「來源」面板按 **＋** → **瀏覽器**（Browser）→「新建」，名稱打 `Jev 面板` → **確定**。
3. 屬性視窗：
   - **URL**：`http://localhost:5173`
   - **寬度** `480`、**高度** `1000`
   - 「自訂 CSS」保留 OBS 預設那行（`body { background-color: rgba(0, 0, 0, 0); ... }`）就好，面板本身就是透明背景
   - 其他不用改 → **確定**
4. 在「來源」清單裡把 `Jev 面板` 拖到遊戲來源**上面**（越上面越前面）。
5. 在預覽畫面把面板拖到角落（建議右上或左側，不要蓋住角色）。1080p 畫面用原尺寸；1440p 以上拉紅框的角放大到約 130%。
6. 該看到：每秒秒數會跳、Jev 每次回答長條會動、換技能時最近決策多一行黃底 ⇄。看得清楚就算驗收過。

改過面板程式後，在來源上按右鍵 → **屬性** → **重新整理目前頁面的快取**。

沒有 OBS 的話，用瀏覽器直接開 `http://localhost:5173` 也可以看（背景是瀏覽器的白底或黑底）。

### 不開遊戲先看面板

```bash
cd bridge
npm run panel:demo     # 假資料，每秒一筆決策，循環播放；Ctrl+C 停
```

它也用 5173：先停掉 bridge，或 `PANEL_PORT=5174 npm run panel:demo` 再到 OBS 填 `http://localhost:5174`。

### 設定（`bridge/.env`）

| 名稱 | 預設 | 說明 |
| --- | --- | --- |
| `PANEL` | `on` | `off` 就不開面板 |
| `PANEL_PORT` | `5173` | 面板的 port |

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

- 指令寫進 `Zomboid/mod_storage/jevplays/JevPlays/testkit.txt`（寫法跟 `action.txt` 一樣：`seq` 加 1、先寫 tmp 再 rename）。存檔載入前就在的 `testkit.txt` 不會執行。
- testkit 加的每樣東西都在 modData 做記號（`JevPlaysTestkit`），`clear` 只拿走有記號的，不碰你自己的東西。子彈盒拆開後變成的散裝子彈沒有記號，`clear` 不會拿走。
- 結果在 `console.txt` 印一行 `[JevPlays] testkit: …`，例如 `[JevPlays] testkit: gun added M9 Pistol (16 rounds), Box of 9x19mm Rounds`；bridge 終端機也印同一行。

### 生一群殭屍（horde，M3）

```bash
npm run cmd -- horde        # 12 隻
npm run cmd -- horde 20     # 1 到 40 隻
```

- 在角色面前的半圓（180 度）上，6 到 12 格外的空格生成，背後留著退路；格子被擋住就往外一格試。
- 每隻都設成已經發現角色、往角色走過來（`spotted`、`pathToCharacter`）。
- 不會開 god mode，也不會跑任何技能：角色怎麼反應由自動模式的 Jev 決定。
- 結果印 `[JevPlays] testkit: horde spawned 15 of 15 zombies 6-12 tiles off`，畫面上方的橫幅也會顯示。用 `npm run cmd -- clearzombies 20` 清掉。

### 讓角色很累（tired，tsk_48）

```bash
npm run cmd -- tired
```

- 把疲勞設成 0.9（遊戲的「Ridiculously Tired」圖示，`TestKit.TIRED_FATIGUE`），不用等就能看 `sleep`：20 格內沒有殭屍時，Jev 應該會選睡覺。只在測試存檔用。
- 結果印 `[JevPlays] testkit: tired: tiredness set to 0.90`，橫幅也會顯示。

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

- 指令寫進 `Zomboid/mod_storage/jevplays/JevPlays/scenario.txt`（寫法跟 `testkit.txt` 一樣）。存檔載入前就在的 `scenario.txt` 不會執行。新的 scenario 會停掉正在跑的。
- 「打中」看遊戲的 `OnWeaponHitCharacter` 事件打到哪隻有記號的殭屍；「踩」看 fight 有沒有踩（`stomps`）。倒地的殭屍幾秒後會自己站起來，這時 fight 照站著的打，結果會寫在原因裡。

## 開發

```bash
cd bridge
npm test          # vitest：bridge + 用 fengari 跑 mod 的 Lua（Json、Action、Skills、Main）；Jev 用假的 client，不打 API
npm run typecheck
npm run panel:shot   # 用假資料開面板、Playwright（Chromium）截圖到 docs/m4-panel.png，檢查透明背景和每個區塊
                     # 第一次要先 npx playwright install chromium
```
