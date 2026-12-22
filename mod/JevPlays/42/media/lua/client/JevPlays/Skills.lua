-- The skills the bridge can ask for: flee, fight, loot, eat, sneak, sleep, wait, explore.
-- Each skill queues the game's own timed actions (ISTimedActionQueue) and pathfinding;
-- nothing simulates key presses. Classes were checked against the Build 42 game Lua
-- (media/lua/client/TimedActions, media/lua/shared/TimedActions, luautils).
--
-- A run is a table { name, status = 'running'|'done'|'failed', reason, startMs, endMs, ... }.
-- Skills.start makes one, Skills.update moves it on, Skills.stop ends it early.

local State = require('JevPlays/State')

local Skills = {}

-- Which kind of weapon fight tries first; the next kind is used when one cannot be (no weapon,
-- out of ammo). Kinds: 'firearm', 'melee'.
-- The firearm is off (tsk_19, Jack's choice B in cnv_23 msg_79): with keyboard and mouse the game
-- aims a gun at the real cursor every frame (AimingReticle -> Mouse.getXA) and Lua cannot change
-- that, so fight would have to take the person's cursor. Its code stays; put 'firearm' back in
-- this list to turn it on again once there is a way to aim without the cursor.
Skills.WEAPON_ORDER = { 'melee' }

-- fight's range in tiles: it goes after the nearest zombie within this, aims a gun at it, walks up
-- to it with a melee weapon, and is done when none is left within it.
Skills.FIGHT_RANGE = 6

-- Real-time limits from the plan. eat has none in the plan; 60 s only keeps it from hanging.
Skills.TIMEOUT_MS = { flee = 15000, fight = 20000, loot = 30000, eat = 60000, sneak = 60000, explore = 60000, sleep = 1200000 }

local FLEE_SAFE_RADIUS = 20
local FLEE_MIN_DIST, FLEE_MAX_DIST = 10, 15
local FLEE_MAX_TRIES = 4
local FIGHT_REWALK_DIST = 1.5    -- re-path a melee walk when the zombie has moved this far from its target
local FIGHT_SWING_MS = 800       -- at most one swing per 0.8 s
local FIGHT_GROUND_REACH_MARGIN = 0.1 -- swing at a zombie on the ground from this far inside reach
-- The game's swing takes a standing zombie over any on the ground when the standing one is in the
-- swing's arc and its nearest bone inside reach (CombatManager.calcValidTargets: bestStanding;
-- isMeleeAttackRange adds 0.2 while it lunges). Bones stick out up to ~0.3 from the zombie's
-- point, so a standing zombie within reach + this margin may already be the game's target.
local FIGHT_STANDING_BONE_MARGIN = 0.5
local FIGHT_ARC_DOT = 0.7          -- the bat's arc is dot >= 0.75 (MinAngle); a little wider here
local FIGHT_FLOOR_ARC_DOT = 0.5    -- zombies on the ground: MinAngle / 1.5
local FIGHT_HOLD_MS = 2000         -- longest hold of a swing at a standing zombie (see holdForGround)
local FIGHT_AIM_MS = 600         -- aim this long before the first shot
local FIGHT_SHOT_MS = 1000       -- at most one shot per second
local FIGHT_BALLISTICS_WAIT_MS = 2000 -- aiming this long with no ballistics controller: give up the gun
local FIGHT_AFTER_SHOT_MS = 100  -- after a shot, wait this long before racking or reloading
local FIGHT_MAX_EQUIPS = 2       -- times in a row to take the gun out again before giving it up
-- The game stomps a zombie on the ground only nearer than 0.6 tiles (CombatManager.calculateAttackVars:
-- aimAtFloor needs targetDistance < 0.6), measured its own way: stomp from 0.5 so a 0.6 here is not
-- a shove at the air (tsk_15: stomps at "0.6 tiles" did nothing).
-- The game measures that 0.6 to the nearest of the body's bones (CombatManager
-- .getNearestTargetPosAndDot: head, pelvis, dress bones), not to the zombie's own point, so from
-- 0.5 off its point a stomp often comes out as a shove at the air (tsk_16: 1 hit in 22 stomps).
-- After each stomp the game's verdict is read (IsoGameCharacter.isAimAtFloor); on a shove the
-- next spot is tried: nearer, then by either end of the body (along its facing).
--
-- A spot is beside the zombie on the player's side (`stand` tiles from its point, toward the
-- player), never its point itself: a walk to the point a body lies on went round it, away and
-- back (tsk_17: "walks the other way, comes back, shoves, then stomps"). The player walks only
-- when farther than `reach` from the spot, so a stomp that leaves the player a little off does
-- not set off a walk of a few steps.
local STOMP_SPOTS = {
    { stand = 0.3, reach = 0.45, name = 'beside it' },
    { stand = 0.1, reach = 0.2, name = 'nearer' },
    { along = 0.5, reach = 0.25, name = 'one end of the body' },
    { along = -0.5, reach = 0.25, name = 'the other end of the body' },
}
-- A stomp still playing leaves the player aiming (isAiming reads isPerformingHostileAnimation).
-- Another stomp asked for then did nothing (tsk_17: every stomp 0.8 s after a stomp missed), so
-- the next one waits for it to end, this long at most.
local STOMP_ANIM_MAX_MS = 2000
local FIGHT_MAX_RELOADS = 4      -- rack/reload attempts in a row without a shot before giving up the gun
local FIGHT_RELOAD_RETRY_MS = 600 -- the same rack/reload asked again only after this long
local FIGHT_SETTLE_MAX_MS = 1500 -- wait at most this long for the aim to settle before a shot
local FIGHT_AIM_MISS = 0.25      -- the gun must point within this many tiles of the zombie to shoot
local FIGHT_WALK_LOG_MS = 2000   -- a walk re-asked toward the same spot is logged again only after this
-- With a loaded gun, a standing zombie this near is shoved off first (Jack, cnv_23 msg_61), at
-- most FIGHT_SHOVES_EACH times in a row and FIGHT_SHOVE_GAP_MS apart; it can be shoved again once
-- it has been farther than FIGHT_SHOVE_RESET tiles.
local FIGHT_SHOVE_DIST = 1.0
local FIGHT_SHOVES_EACH = 2
local FIGHT_SHOVE_GAP_MS = 1500
local FIGHT_SHOVE_RESET = 1.5
local LOOT_MAX_CANDIDATES = 5
-- tsk_47: a container or water source the walk could not reach (the game's path finding gives up,
-- often at once: behind a locked door, a fence, a wall) is remembered as unreachable, and loot or eat
-- goes on to the next nearest one in the same run, up to REACH_RETRIES times, instead of failing.
Skills.REACH_RETRIES = 3
-- loot's timeout: TIMEOUT_MS.loot for a container near by; for one farther off, LOOT_TIMEOUT_BASE_MS
-- plus LOOT_TIMEOUT_PER_TILE_MS per tile of straight-line distance, at most LOOT_TIMEOUT_MAX_MS
-- (40 tiles -> 75 s; 100 tiles, when hungry or thirsty, -> 165 s).
local LOOT_TIMEOUT_BASE_MS = 15000
local LOOT_TIMEOUT_PER_TILE_MS = 1500
local LOOT_TIMEOUT_MAX_MS = 165000
-- eat's timeout when it walks to water: TIMEOUT_MS.eat, or EAT_WATER_BASE_MS plus
-- LOOT_TIMEOUT_PER_TILE_MS per tile when that is longer (60 tiles -> 120 s).
local EAT_WATER_BASE_MS = 30000

-- Containers loot could not reach this session, so it does not walk at them again (State does
-- not count them either).
Skills.unreachable = State.unreachableContainers

local function log(msg)
    print('[JevPlays] ' .. msg)
end
Skills.log = log

local function queued(action)
    return action ~= nil and ISTimedActionQueue.hasAction(action)
end

local function asks(z, name)
    local ok, yes = pcall(function() return z[name](z) end)
    if ok then return yes end
    return nil
end

--- Is the zombie lying on the ground: fallen, knocked down, crawling, or playing dead? A check
--- the game does not answer counts as standing.
local function isDown(z)
    for _, name in ipairs({ 'isOnFloor', 'isProne', 'isKnockedDown', 'isFakeDead', 'isCrawling' }) do
        if asks(z, name) == true then return true end
    end
    return false
end
Skills.isDown = isDown

--- 'standing'; 'crawler': on the ground and crawling at the player, still able to bite
--- (IsoZombie.isCrawling, or isCanWalk false: legs gone); or 'helpless': knocked down and not up
--- yet, or playing dead (isKnockedDown, isOnFloor, isFakeDead) (tsk_13).
local function zombieKind(z)
    if not isDown(z) then return 'standing' end
    if asks(z, 'isFakeDead') == true then return 'helpless' end
    if asks(z, 'isCrawling') == true or asks(z, 'isCanWalk') == false then return 'crawler' end
    return 'helpless'
end
Skills.zombieKind = zombieKind

--- Live zombies on the player's floor within radius: { zombie, dist, dx, dy, kind, down }.
--- Standing and crawling zombies come first, nearest first: both can bite. Helpless ones on the
--- ground come after all of them, nearest first (tsk_12, tsk_13).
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
                local kind = zombieKind(z)
                found[#found + 1] = { zombie = z, dist = dist, dx = dx, dy = dy, kind = kind,
                    down = kind ~= 'standing' }
            end
        end
    end
    table.sort(found, function(a, b)
        local ah, bh = a.kind == 'helpless', b.kind == 'helpless'
        if ah ~= bh then return not ah end
        return a.dist < b.dist
    end)
    return found
end
Skills.zombiesNear = zombiesNear

--- Can the player see the zombie and get to it in a straight line? The game's own checks:
--- IsoGameCharacter.CanSee (LosUtil.lineClear: walls and closed doors block the view) and
--- LosUtil.lineClearCollide (walls, windows and closed doors block the way). A check the game
--- does not answer is passed, so a missing one never hides every zombie.
local function canSeeAndReach(player, z)
    local okSee, sees = pcall(function() return player:CanSee(z) end)
    if okSee and sees == false then return false end
    local okWay, blocked = pcall(function()
        return LosUtil.lineClearCollide(math.floor(z:getX()), math.floor(z:getY()), math.floor(z:getZ()),
            math.floor(player:getX()), math.floor(player:getY()), math.floor(player:getZ()), false)
    end)
    if okWay and blocked == true then return false end
    return true
end
Skills.canSeeAndReach = canSeeAndReach

--- The game's "ignore prone zombie range" in tiles (Core.getIgnoreProneZombieRange), or nil when
--- the option is off or unreadable.
local function ignoreProneRange()
    local ok, r = pcall(function() return getCore():getIgnoreProneZombieRange() end)
    if ok and type(r) == 'number' and r > 0 then return r end
    return nil
end

--- Cosine of the angle between two offsets from the player (1: same way).
local function dotOf(a, b)
    local la = math.sqrt(a.dx * a.dx + a.dy * a.dy)
    local lb = math.sqrt(b.dx * b.dx + b.dy * b.dy)
    if la < 0.01 or lb < 0.01 then return 1 end
    return (a.dx * b.dx + a.dy * b.dy) / (la * lb)
end

--- Reach of the melee weapon in hand: max range x range mod (IsoGameCharacter.isMeleeAttackRange),
--- or 1.0 with none.
local function meleeReach(player)
    local weapon = player:getPrimaryHandItem()
    local range = 1.0
    if weapon and instanceof(weapon, 'HandWeapon') and not weapon:isRanged() then
        local ok, r = pcall(function() return weapon:getMaxRange(player) end)
        if ok and r then range = r end
        local okMod, mod = pcall(function() return weapon:getRangeMod(player) end)
        if okMod and type(mod) == 'number' and mod > 0 then range = range * mod end
    end
    return range
end

--- The nearest standing zombie in `near` that the game's swing at `target` (on the ground) would
--- go to instead, and why: 'ignore-prone' when it is after somebody (zombie.target), within the
--- ignore-prone range and nothing is in the way (CombatManager.shouldIgnoreProneZombies); 'reach'
--- when it is after somebody, in the swing's arc toward the target and within reach plus its
--- bones (calcValidTargets takes any hittable standing zombie over one on the ground).
local function standingGameTakes(player, near, target, reach)
    local proneRange = ignoreProneRange()
    for _, zed in ipairs(near) do
        if zed.kind == 'standing' then
            local why
            if proneRange and zed.dist <= proneRange then
                why = 'ignore-prone'
            elseif zed.dist <= reach + FIGHT_STANDING_BONE_MARGIN and dotOf(zed, target) >= FIGHT_ARC_DOT then
                why = 'reach'
            end
            if why then
                local okT, chasing = pcall(function() return zed.zombie:getTarget() end)
                if okT and chasing ~= nil and canSeeAndReach(player, zed.zombie) then return zed, why end
            end
        end
    end
    return nil
end

