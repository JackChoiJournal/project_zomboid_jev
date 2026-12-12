-- TEST ONLY. Sets up a fight situation and runs fight on it, then says whether fight did what it
-- should. The bridge writes Zomboid/Lua/JevPlays/scenario.txt (`npm run cmd -- scenario <name>`):
--   seq=1765467000123
--   name=downed-mixed
-- This is not a skill: it is not in Action.SKILLS and never reaches the skill list Jev picks from.
--
-- Each scenario, in order:
--   1. clear: remove the zombies earlier scenarios spawned (marked in modData), any other live zombie
--      within CLEAR_RADIUS, and testkit clear;
--   2. heal the player, god mode on while it runs (when the game allows it);
--   3. testkit puts the scenario's weapons in the inventory;
--   4. spawn the scenario's zombies near the player with the game's addZombiesInOutfit
--      (LuaManager.GlobalObject: crawler and knocked-down flags), each marked with its role;
--   5. start fight, wait until it is done or failed (30 s at most);
--   6. print "[JevPlays] scenario <name>: PASS/FAIL (<reason>)".
-- `all` runs every scenario in order and ends with "[JevPlays] scenario all: <n>/<m> PASS".
-- Afterwards the marked zombies still standing are removed and testkit clear runs again.

local Action = require('JevPlays/Action')
local TestKit = require('JevPlays/TestKit')
local Skills = require('JevPlays/Skills')

local Scenario = {}

Scenario.FILE = 'JevPlays/scenario.txt'
Scenario.MARK = 'JevPlaysScenario'
Scenario.WAIT_MS = 30000     -- longest wait for fight to end
Scenario.SETTLE_MS = 500     -- after spawning, before fight starts: the zombies are in the cell
Scenario.GAP_MS = 1000       -- between two scenarios of `all`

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
}
Scenario.LIST = LIST

-- No name is a prefix of another, so a cut-off name line never reads as a different scenario.
Scenario.NAMES = { all = true }
local BY_NAME = {}
for _, s in ipairs(LIST) do
    Scenario.NAMES[s.name] = true
    BY_NAME[s.name] = s
end

--- Parse scenario.txt. Returns { seq = n, name = name }, or nil and 'incomplete' or 'stale'.
function Scenario.parse(text, lastSeq)
    if type(text) ~= 'string' or text == '' then return nil, 'incomplete' end
    local values = Action.values(text)
    local seq = values.seq and string.match(values.seq, '^%d+$') and tonumber(values.seq)
    local name = values.name
    if not seq or seq <= 0 or not name or not Scenario.NAMES[name] then return nil, 'incomplete' end
    if lastSeq and seq <= lastSeq then return nil, 'stale' end
    return { seq = seq, name = name }
end

function Scenario.readFile()
    return Action.readFile(Scenario.FILE)
end

----------------------------------------------------------------------------------------------
-- Judging: plain Lua on what was seen, so it is tested outside the game.
-- obs = { status, reason, secs, kind, shots, shotHits, stomps, walked, hits = { role, ... },
--         meleeHits, alive = { role = true }, all dead = nothing in alive }

local function count(t)
    local n = 0
    for _ in pairs(t or {}) do n = n + 1 end
    return n
end

