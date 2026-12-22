-- TEST ONLY. Sets up a situation for a skill (fight, flee, loot, eat, wait), runs the skill on it,
-- then says whether the skill did what it should. The bridge writes Zomboid/Lua/JevPlays/scenario.txt
-- (`npm run cmd -- scenario <name> [times]`):
--   seq=1765467000123
--   times=5            (optional: run the scenario this many times and say "N/5 PASS")
--   name=downed-mixed
-- This is not a skill: it is not in Action.SKILLS and never reaches the skill list Jev picks from.
--
-- Each scenario, in order:
--   1. clear: remove the zombies earlier scenarios spawned (marked in modData), any other live zombie
--      within CLEAR_RADIUS, and testkit clear;
--   2. heal the player, god mode on while it runs (when the game allows it); every tick a bite,
--      infection or low health is healed at once (Rescue.lua) and counted as 'revived N';
--   3. testkit puts the scenario's weapons in the inventory;
--   4. spawn the scenario's zombies near the player with the game's addZombiesInOutfit
--      (LuaManager.GlobalObject: crawler and knocked-down flags), each marked with its role;
--      (or, for the other skills, prepare what the skill needs: a crate, hunger, food);
--   5. start the skill, wait until it is done or failed (30 s at most, or the scenario's own time);
--   6. print "[JevPlays] scenario <name>: PASS/FAIL (<reason>)".
-- `all` runs every scenario in order and ends with "[JevPlays] scenario all: <n>/<m> PASS".
-- Afterwards the marked zombies still standing are removed and testkit clear runs again.

local Action = require('JevPlays/Action')
local Rescue = require('JevPlays/Rescue')
local Banner = require('JevPlays/Banner')
local TestKit = require('JevPlays/TestKit')
local Skills = require('JevPlays/Skills')

local State = require('JevPlays/State')

local Scenario = {}

Scenario.FILE = 'JevPlays/scenario.txt'
Scenario.MARK = 'JevPlaysScenario'
Scenario.WAIT_MS = 30000     -- longest wait for fight to end
Scenario.SETTLE_MS = 500     -- after spawning, before fight starts: the zombies are in the cell
Scenario.GAP_MS = 1000       -- between two scenarios of `all`
Scenario.MAX_TIMES = 20      -- most runs one `scenario <name> <times>` asks for

-- dist: tiles from the player; turn: degrees off the scenario's direction; kind: standing,
-- downed (knocked down) or crawler. kit: the testkit kit. door: a zombie behind a closed door.
local LIST = {
    -- A loaded gun and nothing else: fight does not shoot (the firearm is off, tsk_19) and fails.
    { name = 'gun', kit = 'gun', zombies = { { role = 'standing', kind = 'standing', dist = 5 } } },
    -- 4 tiles, not 5: a zombie spawned 5 tiles off had wandered past fight's 6 by the time the bat
    -- was in hand (tsk_20), and fight was done without walking.
    { name = 'melee-walk', kit = 'melee', zombies = { { role = 'standing', kind = 'standing', dist = 4 } } },
    { name = 'emptygun', kit = 'emptygun', zombies = { { role = 'standing', kind = 'standing', dist = 5 } } },
    { name = 'downed-mixed', kit = 'melee', zombies = {
        { role = 'downed', kind = 'downed', dist = 1.5 },
        { role = 'standing', kind = 'standing', dist = 4, turn = 45 },
    } },
    { name = 'downed-only', kit = 'melee', zombies = { { role = 'downed', kind = 'downed', dist = 3 } } },
    { name = 'crawler', kit = 'melee', zombies = {
        { role = 'crawler', kind = 'crawler', dist = 2.5 },
        { role = 'standing', kind = 'standing', dist = 5, turn = 45 },
    } },
    -- Only a gun: a zombie on the ground is still stomped.
    { name = 'stomp', kit = 'gun', zombies = { { role = 'downed', kind = 'downed', dist = 2 } } },
    { name = 'door', kit = 'melee', door = true },
    -- The other M2 skills (tsk_21). skill: the skill run instead of fight; waitMs: its longest wait;
    -- runFor: stop the skill after this long and judge it then (wait never ends by itself).
    { name = 'flee', skill = 'flee', zombies = {
        { role = 'standing', kind = 'standing', dist = 3 },
        { role = 'standing', kind = 'standing', dist = 4, turn = 40 },
        { role = 'standing', kind = 'standing', dist = 4, turn = -40 },
    } },
    -- Against a wall with the zombies on the open side: straight away is into the wall (tsk_27).
    { name = 'cornered', skill = 'flee', wall = true, zombies = {
        { role = 'standing', kind = 'standing', dist = 3 },
        { role = 'standing', kind = 'standing', dist = 4, turn = 40 },
        { role = 'standing', kind = 'standing', dist = 4, turn = -40 },
    } },
    { name = 'loot', skill = 'loot', crate = true, waitMs = 40000 },
    { name = 'eat', skill = 'eat', needs = { hunger = 0.5, thirst = 0.05 }, items = { 'Base.Apple' }, waitMs = 70000 },
    { name = 'drink', skill = 'eat', needs = { hunger = 0.05, thirst = 0.5 }, items = { 'Base.WaterBottle' }, waitMs = 70000 },
    { name = 'idle', skill = 'wait', runFor = 10000 },
}

-- What the loot crate holds: loot takes food, drinks and melee weapons, and leaves the rest.
Scenario.CRATE_ITEMS = {
    { type = 'Base.Apple', wanted = true },
    { type = 'Base.WaterBottle', wanted = true },
    { type = 'Base.BaseballBat', wanted = true },
    { type = 'Base.RippedSheets', wanted = false },
}
Scenario.CRATE_SPRITE = 'carpentry_01_19'   -- a wooden crate (the game's own debug scenarios use it)
Scenario.CRATE_DIST = 3
Scenario.FLEE_MIN_MOVED = 8   -- tiles the player must end up from where it stood
Scenario.IDLE_MAX_MOVED = 0.5 -- tiles the player may drift while idle
Scenario.NEED_MIN_DROP = 0.05 -- how much hunger (eat) or thirst (drink) must go down
Scenario.HOME_SLACK = 1      -- tiles off the start before a run puts the player back
Scenario.LIST = LIST

-- No name is a prefix of another, so a cut-off name line never reads as a different scenario.
Scenario.NAMES = { all = true }
local BY_NAME = {}
for _, s in ipairs(LIST) do
    Scenario.NAMES[s.name] = true
    BY_NAME[s.name] = s
end

--- Parse scenario.txt. Returns { seq = n, name = name, times = n }, or nil and 'incomplete' or
--- 'stale'. times is 1 when the file has none; `all` runs once whatever it says.
function Scenario.parse(text, lastSeq)
    if type(text) ~= 'string' or text == '' then return nil, 'incomplete' end
    local values = Action.values(text)
    local seq = values.seq and string.match(values.seq, '^%d+$') and tonumber(values.seq)
    local name = values.name
    if not seq or seq <= 0 or not name or not Scenario.NAMES[name] then return nil, 'incomplete' end
    local times = 1
    if values.times then
        times = string.match(values.times, '^%d+$') and tonumber(values.times)
        if not times or times < 1 or times > Scenario.MAX_TIMES then return nil, 'incomplete' end
    end
    if name == 'all' then times = 1 end
    if lastSeq and seq <= lastSeq then return nil, 'stale' end
    return { seq = seq, name = name, times = times }
end

function Scenario.readFile()
    return Action.readFile(Scenario.FILE)
end

----------------------------------------------------------------------------------------------
-- Judging: plain Lua on what was seen, so it is tested outside the game.
-- obs = { status, reason, secs, kind, shots, shotHits, stomps, walked, standingFirst, hits = { role, ... },
--         meleeHits, alive = { role = true }, all dead = nothing in alive }

local function count(t)
    local n = 0
    for _ in pairs(t or {}) do n = n + 1 end
    return n
end

local function facts(obs)
    local skill = obs.skill or 'fight'
    local parts = { string.format('%s %s after %d s: %s', skill, tostring(obs.status), obs.secs or 0, tostring(obs.reason)) }
    if skill ~= 'fight' then
        if obs.moved then parts[#parts + 1] = string.format('moved %.1f tiles', obs.moved) end
        if obs.nearStart and obs.nearEnd then
            parts[#parts + 1] = string.format('nearest zombie %.1f -> %.1f tiles', obs.nearStart, obs.nearEnd)
        end
        if obs.bitten then parts[#parts + 1] = 'bitten ' .. obs.bitten end
        if obs.taken then parts[#parts + 1] = 'took ' .. (#obs.taken > 0 and table.concat(obs.taken, ', ') or 'nothing') end
        if obs.left then parts[#parts + 1] = 'left ' .. (#obs.left > 0 and table.concat(obs.left, ', ') or 'nothing') end
        if obs.kind then parts[#parts + 1] = obs.kind .. (obs.item and (' ' .. obs.item) or '') end
        if obs.hungerStart and obs.hungerEnd then
            parts[#parts + 1] = string.format('hunger %.2f -> %.2f', obs.hungerStart, obs.hungerEnd)
        end
        if obs.thirstStart and obs.thirstEnd then
            parts[#parts + 1] = string.format('thirst %.2f -> %.2f', obs.thirstStart, obs.thirstEnd)
        end
        if obs.queued and obs.queued > 0 then parts[#parts + 1] = 'actions queued ' .. obs.queued end
        if (obs.revives or 0) > 0 then parts[#parts + 1] = 'revived ' .. obs.revives end
        return table.concat(parts, '; ')
    end
    if obs.kind then parts[#parts + 1] = 'weapon ' .. obs.kind end
    parts[#parts + 1] = string.format('shots %d, shot hits %d, hits %d, stomps %d', obs.shots or 0,
        obs.shotHits or 0, #(obs.hits or {}), obs.stomps or 0)
    if (obs.shoves or 0) > 0 then parts[#parts + 1] = string.format('gun shoves %d', obs.shoves) end
    if obs.hits and #obs.hits > 0 then parts[#parts + 1] = 'first hit ' .. obs.hits[1] end
    if obs.standingFirst then parts[#parts + 1] = 'took a standing zombie in the swing first' end
    if obs.walked then parts[#parts + 1] = 'walked' end
    local alive = {}
    for role in pairs(obs.alive or {}) do alive[#alive + 1] = role end
    table.sort(alive)
    parts[#parts + 1] = #alive == 0 and 'all dead' or ('alive: ' .. table.concat(alive, ', '))
    if (obs.revives or 0) > 0 then parts[#parts + 1] = 'revived ' .. obs.revives end
    return table.concat(parts, '; ')
end
Scenario.facts = facts

local function hitRole(obs, role)
    for _, r in ipairs(obs.hits or {}) do if r == role then return true end end
    return false
end

-- Each returns nil when fight did what it should, or what it did wrong.
local EXPECT = {
    -- The firearm is off (tsk_19): a gun alone is no usable weapon against a standing zombie.
    gun = function(o)
        if (o.shots or 0) > 0 then return 'a shot went off' end
        if o.kind == 'firearm' then return 'used the gun' end
        if o.status ~= 'failed' or not string.find(tostring(o.reason), 'no usable weapon', 1, true) then
            return 'expected failed: no usable weapon'
        end
    end,
    ['melee-walk'] = function(o)
        if o.kind ~= 'melee' then return 'did not use the melee weapon' end
        if not o.walked then return 'did not walk up to the zombie' end
        if (o.meleeHits or 0) == 0 then return 'no melee hit' end
    end,
    emptygun = function(o)
        if o.status ~= 'failed' or not string.find(tostring(o.reason), 'no usable weapon', 1, true) then
            return 'expected failed: no usable weapon'
        end
        if (o.shots or 0) > 0 then return 'a shot went off' end
    end,
    ['downed-mixed'] = function(o)
        if not o.hits or #o.hits == 0 then return 'hit nothing' end
        if o.hits[1] ~= 'standing' then return 'hit the zombie on the ground before the standing one' end
        if not hitRole(o, 'downed') then return 'never hit the zombie on the ground' end
        if o.status ~= 'done' then return 'expected done' end
        if count(o.alive) > 0 then return 'done while a zombie is still alive' end
    end,
    ['downed-only'] = function(o)
        if not hitRole(o, 'downed') then return 'never hit the zombie on the ground' end
        if o.status ~= 'done' then return 'expected done' end
        if count(o.alive) > 0 then return 'the zombie on the ground is still alive' end
    end,
    crawler = function(o)
        if not o.hits or #o.hits == 0 then return 'hit nothing' end
        -- A standing zombie after the player that walks into the swing is taken first on purpose:
        -- the game's swing would go to it anyway (a4e21f3, tsk_32). Only then may it come first.
        if o.hits[1] ~= 'crawler' and not (o.hits[1] == 'standing' and o.standingFirst) then
            return 'hit the ' .. o.hits[1] .. ' zombie before the nearer crawler'
        end
        if not hitRole(o, 'crawler') then return 'never hit the crawler' end
        -- tsk_15: this passed with the crawler still alive; fight finishes off what is on the ground.
        if o.status ~= 'done' then return 'expected done' end
        if count(o.alive) > 0 then return 'done while a zombie is still alive' end
    end,
    stomp = function(o)
        if (o.shots or 0) > 0 then return 'a shot went off' end
        if (o.stomps or 0) == 0 then return 'never stomped' end
        if o.status ~= 'done' then return 'expected done' end
        if count(o.alive) > 0 then return 'the zombie on the ground is still alive' end
    end,
    door = function(o)
        if #(o.hits or {}) > 0 or (o.shots or 0) > 0 then return 'attacked the zombie behind the door' end
        if o.status ~= 'done' then return 'expected done' end
        if count(o.alive) == 0 then return 'the zombie behind the door died' end
    end,
    -- Ran away: done (arrived 10-15 tiles off, or no zombie within 20), at least FLEE_MIN_MOVED
    -- tiles from where it stood, the zombies farther than at the start, and no new bite.
    flee = function(o)
        if o.status ~= 'done' then return 'expected done' end
        if (o.moved or 0) < Scenario.FLEE_MIN_MOVED then
            return string.format('moved less than %d tiles', Scenario.FLEE_MIN_MOVED)
        end
        if o.nearStart and o.nearEnd and o.nearEnd <= o.nearStart then return 'the zombies are no farther away' end
        if (o.bitten or 0) > 0 then return 'bitten while fleeing' end
    end,
    -- Walked to the crate, took every wanted item and left the rest.
    loot = function(o)
        if o.status ~= 'done' then return 'expected done' end
        if not o.walked then return 'did not walk to the crate' end
        local taken = {}
        for _, t in ipairs(o.taken or {}) do taken[t] = true end
        for _, e in ipairs(Scenario.CRATE_ITEMS) do
            if e.wanted and not taken[e.type] then return 'did not take ' .. e.type end
            if not e.wanted and taken[e.type] then return 'took ' .. e.type .. ', which loot does not want' end
        end
    end,
    eat = function(o)
        if o.status ~= 'done' then return 'expected done' end
        if o.kind ~= 'eat' then return 'expected to eat, not ' .. tostring(o.kind) end
        if not (o.hungerStart and o.hungerEnd) or o.hungerStart - o.hungerEnd < Scenario.NEED_MIN_DROP then
            return 'hunger did not go down'
        end
    end,
    drink = function(o)
        if o.status ~= 'done' then return 'expected done' end
        if o.kind ~= 'drink' then return 'expected to drink, not ' .. tostring(o.kind) end
        if not (o.thirstStart and o.thirstEnd) or o.thirstStart - o.thirstEnd < Scenario.NEED_MIN_DROP then
            return 'thirst did not go down'
        end
    end,
    -- Stood still for the whole time: wait never ends by itself, queues nothing, moves nowhere.
    idle = function(o)
        if o.status ~= 'running' then return 'wait ended by itself (' .. tostring(o.status) .. ')' end
        if (o.moved or 0) > Scenario.IDLE_MAX_MOVED then return 'the player moved' end
        if (o.queued or 0) > 0 then return 'actions were queued' end
    end,
}
EXPECT.cornered = EXPECT.flee
Scenario.EXPECT = EXPECT

--- 'PASS (<facts>)' or 'FAIL (<what went wrong>; <facts>)'.
function Scenario.judge(name, obs)
    local wrong = EXPECT[name](obs)
    if wrong then return false, 'FAIL (' .. wrong .. '; ' .. facts(obs) .. ')' end
    return true, 'PASS (' .. facts(obs) .. ')'
end

----------------------------------------------------------------------------------------------
-- In the game.

local function log(msg)
    print('[JevPlays] ' .. msg)
end

local function isMarked(z)
    local ok, data = pcall(function() return z:getModData() end)
    return ok and data ~= nil and data[Scenario.MARK] ~= nil, ok and data and data[Scenario.MARK]
end

--- Remove every live zombie a scenario spawned (as DebugContextMenu.OnRemoveAllZombies does).
local function removeMarked()
    local zombies = getCell():getZombieList()
    local mine = {}
    for i = 0, zombies:size() - 1 do
        local z = zombies:get(i)
        if z and isMarked(z) then mine[#mine + 1] = z end
    end
    for _, z in ipairs(mine) do
        z:removeFromWorld()
        z:removeFromSquare()
    end
    return #mine
end
Scenario.removeMarked = removeMarked

Scenario.CLEAR_RADIUS = 10   -- zombies the scenario did not spawn are taken away this close

--- Remove live zombies the scenario did not spawn within CLEAR_RADIUS of the player: one that
--- wandered in turns the test into a different fight (tsk_20: stomp met a standing zombie and
--- fight rightly failed on it). Farther ones are left alone.
local function removeWild(player)
    return Rescue.clearZombies(player, Scenario.CLEAR_RADIUS, function(z) return (isMarked(z)) end)
end
Scenario.removeWild = removeWild

--- Weapons in the inventory that testkit did not add: fight would use them too.
local function ownWeapons(player)
    local items = player:getInventory():getAllEvalRecurse(function(item)
        if not instanceof(item, 'HandWeapon') then return false end
        local data = item:getModData()
        return not (data and data[TestKit.MARK] == true)
    end)
    local names = {}
    for i = 0, items:size() - 1 do names[#names + 1] = items:get(i):getDisplayName() end
    return names
end

local function squareOk(player, x, y, z)
    local sq = getCell():getGridSquare(x, y, z)
    if not sq or not sq:isFree(false) or sq:isWaterSquare() then return nil end
    -- The checks fight makes before it takes a zombie on (Skills.canSeeAndReach): a spot fight
    -- passes over as "behind a wall, door or window" is no test of fight (tsk_16).
    if not Skills.canSeeAndReachSquare(player, x, y, z) then return nil end
    return sq
end

Scenario.WALL_SEARCH = 10   -- cornered looks this far for a wall to stand against

--- Outdoor squares within WALL_SEARCH tiles with a wall on one side and 4 free squares in a line
--- on the other: { x, y, z, away = angle to the open side }, nearest first.
local function findWallSpots(player)
    local cell = getCell()
    local px, py, pz = math.floor(player:getX()), math.floor(player:getY()), math.floor(player:getZ())
    local function open(x, y)
        local sq = cell:getGridSquare(x, y, pz)
        return sq and sq:isFree(false) and not sq:isWaterSquare() and sq or nil
    end
    local spots = {}
    for x = px - Scenario.WALL_SEARCH, px + Scenario.WALL_SEARCH do
        for y = py - Scenario.WALL_SEARCH, py + Scenario.WALL_SEARCH do
            local d = (x - px) * (x - px) + (y - py) * (y - py)
            local sq = open(x, y)
            local outside = sq and (function() local ok, v = pcall(function() return sq:isOutside() end); return not ok or v ~= false end)()
            if sq and outside then
                for _, dir in ipairs({ { 1, 0 }, { -1, 0 }, { 0, 1 }, { 0, -1 } }) do
                    local n = cell:getGridSquare(x + dir[1], y + dir[2], pz)
                    local okW, wall = pcall(function() return n and sq:isWallTo(n) end)
                    if okW and wall == true then
                        local clear = true
                        for k = 1, 4 do
                            if not open(x - dir[1] * k, y - dir[2] * k) then clear = false; break end
                        end
                        if clear then
                            spots[#spots + 1] = { x = x, y = y, z = pz, away = math.atan2(-dir[2], -dir[1]), d = d }
                            break
                        end
                    end
                end
            end
        end
    end
    table.sort(spots, function(a, b)
        if a.d ~= b.d then return a.d < b.d end
        if a.x ~= b.x then return a.x < b.x end
        return a.y < b.y
    end)
    return spots
end
Scenario.findWallSpots = findWallSpots
Scenario.WALL_TRIES = 12   -- wall spots cornered tries before it gives up

--- Squares for the scenario's zombies, one set per direction that has them all free and in a
--- clear line from the player: the way the player faces first, then round the compass.
local function placeZombies(player, specs, baseAngle)
    local base = baseAngle
    if not base then
        local fwd = player:getForwardDirection()
        base = math.atan2(fwd:getY(), fwd:getX())
    end
    local px, py, pz = player:getX(), player:getY(), math.floor(player:getZ())
    local sets = {}
    -- A given direction (cornered: the open side) is the only one tried.
    for step = 0, baseAngle and 0 or 7 do
        local angle = base + step * math.pi / 4
        local spots = {}
        for _, spec in ipairs(specs) do
            local a = angle + math.rad(spec.turn or 0)
            local x = math.floor(px + math.cos(a) * spec.dist)
            local y = math.floor(py + math.sin(a) * spec.dist)
            if not squareOk(player, x, y, pz) then spots = nil; break end
            spots[#spots + 1] = { x = x, y = y, z = pz }
        end
        if spots then sets[#sets + 1] = spots end
    end
    return sets
end

--- A closed door with a free square behind it, within 5 tiles: { door, x, y, z } or nil.
local function findDoor(player)
    local px, py, pz = player:getX(), player:getY(), math.floor(player:getZ())
    local cell = getCell()
    local best
    for x = math.floor(px) - 5, math.floor(px) + 5 do
        for y = math.floor(py) - 5, math.floor(py) + 5 do
            local sq = cell:getGridSquare(x, y, pz)
            local objects = sq and sq:getObjects()
            for i = 0, (objects and objects:size() or 0) - 1 do
                local door = objects:get(i)
                if instanceof(door, 'IsoDoor') and not door:isBarricaded() and not door:isDestroyed() then
                    -- A north door stands between (x, y) and (x, y - 1); a west door between (x, y) and (x - 1, y).
                    local bx, by = x, y
                    if door:isNorth() then
                        if py >= y then by = y - 1 end
                    elseif px >= x then
                        bx = x - 1
                    end
                    local behind = cell:getGridSquare(bx, by, pz)
                    local dist = math.sqrt((bx + 0.5 - px) ^ 2 + (by + 0.5 - py) ^ 2)
                    if behind and behind:isFree(false) and dist <= 5 and (not best or dist < best.dist) then
                        best = { door = door, x = bx, y = by, z = pz, dist = dist }
                    end
                end
            end
        end
    end
    return best
end

local function spawn(spot, kind, role)
    local crawler, knocked = kind == 'crawler', kind == 'downed'
    local list = addZombiesInOutfit(spot.x, spot.y, spot.z, 1, nil, 50, crawler, false, false, knocked,
        false, false, 1.0)
    if not list or list:size() == 0 then error('the game spawned no zombie at ' .. spot.x .. ',' .. spot.y) end
    local z = list:get(0)
    z:getModData()[Scenario.MARK] = role
    if knocked then z:knockDown(false) end
    return z
end

-- The runner. One at a time; a new scenario.txt replaces the one running.
----------------------------------------------------------------------------------------------
-- The banner at the top of the screen (Banner.lua, tsk_28): what runs, what it tests, how it went.

-- What each scenario tests, in a sentence. On-screen text is ASCII only: Kahlua's lexer keeps one
-- byte per source character, so any non-ASCII string literal comes out garbled (tsk_30).
Scenario.DESC = {
    gun = 'Fight: only a loaded gun (fight does not use guns), so it must report no weapon and not shoot',
    ['melee-walk'] = 'Fight: a baseball bat, a zombie 4 tiles away; walk up and kill it',
    emptygun = 'Fight: only an empty gun; must report no weapon',
    ['downed-mixed'] = 'Fight: one zombie down, one standing; hit the standing one first',
    ['downed-only'] = 'Fight: one zombie on the ground; walk up and kill it',
    crawler = 'Fight: a crawler and a standing zombie; deal with the crawler too',
    stomp = 'Fight: only a gun, a zombie on the ground; stomp it, no shooting',
    door = 'Fight: a zombie behind a closed door; must leave it alone',
    flee = 'Flee: 3 zombies nearby; run 8+ tiles away, no bites',
    cornered = 'Flee: wall behind, zombies from the open side; get round them and away',
    loot = 'Loot: a crate 3 tiles away; take apple, water bottle, bat; leave the rags',
    eat = 'Eat: hungry, an apple in the bag; eat it',
    drink = 'Drink: thirsty, a water bottle in the bag; drink it',
    idle = 'Idle: stay put for 10 seconds',
}

--- 'PASS' / 'FAIL: <why>' / 'SKIP: <why>' from a result line 'PASS (...)' / 'FAIL (why; facts)'.
function Scenario.shortResult(line)
    local kind = string.match(line or '', '^(%u+)') or '?'
    if kind == 'PASS' then return 'PASS' end
    local inner = string.match(line, '^%u+ %((.*)%)$') or ''
    local why = string.match(inner, '^(.-);') or inner
    return kind .. ': ' .. why
end

local function resultColor(text)
    if string.sub(text, 1, 4) == 'PASS' then return Banner.GREEN end
    if string.sub(text, 1, 4) == 'SKIP' then return Banner.YELLOW end
    return Banner.RED
end

local current = nil
local lastResult = nil   -- { label, text, untilMs } of the run that ended last
local pending = {}   -- scenario commands waiting for the running one: { name, seq, times }

local function queuedText()
    if #pending == 0 then return nil end
    local names = {}
    for _, p in ipairs(pending) do
        local t = tonumber(p.times) or 1
        names[#names + 1] = p.name .. ((p.name ~= 'all' and t > 1) and (' x' .. t) or '')
    end
    return 'Next: ' .. table.concat(names, ', ')
end

-- Hits on spawned zombies, in order, from the game's own events.
local function recordHit(target, weapon)
    local run = current and current.run
    if not run or run.phase ~= 'fighting' then return end
    local marked, role = isMarked(target)
    if not marked then return end
    local obs = run.obs
    obs.hits[#obs.hits + 1] = role
    local melee = weapon and instanceof(weapon, 'HandWeapon') and not weapon:isRanged()
    if melee then obs.meleeHits = (obs.meleeHits or 0) + 1 end
end

local function onWeaponHitCharacter(wielder, target, weapon)
    if wielder ~= getPlayer() then return end
    local ok, isZombie = pcall(function() return instanceof(target, 'IsoZombie') end)
    if ok and isZombie then recordHit(target, weapon) end
end
Scenario.onWeaponHitCharacter = onWeaponHitCharacter

if Events and Events.OnWeaponHitCharacter then Events.OnWeaponHitCharacter.Add(onWeaponHitCharacter) end

local function setGod(player, on)
    pcall(function() player:setGodMod(on) end)
    local ok, yes = pcall(function() return player:isGodMod() end)
    return ok and yes == true
end

-- Items the scenario adds (food, drink, crate contents) carry testkit's mark, so testkit clear
-- takes back whatever of them ends up in the inventory.
local function addMarked(container, fullType)
    local item = container:AddItem(fullType)
    if not item then error('the game has no item ' .. fullType) end
    item:getModData()[TestKit.MARK] = true
    return item
end

-- The crate the loot scenario placed: { object, square, key } while it stands.
local crate = nil

--- The inventory and loot windows: closed for every scenario but loot (tsk_28).
--- For loot they are pinned open on the crate (tsk_30): an unpinned ISInventoryPage collapses to
--- its title bar about 2 s after the mouse leaves it (ISInventoryPage:onMouseMoveOutside /
--- update), and the loot pane shows whatever container the player faces. Their pin is put back
--- when they close.
Scenario.LOOT_WINDOW_MS = 60000   -- how long the loot pane keeps the crate selected
local pinWas = nil   -- { [window] = pin } while scenario pinned them

local function windows()
    local ok, inv, loot = pcall(function() return getPlayerInventory(0), getPlayerLoot(0) end)
    if not ok then return {} end
    return { inv, loot }
end

local function showInventory(on, crateContainer)
    for _, w in ipairs(windows()) do
        pcall(function()
            if on then
                pinWas = pinWas or {}
                if pinWas[w] == nil then pinWas[w] = w.pin == true end
                if w.setPinned then w:setPinned() end
                w.isCollapsed = false
                w:setVisible(true)
            else
                if pinWas and pinWas[w] == false and w.collapse then w:collapse() end
                w:setVisible(false)
            end
        end)
    end
    if not on then pinWas = nil end
    if on and crateContainer then
        pcall(function()
            local loot = getPlayerLoot(0)
            loot:setForceSelectedContainer(crateContainer, Scenario.LOOT_WINDOW_MS)
            if ISInventoryPage and ISInventoryPage.dirtyUI then ISInventoryPage.dirtyUI() end
        end)
    end
end
Scenario.showInventory = showInventory

local function removeCrate()
    if not crate then return false end
    local c = crate
    crate = nil
    local ok = pcall(function() c.square:transmitRemoveItemFromSquare(c.object) end)
    if not ok then pcall(function() c.square:RemoveTileObject(c.object) end) end
    return true
end
Scenario.removeCrate = removeCrate

-- Containers loot would otherwise pick before the crate: marked looted while the scenario runs,
-- put back afterwards (State.lootedContainers is the session's memory of looted containers).
local hidden = nil

local function unhideContainers()
    if not hidden then return end
    for key in pairs(hidden) do State.lootedContainers[key] = nil end
    hidden = nil
end

local function hideOtherContainers(player, crateKey)
    unhideContainers()
    hidden = {}
    for _, c in ipairs(State.findContainers(player)) do
        if c.key ~= crateKey and not State.lootedContainers[c.key] then
            State.lootedContainers[c.key] = true
            hidden[c.key] = true
        end
    end
end

--- A free square CRATE_DIST tiles off in a clear line, with a free square beside it to stand on.
local function crateSquare(player)
    local sets = placeZombies(player, { { dist = Scenario.CRATE_DIST } })
    for _, set in ipairs(sets) do
        local sq = getCell():getGridSquare(set[1].x, set[1].y, set[1].z)
        if sq then return sq end
    end
    return nil
end

--- loot: place a crate with CRATE_ITEMS in it. Returns nil, or why it cannot run.
local function placeCrate(run, player)
    removeCrate()
    local sq = crateSquare(player)
    if not sq then return 'no free square in a clear line for the crate' end
    local obj = IsoObject.new(sq, Scenario.CRATE_SPRITE, nil, false)
    sq:AddTileObject(obj)
    crate = { object = obj, square = sq }
    local container = obj:getContainer()
    if not container then
        pcall(function() obj:createContainersFromSpriteProperties() end)
        container = obj:getContainer()
    end
    if not container then return 'the crate ' .. Scenario.CRATE_SPRITE .. ' has no container' end
    container:setExplored(true)   -- or the game would fill it with its own loot when opened
    for _, e in ipairs(Scenario.CRATE_ITEMS) do addMarked(container, e.type) end
    local index = sq:getObjects():indexOf(obj)
    local key = State.containerKey(sq:getX(), sq:getY(), sq:getZ(), index, 0)
    crate.key = key
    State.lootedContainers[key] = nil
    Skills.unreachable[key] = nil
    hideOtherContainers(player, key)
    log(string.format('scenario %s: placed a crate at %d,%d with %d items', run.def.name, sq:getX(), sq:getY(),
        #Scenario.CRATE_ITEMS))
    showInventory(true, container)
end

local function setNeeds(player, needs)
    local stats = player:getStats()
    stats:set(CharacterStat.HUNGER, needs.hunger)
    stats:set(CharacterStat.THIRST, needs.thirst)
end

-- The game drinks by itself from a water bottle in the inventory once thirst is over 0.1
-- (IsoGameCharacter auto-drink), and did so before the eat skill could start. While any
-- AutoDrink hook is attached the game skips that, without touching the person's saved option.
local function noAutoDrink() end
local autoDrinkBlocked = false
local function blockAutoDrink(on)
    if not (Hook and Hook.AutoDrink) or on == autoDrinkBlocked then return end
    local ok = pcall(on and Hook.AutoDrink.Add or Hook.AutoDrink.Remove, noAutoDrink)
    if ok then autoDrinkBlocked = on end
end
Scenario.blockAutoDrink = blockAutoDrink

local function bitten(player)
    local ok, n = pcall(function() return player:getBodyDamage():getNumPartsBitten() end)
    return ok and n or 0
end

local function nearestMarked(run, player)
    local best
    for _, z in ipairs(run.zombies or {}) do
        local ok, d = pcall(function()
            if z.zombie:isDead() then return nil end
            local dx, dy = z.zombie:getX() - player:getX(), z.zombie:getY() - player:getY()
            return math.sqrt(dx * dx + dy * dy)
        end)
        if ok and d and (not best or d < best) then best = d end
    end
    return best
end

local function marked(container)
    local out = {}
    local ok = pcall(function()
        local items = container:getAllEvalRecurse(function(item)
            local data = item:getModData()
            return data ~= nil and data[TestKit.MARK] == true
        end)
        for i = 0, items:size() - 1 do out[#out + 1] = items:get(i):getFullType() end
    end)
    table.sort(out)
    return ok and out or {}
end


--- Put the player back where the command started (current.home) when it is more than HOME_SLACK off.
local function goHome(player, name)
    local home = current and current.home
    if not home then return end
    local dx, dy = player:getX() - home.x, player:getY() - home.y
    local far = math.sqrt(dx * dx + dy * dy)
    if far > Scenario.HOME_SLACK then
        pcall(function() player:teleportTo(home.x, home.y, home.z) end)
        log(string.format('scenario %s: moved the player back %.1f tiles to where the scenario started', name, far))
    end
end

--- Before the skill starts: what its judgement compares against.
local function baseline(run, player)
    local b = { x = player:getX(), y = player:getY(), bitten = bitten(player) }
    b.near = nearestMarked(run, player)
    local okN, hunger, thirst = pcall(State.needs, player)
    if okN then b.hunger, b.thirst = hunger, thirst end
    run.base = b
end

--- Steps 1-4. Returns nil, or why the scenario cannot run.
local function setUp(run, player)
    local removed = removeMarked()
    local cleared = TestKit.run(player, 'clear')
    log(string.format('scenario %s: removed %d zombie%s from before; testkit %s', run.def.name, removed,
        removed == 1 and '' or 's', cleared))
    -- Every run starts where the scenario started: after flee the player stands wherever it ran to,
    -- which may leave no room for the next run's zombies.
    goHome(player, run.def.name)
    if not run.def.crate then showInventory(false) end
    if run.def.wall then
        -- Each wall spot is tried for real: stand there, then see whether the zombies fit on the open
        -- side. One that does not is passed over; none at all is a SKIP, back where it started.
        local spots = findWallSpots(player)
        for i = 1, math.min(#spots, Scenario.WALL_TRIES) do
            local spot = spots[i]
            pcall(function() player:teleportTo(spot.x + 0.5, spot.y + 0.5, spot.z) end)
            local sets = placeZombies(player, run.def.zombies, spot.away)
            if #sets > 0 then
                run.openSide, run.presetSets = spot.away, sets
                log(string.format('scenario %s: the player stands at %d,%d with a wall behind; the zombies come from the open side',
                    run.def.name, spot.x, spot.y))
                break
            end
        end
        if not run.presetSets then
            goHome(player, run.def.name)
            return nil, #spots == 0 and ('no wall with open ground before it within ' .. Scenario.WALL_SEARCH .. ' tiles')
                or ('no wall spot within ' .. Scenario.WALL_SEARCH .. ' tiles with room for the zombies on the open side')
        end
    end
    local wild = removeWild(player)
    if wild > 0 then
        log(string.format('scenario %s: removed %d zombie%s it did not spawn within %d tiles', run.def.name, wild,
            wild == 1 and '' or 's', Scenario.CLEAR_RADIUS))
    end
    local skill = run.def.skill or 'fight'
    local own = skill == 'fight' and ownWeapons(player) or {}
    if #own > 0 then
        return nil, 'the player carries weapons testkit did not add (' .. table.concat(own, ', ')
            .. '): fight would use them; drop them or use another save'
    end
    pcall(function() player:getBodyDamage():RestoreToFullHealth() end)
    if run.def.kit then
        local kit = TestKit.run(player, run.def.kit)
        log('scenario ' .. run.def.name .. ': testkit ' .. kit)
        if string.find(kit, ' failed: ', 1, true) then return 'testkit ' .. kit end
    end
    if run.def.items then
        local names = {}
        for _, t in ipairs(run.def.items) do names[#names + 1] = addMarked(player:getInventory(), t):getDisplayName() end
        log('scenario ' .. run.def.name .. ': added ' .. table.concat(names, ', '))
    end
    if run.def.needs then
        blockAutoDrink(true)
        setNeeds(player, run.def.needs)
        log(string.format('scenario %s: hunger %.2f, thirst %.2f', run.def.name, run.def.needs.hunger,
            run.def.needs.thirst))
    end
    if run.def.crate then
        local why = placeCrate(run, player)
        if why then return why end
    end
    if not run.def.door and not run.def.zombies then
        run.zombies = {}
        return
    end

    local spots, specs, zombies
    if run.def.door then
        local found = findDoor(player)
        if not found then return nil, 'no door with a free square behind it within 5 tiles' end
        if found.door:isOpen() then found.door:ToggleDoor(player) end
        if found.door:isOpen() then return nil, 'could not close the door' end
        spots = { found }
        specs = { { role = 'standing', kind = 'standing' } }
        zombies = { spawn(found, 'standing', 'standing') }
    else
        specs = run.def.zombies
        local sets = run.presetSets or placeZombies(player, specs, run.openSide)
        if #sets == 0 then return 'no free squares in a clear line from the player for the zombies' end
        -- Spawned zombies are checked the way fight checks them; a set fight would pass over is
        -- taken away and the next direction tried.
        for _, set in ipairs(sets) do
            local spawned, hidden = {}, nil
            for i, spec in ipairs(specs) do
                local z = spawn(set[i], spec.kind, spec.role)
                spawned[#spawned + 1] = z
                if not hidden and not Skills.canSeeAndReach(player, z) then hidden = set[i] end
            end
            if not hidden then spots, zombies = set, spawned; break end
            log(string.format('scenario %s: fight cannot see or reach a zombie spawned at %d,%d; trying another way',
                run.def.name, hidden.x, hidden.y))
            removeMarked()
        end
        if not spots then return 'no squares where fight can see and reach every zombie' end
    end
    run.zombies = {}
    for i, spec in ipairs(specs) do
        run.zombies[#run.zombies + 1] = { zombie = zombies[i], role = spec.role }
        log(string.format('scenario %s: spawned a %s zombie (%s) at %d,%d', run.def.name, spec.kind, spec.role,
            spots[i].x, spots[i].y))
    end
end

local function observe(run, fightRun, now)
    local obs = run.obs
    obs.status, obs.reason = fightRun.status, fightRun.reason
    obs.secs = math.floor(((fightRun.endMs or now) - fightRun.startMs) / 1000)
    obs.kind = fightRun.kind
    obs.shots, obs.shotHits, obs.stomps = fightRun.shots or 0, fightRun.shotHits or 0, fightRun.stomps or 0
    obs.shoves = fightRun.shoves or 0
    obs.standingFirst = fightRun.standingFirst
    obs.alive = {}
    -- A zombie that died is taken out of the cell's zombie list (it becomes a corpse): one no longer
    -- in it counts as dead whatever its old object says.
    local listed = {}
    local haveList = pcall(function()
        local zombies = getCell():getZombieList()
        for i = 0, zombies:size() - 1 do listed[zombies:get(i)] = true end
    end)
    for _, z in ipairs(run.zombies or {}) do
        local dead = haveList and not listed[z.zombie]
        pcall(function() dead = dead or z.zombie:isDead() or z.zombie:getHealth() <= 0 end)
        if not dead then obs.alive[z.role] = true end
    end
    local skill = run.def.skill or 'fight'
    if skill ~= 'fight' then
        local player = getPlayer()
        local b = run.base or {}
        obs.skill = skill
        if b.x then
            local dx, dy = player:getX() - b.x, player:getY() - b.y
            obs.moved = math.sqrt(dx * dx + dy * dy)
        end
        if run.zombies and #run.zombies > 0 then
            obs.nearStart, obs.nearEnd = b.near, nearestMarked(run, player)
            obs.bitten = math.max(0, bitten(player) - (b.bitten or 0)) + (obs.bitesHealed or 0)
        end
        if run.def.crate then
            obs.walked = obs.walked or fightRun.walk ~= nil
            obs.taken = marked(player:getInventory())
            obs.left = crate and crate.object:getContainer() and marked(crate.object:getContainer()) or {}
        end
        if skill == 'eat' then
            obs.kind, obs.item = fightRun.kind, fightRun.itemName
            local okN, hunger, thirst = pcall(State.needs, player)
            obs.hungerStart, obs.thirstStart = b.hunger, b.thirst
            if okN then obs.hungerEnd, obs.thirstEnd = hunger, thirst end
        end
        if skill == 'wait' then
            local okQ, q = pcall(function()
                local queue = ISTimedActionQueue.getTimedActionQueue(player)
                return queue and queue.queue and #queue.queue or 0
            end)
            obs.queued = okQ and q or 0
        end
    end
    return obs
end

local function say(ctx, line)
    log(line)
    if ctx.report then ctx.report(line) end
end

--- Start a scenario (or `all`). ctx: startSkill(name) -> run, stopSkill(), report(line).
function Scenario.start(name, seq, player, now, ctx, times)
    if current then
        local over = not current.run and current.index >= #current.queue
        if not over then
            -- Commands sent one after another run one after another (tsk_27: `all` cut `idle 5` short).
            pending[#pending + 1] = { name = name, seq = seq, times = times }
            log(string.format('scenario %s queued: starts after %s', name, current.name))
            return
        end
        -- Sent in the gap after the last run: it is over, so it still says N/M PASS.
        Scenario.finish(player, now, ctx)
    end
    times = (name ~= 'all' and tonumber(times)) or 1
    local queue = {}
    if name == 'all' then
        for _, s in ipairs(LIST) do queue[#queue + 1] = s end
    else
        for _ = 1, times do queue[#queue + 1] = BY_NAME[name] end
    end
    current = { name = name, seq = seq, queue = queue, index = 0, passed = 0, ran = 0, skipped = 0,
        nextAt = now, godWas = nil, times = times,
        home = { x = player:getX(), y = player:getY(), z = player:getZ() } }
    local okGod, was = pcall(function() return player:isGodMod() end)
    current.godWas = okGod and was == true
    if isClient and isClient() then
        say(ctx, 'scenario ' .. name .. ': FAIL (multiplayer: spawning zombies needs a single-player game)')
        current = nil
        return
    end
    if not setGod(player, true) then
        log('scenario: god mode is not available in this game: zombies can hurt the player')
    end
    log('scenario ' .. name .. (times > 1 and (' x' .. times) or '') .. ' started (seq ' .. tostring(seq) .. ')')
end

local function endScenario(run, player, ctx, ok, line)
    current.ran = current.ran + 1
    if ok then current.passed = current.passed + 1 end
    local label = run.def.name
    if current.times > 1 then label = string.format('%s (%d/%d)', label, current.index, current.times) end
    say(ctx, 'scenario ' .. label .. ': ' .. line)
    lastResult = { label = label, text = Scenario.shortResult(line) }
    current.run = nil
    -- What this one placed goes before the next one sets up.
    if removeCrate() then showInventory(false) end
    unhideContainers()
    blockAutoDrink(false)
end

--- Clean up and say the summary.
function Scenario.finish(player, now, ctx, why)
    if not current then return end
    if current.run and current.run.phase == 'fighting' then ctx.stopSkill() end
    if why then say(ctx, 'scenario ' .. current.name .. ': stopped (' .. why .. ')') end
    local removed = removeMarked()
    -- A dead player's inventory may refuse: cleaning up must still go on.
    local okC, cleared = pcall(TestKit.run, player, 'clear')
    if not okC then cleared = 'clear failed: ' .. tostring(cleared) end
    removeCrate()
    unhideContainers()
    blockAutoDrink(false)
    log(string.format('scenario %s: cleaned up: removed %d zombie%s; testkit %s', current.name, removed,
        removed == 1 and '' or 's', cleared))
    setGod(player, current.godWas)
    -- The next command starts where this one did, not where the last run left the player
    -- (tsk_28: cornered left it against a wall and every later setup ran out of room).
    if not Rescue.isDead(player) then goHome(player, current.name) end
    showInventory(false)
    local done
    if (current.name == 'all' or current.times > 1) and not why then
        local label = current.name == 'all' and 'all' or string.format('%s x%d', current.name, current.times)
        local line = string.format('scenario %s: %d/%d PASS', label, current.passed, current.ran)
        if current.skipped > 0 then line = line .. string.format(' (%d skipped)', current.skipped) end
        say(ctx, line)
        done = string.format('%s done: %d/%d PASS', label, current.passed, current.ran)
            .. (current.skipped > 0 and string.format(' (%d skipped)', current.skipped) or '')
        done = { text = done, color = current.passed == current.ran and Banner.GREEN or Banner.RED }
    elseif why then
        done = { text = current.name .. ' stopped: ' .. why,
            color = Banner.RED }
    elseif lastResult then
        done = { text = current.name .. ' done: ' .. lastResult.text, color = resultColor(lastResult.text) }
    end
    if done then
        local out = { done }
        local q = queuedText()
        if q then out[#out + 1] = { text = q, color = Banner.YELLOW } end
        Banner.set(out, Scenario.SUMMARY_MS, now)
    end
    current = nil
    local nextUp = table.remove(pending, 1)
    if nextUp then Scenario.start(nextUp.name, nextUp.seq, player, now, ctx, nextUp.times) end
end

function Scenario.running()
    return current ~= nil
end

local PHASE = { setup = 'setting up', settling = 'setting up', fighting = 'running' }

--- What the banner says while a command runs: { { text, color }, ... }, or nil.
function Scenario.bannerLines(now)
    if not current then return nil end
    local run = current.run
    local index = run and current.index or math.min(current.index + 1, #current.queue)
    local def = current.queue[index] or {}
    local title
    if current.name == 'all' then
        title = string.format('all %d/%d: %s', index, #current.queue, def.name or '')
    elseif current.times > 1 then
        title = string.format('%s %d/%d', current.name, index, current.times)
    else
        title = current.name
    end
    title = title .. ' - ' .. (run and PHASE[run.phase] or 'starting')
    local out = { { text = 'Test ' .. title, color = Banner.WHITE } }
    if Scenario.DESC[def.name] then out[#out + 1] = { text = Scenario.DESC[def.name], color = Banner.GREY } end
    if lastResult and now then
        lastResult.untilMs = lastResult.untilMs or (now + Scenario.RESULT_MS)
        if now < lastResult.untilMs then
            out[#out + 1] = { text = 'Last: ' .. lastResult.label .. ': ' .. lastResult.text, color = resultColor(lastResult.text) }
        end
    end
    local q = queuedText()
    if q then out[#out + 1] = { text = q, color = Banner.YELLOW } end
    return out
end

Scenario.RESULT_MS = 5000     -- a run's result stays on the banner this long
Scenario.SUMMARY_MS = 15000   -- a command's summary stays this long (or until the next one starts)
Scenario.BANNER_MS = 3000     -- the running banner goes if it is not refreshed (the scenario stopped)

local function refreshBanner(now)
    local out = Scenario.bannerLines(now)
    if out then Banner.set(out, Scenario.BANNER_MS, now) end
end

--- 'died' or nil. God mode cannot be turned on from Lua, so zombies can really kill the test
--- character; bites, infection and low health are healed (protect) and do not stop it (tsk_25).
function Scenario.playerLost(player)
    if Rescue.isDead(player) then return 'died' end
    return nil
end

--- Heal the player the moment it is bitten, infected or low on health, and count it on the run.
local function protect(player)
    local why = Rescue.danger(player)
    if not why then return end
    local bites = Rescue.bites(player)
    Rescue.heal(player)
    log('revived: ' .. why)
    local run = current.run
    if run then
        run.obs.revives = (run.obs.revives or 0) + 1
        run.obs.bitesHealed = (run.obs.bitesHealed or 0) + bites
    end
end
Scenario.protect = protect

--- The player died or was infected: fail the scenario that was running, drop the rest of
--- `all` or the repeat, and ask for a new test character.
local function stopLost(player, now, ctx, lost)
    local run = current.run
    if run then
        local line = 'FAIL (player ' .. lost
        if run.fight then
            local ok, obs = pcall(observe, run, run.fight, now)
            if ok and obs then line = line .. '; ' .. facts(obs) end
        end
        if run.phase == 'fighting' then pcall(ctx.stopSkill) end
        endScenario(run, player, ctx, false, line .. ')')
    end
    local left = #current.queue - current.index
    if #pending > 0 then
        log(string.format('scenario: dropped %d queued command%s', #pending, #pending == 1 and '' or 's'))
        pending = {}
    end
    local summary = string.format('%d/%d PASS', current.passed, current.ran)
    Scenario.finish(player, now, ctx, string.format('player %s; %s; %d not run', lost, summary, left))
    say(ctx, 'scenario stopped: start a new test character')
end

--- Move the scenario on; called every tick, also once the player is dead.
local step
function Scenario.update(player, now, ctx)
    step(player, now, ctx)
    refreshBanner(now)
end

function step(player, now, ctx)
    if not current then return end
    protect(player)
    local lost = Scenario.playerLost(player)
    if lost then return stopLost(player, now, ctx, lost) end
    local run = current.run
    if not run then
        if now < current.nextAt then return end
        current.index = current.index + 1
        local def = current.queue[current.index]
        if not def then Scenario.finish(player, now, ctx); return end
        run = { def = def, obs = { hits = {} }, phase = 'setup' }
        current.run = run
        ctx.stopSkill()
        local ok, err, skip = pcall(setUp, run, player)
        if not ok then err = 'error: ' .. tostring(err) end
        if skip then
            current.skipped = current.skipped + 1
            say(ctx, 'scenario ' .. def.name .. ': SKIP (' .. skip .. ')')
            lastResult = { label = def.name, text = Scenario.shortResult('SKIP (' .. skip .. ')') }
            current.run, current.nextAt = nil, now + Scenario.GAP_MS
            removeCrate()
            unhideContainers()
            return
        end
        if err then
            endScenario(run, player, ctx, false, 'FAIL (' .. err .. ')')
            current.nextAt = now + Scenario.GAP_MS
            return
        end
        run.phase, run.fightAt = 'settling', now + Scenario.SETTLE_MS
        return
    end
    if run.phase == 'settling' then
        if now < run.fightAt then return end
        baseline(run, player)
        run.fight = ctx.startSkill(run.def.skill or 'fight')
        run.phase, run.startMs = 'fighting', now
        return
    end
    -- the skill is running
    local fightRun = run.fight
    if fightRun.walk then run.obs.walked = true end
    if run.def.runFor and fightRun.status == 'running' then
        if now - run.startMs < run.def.runFor then return end
        local obs = observe(run, fightRun, now)
        obs.secs = math.floor((now - run.startMs) / 1000)
        local ok, line = Scenario.judge(run.def.name, obs)
        endScenario(run, player, ctx, ok, line)
    elseif fightRun.status == 'running' then
        local waitMs = run.def.waitMs or Scenario.WAIT_MS
        if now - run.startMs < waitMs then return end
        ctx.stopSkill()
        local obs = observe(run, fightRun, now)
        endScenario(run, player, ctx, false, 'FAIL (' .. (run.def.skill or 'fight') .. ' still running after '
            .. math.floor(waitMs / 1000) .. ' s; ' .. facts(obs) .. ')')
    else
        local ok, line = Scenario.judge(run.def.name, observe(run, fightRun, now))
        endScenario(run, player, ctx, ok, line)
    end
    current.nextAt = now + Scenario.GAP_MS
end

return Scenario
