-- The skills the bridge can ask for: flee, fight, loot, eat, wait.
-- Each skill queues the game's own timed actions (ISTimedActionQueue) and pathfinding;
-- nothing simulates key presses. Classes were checked against the Build 42 game Lua
-- (media/lua/client/TimedActions, media/lua/shared/TimedActions, luautils).
--
-- A run is a table { name, status = 'running'|'done'|'failed', reason, startMs, endMs, ... }.
-- Skills.start makes one, Skills.update moves it on, Skills.stop ends it early.

local State = require('JevPlays/State')

local Skills = {}

-- Real-time limits from the plan. eat has none in the plan; 60 s only keeps it from hanging.
Skills.TIMEOUT_MS = { flee = 15000, fight = 20000, loot = 30000, eat = 60000 }

local FLEE_SAFE_RADIUS = 20
local FLEE_MIN_DIST, FLEE_MAX_DIST = 10, 15
local FLEE_MAX_TRIES = 4
local FIGHT_RADIUS = 3
local FIGHT_GRACE_MS = 3000      -- a zombie within 6 tiles at the start is still coming: wait for it
local FIGHT_GRACE_RADIUS = 6
local FIGHT_SWING_MS = 800       -- at most one swing per 0.8 s
local LOOT_MAX_CANDIDATES = 5

-- Containers loot could not reach this session, so it does not walk at them again.
Skills.unreachable = {}

local function log(msg)
    print('[JevPlays] ' .. msg)
end
Skills.log = log

local function queued(action)
    return action ~= nil and ISTimedActionQueue.hasAction(action)
end