--- The same checks for a square, before anything stands on it: CanSee is LosUtil.lineClear from
--- the player's square, refused only when it answers Blocked.
function Skills.canSeeAndReachSquare(player, x, y, z)
    local px, py, pz = math.floor(player:getX()), math.floor(player:getY()), math.floor(player:getZ())
    local okSee, seen = pcall(function() return LosUtil.lineClear(getCell(), px, py, pz, x, y, z, false) end)
    if okSee and seen ~= nil and tostring(seen) == 'Blocked' then return false end
    local okWay, blocked = pcall(function() return LosUtil.lineClearCollide(x, y, z, px, py, pz, false) end)
    if okWay and blocked == true then return false end
    return true
end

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
-- flee: run 10-15 tiles away from the zombies, to a place the player can walk to and go on from.
-- Ends: arrived, no zombie within 20, or 15 s.
--
-- The target is chosen among the squares a walk can reach (a 4-way search round walls, windows,
-- fences, water, solid objects and the map edge), scored on: away from the zombies; room to go on
-- past it (reachable squares farther out around it); open ground around it; outdoors over indoors
-- (a room is a dead end with one way out); a path that does not wind back. A walk that makes no
-- progress for FLEE_STUCK_MS is dropped and another target picked away from that one (tsk_27:
-- the old straight-line pick ran into the sea and into rooms).

local flee = {}

local FLEE_SEARCH_RADIUS = FLEE_MAX_DIST + 4 -- tiles the reachability search covers
local FLEE_SEARCH_NODES = 1600               -- squares it looks at, at most
local FLEE_STUCK_MS = 2500                   -- no step nearer the target for this long: stuck
local FLEE_TRIED_RADIUS = 3                  -- a failed target rules out the squares this close
local CARDINAL = { { 1, 0 }, { -1, 0 }, { 0, 1 }, { 0, -1 } }

-- Kahlua counts a nil argument: sq:isOutside(nil) throws "expected 0 arguments, got 1" (and dumps
-- a stack trace each time), so the second argument is passed only when there is one.
local function asksq(sq, name, other)
    local ok, yes
    if other == nil then
        ok, yes = pcall(function() return sq[name](sq) end)
    else
        ok, yes = pcall(function() return sq[name](sq, other) end)
    end
    if ok then return yes end
    return nil
end

local function walkable(sq)
    return sq ~= nil and asksq(sq, 'isFree', false) ~= false and asksq(sq, 'isWaterSquare') ~= true
end

--- A wall, a window or a fence to hop between two side-by-side squares (doors are walked through:
--- the walk opens them).
local function edgeBlocked(a, b)
    return asksq(a, 'isWallTo', b) == true or asksq(a, 'isWindowTo', b) == true or asksq(a, 'isHoppableTo', b) == true
end

