-- Builds the state table that JevPlays writes to Zomboid/Lua/JevPlays/state.json.
-- Every section is read inside pcall so one broken API call does not stop the rest.
-- Checked against the Build 42 game Lua (CharacterStat, FluidCategory, getFileWriter).

local Json = require('JevPlays/Json')

local State = {}

local THREAT_RADIUS = 20
local NEAREST_COUNT = 5
local CONTAINER_RADIUS = 8
-- With no container within CONTAINER_RADIUS, loot walks to the nearest one within this many
-- tiles (plan: "the nearest unsearched container"; tsk_43: outdoors nothing was within 8, so the
-- character stood all day). That wider scan is 81x81 squares, so state.json counts it at most
-- every CONTAINER_FAR_EVERY_MS.
local CONTAINER_FAR_RADIUS = 40
local CONTAINER_FAR_EVERY_MS = 5000
State.CONTAINER_RADIUS = CONTAINER_RADIUS
State.CONTAINER_FAR_RADIUS = CONTAINER_FAR_RADIUS
-- eat drinks from clean water (sink, tap, bath, rain barrel...) this near when there is no drink
-- in the bag (tsk_44); state.json gives the nearest, scanned at most every WATER_EVERY_MS.
local WATER_RADIUS = 20
local WATER_EVERY_MS = 5000
State.WATER_RADIUS = WATER_RADIUS
-- Hungry or thirsty (above NEED_MIN, the game's "Hungry"/"Thirsty" icons), loot and eat look
-- farther: containers within CONTAINER_NEED_RADIUS and water within WATER_NEED_RADIUS (tsk_44,
-- cnv_154: outdoors with nothing within 40 tiles the character stood very hungry and thirsty).
-- Only squares the game has loaded count; those scans are 201x201 and 121x121 squares, so
-- state.json repeats them at most every NEED_SCAN_EVERY_MS.
local NEED_MIN = 0.25
local CONTAINER_NEED_RADIUS = 100
local WATER_NEED_RADIUS = 60
local NEED_SCAN_EVERY_MS = 10000
State.NEED_MIN = NEED_MIN
State.CONTAINER_NEED_RADIUS = CONTAINER_NEED_RADIUS
State.WATER_NEED_RADIUS = WATER_NEED_RADIUS

-- Containers the loot skill has finished, keyed by "x,y,z,index". Filled from M2 on.
State.lootedContainers = State.lootedContainers or {}
-- Containers loot could not reach this session (Skills.unreachable is this same table): not
-- counted and not walked at again.
State.unreachableContainers = State.unreachableContainers or {}
-- Water sources eat could not walk to this session, keyed by "x,y,z,objectIndex".
State.unreachableWater = State.unreachableWater or {}

-- Last error per section, so the log is not spammed every second.
local lastErrors = {}

local function clamp01(v)
    if v == nil or v ~= v then return 0 end
    if v < 0 then return 0 end
    if v > 1 then return 1 end
    return v
end

local function section(name, fn, fallback)
    local ok, result = pcall(fn)
    if ok then
        lastErrors[name] = nil
        return result
    end
    local msg = tostring(result)
    if lastErrors[name] ~= msg then
        lastErrors[name] = msg
        print('[JevPlays] state section "' .. name .. '" failed: ' .. msg)
    end
    return fallback
end

-- B42 stats are read with stats:get(CharacterStat.X). Normalise with the stat's own min/max.
local function stat(stats, enum)
    local v = stats:get(enum)
    local ok, minV = pcall(function() return enum:getMinimumValue() end)
    local ok2, maxV = pcall(function() return enum:getMaximumValue() end)
    if ok and ok2 and minV and maxV and maxV > minV then
        return clamp01((v - minV) / (maxV - minV))
    end
    return clamp01(v)
end

--- Hunger and thirst, 0-1, for the eat skill.
function State.needs(player)
    local stats = player:getStats()
    return stat(stats, CharacterStat.HUNGER), stat(stats, CharacterStat.THIRST)
end

--- True when hunger or thirst is above NEED_MIN (the game shows its first icon).
function State.inNeed(player)
    local ok, hunger, thirst = pcall(State.needs, player)
    return ok and math.max(hunger or 0, thirst or 0) > NEED_MIN
end

--- How far loot looks when nothing is within CONTAINER_RADIUS: 40 tiles, 100 when hungry or thirsty.
function State.containerFarRadius(player)
    return State.inNeed(player) and CONTAINER_NEED_RADIUS or CONTAINER_FAR_RADIUS
end

--- How far eat looks for clean water: 20 tiles, 60 when hungry or thirsty.
function State.waterRadius(player)
    return State.inNeed(player) and WATER_NEED_RADIUS or WATER_RADIUS
end

-- World coordinates: north is -y, east is +x.
local DIRS = { 'E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE' }
local function compass(dx, dy)
    if dx == 0 and dy == 0 then return 'N' end
    local angle = math.atan2(dy, dx) -- 0 = east, +pi/2 = south (y grows south)
    local idx = math.floor((angle / (2 * math.pi)) * 8 + 0.5)
    -- Not idx % 8: Kahlua's % keeps the sign of the dividend (Java), so north-side angles
    -- (negative) would give a negative index and no direction.
    idx = idx - math.floor(idx / 8) * 8
    return DIRS[idx + 1]
end
State.compass = compass

local function readPlayer(player)
    local stats = player:getStats()
    local bd = player:getBodyDamage()
    local injured, bitten = false, false
    local parts = bd:getBodyParts()
    for i = 0, parts:size() - 1 do
        local part = parts:get(i)
        if part:HasInjury() then injured = true end
        if part:bitten() then bitten = true end
    end
    local sq = player:getCurrentSquare()
    return {
        health = clamp01(bd:getHealth() / 100),
        hunger = stat(stats, CharacterStat.HUNGER),
        thirst = stat(stats, CharacterStat.THIRST),
        fatigue = stat(stats, CharacterStat.FATIGUE),
        panic = stat(stats, CharacterStat.PANIC),
        injured = injured,
        bitten = bitten,
        x = math.floor(player:getX()),
        y = math.floor(player:getY()),
        z = math.floor(player:getZ()),
        indoors = sq ~= nil and not sq:isOutside(),
    }
end

--- True when the zombie has spotted the player: the game sets its target to the player then
--- (IsoZombie.getTarget, set in spotted()). A zombie walking toward a noise has no target. tsk_45.
function State.zombieNoticed(z, player)
    local ok, target = pcall(function() return z:getTarget() end)
    return ok and target ~= nil and target == player
end

local function readThreats(player)
    local px, py, pz = player:getX(), player:getY(), player:getZ()
    local found = {}
    local noticed = 0
    local zombies = getCell():getZombieList()
    for i = 0, zombies:size() - 1 do
        local z = zombies:get(i)
        if z and not z:isDead() and math.abs(z:getZ() - pz) < 1 then
            local dx, dy = z:getX() - px, z:getY() - py
            local dist = math.sqrt(dx * dx + dy * dy)
            if dist <= THREAT_RADIUS then
                local seen = State.zombieNoticed(z, player)
                if seen then noticed = noticed + 1 end
                found[#found + 1] = { dist = dist, dx = dx, dy = dy, noticed = seen }
            end
        end
    end
    table.sort(found, function(a, b) return a.dist < b.dist end)
    local nearest = Json.array()
    for i = 1, math.min(NEAREST_COUNT, #found) do
        local f = found[i]
        nearest[i] = { dist = math.floor(f.dist * 10 + 0.5) / 10, dir = compass(f.dx, f.dy), noticed = f.noticed }
    end
    return { countWithin20 = #found, noticedCount = noticed, nearest = nearest }
end

-- Something that quenches thirst: a drink food item, or an open container of a beverage or clean water.
local function isDrink(item)
    if item:IsFood() and item:getThirstChange() < 0 and item:getHungChange() == 0 then
        return true
    end
    local fc = item:getFluidContainer()
    if fc and not fc:isEmpty() and not item:isSealed() and not fc:isTaintedStatusKnown() then
        local fluid = fc:getPrimaryFluid()
        if fluid and fluid:isCategory(FluidCategory.Beverage) then
            return true
        end
        local name = fluid and fluid:getFluidTypeString()
        if name == 'Water' or name == 'CarbonatedWater' then
            return true
        end
    end
    return false
end

local function isFood(item)
    return item:IsFood() and item:getHungChange() < 0
end

-- Food the eat skill can eat now: not rotten or frozen, not dangerous raw, no can opener needed.
-- inventory.food counts only these, so Jev is never told there is food the eat skill would refuse.
local function isEdibleFood(item)
    if not isFood(item) then return false end
    if item:isRotten() or item:isFrozen() then return false end
    if item:isbDangerousUncooked() and not item:isCooked() then return false end
    if item:getRequireInHandOrInventory() then return false end -- needs a can opener and so on
    return true
end

State.isDrink = function(item)
    local ok, result = pcall(isDrink, item)
    return ok and result
end
State.isFood = function(item)
    local ok, result = pcall(isFood, item)
    return ok and result
end
State.isEdibleFood = function(item)
    local ok, result = pcall(isEdibleFood, item)
    return ok and result
end

local function countItems(container, counts, depth)
    if depth > 4 then return end
    local items = container:getItems()
    for i = 0, items:size() - 1 do
        local item = items:get(i)
        local okDrink, drink = pcall(isDrink, item)
        if okDrink and drink then
            counts.drinks = counts.drinks + 1
        else
            local okFood, food = pcall(isEdibleFood, item)
            if okFood and food then counts.food = counts.food + 1 end
        end
        if instanceof(item, 'InventoryContainer') then
            countItems(item:getInventory(), counts, depth + 1)
        end
    end
end

local function readInventory(player)
    local counts = { food = 0, drinks = 0 }
    countItems(player:getInventory(), counts, 0)
    local weapon, condition = nil, nil
    local held = player:getPrimaryHandItem()
    if held and instanceof(held, 'HandWeapon') then
        weapon = held:getDisplayName()
        local maxC = held:getConditionMax()
        condition = (maxC and maxC > 0) and clamp01(held:getCondition() / maxC) or 0
    end
    -- M3: melee weapons fight could take up, other than the one in hand (the same test as
    -- Skills' isMeleeWeapon: a HandWeapon, not broken, not a firearm), so Jev knows fight has one.
    local melee = 0
    local okM, found = pcall(function()
        return player:getInventory():getAllEvalRecurse(function(item)
            return item ~= held and instanceof(item, 'HandWeapon') and not item:isBroken() and not item:isAimedFirearm()
        end)
    end)
    if okM and found then melee = found:size() end
    return { food = counts.food, drinks = counts.drinks, weapon = weapon, weaponCondition = condition,
        meleeWeapons = melee }
end

-- Key of a container in State.lootedContainers: "x,y,z,objectIndex,containerIndex".
function State.containerKey(x, y, z, objectIndex, containerIndex)
    return x .. ',' .. y .. ',' .. z .. ',' .. objectIndex .. ',' .. containerIndex
end

--- Containers within CONTAINER_RADIUS on the player's floor that loot has not finished and that
-- may hold something (never opened, or not empty), nearest first.
-- Each entry: { container, square, key, dist }.
function State.findContainers(player, radius)
    radius = radius or CONTAINER_RADIUS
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
                    local cc = obj:getContainerCount()
                    for c = 0, cc - 1 do
                        local container = obj:getContainerByIndex(c)
                        local key = State.containerKey(x, y, pz, i, c)
                        if container and not State.lootedContainers[key] and not State.unreachableContainers[key]
                            and (not container:isExplored() or container:getItems():size() > 0) then
                            local dx, dy = x + 0.5 - player:getX(), y + 0.5 - player:getY()
                            found[#found + 1] = {
                                container = container, square = sq, key = key,
                                dist = math.sqrt(dx * dx + dy * dy),
                            }
                        end
                    end
                end
            end
        end
    end
    table.sort(found, function(a, b) return a.dist < b.dist end)
    return found
end

--- The containers loot picks from: those within CONTAINER_RADIUS, or when there are none, those
-- within State.containerFarRadius (40 tiles, 100 when hungry or thirsty). Nearest first, entries as in findContainers.
function State.findLootTargets(player)
    local near = State.findContainers(player, CONTAINER_RADIUS)
    if #near > 0 then return near end
    return State.findContainers(player, State.containerFarRadius(player))
end

-- The last wide count, reused for CONTAINER_FAR_EVERY_MS (NEED_SCAN_EVERY_MS for the 100-tile
-- one) while the radius stays the same: { atMs, radius, count, nearest }.
local farCount = nil

local function nowMs()
    local ok, ms = pcall(getTimestampMs)
    if ok and ms then return ms end
    return os.time() * 1000
end

--- { count, nearest }: unsearched containers loot could go to, and how far the nearest is (nil
-- when there is none).
local function countContainers(player)
    local near = State.findContainers(player, CONTAINER_RADIUS)
    if #near > 0 then
        farCount = nil
        return { count = #near, nearest = near[1].dist, radius = State.containerFarRadius(player) }
    end
    local now = nowMs()
    local radius = State.containerFarRadius(player)
    local every = radius > CONTAINER_FAR_RADIUS and NEED_SCAN_EVERY_MS or CONTAINER_FAR_EVERY_MS
    if not farCount or farCount.radius ~= radius or now - farCount.atMs >= every then
        local far = State.findContainers(player, radius)
        farCount = { atMs = now, radius = radius, count = #far, nearest = far[1] and far[1].dist or nil }
    end
    return { count = farCount.count, nearest = farCount.nearest, radius = radius }
end

local function isCleanWater(obj, sq)
    local ok, yes = pcall(function()
        if sq:getFloor() == obj then return false end -- puddles and rivers are floor tiles
        return obj:hasWater() and not obj:isTaintedWater()
    end)
    return ok and yes == true
end

--- Clean water the player could drink from within radius (default State.waterRadius: 20 tiles,
-- 60 when hungry or thirsty) on the player's floor, nearest first.
-- Each entry: { object, square, key, dist }.
function State.findWater(player, radius)
    radius = radius or State.waterRadius(player)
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
                    local key = x .. ',' .. y .. ',' .. pz .. ',' .. i
                    if not State.unreachableWater[key] and isCleanWater(obj, sq) then
                        local dx, dy = x + 0.5 - player:getX(), y + 0.5 - player:getY()
                        found[#found + 1] = { object = obj, square = sq, key = key, dist = math.sqrt(dx * dx + dy * dy) }
                    end
                end
            end
        end
    end
    table.sort(found, function(a, b) return a.dist < b.dist end)
    return found
end

-- The last water scan, reused for WATER_EVERY_MS (NEED_SCAN_EVERY_MS for the 60-tile one) while
-- the radius stays the same: { atMs, radius, nearest }.
local waterScan = nil

local function nearestWater(player)
    local now = nowMs()
    local radius = State.waterRadius(player)
    local every = radius > WATER_RADIUS and NEED_SCAN_EVERY_MS or WATER_EVERY_MS
    if not waterScan or waterScan.radius ~= radius or now - waterScan.atMs >= every then
        local w = State.findWater(player, radius)
        waterScan = { atMs = now, radius = radius, nearest = w[1] and w[1].dist or nil }
    end
    return waterScan.nearest, radius
end

function State.forgetWater()
    waterScan = nil
end

--- Forget the cached wide count (after loot finished or gave up on a container).
function State.forgetContainerCount()
    farCount = nil
end

local function readWorld(player)
    local gt = getGameTime()
    local containers = section('containers', function() return countContainers(player) end, { count = 0 })
    local waterRadius = section('waterRadius', function() return State.waterRadius(player) end, WATER_RADIUS)
    return {
        hour = gt:getHour(),
        isNight = gt:isNight(),
        unlootedContainersNearby = containers.count,
        nearestContainerTiles = containers.nearest and math.floor(containers.nearest * 10 + 0.5) / 10 or nil,
        -- How far the container count and the water scan looked (tsk_44: farther when hungry or thirsty).
        containerSearchTiles = containers.radius or CONTAINER_FAR_RADIUS,
        waterSourceTiles = section('water', function()
            local d = nearestWater(player)
            return d and math.floor(d * 10 + 0.5) / 10 or nil
        end, nil),
        waterSearchTiles = waterRadius,
    }
end


----------------------------------------------------------------------------------------------
-- Where explore heads (tsk_49, Jack in cnv_164: "A->B->C").
-- A: the nearest house the player has not been in, from the map's building list (IsoMetaGrid:
--    getBuildingsIntersecting over BuildingDefs), which covers squares not loaded yet; within
--    EXPLORE_HOUSE_TILES. A house counts as visited once the player stands inside it, or when the
--    game marks it all explored (BuildingDef.isAllExplored); one explore could not get nearer to in
--    EXPLORE_HOUSE_STUCK_LEGS legs is unreachable for this session.
-- B: no house: a road square (a floor sprite whose name has "street") on the loaded squares within
--    EXPLORE_ROAD_TILES, at least EXPLORE_ROAD_MIN tiles off, the one most in line with the way the
--    last road leg went (never more than EXPLORE_ROAD_TURN_MAX degrees off it, so it does not turn back).
-- C: neither: the bridge's random heading, as before (tsk_46).
-- Scanned at most every EXPLORE_SCAN_EVERY_MS.

State.EXPLORE_HOUSE_TILES = 300
State.EXPLORE_HOUSE_STUCK_LEGS = 3
State.EXPLORE_ROAD_TILES = 30
State.EXPLORE_ROAD_MIN = 10
State.EXPLORE_ROAD_TURN_MAX = 100
local EXPLORE_SCAN_EVERY_MS = 10000

State.visitedBuildings = State.visitedBuildings or {}
State.unreachableBuildings = State.unreachableBuildings or {}
State.roadHeading = nil
local exploreScan = nil
local houseProgress = nil

local function bearing(fromX, fromY, toX, toY)
    local deg = math.deg(math.atan2(toX - fromX, -(toY - fromY)))
    return deg - math.floor(deg / 360) * 360
end
State.bearing = bearing

local function angleDiff(a, b)
    local d = a - b
    d = math.abs(d - math.floor(d / 360) * 360)
    return d > 180 and 360 - d or d
end

local function buildingKey(def)
    local ok, id = pcall(function() return def:getID() end)
    return ok and tostring(id) or nil
end

--- Remember the house the player stands in as visited (every state build: cheap).
function State.noteBuilding(player)
    local ok, def = pcall(function()
        local b = player:getCurrentSquare():getBuilding()
        return b and b:getDef() or nil
    end)
    if ok and def then
        local key = buildingKey(def)
        if key and not State.visitedBuildings[key] then
            State.visitedBuildings[key] = true
            exploreScan = nil
        end
    end
end

local function nearestHouse(player)
    local px, py = player:getX(), player:getY()
    local r = State.EXPLORE_HOUSE_TILES
    local list = ArrayList.new()
    getWorld():getMetaGrid():getBuildingsIntersecting(math.floor(px - r), math.floor(py - r), 2 * r, 2 * r, list)
    local best = nil
    for i = 0, list:size() - 1 do
        local def = list:get(i)
        local key = buildingKey(def)
        local explored = false
        pcall(function() explored = def:isAllExplored() end)
        if key and not explored and not State.visitedBuildings[key] and not State.unreachableBuildings[key] then
            local cx, cy = (def:getX() + def:getX2()) / 2, (def:getY() + def:getY2()) / 2
            local dx, dy = cx - px, cy - py
            local dist = math.sqrt(dx * dx + dy * dy)
            if dist <= r and (not best or dist < best.tiles) then
                best = { kind = 'house', key = key, x = cx, y = cy, tiles = dist }
            end
        end
    end
    return best
end

local function isRoad(sq)
    local ok, yes = pcall(function()
        local floor = sq:getFloor()
        local sprite = floor and floor:getSprite()
        local name = sprite and sprite:getName()
        return name ~= nil and string.find(name, 'street', 1, true) ~= nil
    end)
    return ok and yes == true
end

local function roadAhead(player)
    local cell = getCell()
    local px, py, pz = player:getX(), player:getY(), math.floor(player:getZ())
    local r = State.EXPLORE_ROAD_TILES
    local best, bestScore = nil, nil
    for x = math.floor(px) - r, math.floor(px) + r, 2 do
        for y = math.floor(py) - r, math.floor(py) + r, 2 do
            local dx, dy = x + 0.5 - px, y + 0.5 - py
            local dist = math.sqrt(dx * dx + dy * dy)
            if dist >= State.EXPLORE_ROAD_MIN and dist <= r then
                local sq = cell:getGridSquare(x, y, pz)
                if sq and isRoad(sq) then
                    local deg = bearing(px, py, x + 0.5, y + 0.5)
                    local off = State.roadHeading and angleDiff(deg, State.roadHeading) or 0
                    if off <= State.EXPLORE_ROAD_TURN_MAX then
                        -- most in line first, then farther (on along the road, not across it)
                        local score = off - dist * 0.5
                        if not bestScore or score < bestScore then
                            best, bestScore = { kind = 'road', x = x + 0.5, y = y + 0.5, tiles = dist, heading = deg }, score
                        end
                    end
                end
            end
        end
    end
    return best
end

local function nowMsLocal()
    local ok, ms = pcall(getTimestampMs)
    if ok and ms then return ms end
    return os.time() * 1000
end

--- Where explore would head now: { kind = 'house'|'road', x, y, tiles, key? } or nil (random, C).
function State.exploreTarget(player)
    local now = nowMsLocal()
    if exploreScan and now - exploreScan.atMs < EXPLORE_SCAN_EVERY_MS then return exploreScan.target end
    local ok, target = pcall(nearestHouse, player)
    if not ok then target = nil end
    if not target then
        local okR, road = pcall(roadAhead, player)
        target = okR and road or nil
    end
    exploreScan = { atMs = now, target = target }
    return target
end

function State.forgetExploreTarget()
    exploreScan = nil
end

--- After an explore leg toward a house ended: count legs that got no nearer (by 5 tiles); after
--- EXPLORE_HOUSE_STUCK_LEGS the house is unreachable for this session. Returns true when it just became so.
function State.noteHouseLeg(player, target, failed)
    local dx, dy = target.x - player:getX(), target.y - player:getY()
    local d = math.sqrt(dx * dx + dy * dy)
    if not houseProgress or houseProgress.key ~= target.key then
        houseProgress = { key = target.key, best = d, stuck = failed and 1 or 0 }
    elseif d < houseProgress.best - 5 then
        houseProgress.best, houseProgress.stuck = d, 0
    else
        houseProgress.stuck = houseProgress.stuck + 1
    end
    if houseProgress.stuck >= State.EXPLORE_HOUSE_STUCK_LEGS then
        State.unreachableBuildings[target.key] = true
        houseProgress = nil
        exploreScan = nil
        return true
    end
    return false
end

local function exploreReport(player)
    local t = State.exploreTarget(player)
    if not t then return { kind = 'random' } end
    local deg = bearing(player:getX(), player:getY(), t.x, t.y)
    return { kind = t.kind, tiles = math.floor(t.tiles + 0.5), heading = math.floor(deg + 0.5) }
end

-- seq and ts are filled in by the caller.
function State.build(player, skill)
    pcall(State.noteBuilding, player)
    return {
        player = section('player', function() return readPlayer(player) end, {}),
        threats = section('threats', function() return readThreats(player) end,
            { countWithin20 = 0, noticedCount = 0, nearest = Json.array() }),
        inventory = section('inventory', function() return readInventory(player) end,
            { food = 0, drinks = 0 }),
        world = section('world', function() return readWorld(player) end, {}),
        -- tsk_49: where explore would head (house, road or random).
        explore = section('explore', function() return exploreReport(player) end, { kind = 'random' }),
        skill = skill,
    }
end

return State