--- Live zombies on the player's floor within radius, nearest first: { zombie, dist, dx, dy }.
local function zombiesNear(player, radius)
    local px, py, pz = player:getX(), player:getY(), player:getZ()
    local found = {}
    local zombies = getCell():getZombieList()
    for i = 0, zombies:size() - 1 do
        local z = zombies:get(i)
        if z and not z:isDead() and math.abs(z:getZ() - pz) < 1 then
            local dx, dy = z:getX() - px, z:getY() - py
            local dist = math.sqrt(dx * dx + dy * dy)
            if dist <= radius then
                found[#found + 1] = { zombie = z, dist = dist, dx = dx, dy = dy }
            end
        end
    end
    table.sort(found, function(a, b) return a.dist < b.dist end)
    return found
end
Skills.zombiesNear = zombiesNear

local function distTo(player, sq)
    local dx, dy = sq:getX() + 0.5 - player:getX(), sq:getY() + 0.5 - player:getY()
    return math.sqrt(dx * dx + dy * dy)
end

local function transferIfNeeded(player, item)
    -- Items in a bag the player carries go to the main inventory first; dontWalk = true.
    if luautils.haveToBeTransfered(player, item, true) then
        local action = ISInventoryTransferUtil.newInventoryTransferAction(
            player, item, item:getContainer(), player:getInventory())
        ISTimedActionQueue.add(action)
        return action
    end
    return nil
end

----------------------------------------------------------------------------------------------
-- flee: run 10-15 tiles away from the zombies.
-- Ends: arrived, no zombie within 20, or 15 s.

local flee = {}

local function pickFleeSquare(player, zeds, tried)
    -- Away from the zombies, nearer ones weigh more.
    local ax, ay = 0, 0
    for i = 1, #zeds do
        local z = zeds[i]
        local d = math.max(z.dist, 0.5)
        ax = ax - (z.dx / d) / d
        ay = ay - (z.dy / d) / d
    end
    local base
    if ax == 0 and ay == 0 then
        base = ZombRandFloat(0, 2 * math.pi)
    else
        base = math.atan2(ay, ax)
    end
    local cell = getCell()
    local px, py, pz = player:getX(), player:getY(), math.floor(player:getZ())
    local offsets = { 0, 0.5, -0.5, 1.0, -1.0, 1.5, -1.5 } -- radians, about 30 degrees apart
    for _, off in ipairs(offsets) do
        local angle = base + off
        for d = FLEE_MAX_DIST, FLEE_MIN_DIST, -1 do
            local x = math.floor(px + math.cos(angle) * d)
            local y = math.floor(py + math.sin(angle) * d)
            local key = x .. ',' .. y
            if not tried[key] then
                local sq = cell:getGridSquare(x, y, pz)
                if sq and sq:isFree(false) and not sq:isWaterSquare() then
                    tried[key] = true
                    return sq
                end
            end
        end
    end
    return nil
end

local function fleeWalk(run, player)
    local zeds = zombiesNear(player, FLEE_SAFE_RADIUS)
    local sq = pickFleeSquare(player, zeds, run.tried)
    if not sq then return false end
    run.target = sq
    run.tries = run.tries + 1
    run.walk = ISWalkToTimedAction:new(player, sq)
    ISTimedActionQueue.add(run.walk)
    return true
end

function flee.start(run, player)
    run.tried, run.tries = {}, 0
    if #zombiesNear(player, FLEE_SAFE_RADIUS) == 0 then
        return 'done', 'no zombie within 20'
    end
    if not fleeWalk(run, player) then
        return 'failed', 'no free square 10-15 tiles away'
    end
end

function flee.update(run, player)
    pcall(function() player:setRunning(true) end)
    if #zombiesNear(player, FLEE_SAFE_RADIUS) == 0 then
        return 'done', 'no zombie within 20'
    end
    if queued(run.walk) then return nil end
    if run.target and distTo(player, run.target) <= 2 then
        return 'done', 'arrived'
    end
    -- The walk ended without arriving: the path failed. Try another square.
    if run.tries >= FLEE_MAX_TRIES or not fleeWalk(run, player) then
        return 'failed', 'no path away from the zombies'
    end
end

function flee.stop(run, player)
    pcall(function() player:setRunning(false) end)
end

----------------------------------------------------------------------------------------------
-- fight: equip the best melee weapon, face the nearest zombie and swing.
-- Ends: no zombie within 3, or 20 s. Fails at once with no melee weapon (guns: tsk_5).

local fight = {}

local function weaponScore(item)
    local maxC = item:getConditionMax()
    local cond = (maxC and maxC > 0) and (item:getCondition() / maxC) or 1
    return item:getMaxDamage() * cond
end

local function isMeleeWeapon(item)
    return instanceof(item, 'HandWeapon') and not item:isBroken() and not item:isAimedFirearm()
end

local function isRangedWeapon(item)
    local ok, yes = pcall(function()
        return instanceof(item, 'HandWeapon') and (item:isRanged() or item:isAimedFirearm())
    end)
    return ok and yes
end

local function bestWeapon(player)
    local items = player:getInventory():getAllEvalRecurse(function(item)
        local ok, yes = pcall(isMeleeWeapon, item)
        return ok and yes
    end)
    local best, bestScore = nil, -1
    for i = 0, items:size() - 1 do
        local item = items:get(i)
        local ok, score = pcall(weaponScore, item)
        if ok and score > bestScore then best, bestScore = item, score end
    end
    return best, bestScore
end

-- The game swings through CombatManager.attackCollisionCheck, which calls the player's
-- BallisticsController. When that is null the NullPointerException is thrown from the
-- animation update, outside Lua: no pcall catches it and the game drops to the main menu
-- (tsk_4). So never swing without one: ask for it, let the game make it (updateBallistics),
-- and give up on the swing if it is still missing.
local function ballisticsReady(player)
    local ok, bc = pcall(function() return player:getBallisticsController() end)
    if ok and bc ~= nil then return true end
    pcall(function() player:updateBallistics() end)
    ok, bc = pcall(function() return player:getBallisticsController() end)
    return ok and bc ~= nil
end
Skills.ballisticsReady = ballisticsReady

function fight.start(run, player)
    run.lastSwingMs = nil
    local best, bestScore = bestWeapon(player)
    local held = player:getPrimaryHandItem()
    local heldScore = -1
    if held and isMeleeWeapon(held) then heldScore = weaponScore(held) end
    if best and best ~= held and bestScore > heldScore then
        transferIfNeeded(player, best)
        run.equip = ISEquipWeaponAction:new(player, best, 50, true, best:isTwoHandWeapon())
        ISTimedActionQueue.add(run.equip)
        log('fight: equipping ' .. best:getDisplayName())
    elseif not best and heldScore < 0 then
        -- No melee weapon. Shooting is not written yet (tsk_5), and DoAttack with a gun in hand
        -- takes the firearm path that reached the null BallisticsController (tsk_4): fail instead.
        if held and isRangedWeapon(held) then
            return 'failed', 'only a gun, no melee weapon (shooting not supported yet)'
        end
        return 'failed', 'no weapon'
    end
end

function fight.update(run, player, now)
    if queued(run.equip) then return nil end
    local zeds = zombiesNear(player, FIGHT_GRACE_RADIUS)
    local nearest = zeds[1]
    if not nearest or nearest.dist > FIGHT_RADIUS then
        if nearest and now - run.startMs < FIGHT_GRACE_MS then
            player:faceThisObject(nearest.zombie)
            return nil
        end
        return 'done', 'no zombie within 3'
    end
    player:faceThisObject(nearest.zombie)
    local weapon = player:getPrimaryHandItem()
    local range = 1.0
    if weapon and instanceof(weapon, 'HandWeapon') then
        local ok, r = pcall(function() return weapon:getMaxRange(player) end)
        if ok and r then range = r end
    end
    if nearest.dist <= range + 0.3
        and (not run.lastSwingMs or now - run.lastSwingMs >= FIGHT_SWING_MS)
        and not player:isAttacking() then
        run.lastSwingMs = now
        if weapon and isRangedWeapon(weapon) then
            return 'failed', 'cannot swing: a gun is in hand (shooting not supported yet)'
        end
        if not ballisticsReady(player) then
            return 'failed', 'cannot swing: player has no ballistics controller'
        end
        -- The same call the game's own attack hook makes (ISReloadWeaponAction.attackHook).
        local ok, err = pcall(function()
            player:setIsAiming(true)
            player:DoAttack(0)
        end)
        if not ok and not run.swingErrorLogged then
            run.swingErrorLogged = true
            log('fight: attack failed: ' .. tostring(err))
        end
    end
end

function fight.stop(run, player)
    pcall(function() player:setIsAiming(false) end)
end

----------------------------------------------------------------------------------------------
-- loot: walk to the nearest container not looted yet, take food, drinks and weapons.
-- Ends: one container searched, or 30 s. Searched containers go into State.lootedContainers.

local loot = {}

local function isWanted(item)
    if State.isFood(item) or State.isDrink(item) then return true end
    local ok, yes = pcall(isMeleeWeapon, item)
    return ok and yes
end

function loot.start(run, player)
    local candidates = State.findContainers(player)
    local tried = 0
    for i = 1, #candidates do
        local c = candidates[i]
        if not Skills.unreachable[c.key] then
            tried = tried + 1
            if tried > LOOT_MAX_CANDIDATES then break end
            if c.square:DistToProper(player:getCurrentSquare()) < 2 then
                run.target = c
                return nil
            end
            local adjacent = AdjacentFreeTileFinder.Find(c.square, player)
            if adjacent then
                run.target = c
                run.walk = ISWalkToTimedAction:new(player, adjacent)
                ISTimedActionQueue.add(run.walk)
                return nil
            end
            Skills.unreachable[c.key] = true
        end
    end
    return 'failed', 'no reachable container within 8 tiles'
end

local function takeItems(run, player)
    local container = run.target.container
    if not container:isExplored() then
        -- What the inventory window does when a container is opened for the first time.
        ItemPicker.fillContainer(container, player)
        container:setExplored(true)
    end
    local inv = player:getInventory()
    local items = container:getItems()
    local wanted = {}
    for i = 0, items:size() - 1 do
        local item = items:get(i)
        if isWanted(item) then wanted[#wanted + 1] = item end
    end
    run.transfers = {}
    for _, item in ipairs(wanted) do
        if inv:hasRoomFor(player, item) then
            local action = ISInventoryTransferUtil.newInventoryTransferAction(player, item, container, inv)
            ISTimedActionQueue.add(action)
            run.transfers[#run.transfers + 1] = action
        end
    end
    return #run.transfers
end

function loot.update(run, player)
    local c = run.target
    if run.phase == nil then
        if queued(run.walk) then return nil end
        if c.square:DistToProper(player:getCurrentSquare()) >= 2 then
            Skills.unreachable[c.key] = true
            return 'failed', 'could not reach the container'
        end
        run.phase = 'taking'
        if takeItems(run, player) == 0 then
            State.lootedContainers[c.key] = true
            return 'done', 'nothing useful in the container'
        end
        return nil
    end
    for _, action in ipairs(run.transfers) do
        if queued(action) then return nil end
    end
    State.lootedContainers[c.key] = true
    return 'done', 'took ' .. #run.transfers .. ' item(s)'
end

----------------------------------------------------------------------------------------------
-- eat: drink when thirsty, otherwise eat the food that lowers hunger most.
-- Ends: the action finishes, or fails when there is nothing to eat or drink.

local eat = {}

local function isGoodFood(item)
    if not State.isFood(item) then return false end
    local ok, good = pcall(function()
        if item:isRotten() or item:isFrozen() then return false end
        if item:isbDangerousUncooked() and not item:isCooked() then return false end
        if item:getRequireInHandOrInventory() then return false end -- needs a can opener and so on
        return true
    end)
    return ok and good
end

local function bestFood(player)
    local items = player:getInventory():getAllEvalRecurse(isGoodFood)
    local best = nil
    for i = 0, items:size() - 1 do
        local item = items:get(i)
        if not best or item:getHungChange() < best:getHungChange() then best = item end
    end
    return best
end

local function drinkAction(player, item, thirst)
    if item:IsFood() then
        return ISEatFoodAction:new(player, item, 1)
    end
    -- Same amounts as double-clicking the item in the inventory (ISInventoryPane).
    local fc = item:getFluidContainer()
    local percent = 1
    local fluid = fc:getPrimaryFluid()
    if not (fluid and fluid:isCategory(FluidCategory.Beverage)) then
        local amount = fc:getFluidAmount()
        percent = math.max(0.1, math.min(thirst * 2, amount) / amount)
    end
    return ISDrinkFluidAction:new(player, item, percent)
end

function eat.start(run, player)
    local hunger, thirst = State.needs(player)
    local drink = player:getInventory():getFirstEvalRecurse(State.isDrink)
    local food = bestFood(player)
    local item, kind
    if drink and (thirst >= hunger or not food) then
        item, kind = drink, 'drink'
    elseif food then
        item, kind = food, 'eat'
    else
        return 'failed', 'nothing to eat or drink'
    end
    transferIfNeeded(player, item)
    if kind == 'drink' then
        run.action = drinkAction(player, item, thirst)
    else
        run.action = ISEatFoodAction:new(player, item, 1)
    end
    ISTimedActionQueue.add(run.action)
    run.kind = kind
    log('eat: ' .. kind .. ' ' .. item:getDisplayName())
end

function eat.update(run)
    if queued(run.action) then
        if run.action:isStarted() then run.started = true end
        return nil
    end
    if run.started then
        return 'done', run.kind .. ' finished'
    end
    -- Dropped from the queue before it began, e.g. too full to eat (ISEatFoodAction:isValidStart).
    return 'failed', run.kind .. ' did not start'
end

----------------------------------------------------------------------------------------------
-- wait: do nothing until the next command.

local wait = {}
function wait.start() end
function wait.update() return nil end

----------------------------------------------------------------------------------------------

local IMPL = { flee = flee, fight = fight, loot = loot, eat = eat, wait = wait }

local function finish(run, player, now, status, reason)
    run.status = status
    run.reason = reason
    run.endMs = now
    local impl = IMPL[run.name]
    if impl.stop then pcall(impl.stop, run, player) end
    -- Leave nothing of this skill running (a timed-out walk, transfers still queued).
    if run.name ~= 'wait' then pcall(ISTimedActionQueue.clear, player) end
    log('skill ' .. run.name .. ' ' .. status .. ' after ' .. math.floor((now - run.startMs) / 1000)
        .. ' s: ' .. tostring(reason))
end

--- Start a skill. Returns the run; it may already be done or failed.
function Skills.start(name, player, now, seq)
    local run = { name = name, status = 'running', startMs = now, seq = seq }
    log('skill ' .. name .. ' started (seq ' .. tostring(seq) .. ')')
    local ok, status, reason = pcall(IMPL[name].start, run, player, now)
    if not ok then
        finish(run, player, now, 'failed', 'error: ' .. tostring(status))
    elseif status then
        finish(run, player, now, status, reason)
    end
    return run
end

--- Move a running skill on: check its end conditions and timeout.
function Skills.update(run, player, now)
    if run.status ~= 'running' then return end
    local limit = Skills.TIMEOUT_MS[run.name]
    if limit and now - run.startMs > limit then
        finish(run, player, now, 'failed', 'timeout after ' .. math.floor(limit / 1000) .. ' s')
        return
    end
    local ok, status, reason = pcall(IMPL[run.name].update, run, player, now)
    if not ok then
        finish(run, player, now, 'failed', 'error: ' .. tostring(status))
    elseif status then
        finish(run, player, now, status, reason)
    end
end

--- Stop a running skill because a new command replaces it. Clears the action queue.
function Skills.stop(run, player, now)
    if run.status ~= 'running' then return end
    local impl = IMPL[run.name]
    if impl.stop then pcall(impl.stop, run, player) end
    run.status = 'failed'
    run.reason = 'interrupted'
    run.endMs = now
    pcall(ISTimedActionQueue.clear, player)
    log('skill ' .. run.name .. ' interrupted after ' .. math.floor((now - run.startMs) / 1000) .. ' s')
end

--- The skill block for state.json.
function Skills.report(run, now)
    local endMs = run.endMs or now
    return {
        name = run.name,
        status = run.status,
        elapsedSec = math.floor((endMs - run.startMs) / 1000),
    }
end

return Skills
