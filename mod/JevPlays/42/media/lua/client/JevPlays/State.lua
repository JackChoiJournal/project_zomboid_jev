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

local function readThreats(player)
    local px, py, pz = player:getX(), player:getY(), player:getZ()
    local found = {}
    local zombies = getCell():getZombieList()
    for i = 0, zombies:size() - 1 do
        local z = zombies:get(i)
        if z and not z:isDead() and math.abs(z:getZ() - pz) < 1 then
            local dx, dy = z:getX() - px, z:getY() - py
            local dist = math.sqrt(dx * dx + dy * dy)
            if dist <= THREAT_RADIUS then
                found[#found + 1] = { dist = dist, dx = dx, dy = dy }
            end
        end
    end
    table.sort(found, function(a, b) return a.dist < b.dist end)
    local nearest = Json.array()
    for i = 1, math.min(NEAREST_COUNT, #found) do
        local f = found[i]
        nearest[i] = { dist = math.floor(f.dist * 10 + 0.5) / 10, dir = compass(f.dx, f.dy) }
    end
    return { countWithin20 = #found, nearest = nearest }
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
-- within CONTAINER_FAR_RADIUS. Nearest first, entries as in findContainers.
function State.findLootTargets(player)
    local near = State.findContainers(player, CONTAINER_RADIUS)
    if #near > 0 then return near end
    return State.findContainers(player, CONTAINER_FAR_RADIUS)
end

-- The last wide count, reused for CONTAINER_FAR_EVERY_MS: { atMs, count, nearest }.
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
        return { count = #near, nearest = near[1].dist }
    end
    local now = nowMs()
    if not farCount or now - farCount.atMs >= CONTAINER_FAR_EVERY_MS then
        local far = State.findContainers(player, CONTAINER_FAR_RADIUS)
        farCount = { atMs = now, count = #far, nearest = far[1] and far[1].dist or nil }
    end
    return { count = farCount.count, nearest = farCount.nearest }
end

local function isCleanWater(obj, sq)
    local ok, yes = pcall(function()
        if sq:getFloor() == obj then return false end -- puddles and rivers are floor tiles
        return obj:hasWater() and not obj:isTaintedWater()
    end)
    return ok and yes == true
end

--- Clean water the player could drink from within radius on the player's floor, nearest first.
-- Each entry: { object, square, key, dist }.
function State.findWater(player, radius)
    radius = radius or WATER_RADIUS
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

-- The last water scan, reused for WATER_EVERY_MS: { atMs, nearest }.
local waterScan = nil

local function nearestWater(player)
    local now = nowMs()
    if not waterScan or now - waterScan.atMs >= WATER_EVERY_MS then
        local w = State.findWater(player)
        waterScan = { atMs = now, nearest = w[1] and w[1].dist or nil }
    end
    return waterScan.nearest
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
    return {
        hour = gt:getHour(),
        isNight = gt:isNight(),
        unlootedContainersNearby = containers.count,
        nearestContainerTiles = containers.nearest and math.floor(containers.nearest * 10 + 0.5) / 10 or nil,
        waterSourceTiles = section('water', function()
            local d = nearestWater(player)
            return d and math.floor(d * 10 + 0.5) / 10 or nil
        end, nil),
    }
end

-- seq and ts are filled in by the caller.
function State.build(player, skill)
    return {
        player = section('player', function() return readPlayer(player) end, {}),
        threats = section('threats', function() return readThreats(player) end,
            { countWithin20 = 0, nearest = Json.array() }),
        inventory = section('inventory', function() return readInventory(player) end,
            { food = 0, drinks = 0 }),
        world = section('world', function() return readWorld(player) end, {}),
        skill = skill,
    }
end

return State