--- The squares a walk can reach within FLEE_SEARCH_RADIUS: "x,y" -> { sq, x, y, steps }.
local function reachable(player)
    local cell = getCell()
    local px, py, pz = math.floor(player:getX()), math.floor(player:getY()), math.floor(player:getZ())
    local start = cell:getGridSquare(px, py, pz)
    if not start then return nil end
    local first = { sq = start, x = px, y = py, steps = 0 }
    local seen, bad = { [px .. ',' .. py] = first }, {}
    local queue, head = { first }, 1
    local r2 = FLEE_SEARCH_RADIUS * FLEE_SEARCH_RADIUS
    while head <= #queue and #queue < FLEE_SEARCH_NODES do
        local cur = queue[head]
        head = head + 1
        for _, d in ipairs(CARDINAL) do
            local x, y = cur.x + d[1], cur.y + d[2]
            local key = x .. ',' .. y
            if not seen[key] and not bad[key] and (x - px) * (x - px) + (y - py) * (y - py) <= r2 then
                local sq = cell:getGridSquare(x, y, pz)
                if not walkable(sq) then
                    bad[key] = true
                elseif not edgeBlocked(cur.sq, sq) then
                    local node = { sq = sq, x = x, y = y, steps = cur.steps + 1 }
                    seen[key] = node
                    queue[#queue + 1] = node
                end
            end
        end
    end
    return seen
end
Skills.fleeReachable = reachable

--- How good a place to flee to: higher is better, and what it saw.
local function fleeScore(node, px, py, ax, ay, seen)
    local dx, dy = node.x + 0.5 - px, node.y + 0.5 - py
    local d = math.sqrt(dx * dx + dy * dy)
    local away = (ax == 0 and ay == 0) and 0 or (dx * ax + dy * ay) / d
    local open, ahead = 0, 0
    for ox = -3, 3 do
        for oy = -3, 3 do
            local n = seen[(node.x + ox) .. ',' .. (node.y + oy)]
            if n then
                open = open + 1
                local ndx, ndy = n.x + 0.5 - px, n.y + 0.5 - py
                if ndx * ndx + ndy * ndy > d * d + 1 then ahead = ahead + 1 end
            end
        end
    end
    local outside = asksq(node.sq, 'isOutside') ~= false
    local detour = node.steps / math.max(d, 1)
    local score = 3 * away + 2 * open / 49 + 2 * math.min(ahead / 15, 1) + (outside and 1 or -2)
        - math.max(detour - 1.5, 0)
    return score, { dist = d, away = away, open = open, ahead = ahead, outside = outside }
end

local function awayFrom(zeds)
    -- Away from the zombies, nearer ones weigh more.
    local ax, ay = 0, 0
    for i = 1, #zeds do
        local z = zeds[i]
        local d = math.max(z.dist, 0.5)
        ax = ax - (z.dx / d) / d
        ay = ay - (z.dy / d) / d
    end
    local len = math.sqrt(ax * ax + ay * ay)
    if len == 0 then return 0, 0 end
    return ax / len, ay / len
end

--- The old pick, for when the search finds nothing: the first free square in a straight line away.
local function straightFleeSquare(player, ax, ay, tried)
    local base = (ax == 0 and ay == 0) and ZombRandFloat(0, 2 * math.pi) or math.atan2(ay, ax)
    local cell = getCell()
    local px, py, pz = player:getX(), player:getY(), math.floor(player:getZ())
    for _, off in ipairs({ 0, 0.5, -0.5, 1.0, -1.0, 1.5, -1.5 }) do
        local angle = base + off
        for d = FLEE_MAX_DIST, FLEE_MIN_DIST, -1 do
            local x = math.floor(px + math.cos(angle) * d)
            local y = math.floor(py + math.sin(angle) * d)
            if not tried[x .. ',' .. y] then
                local sq = cell:getGridSquare(x, y, pz)
                if walkable(sq) then return sq end
            end
        end
    end
    return nil
end

local function pickFleeSquare(player, zeds, tried)
    local ax, ay = awayFrom(zeds)
    local px, py = player:getX(), player:getY()
    local seen = reachable(player)
    local best, bestKey, bestScore, bestInfo
    for key, node in pairs(seen or {}) do
        if not tried[key] then
            local dx, dy = node.x + 0.5 - px, node.y + 0.5 - py
            local d2 = dx * dx + dy * dy
            if d2 >= FLEE_MIN_DIST * FLEE_MIN_DIST and d2 <= FLEE_MAX_DIST * FLEE_MAX_DIST then
                local score, info = fleeScore(node, px, py, ax, ay, seen)
                if info.away > -0.2 and (not bestScore or score > bestScore or (score == bestScore and key < bestKey)) then
                    best, bestKey, bestScore, bestInfo = node, key, score, info
                end
            end
        end
    end
    if best then
        log(string.format('flee: to %d,%d: %.1f tiles, %s, open %d/49, room past it %d, score %.2f', best.x, best.y,
            bestInfo.dist, bestInfo.outside and 'outdoors' or 'indoors', bestInfo.open, bestInfo.ahead, bestScore))
        return best.sq
    end
    local sq = straightFleeSquare(player, ax, ay, tried)
    if sq then log('flee: no reachable square found; running straight away') end
    return sq
end

local function markTried(tried, sq)
    local x, y = sq:getX(), sq:getY()
    for ox = -FLEE_TRIED_RADIUS, FLEE_TRIED_RADIUS do
        for oy = -FLEE_TRIED_RADIUS, FLEE_TRIED_RADIUS do tried[(x + ox) .. ',' .. (y + oy)] = true end
    end
end

local function fleeWalk(run, player, now)
    local zeds = zombiesNear(player, FLEE_SAFE_RADIUS)
    local sq = pickFleeSquare(player, zeds, run.tried)
    if not sq then return false end
    markTried(run.tried, sq)
    run.target = sq
    run.tries = run.tries + 1
    run.bestDist, run.progressAt = nil, now
    run.walk = ISWalkToTimedAction:new(player, sq)
    ISTimedActionQueue.add(run.walk)
    return true
end

function flee.start(run, player, now)
    run.tried, run.tries = {}, 0
    if #zombiesNear(player, FLEE_SAFE_RADIUS) == 0 then
        return 'done', 'no zombie within 20'
    end
    if not fleeWalk(run, player, now) then
        return 'failed', 'no free square 10-15 tiles away'
    end
end

function flee.update(run, player, now)
    pcall(function() player:setRunning(true) end)
    if #zombiesNear(player, FLEE_SAFE_RADIUS) == 0 then
        return 'done', 'no zombie within 20'
    end
    if queued(run.walk) then
        -- Stuck: no step nearer the target for a while (a wall, the water, a dead end).
        local d = distTo(player, run.target)
        if not run.bestDist or d < run.bestDist - 0.5 then
            run.bestDist, run.progressAt = d, now
            return nil
        end
        if now and run.progressAt and now - run.progressAt >= FLEE_STUCK_MS then
            log(string.format('flee: stuck %.1f tiles from %d,%d; trying another way', d, run.target:getX(),
                run.target:getY()))
            ISTimedActionQueue.clear(player)
            if run.tries >= FLEE_MAX_TRIES or not fleeWalk(run, player, now) then
                return 'failed', 'stuck, and no other way away from the zombies'
            end
        end
        return nil
    end
    if run.target and distTo(player, run.target) <= 2 then
        return 'done', 'arrived'
    end
    -- The walk ended without arriving: the path failed. Try another square.
    if run.tries >= FLEE_MAX_TRIES or not fleeWalk(run, player, now) then
        return 'failed', 'no path away from the zombies'
    end
end

function flee.stop(run, player)
    pcall(function() player:setRunning(false) end)
end

----------------------------------------------------------------------------------------------
-- fight: use a weapon on the nearest zombie, trying the kinds in Skills.WEAPON_ORDER in turn.
--   firearm: equip a gun that can fire or be reloaded, aim at the nearest zombie and shoot;
--            rack or reload with the game's own actions when it is empty.
--   melee:   equip the best melee weapon; walk up to the nearest zombie (the game's own
--            ISWalkToTimedAction) until it is in the weapon's reach, then face it and swing.
-- A kind that cannot be used, or stops being usable (out of ammo), hands over to the next kind.
-- Zombies on the ground get the melee weapon, or the foot when there is none.
-- Ends: no zombie within Skills.FIGHT_RANGE, or 20 s. Fails when a standing zombie
-- is the next to fight and no kind has a usable weapon.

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

local function isFirearm(item)
    local ok, yes = pcall(function()
        return instanceof(item, 'HandWeapon') and item:isAimedFirearm() and not item:isBroken()
    end)
    return ok and yes
end

-- The game swings and shoots through CombatManager.attackCollisionCheck, which calls the
-- player's BallisticsController. When that is null the NullPointerException is thrown from the
-- animation update, outside Lua: no pcall catches it and the game drops to the main menu
-- (tsk_4). So never attack without one: ask for it, let the game make it (updateBallistics),
-- and give up on the attack if it is still missing.
local function ballisticsReady(player)
    local ok, bc = pcall(function() return player:getBallisticsController() end)
    if ok and bc ~= nil then return true end
    pcall(function() player:updateBallistics() end)
    ok, bc = pcall(function() return player:getBallisticsController() end)
    return ok and bc ~= nil
end
Skills.ballisticsReady = ballisticsReady

--- Anything in the player's action queue (equip, reload, rack), or an action still playing.
local function busy(player)
    local ok, q = pcall(ISTimedActionQueue.getTimedActionQueue, player)
    if ok and q and q.queue and #q.queue > 0 then return true end
    local ok2, doing = pcall(ISTimedActionQueue.isPlayerDoingAction, player)
    return ok2 and doing == true
end

local function equip(run, player, item)
    transferIfNeeded(player, item)
    run.equip = ISEquipWeaponAction:new(player, item, 50, true, item:isTwoHandWeapon())
    ISTimedActionQueue.add(run.equip)
    log('fight: equipping ' .. item:getDisplayName())
end

--- Raise the gun and keep it raised. Every frame the game sets isAiming from the aim key
--- (IsoPlayer.updateInternal2: setIsAiming(inputState.isAiming)), so a setIsAiming(true) from
--- Lua lasted until the next frame: the aiming delay was reset each frame and never ran down
--- (tsk_17: "aiming delay 25.0" before every shot), and the gun went up and down, playing its
--- raise and lower sounds. The game's own aim toggle (CharacterInputComponent forceAim) holds
--- the aim key down for it, as when a person toggles aim on.
local function holdAim(run, player)
    if not run.forceAim then
        run.forceAim = true
        local ok = pcall(function() player:setForceAim(true) end)
        if not ok and not run.forceAimLogged then
            run.forceAimLogged = true
            log('fight: cannot hold aim with the game\'s aim toggle (setForceAim failed)')
        end
    end
    player:setIsAiming(true)
end

local function stopAiming(run, player)
    run.aimSince = nil
    if run.forceAim then
        run.forceAim = nil
        pcall(function() player:setForceAim(false) end)
    end
    pcall(function() player:setIsAiming(false) end)
end

-- While a gun is raised the game turns the player toward the mouse every frame
-- (IsoGameCharacter.update -> IsoPlayer.setAngleFromAim, which reads AimingReticle, which is the
-- mouse with keyboard and mouse), so faceThisObject was undone and shots went where the mouse
-- happened to be (tsk_17: "facing off by 71 deg" right after a shot fired at 0 deg). fight puts
-- the mouse on the zombie the way a person would: on its chest. The game reads the mouse at the
-- aim's height (getAimOriginPosZ: chest height), so a point drawn at that height turns the
-- player straight at the zombie.
local CHEST_HEIGHT = 0.495          -- IsoGameCharacter.getChestHeight
local MOUSE_STUCK_MS = 500          -- the mouse not where it was put for this long: say so once
local MOUSE_SLACK_PX = 3

local function aimHeight(player)
    local ok, h = pcall(function() return player:getAimOriginPosZ() end)
    if ok and type(h) == 'number' then return h end
    return player:getZ() + CHEST_HEIGHT
end

local function playerNum(player)
    local ok, n = pcall(function() return player:getPlayerNum() end)
    if ok and type(n) == 'number' then return n end
    return 0
end

--- Put the mouse on the zombie. Returns false when the game gives no way to.
local function pointMouseAt(run, player, zombie, now)
    if not (isoToScreenX and isoToScreenY and setMouseXY and getMouseX and getMouseY) then return false end
    local ok, err = pcall(function()
        -- Did the last move take? A game window without focus may not let the mouse be moved.
        local want = run.mouseWant
        if want then
            local dx, dy = getMouseX() - want.x, getMouseY() - want.y
            if math.abs(dx) > MOUSE_SLACK_PX or math.abs(dy) > MOUSE_SLACK_PX then
                run.mouseStuckSince = run.mouseStuckSince or now
                if now - run.mouseStuckSince >= MOUSE_STUCK_MS and not run.mouseStuckLogged then
                    run.mouseStuckLogged = true
                    log(string.format('fight: the mouse stays at %d,%d, not on the zombie at %d,%d: '
                        .. 'the game window may not have focus, and shots go where the mouse is',
                        getMouseX(), getMouseY(), want.x, want.y))
                end
            else
                run.mouseStuckSince = nil
            end
        end
        local pn, h = playerNum(player), aimHeight(player)
        local x = math.floor(isoToScreenX(pn, zombie:getX(), zombie:getY(), h) + 0.5)
        local y = math.floor(isoToScreenY(pn, zombie:getX(), zombie:getY(), h) + 0.5)
        if not want or want.x ~= x or want.y ~= y then setMouseXY(x, y) end
        run.mouseWant = { x = x, y = y }
    end)
    if not ok and not run.mouseErrorLogged then
        run.mouseErrorLogged = true
        log('fight: cannot put the mouse on the zombie: ' .. tostring(err))
    end
    return ok
end

--- Tiles between where the mouse points (at the aim's height) and the zombie, or nil.
local function mouseMiss(player, zombie)
    if not (screenToIsoX and screenToIsoY and getMouseX and getMouseY) then return nil end
    local ok, d = pcall(function()
        local pn, h = playerNum(player), aimHeight(player)
        local mx, my = getMouseX(), getMouseY()
        local dx = screenToIsoX(pn, mx, my, h) - zombie:getX()
        local dy = screenToIsoY(pn, mx, my, h) - zombie:getY()
        return math.sqrt(dx * dx + dy * dy)
    end)
    if ok and type(d) == 'number' then return d end
    return nil
end

-- While the player aims, the game pans the camera toward the mouse cursor when the option
-- "Pan Camera While Aiming" is on (PlayerCamera.update reads IsoPlayer.isAiming,
-- Core.getOptionPanCameraWhileAiming and Mouse.getXA/getYA). fight aims with the mouse left
-- wherever the person put it, often outside the game window, so the view ran off (tsk_7).
-- fight turns the option off while it runs and puts the person's own setting back at the end.
-- Only the setting in memory changes; nothing is written to options.ini.
--
-- The end of a fight is not the end of aiming: IsoGameCharacter.isAiming() stays true while
-- the swing animation plays (isPerformingHostileAnimation), whatever setIsAiming(false) says.
-- A fight often ends on the hit, mid-swing; putting the option back then panned the view to
-- the mouse for the rest of the swing and back (tsk_8). So the setting goes back only once
-- the player has stopped aiming, checked every tick, or after CAMERA_RELEASE_MAX_MS.
local CAMERA_RELEASE_MAX_MS = 5000
local cameraSetting = nil  -- the person's setting while fight holds the camera, else nil
local releaseSince = nil   -- when the fight that held it ended, while waiting to put it back
local function holdCamera()
    releaseSince = nil
    if cameraSetting ~= nil then return end
    local ok, on = pcall(function() return getCore():getOptionPanCameraWhileAiming() end)
    if not ok then return end
    cameraSetting = on == true
    if cameraSetting then
        pcall(function() getCore():setOptionPanCameraWhileAiming(false) end)
    end
end
--- Put the person's setting back now.
local function restoreCamera()
    if cameraSetting == nil then return end
    if cameraSetting then
        pcall(function() getCore():setOptionPanCameraWhileAiming(true) end)
    end
    cameraSetting, releaseSince = nil, nil
end
Skills.restoreCamera = restoreCamera
--- Every tick: once a fight has ended, put the setting back when the player no longer aims.
local function settleCamera(player, now)
    if cameraSetting == nil or releaseSince == nil then return end
    local ok, aiming = pcall(function() return player:isAiming() end)
    local waited = now - releaseSince
    if ok and aiming == true and waited < CAMERA_RELEASE_MAX_MS then return end
    restoreCamera()
    log(string.format('camera: pan-while-aiming setting put back %d ms after the fight ended (%s)',
        waited, (ok and aiming == true) and 'still aiming' or 'player stopped aiming'))
end
Skills.settleCamera = settleCamera
--- A fight ended: put the setting back as soon as the player stops aiming.
local function releaseCamera(player, now)
    if cameraSetting == nil then return end
    releaseSince = now
    settleCamera(player, now)
end

--- Degrees between where the player faces and where the zombie is (0 = straight at it), or nil.
--- While aiming, the game turns the player toward the mouse reticle every frame
--- (IsoPlayer.updateInternal2 sets the forward direction from getAimVector), which can undo
--- faceThisObject; this number shows in console.txt whether a shot was pointed at the zombie.
local function aimError(player, zombie)
    local ok, deg = pcall(function()
        local f = player:getForwardDirection()
        local want = math.atan2(zombie:getY() - player:getY(), zombie:getX() - player:getX())
        local a = want - math.atan2(f:getY(), f:getX())
        while a > math.pi do a = a - 2 * math.pi end
        while a < -math.pi do a = a + 2 * math.pi end
        return math.abs(a) * 180 / math.pi
    end)
    if ok and type(deg) == 'number' then return deg end
    return nil
end
Skills.aimError = aimError

local function aimText(deg)
    if not deg then return 'facing unknown' end
    return string.format('facing off by %d deg', math.floor(deg + 0.5))
end

--- Degrees between where the gun points and the zombie, or nil. The shot leaves the gun model's
--- muzzle (BallisticsController.calculateMuzzlePosition), which follows the animated body and
--- its upper-body twist (IsoGameCharacter.getLookAngleRadians), not the forward direction that
--- faceThisObject sets at once: the body turns over a few ticks. tsk_15: shots fired the tick
--- the player was turned all missed.
local function gunAimError(player, zombie)
    local ok, deg = pcall(function()
        local look = player:getLookAngleRadians()
        if type(look) ~= 'number' then return nil end
        local want = math.atan2(zombie:getY() - player:getY(), zombie:getX() - player:getX())
        local a = want - look
        while a > math.pi do a = a - 2 * math.pi end
        while a < -math.pi do a = a + 2 * math.pi end
        return math.abs(a) * 180 / math.pi
    end)
    if ok and type(deg) == 'number' then return deg end
    return nil
end
Skills.gunAimError = gunAimError

--- The player's aiming delay: it starts at the gun's aiming time when aiming starts, goes back up
--- after each shot, and counts down while the player holds aim. Each point of it is a point off
--- the hit chance (CombatManager.calculateHitChanceData, getAimDelayPenalty). nil if unreadable.
local function aimingDelay(player)
    local ok, d = pcall(function() return player:getAimingDelay() end)
    if ok and type(d) == 'number' then return d end
    return nil
end

--- Why the aim is not settled for a shot at `nearest`, or nil when it is: the gun points within
--- FIGHT_AIM_MISS tiles of the zombie and the aiming delay has run out. What the game does not
--- say is passed.
local function aimNotSettled(player, nearest)
    local deg = gunAimError(player, nearest.zombie)
    if deg then
        local miss = nearest.dist * math.sin(math.min(deg, 90) * math.pi / 180)
        if miss > FIGHT_AIM_MISS then
            return string.format('the gun points %.2f tiles beside the zombie (%d deg)', miss, math.floor(deg + 0.5))
        end
    end
    local delay = aimingDelay(player)
    if delay and delay > 0 then return string.format('aiming delay %.1f', delay) end
    return nil
end

--- ', gun off by N deg, aiming delay D, vertical aim V deg' for what the game says; '' for none.
local function gunAimText(player, zombie)
    local parts = {}
    local deg = gunAimError(player, zombie)
    if deg then parts[#parts + 1] = string.format('gun off by %d deg', math.floor(deg + 0.5)) end
    local miss = mouseMiss(player, zombie)
    if miss then parts[#parts + 1] = string.format('mouse %.2f tiles off', miss) end
    local delay = aimingDelay(player)
    if delay then parts[#parts + 1] = string.format('aiming delay %.1f', delay) end
    local ok, v = pcall(function() return player:getCurrentVerticalAimAngle() end)
    if ok and type(v) == 'number' then parts[#parts + 1] = string.format('vertical aim %d deg', math.floor(v + 0.5)) end
    if #parts == 0 then return '' end
    return ', ' .. table.concat(parts, ', ')
end

local GROUND = {}   -- attacks on a zombie on the ground; filled in below
local WEAPONS = {}

-- firearm -----------------------------------------------------------------------------------

local FIRE = {}
WEAPONS.firearm = FIRE

--- Loose rounds in the inventory (bags included) of the ammo this gun takes.
local function looseRounds(player, gun)
    local ok, n = pcall(function()
        return player:getInventory():getItemCountRecurse(gun:getAmmoType():getItemKey())
    end)
    return (ok and n) or 0
end

--- What the gun needs before it fires: 'ready', 'rack', 'reload', or nil when it cannot be made
--- to fire with what the player carries. Same checks as the game's reload code
--- (ISReloadWeaponAction.canShoot / canRack / BeginAutomaticReload).
local function gunState(player, gun)
    if ISReloadWeaponAction.canShoot(player, gun) then return 'ready' end
    if ISReloadWeaponAction.canRack(gun) then return 'rack' end
    if gun:isJammed() then return nil end
    if gun:getMagazineType() then
        local mag = gun:getBestMagazine(player)
        if mag and mag:getCurrentAmmoCount() > 0 then return 'reload' end
        if (mag or gun:isContainsClip()) and looseRounds(player, gun) > 0 then return 'reload' end
        return nil
    end
    if gun:getAmmoType() and gun:getCurrentAmmoCount() < gun:getMaxAmmo()
        and looseRounds(player, gun) > 0 then
        return 'reload'
    end
    return nil
end
Skills.gunState = gunState

local function safeGunState(player, gun)
    local ok, state = pcall(gunState, player, gun)
    if ok then return state end
    return nil
end

local STATE_RANK = { ready = 3, rack = 2, reload = 1 }

--- The gun to use: the one in hand if it can be made to fire, else the readiest one carried.
function FIRE.pick(player)
    local held = player:getPrimaryHandItem()
    if held and isFirearm(held) and safeGunState(player, held) then return held end
    local guns = player:getInventory():getAllEvalRecurse(isFirearm)
    local best, bestRank = nil, 0
    for i = 0, guns:size() - 1 do
        local gun = guns:get(i)
        local rank = STATE_RANK[safeGunState(player, gun)] or 0
        if rank > bestRank then best, bestRank = gun, rank end
    end
    if best then return best end
    return nil, 'no gun with ammo'
end

--- Rounds the gun holds: in the tube or magazine plus one in the chamber. nil if unreadable.
local function rounds(gun)
    local ok, n = pcall(function()
        local c = gun:getCurrentAmmoCount()
        if gun:haveChamber() and gun:isRoundChambered() then c = c + 1 end
        return c
    end)
    if ok and type(n) == 'number' then return n end
    return nil
end
Skills.rounds = rounds

local function roundsText(n)
    if n == nil then return '?' end
    return tostring(n)
end

-- How long after asking for a shot to wait for the game to fire it before saying it did not.
local FIGHT_SHOT_CHECK_MS = 1500

--- A shot asked for (AttemptAttack) that the game has not fired: after FIGHT_SHOT_CHECK_MS
--- (or at once with `force`), log that it did not go off and what the player was doing.
local function checkPendingShot(run, player, now, force)
    local p = run.pendingShot
    if not p then return end
    if run.shots > p.shotsBefore then run.pendingShot = nil; return end
    if not force and now - p.at < FIGHT_SHOT_CHECK_MS then return end
    run.pendingShot = nil
    local function flag(f)
        local ok, v = pcall(f)
        if not ok then return '?' end
        return tostring(v)
    end
    log(string.format('fight: try %d did not fire (attackStarted=%s, attacking=%s, aiming=%s, shove=%s, '
        .. 'canShoot=%s, rounds %s)', p.try,
        flag(function() return player:isAttackStarted() end),
        flag(function() return player:isAttacking() end),
        flag(function() return player:isAiming() end),
        flag(function() return player:isDoShove() end),
        flag(function() return ISReloadWeaponAction.canShoot(player, run.gun) end),
        roundsText(rounds(run.gun))))
end

--- Why the game would not take an attack now, or nil when it would. The same checks the game
--- makes before an attack button press becomes an attack: IsoPlayer's input loop (CanAttack,
--- getRecoilDelay and getMeleeDelay at 0) and CombatManager.pressedAttack (not already
--- attacking, isWeaponReady). A check the game does not have is passed.
local function attackBlocker(player)
    local function is(f)
        local ok, v = pcall(f)
        if not ok then return nil end
        return v
    end
    if is(function() return player:isAttackStarted() end) == true then return 'an attack is still going on' end
    if is(function() return player:CanAttack() end) == false then return 'the game says the player cannot attack yet' end
    local recoil = is(function() return player:getRecoilDelay() end)
    if type(recoil) == 'number' and recoil > 0 then return 'recoil' end
    local melee = is(function() return player:getMeleeDelay() end)
    if type(melee) == 'number' and melee > 0 then return 'shove delay' end
    if is(function() return player:isWeaponReady() end) == false then return 'the gun is not ready in hand' end
    return nil
end
Skills.attackBlocker = attackBlocker

--- The gun's minimum range: a target closer than this is shoved, not shot. nil if unreadable.
local function gunMinRange(gun)
    local ok, r = pcall(function() return gun:getMinRange() end)
    if ok and type(r) == 'number' then return r end
    return nil
end

--- Attack the way the attack button does: IsoLivingCharacter.AttemptAttack works out the attack
--- (CombatManager.calculateAttackVars: shove when the target is too close), then calls the
--- game's attack hook (ISReloadWeaponAction.attackHook), which plays the shot only for a shot.
local function attemptAttack(run, player)
    local ok, err = pcall(function() player:AttemptAttack(0) end)
    if not ok and not run.shotErrorLogged then
        run.shotErrorLogged = true
        log('fight: attack failed: ' .. tostring(err))
    end
end

--- Why the game would not take the shove button now, or nil when it would: the checks IsoPlayer's
--- input loop makes before a shove (no attack animation playing, no shove delay) and the attack
--- hook's (no attack already started). A check the game does not have is passed.
local function shoveBlocker(player)
    local function is(f)
        local ok, v = pcall(f)
        if not ok then return nil end
        return v
    end
    if is(function() return player:isAttackStarted() end) == true then return 'an attack is still going on' end
    if is(function() return player:isPerformingAttackAnimation() end) == true then return 'an attack is still playing' end
    local melee = is(function() return player:getMeleeDelay() end)
    if type(melee) == 'number' and melee > 0 then return 'shove delay' end
    return nil
end
Skills.shoveBlocker = shoveBlocker

--- Shove a standing zombie that has come near, with the gun in hand. Returns true when fight is
--- busy with the shove (asked for it, or waiting to), false to go on with the gun.
--- The shove button's own call (IsoPlayer's input loop: setDoShove(true), then AttemptAttack):
--- CombatManager.calculateAttackVars keeps doShove and swaps the gun for bare hands, and the
--- attack hook (ISReloadWeaponAction.attackHook) takes the melee branch for a shove, so no shot,
--- no shot sound and no round. stomp has made the same call with a gun in hand since tsk_15.
local function shoveIfNear(run, player, now, nearest)
    local z = nearest.zombie
    run.shoved = run.shoved or {}
    local rec = run.shoved[z]
    if rec and nearest.dist > FIGHT_SHOVE_RESET then run.shoved[z] = nil; rec = nil end
    if nearest.down or nearest.dist > FIGHT_SHOVE_DIST then return false end
    rec = rec or { n = 0 }
    if rec.n >= FIGHT_SHOVES_EACH then return false end
    if rec.ms and now - rec.ms < FIGHT_SHOVE_GAP_MS then return false end
    local notYet = shoveBlocker(player)
    if notYet then
        if run.shoveWaitingFor ~= notYet then
            run.shoveWaitingFor = notYet
            log('fight: waiting to shove: ' .. notYet)
        end
        return true
    end
    run.shoveWaitingFor = nil
    rec.n, rec.ms = rec.n + 1, now
    run.shoved[z] = rec
    run.shoves = (run.shoves or 0) + 1
    log(string.format('fight: shoving a zombie %.1f tiles away with %s (shove %d on it)',
        nearest.dist, run.gun:getDisplayName(), rec.n))
    player:faceThisObject(z)
    local ok, err = pcall(function()
        player:setDoShove(true)
        player:AttemptAttack(0)
    end)
    if not ok and not run.shoveErrorLogged then
        run.shoveErrorLogged = true
        log('fight: shove failed: ' .. tostring(err))
    end
    -- The game put isDoShove back from its own choice; a shot after this must not be a shove.
    pcall(function() player:setDoShove(false) end)
    return true
end

function FIRE.begin(run, player, gun)
    run.gun, run.aimSince, run.lastShotMs, run.reloads = gun, nil, nil, 0
    run.tries, run.shots, run.hits = run.tries or 0, run.shots or 0, run.hits or 0
    run.roundsAtStart = rounds(gun)
    log('fight: ' .. gun:getDisplayName() .. ' holds ' .. roundsText(run.roundsAtStart) .. ' rounds')
    if player:getPrimaryHandItem() ~= gun then equip(run, player, gun) end
end

function FIRE.update(run, player, now, nearest)
    local gun = run.gun
    checkPendingShot(run, player, now, false)
    -- A walk left from going after a zombie on the ground (GROUND) would hold up the gun.
    if queued(run.walk) then ISTimedActionQueue.clear(player) end
    run.walk, run.walkTo = nil, nil
    if player:getPrimaryHandItem() ~= gun then
        -- Put away for a zombie on the ground (GROUND): take it out again, twice at most in a row.
        run.gunEquips = (run.gunEquips or 0) + 1
        if run.gunEquips > FIGHT_MAX_EQUIPS then return 'next', 'could not get the gun in hand' end
        equip(run, player, gun)
        return nil
    end
    run.gunEquips = 0
    if busy(player) then
        -- Reloading or racking: those actions want the gun lowered.
        if run.aimSince then stopAiming(run, player) end
        return nil
    end
    if player:isAttacking() then return nil end
    -- A pump or bolt gun gets its rack from the game once the shot ends (OnPlayerAttackFinished):
    -- give that a moment to be queued instead of racking twice.
    if run.lastShotMs and now - run.lastShotMs < FIGHT_AFTER_SHOT_MS then return nil end
    local state = safeGunState(player, gun)
    if state == 'rack' or state == 'reload' then
        -- tsk_15: a rack asked for while the shot animation still played was gone the next tick,
        -- four times in four ticks, and the gun (8 rounds, likely jammed) was given up. Lower the
        -- gun, wait for the shot to end, and ask for the same thing again only after
        -- FIGHT_RELOAD_RETRY_MS, so four tries take seconds, not ticks.
        stopAiming(run, player)
        -- A rack or reload with a zombie at arm's length gets the player bitten: shove it first.
        if shoveIfNear(run, player, now, nearest) then return nil end
        local stillAiming = false
        pcall(function() stillAiming = player:isAiming() == true end)
        if stillAiming then
            run.lowerSince = run.lowerSince or now
            if now - run.lowerSince < FIGHT_RELOAD_RETRY_MS then return nil end
        end
        run.lowerSince = nil
        if run.lastGunFix and run.lastGunFix.state == state and now - run.lastGunFix.ms < FIGHT_RELOAD_RETRY_MS then
            return nil
        end
        if run.reloads >= FIGHT_MAX_RELOADS then
            return 'next', 'the gun still cannot fire after reloading'
        end
        run.reloads = run.reloads + 1
        run.lastGunFix = { state = state, ms = now }
        if state == 'rack' then
            log('fight: racking ' .. gun:getDisplayName())
            ISTimedActionQueue.add(ISRackFirearm:new(player, gun))
        else
            log('fight: reloading ' .. gun:getDisplayName())
            ISReloadWeaponAction.BeginAutomaticReload(player, gun)
            if not busy(player) then return 'next', 'the gun could not be reloaded' end
        end
        return nil
    end
    if state ~= 'ready' then return 'next', 'the gun is out of ammo' end

    player:faceThisObject(nearest.zombie)
    holdAim(run, player)
    pointMouseAt(run, player, nearest.zombie, now)
    if not run.aimSince then
        run.aimSince = now
        log(string.format('fight: aiming %s at a zombie %.1f tiles away', gun:getDisplayName(), nearest.dist))
    end
    -- A standing zombie this near is shoved off before anything else: inside the gun's minimum
    -- range a shot is a shove anyway, and a miss or a rack lets it bite (Jack, cnv_23 msg_61).
    if shoveIfNear(run, player, now, nearest) then
        run.settleSince, run.settleLogged = nil, nil
        return nil
    end
    -- Shots fly at standing height and miss a zombie on the ground (tsk_12: 16 shots, no hit).
    -- Only zombies on the ground are left: hold fire until one stands or a standing one comes.
    if nearest.down then
        if run.holdingFire ~= nearest.zombie then
            run.holdingFire = nearest.zombie
            log(string.format('fight: holding fire: the zombie %.1f tiles away is on the ground', nearest.dist))
        end
        return nil
    end
    run.holdingFire = nil
    -- The gun's pitch is set from the mouse reticle when the person aims (IsoPlayer.setAngleFromAim:
    -- setTargetVerticalAimAngle); fight never moves the mouse, so the pitch was whatever the mouse
    -- last gave. A standing zombie is at the gun's height: aim level.
    pcall(function() player:setTargetVerticalAimAngle(0) end)
    local range = Skills.FIGHT_RANGE
    local ok, r = pcall(function() return gun:getMaxRange(player) end)
    if ok and r then range = r end
    if nearest.dist > range then return nil end
    if now - run.aimSince < FIGHT_AIM_MS then return nil end
    if run.lastShotMs and now - run.lastShotMs < FIGHT_SHOT_MS then return nil end
    if not ballisticsReady(player) then
        if now - run.aimSince >= FIGHT_BALLISTICS_WAIT_MS then
            return 'next', 'cannot shoot: player has no ballistics controller'
        end
        if not run.ballisticsWaitLogged then
            run.ballisticsWaitLogged = true
            log('fight: waiting for the ballistics controller before shooting')
        end
        return nil
    end
    run.ballisticsWaitLogged = nil
    -- The game only takes the attack button when the player can attack right now (IsoPlayer's
    -- input loop: CanAttack, no recoil or melee delay; CombatManager.pressedAttack: the gun
    -- model ready). Asking any other time played the shot's sound with no shot (tsk_11).
    local notYet = attackBlocker(player)
    if notYet then
        if run.waitingFor ~= notYet then
            run.waitingFor = notYet
            log('fight: waiting to shoot: ' .. notYet)
        end
        return nil
    end
    run.waitingFor = nil
    -- A person holds aim until the reticle closes: wait for the gun to point at the zombie and the
    -- aiming delay to run out, FIGHT_SETTLE_MAX_MS at most, then shoot anyway.
    local unsettled = aimNotSettled(player, nearest)
    if unsettled then
        run.settleSince = run.settleSince or now
        if now - run.settleSince < FIGHT_SETTLE_MAX_MS then
            if not run.settleLogged then
                run.settleLogged = true
                log('fight: holding aim: ' .. unsettled)
            end
            return nil
        end
        log(string.format('fight: shooting after %.1f s of aim: %s', (now - run.settleSince) / 1000, unsettled))
    end
    run.settleSince, run.settleLogged = nil, nil
    run.lastShotMs = now
    run.reloads, run.lastGunFix = 0, nil
    -- A try still unanswered is reported before the next one starts.
    checkPendingShot(run, player, now, true)
    player:faceThisObject(nearest.zombie)
    run.tries = run.tries + 1
    run.target = nearest.zombie
    local minRange = gunMinRange(gun)
    if minRange and nearest.dist < minRange then
        -- CombatManager.calculateAttackVars turns an attack on a target this close into a shove.
        log(string.format('fight: try %d: zombie %.1f tiles away is inside %s\'s %.2f-tile minimum range: '
            .. 'the game shoves it instead of shooting', run.tries, nearest.dist, gun:getDisplayName(), minRange))
    else
        run.pendingShot = { at = now, try = run.tries, shotsBefore = run.shots }
        log(string.format('fight: try %d: firing %s at a zombie %.1f tiles away, %s, %s rounds%s',
            run.tries, gun:getDisplayName(), nearest.dist, aimText(aimError(player, nearest.zombie)),
            roundsText(rounds(gun)), gunAimText(player, nearest.zombie)))
    end
    pcall(function() player:setDoShove(false) end)   -- a stomp's shove flag must not turn this into a shove
    attemptAttack(run, player)
end

-- melee -------------------------------------------------------------------------------------

local MELEE = {}
WEAPONS.melee = MELEE

local function bestMelee(player)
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

--- The melee weapon to use: the best one carried, or the one in hand when it is as good.
function MELEE.pick(player)
    local best, bestScore = bestMelee(player)
    local held = player:getPrimaryHandItem()
    if held and isMeleeWeapon(held) and weaponScore(held) >= bestScore then return held end
    if best then return best end
    return nil, 'no melee weapon'
end

function MELEE.begin(run, player, item)
    run.lastSwingMs = nil
    run.walk, run.walkTo = nil, nil
    stopAiming(run, player)
    if player:getPrimaryHandItem() ~= item then equip(run, player, item) end
end

--- Can the player walk to an exact point, not just a square (ISPathFindAction.pathToLocationF)?
local function canWalkToPoint()
    return ISPathFindAction ~= nil and ISPathFindAction.pathToLocationF ~= nil
end

local FIGHT_REWALK_EXACT = 0.3   -- re-path a walk to an exact point when the zombie moved this far

--- Walk toward the zombie with the game's own walk action: to its square, or with `exact` to
-- the point it lies on (needed to get within a stomp's reach). A walk still going on is kept
-- unless the zombie has moved from where it was headed; then it is re-pathed.
local function walkToward(run, player, nearest, now, exact, point)
    local z = nearest.zombie
    local zx, zy = z:getX(), z:getY()
    if point then zx, zy = point.x, point.y end
    exact = exact and canWalkToPoint()
    if queued(run.walk) and run.walkTo then
        local dx, dy = zx - run.walkTo.x, zy - run.walkTo.y
        local keep = exact and FIGHT_REWALK_EXACT or FIGHT_REWALK_DIST
        if dx * dx + dy * dy < keep * keep then return end
        ISTimedActionQueue.clear(player)
    end
    local sq = getCell():getGridSquare(math.floor(zx), math.floor(zy), math.floor(z:getZ()))
    if not sq then return end
    -- A walk is a timed action with stopOnAim (ISBaseTimedAction): the game drops it at once while
    -- the player aims. A stomp or swing leaves the player aiming, so every walk after the first
    -- stomp was dropped the moment it was asked for and the player stood still (tsk_15).
    stopAiming(run, player)
    if exact then
        run.walk = ISPathFindAction:pathToLocationF(player, zx, zy, z:getZ())
    else
        run.walk = ISWalkToTimedAction:new(player, sq)
    end
    run.walkTo = { x = zx, y = zy }
    ISTimedActionQueue.add(run.walk)
    -- While the swing or stomp animation still plays the game keeps dropping it: it is asked
    -- again every tick, and logged again only for a new spot or after FIGHT_WALK_LOG_MS.
    local last = run.walkLog
    local key = math.floor(zx) .. ',' .. math.floor(zy)
    if not last or last.key ~= key or now - last.ms >= FIGHT_WALK_LOG_MS then
        run.walkLog = { key = key, ms = now }
        log(string.format('fight: walking up to a zombie %.1f tiles away', nearest.dist))
    end
end

local function stopWalking(run, player)
    if queued(run.walk) then ISTimedActionQueue.clear(player) end
    run.walk, run.walkTo = nil, nil
end

--- Should the swing at this standing zombie wait? While a zombie on the ground lies nearer, inside
--- reach and in the swing's arc, the game's swing goes to the floor and hits that one instead
--- (CombatManager.isProneTargetBetter, or the standing one not yet hittable: tsk_32, a swing at
--- a standing zombie 1.1 tiles away hit the one lying at the player's feet). Wait for the
--- standing one to come nearer than it, FIGHT_HOLD_MS at most per zombie.
local function holdForGround(run, standing, reach, now)
    -- Taken over one on the ground because the game's swing would go to it: no wait.
    if run.proneIgnoredFor == standing.zombie then return false end
    local ground
    for _, zed in ipairs(run.near or {}) do
        if zed.down and zed.dist <= reach + 0.1 and zed.dist <= standing.dist + 0.2
            and dotOf(zed, standing) >= FIGHT_FLOOR_ARC_DOT then
            ground = zed
            break
        end
    end
    if not ground then return false end
    if run.holdFor ~= standing.zombie then
        run.holdFor, run.holdSinceMs = standing.zombie, now
        log(string.format('fight: holding the swing at the standing zombie %.1f tiles away: one on the ground '
            .. '%.1f tiles away is nearer and inside reach, and the game would hit that one', standing.dist, ground.dist))
    end
    return now - run.holdSinceMs < FIGHT_HOLD_MS
end

function MELEE.update(run, player, now, nearest)
    local weapon = player:getPrimaryHandItem()
    -- DoAttack with a gun in hand takes the firearm path (tsk_4): never swing one.
    if weapon and isRangedWeapon(weapon) then return 'next', 'cannot swing: a gun is in hand' end
    local range = 1.0
    if weapon and instanceof(weapon, 'HandWeapon') then
        local ok, r = pcall(function() return weapon:getMaxRange(player) end)
        if ok and r then range = r end
        -- The game's reach is max range times the range mod (IsoGameCharacter.isMeleeAttackRange).
        local okMod, mod = pcall(function() return weapon:getRangeMod(player) end)
        if okMod and type(mod) == 'number' and mod > 0 then range = range * mod end
    end
    -- A standing zombie walks into the swing, so a little past reach is fine. A zombie on the
    -- ground is hit only inside reach, measured to its nearest bone: swings at a crawler from
    -- 1.3-1.5 tiles missed while the standing zombie closed in (tsk_31).
    local reach = nearest.down and (range - FIGHT_GROUND_REACH_MARGIN) or (range + 0.3)
    if nearest.dist > reach then
        walkToward(run, player, nearest, now)   -- out of reach: walk up to it rather than swing at air
        return nil
    end
    stopWalking(run, player)
    player:faceThisObject(nearest.zombie)
    if not nearest.down and holdForGround(run, nearest, range, now) then return nil end
    if (not run.lastSwingMs or now - run.lastSwingMs >= FIGHT_SWING_MS)
        and not player:isAttacking() then
        run.lastSwingMs = now
        if not ballisticsReady(player) then
            return 'next', 'cannot swing: player has no ballistics controller'
        end
        local name = weapon and weapon:getDisplayName() or 'bare hands'
        local minRange = weapon and gunMinRange(weapon) or nil
        if minRange and not nearest.down and nearest.dist < minRange then
            log(string.format('fight: zombie %.1f tiles away is inside %s\'s %.2f-tile minimum range: '
                .. 'the game shoves it', nearest.dist, name, minRange))
        else
            log(string.format('fight: swinging %s at a zombie %.1f tiles away', name, nearest.dist))
        end
        -- The attack button's call (IsoLivingCharacter.AttemptAttack): the game works out the
        -- attack first (CombatManager.calculateAttackVars shoves a standing zombie inside the
        -- weapon's minimum range), then its attack hook swings (ISReloadWeaponAction.attackHook).
        local ok, err = pcall(function()
            player:setIsAiming(true)
            player:setDoShove(false)
            player:AttemptAttack(0)
        end)
        if not ok and not run.swingErrorLogged then
            run.swingErrorLogged = true
            log('fight: attack failed: ' .. tostring(err))
        end
    end
end

-- a zombie on the ground ---------------------------------------------------------------------

--- Crawling and helpless zombies are hit with the best melee weapon carried, or stomped when
--- there is none: never shot (tsk_13). The gun goes back in hand for the next standing zombie.

--- Where to stand for the stomp spot `spot`: beside the zombie on the player's side, or along its
--- facing from its point. Returns { x, y }, or nil when the spot needs a facing the game does
--- not give.
local function stompPoint(z, spot, player)
    if spot.stand then
        local dx, dy = player:getX() - z:getX(), player:getY() - z:getY()
        local len = math.sqrt(dx * dx + dy * dy)
        if len < 0.01 then return { x = z:getX(), y = z:getY() } end
        local s = math.min(spot.stand, len)
        return { x = z:getX() + dx / len * s, y = z:getY() + dy / len * s }
    end
    local ok, fx, fy = pcall(function()
        local f = z:getForwardDirection()
        return f:getX(), f:getY()
    end)
    if not ok or not fx then return nil end
    local len = math.sqrt(fx * fx + fy * fy)
    if len < 0.01 then return nil end
    return { x = z:getX() + fx / len * spot.along, y = z:getY() + fy / len * spot.along }
end

local function nextStompSpot(run, z, player)
    for _ = 1, #STOMP_SPOTS do
        run.stompSpot = run.stompSpot >= #STOMP_SPOTS and 1 or run.stompSpot + 1
        if stompPoint(z, STOMP_SPOTS[run.stompSpot], player) then return end
    end
end

--- Is the last stomp still playing? Waits STOMP_ANIM_MAX_MS at most after it.
local function stompPlaying(run, player, now)
    if player:isAttacking() then return true end
    if not run.lastSwingMs or now - run.lastSwingMs >= STOMP_ANIM_MAX_MS then return false end
    local ok, aiming = pcall(function() return player:isAiming() end)
    return ok and aiming == true
end

local function stomp(run, player, now, nearest)
    local z = nearest.zombie
    if run.stompTarget ~= z then run.stompTarget, run.stompSpot = z, 1 end
    -- Nothing moves until the last stomp has played out: a walk asked for meanwhile is dropped
    -- (stopOnAim) and a stomp does nothing.
    if stompPlaying(run, player, now) then return nil end
    if run.lastSwingMs and now - run.lastSwingMs < FIGHT_SWING_MS then return nil end
    local spot = STOMP_SPOTS[run.stompSpot]
    local point = stompPoint(z, spot, player) or { x = z:getX(), y = z:getY() }
    local dx, dy = point.x - player:getX(), point.y - player:getY()
    local away = math.sqrt(dx * dx + dy * dy)
    local zsq = math.floor(point.x) .. ',' .. math.floor(point.y)
    local psq = math.floor(player:getX()) .. ',' .. math.floor(player:getY())
    -- The foot reaches under 0.6 tiles: walk to the spot. Without a walk to a point, a walk to its
    -- square is all there is, and on its square that walk goes nowhere.
    if away > spot.reach and (canWalkToPoint() or zsq ~= psq) then
        walkToward(run, player, nearest, now, true, point)
        return nil
    end
    stopWalking(run, player)
    player:faceThisObject(z)
    run.lastSwingMs = now
    if not ballisticsReady(player) then return 'next', 'cannot stomp: player has no ballistics controller' end
    log(string.format('fight: stomping a zombie on the ground %.1f tiles away', nearest.dist))
    run.stomps = (run.stomps or 0) + 1
    -- The shove button's call (IsoPlayer: setDoShove, then AttemptAttack): on a zombie on the
    -- ground that near, CombatManager.calculateAttackVars aims at the floor, and a shove at the
    -- floor is a stomp.
    local ok, err = pcall(function()
        player:setIsAiming(true)
        player:setDoShove(true)
        player:AttemptAttack(0)
    end)
    if not ok and not run.stompErrorLogged then
        run.stompErrorLogged = true
        log('fight: stomp failed: ' .. tostring(err))
    end
    -- pressedAttack copies the game's choice into the player at once: aimed at the floor is a
    -- stomp; not is a shove that passes over a zombie on the ground.
    local okFloor, floor = pcall(function() return player:isAimAtFloor() end)
    if ok and okFloor and floor == false then
        run.stompShoves = (run.stompShoves or 0) + 1
        local from = spot.name
        nextStompSpot(run, z, player)
        log(string.format('fight: stomp %d came out as a shove from %s, %.2f tiles off it; next from %s',
            run.stomps, from, away, STOMP_SPOTS[run.stompSpot].name))
    end
    -- The game puts isAiming back to the aim key the next frame anyway; from now on isAiming()
    -- is true only while the stomp plays (stompPlaying).
    pcall(function() player:setIsAiming(false) end)
    return nil
end

function GROUND.update(run, player, now, nearest)
    -- A gun held up for a standing zombie stays up with the aim toggle on: put it down, or the
    -- player stays aiming and every walk and stomp waits on it.
    if run.forceAim then stopAiming(run, player) end
    local okPick, weapon = pcall(MELEE.pick, player)
    if not okPick then weapon = nil end
    if not weapon then return stomp(run, player, now, nearest) end
    if player:getPrimaryHandItem() ~= weapon then
        stopWalking(run, player)
        stopAiming(run, player)
        equip(run, player, weapon)
        return nil
    end
    return MELEE.update(run, player, now, nearest)
end

-- the skill ---------------------------------------------------------------------------------

--- Take the first kind in WEAPON_ORDER, from position `from` on, that has a usable weapon.
--- Returns true, or false with the reasons each kind gave.
local function useKindFrom(run, player, from)
    for i = from, #Skills.WEAPON_ORDER do
        local kind = Skills.WEAPON_ORDER[i]
        local impl = WEAPONS[kind]
        if impl then
            local ok, item, why = pcall(impl.pick, player)
            if ok and item then
                run.kind, run.kindIndex = kind, i
                run.equip = nil
                impl.begin(run, player, item)
                log('fight: using ' .. kind .. ' ' .. item:getDisplayName())
                return true
            end
            local whyNot = kind .. ': ' .. tostring(ok and why or item)
            run.whyNot[#run.whyNot + 1] = whyNot
            log('fight: skipping ' .. whyNot)
        end
    end
    return false
end

function fight.start(run, player)
    run.whyNot = {}
    run.tries, run.shots, run.hits = 0, 0, 0
    Skills.fightRun = run
    holdCamera()
    -- No usable weapon is not the end yet: a zombie on the ground can still be stomped. fight
    -- fails on the first standing zombie it would have to fight (fight.update).
    if not useKindFrom(run, player, 1) then
        run.kind, run.kindIndex = nil, nil
        log('fight: no usable weapon; can only stomp zombies on the ground')
    end
end

function fight.update(run, player, now)
    if queued(run.equip) then return nil end
    -- Only zombies the player can see and walk to: never one behind a wall, door or window (tsk_11).
    local near, nearest, hidden = zombiesNear(player, Skills.FIGHT_RANGE), nil, 0
    for _, zed in ipairs(near) do
        if canSeeAndReach(player, zed.zombie) then nearest = zed; break end
        hidden = hidden + 1
    end
    if hidden ~= (run.hidden or 0) then
        run.hidden = hidden
        if hidden > 0 then
            log(string.format('fight: passing over %d nearer zombie%s behind a wall, door or window',
                hidden, hidden == 1 and '' or 's'))
        end
    end
    run.near = near
    -- While a standing zombie that is after somebody is this near, the game's swing passes over
    -- every zombie on the ground (CombatManager.shouldIgnoreProneZombies, the "ignore prone
    -- zombie range" option, or calcValidTargets taking a hittable standing zombie first): take
    -- that one first, or every swing at the crawler hits nothing (tsk_32: six swings at a crawler
    -- 0.8 tiles away hit nothing while a standing zombie stood just past 1.5 tiles in front).
    if nearest and nearest.down and run.kind then
        local standing, why = standingGameTakes(player, near, nearest, meleeReach(player))
        if standing then
            if run.proneIgnoredFor ~= standing.zombie then
                run.proneIgnoredFor = standing.zombie
                run.standingFirst = true
                if why == 'ignore-prone' then
                    log(string.format('fight: a standing zombie %.1f tiles away is inside the game\'s %.1f-tile '
                        .. 'ignore-prone range: taking it before the one on the ground', standing.dist,
                        ignoreProneRange()))
                else
                    log(string.format('fight: a standing zombie %.1f tiles away is in front and inside the '
                        .. 'swing\'s reach: the game would hit it, so taking it before the one on the ground',
                        standing.dist))
                end
            end
            nearest = standing
        end
    end
    -- Zombies that can bite come first in `near`: say when one is taken over nearer helpless ones.
    local helplessNearer = 0
    if nearest and nearest.kind ~= 'helpless' then
        for _, zed in ipairs(near) do
            if zed.kind == 'helpless' and zed.dist < nearest.dist then helplessNearer = helplessNearer + 1 end
        end
    end
    if helplessNearer ~= (run.helplessNearer or 0) then
        run.helplessNearer = helplessNearer
        if helplessNearer > 0 then
            log(string.format('fight: taking the %s zombie %.1f tiles away over %d nearer helpless on the ground',
                nearest.kind == 'crawler' and 'crawling' or 'standing', nearest.dist, helplessNearer))
        end
    end
    if not nearest then
        if #near > 0 then
            return 'done', string.format('no zombie within %d that the player can see and reach (%d behind a wall, door or window)',
                Skills.FIGHT_RANGE, #near)
        end
        return 'done', 'no zombie within ' .. Skills.FIGHT_RANGE
    end
    if nearest.kind ~= run.targetKind then
        run.targetKind = nearest.kind
        if nearest.kind == 'crawler' then
            log(string.format('fight: target is a zombie crawling on the ground %.1f tiles away', nearest.dist))
        elseif nearest.kind == 'helpless' then
            log(string.format('fight: finishing off a helpless zombie on the ground %.1f tiles away', nearest.dist))
        end
    end
    -- Shots miss zombies on the ground (tsk_12): those get a melee weapon, or the foot.
    local impl = nearest.down and GROUND or (run.kind and WEAPONS[run.kind])
    if not impl then
        return 'failed', 'no usable weapon (' .. table.concat(run.whyNot, '; ') .. ')'
    end
    local status, why = impl.update(run, player, now, nearest)
    if status ~= 'next' then return nil end
    log('fight: ' .. run.kind .. ' cannot go on: ' .. tostring(why))
    run.whyNot = { run.kind .. ': ' .. tostring(why) }
    if useKindFrom(run, player, run.kindIndex + 1) then return nil end
    return 'failed', 'no usable weapon (' .. table.concat(run.whyNot, '; ') .. ')'
end

function fight.stop(run, player)
    stopAiming(run, player)
    releaseCamera(player, run.endMs or 0)
    if Skills.fightRun == run then Skills.fightRun = nil end
    if run.gun then
        pcall(checkPendingShot, run, player, 0, true)
        log(string.format('fight: summary: %d tries, %d shots went off, %d hits, rounds %s -> %s',
            run.tries or 0, run.shots or 0, run.hits or 0,
            roundsText(run.roundsAtStart), roundsText(rounds(run.gun))))
    end
end

-- The game fires OnWeaponSwingHitPoint when a shot really goes off (ISReloadWeaponAction.onShoot
-- takes the round on the same event; it is added before this file loads, so the count read
-- here is after the shot) and OnHitZombie for each zombie a weapon hits.
local function onShotFired(player, weapon)
    local run = Skills.fightRun
    if not run or run.status ~= 'running' or not run.gun then return end
    if player ~= getPlayer() or not weapon or not isFirearm(weapon) then return end
    run.shots = run.shots + 1
    local try = run.pendingShot and run.pendingShot.try or run.tries
    run.pendingShot = nil
    local deg = run.target and aimError(player, run.target) or nil
    log(string.format('fight: try %d went off: shot %d, %s, %s rounds left',
        try, run.shots, aimText(deg), roundsText(rounds(weapon))))
end
Skills.onShotFired = onShotFired

local function onHitZombie(zombie, wielder, bodyPart, weapon)
    local run = Skills.fightRun
    if not run or run.status ~= 'running' or wielder ~= getPlayer() then return end
    run.hits = (run.hits or 0) + 1
    local dead = false
    pcall(function() dead = zombie:isDead() or zombie:getHealth() <= 0 end)
    local what, dist = 'a', ''
    pcall(function()
        local kind = zombieKind(zombie)
        what = kind == 'standing' and 'a standing' or (kind == 'crawler' and 'a crawling' or 'a helpless')
        local dx, dy = zombie:getX() - wielder:getX(), zombie:getY() - wielder:getY()
        dist = string.format(' %.1f tiles away', math.sqrt(dx * dx + dy * dy))
    end)
    log(string.format('fight: hit %s zombie%s with %s (hit %d%s)', what, dist,
        weapon and weapon:getDisplayName() or 'bare hands', run.hits, dead and ', it is down' or ''))
end
Skills.onHitZombie = onHitZombie

-- IsoGameCharacter.Hit fires OnWeaponHitCharacter for every weapon hit, shots included: 16 shots
-- in console.txt (tsk_12) gave no OnHitZombie line, so a shot that hits is logged from here.
local function onWeaponHitCharacter(wielder, target, weapon)
    local run = Skills.fightRun
    if not run or run.status ~= 'running' or wielder ~= getPlayer() then return end
    if not weapon or not isFirearm(weapon) then return end
    local ok, zombie = pcall(function() return instanceof(target, 'IsoZombie') end)
    if not (ok and zombie) then return end
    run.shotHits = (run.shotHits or 0) + 1
    log(string.format('fight: shot hit a zombie (%s, shot hit %d)',
        isDown(target) and 'on the ground' or 'standing', run.shotHits))
end
Skills.onWeaponHitCharacter = onWeaponHitCharacter

if Events then
    if Events.OnWeaponSwingHitPoint then Events.OnWeaponSwingHitPoint.Add(onShotFired) end
    if Events.OnHitZombie then Events.OnHitZombie.Add(onHitZombie) end
    if Events.OnWeaponHitCharacter then Events.OnWeaponHitCharacter.Add(onWeaponHitCharacter) end
end

----------------------------------------------------------------------------------------------
-- loot: walk to the nearest container not looted yet, take food, drinks and weapons.
-- Ends: one container searched, or the timeout (30 s; more for a container far off). Searched containers go into State.lootedContainers.

local loot = {}

-- When hungry or thirsty (the game's "Hungry"/"Thirsty" icons, above 0.25), loot goes to a fridge,
-- freezer or a container in a kitchen or food shop first: it counts as this many tiles nearer (tsk_44).
Skills.LOOT_NEED_MIN = 0.25
Skills.LOOT_FOOD_BONUS = 10
local FOOD_CONTAINER_TYPES = { fridge = true, freezer = true }
local FOOD_ROOM_WORDS = { 'kitchen', 'grocer', 'gigamart', 'restaurant', 'diner', 'cafe', 'bakery', 'pizza', 'burger', 'spiffo' }

local function isFoodPlace(c)
    local ok, kind = pcall(function() return c.container:getType() end)
    if ok and kind and FOOD_CONTAINER_TYPES[string.lower(kind)] then return true end
    local okR, name = pcall(function()
        local room = c.square:getRoom()
        return room and room:getName()
    end)
    if okR and name then
        name = string.lower(name)
        for _, w in ipairs(FOOD_ROOM_WORDS) do
            if string.find(name, w, 1, true) then return true end
        end
    end
    return false
end
Skills.isFoodPlace = isFoodPlace

-- tsk_45: a container with a standing zombie within LOOT_ZOMBIE_AVOID tiles counts as farther:
-- LOOT_ZOMBIE_PENALTY tiles for each tile the zombie is inside that distance (a zombie next to it
-- adds about 12 tiles), so of two containers about as near, loot takes the one away from zombies.
Skills.LOOT_ZOMBIE_AVOID = 8
Skills.LOOT_ZOMBIE_PENALTY = 1.5
local LOOT_ZOMBIE_SCAN = 120 -- zombies this far from the player are looked at for the penalty

--- Standing zombies near enough to matter for loot's choice: { x, y }.
local function lootZombies(player)
    local out = {}
    local ok = pcall(function()
        for _, f in ipairs(zombiesNear(player, LOOT_ZOMBIE_SCAN)) do
            if f.kind == 'standing' then out[#out + 1] = { x = f.zombie:getX(), y = f.zombie:getY() } end
        end
    end)
    return ok and out or {}
end

--- Extra tiles a container counts as because of the zombies near it.
function Skills.zombiePenalty(c, zeds)
    local x, y = c.square:getX() + 0.5, c.square:getY() + 0.5
    local extra = 0
    for _, z in ipairs(zeds) do
        local dx, dy = z.x - x, z.y - y
        local d = math.sqrt(dx * dx + dy * dy)
        if d < Skills.LOOT_ZOMBIE_AVOID then extra = extra + (Skills.LOOT_ZOMBIE_AVOID - d) * Skills.LOOT_ZOMBIE_PENALTY end
    end
    return extra
end

--- Candidates in the order loot tries them: nearest first; when hungry or thirsty a food place
-- counts as LOOT_FOOD_BONUS tiles nearer; a container near zombies counts as farther (tsk_45).
local function lootOrder(player, candidates)
    local hunger, thirst = State.needs(player)
    local hungry = math.max(hunger, thirst) > Skills.LOOT_NEED_MIN
    local zeds = lootZombies(player)
    if not hungry and #zeds == 0 then return candidates, false end
    for _, c in ipairs(candidates) do
        c.food = hungry and isFoodPlace(c)
        c.zombies = #zeds > 0 and Skills.zombiePenalty(c, zeds) or 0
        c.score = c.dist - (c.food and Skills.LOOT_FOOD_BONUS or 0) + c.zombies
    end
    table.sort(candidates, function(a, b) return a.score < b.score end)
    return candidates, hungry
end
Skills.lootOrder = lootOrder

local function isFoodOrDrink(item)
    return State.isFood(item) or State.isDrink(item)
end

local function isWanted(item)
    if State.isFood(item) or State.isDrink(item) then return true end
    local ok, yes = pcall(isMeleeWeapon, item)
    return ok and yes
end

function Skills.lootTimeoutMs(dist)
    local ms = LOOT_TIMEOUT_BASE_MS + math.ceil(dist or 0) * LOOT_TIMEOUT_PER_TILE_MS
    return math.max(Skills.TIMEOUT_MS.loot, math.min(LOOT_TIMEOUT_MAX_MS, ms))
end

function Skills.eatWaterTimeoutMs(dist)
    local ms = EAT_WATER_BASE_MS + math.ceil(dist or 0) * LOOT_TIMEOUT_PER_TILE_MS
    return math.max(Skills.TIMEOUT_MS.eat, ms)
end

function loot.start(run, player)
    local candidates, hungry = lootOrder(player, State.findLootTargets(player))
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
                run.timeoutMs = Skills.lootTimeoutMs(c.dist)
                run.walk = ISWalkToTimedAction:new(player, adjacent)
                ISTimedActionQueue.add(run.walk)
                if hungry and c.food then
                    log(string.format('loot: hungry or thirsty; going to a %s %.1f tiles away first',
                        tostring(c.container:getType()), c.dist))
                end
                if c ~= candidates[1] or (c.zombies or 0) > 0 or (candidates[2] and (candidates[2].zombies or 0) > 0) then
                    log(string.format('loot: going to a container %.1f tiles away (zombies near it count as %.1f tiles more)',
                        c.dist, c.zombies or 0))
                end
                if c.dist > State.CONTAINER_RADIUS then
                    log(string.format('loot: nothing within %d tiles; walking to a container %.1f tiles away (timeout %d s)',
                        State.CONTAINER_RADIUS, c.dist, math.floor(run.timeoutMs / 1000)))
                end
                return nil
            end
            Skills.unreachable[c.key] = true
            State.forgetContainerCount()
        end
    end
    return 'failed', 'no reachable container within ' .. State.containerFarRadius(player) .. ' tiles'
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
    local later = {}
    for i = 0, items:size() - 1 do
        local item = items:get(i)
        if isWanted(item) then
            -- food and drinks first, then weapons (the bag may fill up)
            local okF, first = pcall(isFoodOrDrink, item)
            if okF and first then wanted[#wanted + 1] = item else later[#later + 1] = item end
        end
    end
    for _, item in ipairs(later) do wanted[#wanted + 1] = item end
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

--- tsk_47: the walk ended away from the target: remember it as unreachable and start on the next
-- one, the elapsed time added to the new timeout. Returns what update should return.
local function retryNext(run, player, now, what, start)
    run.retries = (run.retries or 0) + 1
    if run.retries > Skills.REACH_RETRIES then
        return 'failed', 'could not reach the ' .. what .. ' (' .. run.retries .. ' tried)'
    end
    local elapsed = (now or run.startMs) - run.startMs
    log(string.format('%s: could not reach the %s; trying the next one', run.name, what))
    local status, why = start(run, player)
    if status then return status, why end
    run.timeoutMs = elapsed + (run.timeoutMs or Skills.TIMEOUT_MS[run.name])
    return nil
end

function loot.update(run, player, now)
    local c = run.target
    if run.phase == nil then
        if queued(run.walk) then return nil end
        if c.square:DistToProper(player:getCurrentSquare()) >= 2 then
            Skills.unreachable[c.key] = true
            State.forgetContainerCount()
            run.target, run.walk, run.timeoutMs = nil, nil, nil
            local status, why = retryNext(run, player, now, 'container', loot.start)
            if status == 'failed' and why:find('^no reachable') then why = 'could not reach the container; ' .. why end
            return status, why
        end
        run.phase = 'taking'
        if takeItems(run, player) == 0 then
            State.lootedContainers[c.key] = true
            State.forgetContainerCount()
            return 'done', 'nothing useful in the container'
        end
        return nil
    end
    for _, action in ipairs(run.transfers) do
        if queued(action) then return nil end
    end
    State.lootedContainers[c.key] = true
    State.forgetContainerCount()
    return 'done', 'took ' .. #run.transfers .. ' item(s)'
end

----------------------------------------------------------------------------------------------
-- eat: drink when thirsty, otherwise eat the food that lowers hunger most. With no drink in the bag
-- and thirst over THIRST_DRINK_MIN, walk to clean water within State.waterRadius (20 tiles, 60 when
-- hungry or thirsty) and drink there.
-- Ends: the action finishes, or fails when there is nothing to eat or drink (or the water cannot be reached).

local eat = {}

local isGoodFood = State.isEdibleFood -- the same test State uses to count inventory.food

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

-- Thirst above this (the game's first thirst icon, MoodleStat.THIRST) makes a water source worth
-- walking to when there is no drink in the bag (tsk_44).
Skills.THIRST_DRINK_MIN = 0.12

--- Walk next to the water source and drink until not thirsty, as the game's Drink menu does
-- (ISWorldObjectContextMenu.onDrink).
local function drinkFromWater(run, player, water)
    if not luautils.walkAdjObject(player, water.object, true, true) then return false end
    run.action = ISTakeWaterAction:new(player, nil, water.object, water.object:isTaintedWater())
    ISTimedActionQueue.add(run.action)
    run.water = water
    return true
end

function eat.start(run, player)
    local hunger, thirst = State.needs(player)
    local drink = player:getInventory():getFirstEvalRecurse(State.isDrink)
    local food = bestFood(player)
    local wantDrink = thirst >= hunger or not food
    if not drink and wantDrink and thirst > Skills.THIRST_DRINK_MIN then
        for _, water in ipairs(State.findWater(player)) do
            if drinkFromWater(run, player, water) then
                run.kind, run.itemName = 'drink', 'water'
                run.timeoutMs = Skills.eatWaterTimeoutMs(water.dist)
                log(string.format('eat: drink from a water source %.1f tiles away', water.dist))
                return nil
            end
            State.unreachableWater[water.key] = true
        end
    end
    local item, kind
    if drink and wantDrink then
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
    run.kind, run.itemName = kind, item:getDisplayName()
    log('eat: ' .. kind .. ' ' .. item:getDisplayName())
end

function eat.update(run, player, now)
    if queued(run.action) then
        if run.action:isStarted() then run.started = true end
        return nil
    end
    if run.started then
        return 'done', run.kind .. ' finished'
    end
    -- Dropped from the queue before it began, e.g. too full to eat (ISEatFoodAction:isValidStart),
    -- or the walk to the water source found no path.
    if run.water then
        State.unreachableWater[run.water.key] = true
        State.forgetWater()
        run.water, run.action, run.timeoutMs, run.kind, run.itemName = nil, nil, nil, nil, nil
        local status, why = retryNext(run, player, now, 'water source', eat.start)
        if status == 'failed' and why == 'nothing to eat or drink' then why = 'could not reach the water source' end
        return status, why
    end
    return 'failed', run.kind .. ' did not start'
end

----------------------------------------------------------------------------------------------
-- sneak (tsk_45, Jack's "A+B" in cnv_146): crouch (the game's sneaking, IsoPlayer.setSneaking, the
-- same toggle as the crouch key) and walk to the container loot would go to (lootOrder: zombies near
-- a container make it count as farther), going round the zombies that have not noticed the player:
-- when one is within SNEAK_CLEARANCE tiles of the straight way there, the walk first goes to a point
-- SNEAK_CLEARANCE + 1 tiles to its side. Crouched walking is slow, so the timeout is 20 s + 3 s a tile
-- (30-180 s).
-- Ends: done next to the container (loot then searches it), or when no zombie is within 20 tiles;
-- failed when a zombie notices the player (its target is the player), when there is no container to
-- go to, or when the way there cannot be walked.

local sneak = {}

Skills.SNEAK_CLEARANCE = 5
local SNEAK_RADIUS = 20
local SNEAK_TIMEOUT_BASE_MS, SNEAK_TIMEOUT_PER_TILE_MS = 20000, 3000
local SNEAK_TIMEOUT_MIN_MS, SNEAK_TIMEOUT_MAX_MS = 30000, 180000

function Skills.sneakTimeoutMs(dist)
    local ms = SNEAK_TIMEOUT_BASE_MS + math.ceil(dist or 0) * SNEAK_TIMEOUT_PER_TILE_MS
    return math.max(SNEAK_TIMEOUT_MIN_MS, math.min(SNEAK_TIMEOUT_MAX_MS, ms))
end

--- The nearest zombie within SNEAK_RADIUS that has noticed the player, or nil.
local function noticedBy(player)
    for _, f in ipairs(zombiesNear(player, SNEAK_RADIUS)) do
        if State.zombieNoticed(f.zombie, player) then return f end
    end
    return nil
end
Skills.noticedBy = noticedBy

local function setSneaking(player, on)
    pcall(function() player:setSneaking(on) end)
end

--- A point to walk to first so the way from the player to (tx, ty) keeps SNEAK_CLEARANCE tiles from
--- the zombies that have not noticed the player, or nil when the straight way already does.
function Skills.sneakDetour(player, tx, ty, zeds)
    local px, py = player:getX(), player:getY()
    local vx, vy = tx - px, ty - py
    local len2 = vx * vx + vy * vy
    if len2 < 1 then return nil end
    local worst, wd, cx, cy = nil, Skills.SNEAK_CLEARANCE, nil, nil
    for _, f in ipairs(zeds) do
        local zx, zy = f.zombie:getX(), f.zombie:getY()
        local t = math.max(0, math.min(1, ((zx - px) * vx + (zy - py) * vy) / len2))
        local qx, qy = px + vx * t, py + vy * t
        local ex, ey = zx - qx, zy - qy
        local d = math.sqrt(ex * ex + ey * ey)
        if d < wd then worst, wd, cx, cy = f, d, qx, qy end
    end
    if not worst then return nil end
    local zx, zy = worst.zombie:getX(), worst.zombie:getY()
    local len = math.sqrt(len2)
    -- away from the zombie, square to the way; both sides are tried, the zombie's far side first
    local nx, ny = -vy / len, vx / len
    if (cx - zx) * nx + (cy - zy) * ny < 0 then nx, ny = -nx, -ny end
    local reach = Skills.SNEAK_CLEARANCE + 1
    for _, side in ipairs({ 1, -1 }) do
        local wx, wy = math.floor(zx + nx * side * reach), math.floor(zy + ny * side * reach)
        local ok, sq = pcall(function() return getCell():getGridSquare(wx, wy, player:getZ()) end)
        if ok and walkable(sq) then return sq end
    end
    return nil
end

function sneak.start(run, player)
    local zeds = zombiesNear(player, SNEAK_RADIUS)
    if #zeds == 0 then return 'done', 'no zombie within 20' end
    local seen = noticedBy(player)
    if seen then return 'failed', string.format('a zombie %.1f tiles away has noticed the survivor', seen.dist) end
    local candidates = lootOrder(player, State.findLootTargets(player))
    local tried = 0
    for i = 1, #candidates do
        local c = candidates[i]
        if not Skills.unreachable[c.key] then
            tried = tried + 1
            if tried > LOOT_MAX_CANDIDATES then break end
            local adjacent = c.square:DistToProper(player:getCurrentSquare()) < 2 and player:getCurrentSquare()
                or AdjacentFreeTileFinder.Find(c.square, player)
            if adjacent then
                run.target, run.dest = c, adjacent
                run.timeoutMs = Skills.sneakTimeoutMs(c.dist)
                setSneaking(player, true)
                local unseen = {}
                for _, f in ipairs(zeds) do if f.kind == 'standing' then unseen[#unseen + 1] = f end end
                run.waypoint = Skills.sneakDetour(player, adjacent:getX() + 0.5, adjacent:getY() + 0.5, unseen)
                run.walk = ISWalkToTimedAction:new(player, run.waypoint or adjacent)
                ISTimedActionQueue.add(run.walk)
                log(string.format('sneak: to a container %.1f tiles away%s (timeout %d s)', c.dist,
                    run.waypoint and string.format(', round a zombie by %d,%d', run.waypoint:getX(), run.waypoint:getY()) or '',
                    math.floor(run.timeoutMs / 1000)))
                return nil
            end
            Skills.unreachable[c.key] = true
            State.forgetContainerCount()
        end
    end
    return 'failed', 'no container to sneak to'
end

function sneak.update(run, player)
    setSneaking(player, true)
    local seen = noticedBy(player)
    if seen then return 'failed', string.format('noticed by a zombie %.1f tiles away', seen.dist) end
    if #zombiesNear(player, SNEAK_RADIUS) == 0 then return 'done', 'no zombie within 20' end
    if queued(run.walk) then return nil end
    if run.waypoint then
        run.waypoint = nil
        run.walk = ISWalkToTimedAction:new(player, run.dest)
        ISTimedActionQueue.add(run.walk)
        return nil
    end
    if run.target.square:DistToProper(player:getCurrentSquare()) < 2 then
        return 'done', 'next to the container, not noticed'
    end
    return 'failed', 'could not reach the container'
end

function sneak.stop(run, player)
    setSneaking(player, false)
end

----------------------------------------------------------------------------------------------
-- sleep (tsk_48, Jack chose A in cnv_155): walk next to the nearest bed or sofa (a sprite with the
-- game's bed flag, as the right-click Sleep option finds them) within SLEEP_BED_TILES on the
-- player's floor and lie down with the game's own sleep (ISWorldObjectContextMenu.onSleepWalkToComplete:
-- it picks how long to sleep from tiredness and the bed, and the game speeds time up while asleep).
-- With no bed, or none it can walk to, it sleeps on the floor where it stands.
-- Ends: done when the game wakes the player (slept enough); failed when the game will not let the
-- player sleep (zombies in sight, panic, pain), or when a zombie comes within SLEEP_WAKE_TILES or
-- notices the player (the player is woken, player:forceAwake()); the bridge's flee or fight stop it
-- too, and stopping wakes the player. Timeout 20 min (the walk to the bed: 30 s + 1.5 s a tile).

local sleep = {}
Skills.SLEEP_BED_TILES = 20
Skills.SLEEP_WAKE_TILES = 10
local SLEEP_WALK_BASE_MS = 30000

local function isBed(obj)
    local ok, yes = pcall(function()
        local sprite = obj:getSprite()
        return sprite ~= nil and sprite:getProperties():has(IsoFlagType.bed)
    end)
    return ok and yes == true
end

--- Beds and sofas within radius on the player's floor, nearest first: { object, square, dist }.
function Skills.findBeds(player, radius)
    radius = radius or Skills.SLEEP_BED_TILES
    local cell = getCell()
    local px, py, pz = math.floor(player:getX()), math.floor(player:getY()), math.floor(player:getZ())
    local found = {}
    for x = px - radius, px + radius do
        for y = py - radius, py + radius do
            local sq = cell:getGridSquare(x, y, pz)
            if sq then
                local objects = sq:getObjects()
                for i = 0, objects:size() - 1 do
                    local obj = objects:get(i)
                    if isBed(obj) then
                        local dx, dy = x + 0.5 - player:getX(), y + 0.5 - player:getY()
                        local dist = math.sqrt(dx * dx + dy * dy)
                        if dist <= radius then
                            found[#found + 1] = { object = obj, square = sq, dist = dist }
                        end
                        break
                    end
                end
            end
        end
    end
    table.sort(found, function(a, b) return a.dist < b.dist end)
    return found
end

local function isAsleep(player)
    local ok, yes = pcall(function() return player:isAsleep() end)
    return ok and yes == true
end

--- A zombie close enough to wake the player: within SLEEP_WAKE_TILES, or one that has noticed it.
local function wakingZombie(player)
    for _, f in ipairs(zombiesNear(player, SNEAK_RADIUS)) do
        if f.dist <= Skills.SLEEP_WAKE_TILES or State.zombieNoticed(f.zombie, player) then return f end
    end
    return nil
end

local function lieDown(run, player, bed)
    local num = 0
    pcall(function() num = player:getPlayerNum() end)
    run.bed = bed
    run.phase = 'lying'
    ISWorldObjectContextMenu.onSleepWalkToComplete(num, bed and bed.object or nil)
    log(string.format('sleep: lying down %s', bed and string.format('on a bed %.1f tiles away', bed.dist) or 'on the floor'))
end

function sleep.start(run, player, now)
    local near = wakingZombie(player)
    if near then return 'failed', string.format('a zombie %.1f tiles away', near.dist) end
    for _, bed in ipairs(Skills.findBeds(player)) do
        if AdjacentFreeTileFinder.isTileOrAdjacent(player:getCurrentSquare(), bed.square) then
            lieDown(run, player, bed)
            return nil
        end
        local adjacent = AdjacentFreeTileFinder.Find(bed.square, player)
        if adjacent then
            run.bed, run.phase = bed, 'walking'
            run.walkUntil = (now or 0) + SLEEP_WALK_BASE_MS + math.ceil(bed.dist) * 1500
            run.walk = ISWalkToTimedAction:new(player, adjacent)
            ISTimedActionQueue.add(run.walk)
            log(string.format('sleep: walking to a bed %.1f tiles away', bed.dist))
            return nil
        end
    end
    lieDown(run, player, nil)
    return nil
end

function sleep.update(run, player, now)
    local near = wakingZombie(player)
    if near then
        pcall(function() player:forceAwake() end)
        return 'failed', string.format('woken by a zombie %.1f tiles away', near.dist)
    end
    if run.phase == 'walking' then
        if queued(run.walk) and (now or 0) < run.walkUntil then return nil end
        pcall(ISTimedActionQueue.clear, player)
        local there = AdjacentFreeTileFinder.isTileOrAdjacent(player:getCurrentSquare(), run.bed.square)
        if not there then log('sleep: could not reach the bed; sleeping on the floor') end
        lieDown(run, player, there and run.bed or nil)
        return nil
    end
    if run.phase == 'lying' then
        if not isAsleep(player) then return 'failed', 'the game would not let the survivor sleep (zombies in sight, panic or pain)' end
        run.phase = 'asleep'
        return nil
    end
    if not isAsleep(player) then return 'done', 'woke up rested' end
    return nil
end

function sleep.stop(run, player)
    if run.status ~= 'done' and isAsleep(player) then pcall(function() player:forceAwake() end) end
end

----------------------------------------------------------------------------------------------
-- wait: do nothing until the next command.

local wait = {}
function wait.start() end
function wait.update() return nil end

----------------------------------------------------------------------------------------------

----------------------------------------------------------------------------------------------
-- explore (tsk_46, Jack cnv_132 msg_24): with nothing to do near by, walk one leg of about
-- Skills.EXPLORE_LEG tiles toward the heading the bridge sent (compass degrees: 0 north, 90 east),
-- with the game's own path finding. A leg that cannot be walked straight on turns a little
-- (20, 40, 60, 90 degrees either way) or gets shorter. The bridge keeps the heading across legs and
-- asks Jev again after each one, so loot, eat or flee take over as soon as there is something.
-- Ends: done when the leg's end is reached; failed when no leg in any of those directions can be
-- walked (EXPLORE_MAX_TRIES walks that did not get there), or after 60 s.

local explore = {}

Skills.EXPLORE_LEG = 30                 -- tiles a leg walks, unless the command says leg=
local EXPLORE_LEG_MIN, EXPLORE_LEG_MAX = 8, 60
local EXPLORE_TURNS = { 0, 20, -20, 40, -40, 60, -60, 90, -90 }
local EXPLORE_SHORTER = { 1, 0.66, 0.4 } -- the leg's length times these when the whole leg cannot be
local EXPLORE_MAX_TRIES = 4             -- walks in one leg before giving up the heading
local EXPLORE_STUCK_MS = 4000           -- no step nearer the leg's end for this long: stuck
local EXPLORE_ARRIVED = 2.5

local COMPASS = { 'north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west' }
-- Kahlua's % gives negative results, so the wrap-around is done with floor.
local function wrap(n, m)
    return n - math.floor(n / m) * m
end
function Skills.compassWord(deg)
    return COMPASS[wrap(math.floor((wrap(deg, 360) + 22.5) / 45), 8) + 1]
end

local function randomHeading()
    if ZombRand then return ZombRand(360) end
    return math.random(0, 359)
end

--- The square a leg toward `deg` (compass degrees) of `len` tiles ends on, or nil when that square
--- is not loaded, cannot be stood on, or is one this run already failed to reach.
local function legSquare(player, deg, len, tried)
    local r = math.rad(deg)
    local x = math.floor(player:getX() + math.sin(r) * len)
    local y = math.floor(player:getY() - math.cos(r) * len)
    if tried[x .. ',' .. y] then return nil end
    local ok, sq = pcall(function() return getCell():getGridSquare(x, y, player:getZ()) end)
    if not ok or not walkable(sq) then return nil end
    return sq
end

--- Start the walk of a leg: the heading first, then turned a little, then shorter.
local function exploreWalk(run, player, now)
    for _, k in ipairs(EXPLORE_SHORTER) do
        for _, turn in ipairs(EXPLORE_TURNS) do
            local sq = legSquare(player, run.heading + turn, run.leg * k, run.tried)
            if sq then
                markTried(run.tried, sq)
                run.target, run.turn = sq, turn
                run.tries = run.tries + 1
                run.bestDist, run.progressAt = nil, now
                run.walk = ISWalkToTimedAction:new(player, sq)
                ISTimedActionQueue.add(run.walk)
                return true
            end
        end
    end
    return false
end

-- tsk_49: the heading comes from State.exploreTarget first (A: the nearest house not visited, B: a
-- road ahead), and only with neither from the bridge's heading (C: random, as tsk_46).
local EXPLORE_WHAT = { house = 'the nearest house not visited', road = 'the road' }

function explore.start(run, player, now)
    local o = run.opts or {}
    run.leg = math.max(EXPLORE_LEG_MIN, math.min(EXPLORE_LEG_MAX, tonumber(o.leg) or Skills.EXPLORE_LEG))
    local t = State.exploreTarget(player)
    if t then
        run.aim = t
        run.heading = wrap(State.bearing(player:getX(), player:getY(), t.x, t.y), 360)
        if t.kind == 'road' then State.roadHeading = run.heading else State.roadHeading = nil end
        if t.kind == 'house' then run.leg = math.max(EXPLORE_LEG_MIN, math.min(run.leg, t.tiles)) end
    else
        run.heading = wrap(tonumber(o.heading) or randomHeading(), 360)
    end
    run.tried, run.tries = {}, 0
    run.fromX, run.fromY = player:getX(), player:getY()
    if not exploreWalk(run, player, now) then
        return 'failed', 'no square to walk to toward the ' .. Skills.compassWord(run.heading)
    end
    if t then
        log(string.format('explore: walking %d tiles toward %s, %.0f tiles to the %s', math.floor(run.leg),
            EXPLORE_WHAT[t.kind], t.tiles, Skills.compassWord(run.heading)))
    else
        log(string.format('explore: walking %d tiles toward the %s (heading %d, random)', math.floor(run.leg),
            Skills.compassWord(run.heading + run.turn), math.floor(run.heading)))
    end
end

--- tsk_49: a leg toward a house ended (done or failed): count it toward giving up on that house.
function explore.stop(run, player)
    if run.status ~= 'done' and run.status ~= 'failed' then return end
    State.forgetExploreTarget()
    local t = run.aim
    if t and t.kind == 'house' and State.noteHouseLeg(player, t, run.status == 'failed') then
        log(string.format('explore: gave up on a house %.0f tiles away (no nearer in %d legs)', t.tiles,
            State.EXPLORE_HOUSE_STUCK_LEGS))
    end
end

local function walked(run, player)
    local dx, dy = player:getX() - run.fromX, player:getY() - run.fromY
    return math.floor(math.sqrt(dx * dx + dy * dy) + 0.5)
end

function explore.update(run, player, now)
    if queued(run.walk) then
        local d = distTo(player, run.target)
        if d <= EXPLORE_ARRIVED then
            return 'done', 'walked ' .. walked(run, player) .. ' tiles toward the ' .. Skills.compassWord(run.heading)
        end
        if not run.bestDist or d < run.bestDist - 0.5 then
            run.bestDist, run.progressAt = d, now
            return nil
        end
        if now and run.progressAt and now - run.progressAt >= EXPLORE_STUCK_MS then
            log(string.format('explore: stuck %.1f tiles from %d,%d; trying another way', d, run.target:getX(),
                run.target:getY()))
            ISTimedActionQueue.clear(player)
            if run.tries >= EXPLORE_MAX_TRIES or not exploreWalk(run, player, now) then
                return 'failed', 'stuck, no way on toward the ' .. Skills.compassWord(run.heading)
            end
        end
        return nil
    end
    if distTo(player, run.target) <= EXPLORE_ARRIVED then
        return 'done', 'walked ' .. walked(run, player) .. ' tiles toward the ' .. Skills.compassWord(run.heading)
    end
    -- The walk ended without arriving: no path. Try another square.
    if run.tries >= EXPLORE_MAX_TRIES or not exploreWalk(run, player, now) then
        return 'failed', 'no path toward the ' .. Skills.compassWord(run.heading)
    end
end

----------------------------------------------------------------------------------------------

local IMPL = { flee = flee, fight = fight, loot = loot, eat = eat, sneak = sneak, sleep = sleep, wait = wait, explore = explore }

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
--- opts: what else the command said (explore reads heading and leg); may be nil.
function Skills.start(name, player, now, seq, opts)
    local run = { name = name, status = 'running', startMs = now, seq = seq, opts = opts }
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
    settleCamera(player, now)
    if run.status ~= 'running' then return end
    local limit = run.timeoutMs or Skills.TIMEOUT_MS[run.name]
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
    run.endMs = now
    if impl.stop then pcall(impl.stop, run, player) end
    run.status = 'failed'
    run.reason = 'interrupted'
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