local function facts(obs)
    local parts = { string.format('fight %s after %d s: %s', tostring(obs.status), obs.secs or 0, tostring(obs.reason)) }
    if obs.kind then parts[#parts + 1] = 'weapon ' .. obs.kind end
    parts[#parts + 1] = string.format('shots %d, shot hits %d, hits %d, stomps %d', obs.shots or 0,
        obs.shotHits or 0, #(obs.hits or {}), obs.stomps or 0)
    if (obs.shoves or 0) > 0 then parts[#parts + 1] = string.format('gun shoves %d', obs.shoves) end
    if obs.hits and #obs.hits > 0 then parts[#parts + 1] = 'first hit ' .. obs.hits[1] end
    if obs.walked then parts[#parts + 1] = 'walked' end
    local alive = {}
    for role in pairs(obs.alive or {}) do alive[#alive + 1] = role end
    table.sort(alive)
    parts[#parts + 1] = #alive == 0 and 'all dead' or ('alive: ' .. table.concat(alive, ', '))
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
        if o.hits[1] ~= 'crawler' then return 'hit the ' .. o.hits[1] .. ' zombie before the nearer crawler' end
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
}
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
    local px, py, pz = player:getX(), player:getY(), player:getZ()
    local zombies = getCell():getZombieList()
    local wild = {}
    for i = 0, zombies:size() - 1 do
        local z = zombies:get(i)
        if z and not z:isDead() and not isMarked(z) and math.abs(z:getZ() - pz) < 1 then
            local dx, dy = z:getX() - px, z:getY() - py
            if dx * dx + dy * dy <= Scenario.CLEAR_RADIUS * Scenario.CLEAR_RADIUS then wild[#wild + 1] = z end
        end
    end
    for _, z in ipairs(wild) do
        z:removeFromWorld()
        z:removeFromSquare()
    end
    return #wild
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

--- Squares for the scenario's zombies, one set per direction that has them all free and in a
--- clear line from the player: the way the player faces first, then round the compass.
local function placeZombies(player, specs)
    local fwd = player:getForwardDirection()
    local base = math.atan2(fwd:getY(), fwd:getX())
    local px, py, pz = player:getX(), player:getY(), math.floor(player:getZ())
    local sets = {}
    for step = 0, 7 do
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
local current = nil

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

--- Steps 1-4. Returns nil, or why the scenario cannot run.
local function setUp(run, player)
    local removed = removeMarked()
    local cleared = TestKit.run(player, 'clear')
    log(string.format('scenario %s: removed %d zombie%s from before; testkit %s', run.def.name, removed,
        removed == 1 and '' or 's', cleared))
    local wild = removeWild(player)
    if wild > 0 then
        log(string.format('scenario %s: removed %d zombie%s it did not spawn within %d tiles', run.def.name, wild,
            wild == 1 and '' or 's', Scenario.CLEAR_RADIUS))
    end
    local own = ownWeapons(player)
    if #own > 0 then
        return nil, 'the player carries weapons testkit did not add (' .. table.concat(own, ', ')
            .. '): fight would use them; drop them or use another save'
    end
    pcall(function() player:getBodyDamage():RestoreToFullHealth() end)
    local kit = TestKit.run(player, run.def.kit)
    log('scenario ' .. run.def.name .. ': testkit ' .. kit)
    if string.find(kit, ' failed: ', 1, true) then return 'testkit ' .. kit end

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
        local sets = placeZombies(player, specs)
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
    return obs
end

local function say(ctx, line)
    log(line)
    if ctx.report then ctx.report(line) end
end

--- Start a scenario (or `all`). ctx: startSkill(name) -> run, stopSkill(), report(line).
function Scenario.start(name, seq, player, now, ctx)
    if current then Scenario.finish(player, now, ctx, 'replaced by a new scenario') end
    local queue = {}
    if name == 'all' then
        for _, s in ipairs(LIST) do queue[#queue + 1] = s end
    else
        queue[1] = BY_NAME[name]
    end
    current = { name = name, seq = seq, queue = queue, index = 0, passed = 0, ran = 0, skipped = 0,
        nextAt = now, godWas = nil }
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
    log('scenario ' .. name .. ' started (seq ' .. tostring(seq) .. ')')
end

local function endScenario(run, player, ctx, ok, line)
    current.ran = current.ran + 1
    if ok then current.passed = current.passed + 1 end
    say(ctx, 'scenario ' .. run.def.name .. ': ' .. line)
    current.run = nil
end

--- Clean up and say the summary.
function Scenario.finish(player, now, ctx, why)
    if not current then return end
    if current.run and current.run.phase == 'fighting' then ctx.stopSkill() end
    if why then say(ctx, 'scenario ' .. current.name .. ': stopped (' .. why .. ')') end
    local removed = removeMarked()
    local cleared = TestKit.run(player, 'clear')
    log(string.format('scenario %s: cleaned up: removed %d zombie%s; testkit %s', current.name, removed,
        removed == 1 and '' or 's', cleared))
    setGod(player, current.godWas)
    if current.name == 'all' and not why then
        local line = string.format('scenario all: %d/%d PASS', current.passed, current.ran)
        if current.skipped > 0 then line = line .. string.format(' (%d skipped)', current.skipped) end
        say(ctx, line)
    end
    current = nil
end

function Scenario.running()
    return current ~= nil
end

--- Move the scenario on; called every tick.
function Scenario.update(player, now, ctx)
    if not current then return end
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
            current.run, current.nextAt = nil, now + Scenario.GAP_MS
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
        run.fight = ctx.startSkill('fight')
        run.phase, run.startMs = 'fighting', now
        return
    end
    -- fighting
    local fightRun = run.fight
    if fightRun.walk then run.obs.walked = true end
    if fightRun.status == 'running' then
        if now - run.startMs < Scenario.WAIT_MS then return end
        ctx.stopSkill()
        local obs = observe(run, fightRun, now)
        endScenario(run, player, ctx, false, 'FAIL (fight still running after '
            .. math.floor(Scenario.WAIT_MS / 1000) .. ' s; ' .. facts(obs) .. ')')
    else
        local ok, line = Scenario.judge(run.def.name, observe(run, fightRun, now))
        endScenario(run, player, ctx, ok, line)
    end
    current.nextAt = now + Scenario.GAP_MS
end

return Scenario
