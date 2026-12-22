-- TEST ONLY. Puts the weapons the fight test needs into the player's inventory.
-- The bridge writes Zomboid/Lua/JevPlays/testkit.txt (`npm run cmd -- testkit <kit>`):
--   seq=1765467000123
--   range=30            (optional, nozombies only: tiles, 1 to Rescue.MAX_RANGE; 10 when left out)
--   kit=gun
-- Kits: gun, emptygun, melee, all, clear (weapons), and two that keep a test going (Rescue.lua):
--   revive     heal the player fully (wounds, bites, infection) and clear zombies within 10 tiles;
--   nozombies  clear zombies within `range` tiles (`npm run cmd -- clearzombies [n]`).
-- And one for the M3 check that Jev runs from a crowd (tsk_34):
--   horde      spawn `count` zombies (12 when left out) 6-12 tiles off, spread over the half
--              circle in front of the player, coming for it (`npm run cmd -- horde [n]`):
--   seq=1765467000123
--   count=15
--   kit=horde
-- And one for the sleep check (tsk_48):
--   tired      set the player's tiredness to TestKit.TIRED_FATIGUE (0.9, the game's "Ridiculously
--              Tired" icon) so sleep can be seen without waiting (`npm run cmd -- tired`).
-- This is not a skill: it is not in Action.SKILLS and never reaches the skill list Jev picks from.
-- Every item it adds is marked in its modData, so `clear` takes back only what testkit added.
-- Item names are from the B42 scripts (media/scripts/generated/items/weapon.txt, normal.txt).

local Action = require('JevPlays/Action')
local Rescue = require('JevPlays/Rescue')

local TestKit = {}

TestKit.FILE = 'JevPlays/testkit.txt'
TestKit.MARK = 'JevPlaysTestkit'

-- No kit name is a prefix of another, so a cut-off kit line never reads as a different kit
-- (that is why clearzombies is `nozombies` here: `clear` would be a prefix of it).
TestKit.KITS = { gun = true, emptygun = true, melee = true, all = true, clear = true, revive = true,
    nozombies = true, horde = true, tired = true }
TestKit.REVIVE_RANGE = 10   -- revive clears zombies this close, as a scenario does before it starts
TestKit.TIRED_FATIGUE = 0.9 -- tiredness the tired kit sets
TestKit.HORDE_COUNT = 12    -- zombies horde spawns when no count is given
TestKit.HORDE_MAX = 40      -- most one horde command spawns
TestKit.HORDE_MIN_DIST, TestKit.HORDE_MAX_DIST = 6, 12
TestKit.HORDE_ARC = 180     -- degrees: the half circle in front, so there is a way out behind

-- What each kit adds: { full type, function that sets the item up (or nil) }.
local ITEMS = {
    -- A 9mm pistol with a full magazine in and a round chambered, and a box of 9mm rounds.
    gun = {
        { 'Base.Pistol', function(gun)
            gun:setContainsClip(true)
            gun:setCurrentAmmoCount(gun:getMaxAmmo())
            gun:setRoundChambered(true)
        end },
        { 'Base.Bullets9mmBox' },
    },
    -- A .357 revolver with nothing in it. It takes other rounds than the gun kit's box.
    emptygun = {
        { 'Base.Revolver', function(gun)
            gun:setCurrentAmmoCount(0)
            gun:setRoundChambered(false)
        end },
    },
    melee = {
        { 'Base.BaseballBat' },
    },
}
ITEMS.all = {}
for _, kit in ipairs({ 'gun', 'emptygun', 'melee' }) do
    for _, entry in ipairs(ITEMS[kit]) do ITEMS.all[#ITEMS.all + 1] = entry end
end

--- Parse testkit.txt. Returns { seq = n, kit = name }, or nil and 'incomplete' or 'stale'
-- (the same rules as Action.parse).
function TestKit.parse(text, lastSeq)
    if type(text) ~= 'string' or text == '' then return nil, 'incomplete' end
    local values = Action.values(text)
    local seq = values.seq and string.match(values.seq, '^%d+$') and tonumber(values.seq)
    local kit = values.kit
    if not seq or seq <= 0 or not kit or not TestKit.KITS[kit] then return nil, 'incomplete' end
    local count = nil
    if values.count then
        count = string.match(values.count, '^%d+$') and tonumber(values.count)
        if not count or count < 1 or count > TestKit.HORDE_MAX then return nil, 'incomplete' end
    end
    local range = nil
    if values.range then
        range = string.match(values.range, '^%d+$') and tonumber(values.range)
        if not range or range < 1 or range > Rescue.MAX_RANGE then return nil, 'incomplete' end
    end
    if lastSeq and seq <= lastSeq then return nil, 'stale' end
    return { seq = seq, kit = kit, range = range, count = count }
end

local function isMarked(item)
    local data = item:getModData()
    return data ~= nil and data[TestKit.MARK] == true
end

local function describe(item)
    local name = item:getDisplayName()
    if instanceof(item, 'HandWeapon') and item:isAimedFirearm() then
        local rounds = item:getCurrentAmmoCount()
        if item:haveChamber() and item:isRoundChambered() then rounds = rounds + 1 end
        name = name .. ' (' .. rounds .. ' rounds)'
    end
    return name
end

local function add(player, kit)
    local inv = player:getInventory()
    local added = {}
    for _, entry in ipairs(ITEMS[kit]) do
        local item = inv:AddItem(entry[1])
        if not item then error('the game has no item ' .. entry[1]) end
        item:getModData()[TestKit.MARK] = true
        if entry[2] then entry[2](item) end
        added[#added + 1] = describe(item)
    end
    return kit .. ' added ' .. table.concat(added, ', ')
end

local function clear(player)
    local items = player:getInventory():getAllEvalRecurse(isMarked)
    local removed = {}
    for i = 0, items:size() - 1 do
        local item = items:get(i)
        if player:getPrimaryHandItem() == item or player:getSecondaryHandItem() == item then
            player:removeFromHands(item)
        end
        removed[#removed + 1] = item:getDisplayName()
        item:getContainer():DoRemoveItem(item)
    end
    if #removed == 0 then return 'clear removed nothing (no testkit items)' end
    return 'clear removed ' .. #removed .. ': ' .. table.concat(removed, ', ')
end

local function plural(n, word)
    return n .. ' ' .. word .. (n == 1 and '' or 's')
end

local function revive(player)
    local why = Rescue.danger(player) or 'nothing wrong'
    if not Rescue.heal(player) then error('the game did not take RestoreToFullHealth') end
    local gone = Rescue.clearZombies(player, TestKit.REVIVE_RANGE)
    return string.format('revive healed the player (was: %s); removed %s within %d tiles', why,
        plural(gone, 'zombie'), TestKit.REVIVE_RANGE)
end

local function noZombies(player, range)
    range = range or TestKit.REVIVE_RANGE
    return string.format('clearzombies removed %s within %d tiles', plural(Rescue.clearZombies(player, range), 'zombie'),
        range)
end

--- Spawn count zombies 6-12 tiles off, spread over the half circle the player faces, each told
--- about the player so it comes. Squares that are blocked or water are passed over (a farther
--- one on the same line is tried). Returns how many the game spawned.
local function horde(player, count)
    count = count or TestKit.HORDE_COUNT
    local fwd = player:getForwardDirection()
    local base = math.atan2(fwd:getY(), fwd:getX())
    local px, py, pz = player:getX(), player:getY(), math.floor(player:getZ())
    local cell = getCell()
    local spread = TestKit.HORDE_MAX_DIST - TestKit.HORDE_MIN_DIST
    local spawned = 0
    for i = 1, count do
        -- Evenly over the arc, from one end to the other; distances step through 6..12.
        local frac = count == 1 and 0.5 or (i - 1) / (count - 1)
        local a = base + math.rad((frac - 0.5) * TestKit.HORDE_ARC)
        local start = TestKit.HORDE_MIN_DIST + ((i - 1) * 3) - math.floor(((i - 1) * 3) / (spread + 1)) * (spread + 1)
        for k = 0, spread do
            local d = start + k
            if d > TestKit.HORDE_MAX_DIST then d = d - spread - 1 end
            local x, y = math.floor(px + math.cos(a) * d), math.floor(py + math.sin(a) * d)
            local sq = cell:getGridSquare(x, y, pz)
            if sq and sq:isFree(false) and not sq:isWaterSquare() then
                local list = addZombiesInOutfit(x, y, pz, 1, nil, 50, false, false, false, false, false, false, 1.0)
                if list and list:size() > 0 then
                    local z = list:get(0)
                    z:getModData()[TestKit.MARK] = 'horde'
                    pcall(function() z:spotted(player, true) end)
                    pcall(function() z:pathToCharacter(player) end)
                    spawned = spawned + 1
                end
                break
            end
        end
    end
    return spawned
end
TestKit.horde = horde

--- Carry out one kit. Returns the result line (without the "[JevPlays] testkit: " prefix).
--- `range` is for nozombies only; `count` for horde only.
function TestKit.run(player, kit, range, count)
    if Rescue.isDead(player) then
        return (kit == 'nozombies' and 'clearzombies' or kit) .. ' failed: ' .. Rescue.DEAD_ADVICE
    end
    local ok, result = pcall(function()
        if kit == 'clear' then return clear(player) end
        if kit == 'revive' then return revive(player) end
        if kit == 'nozombies' then return noZombies(player, range) end
        if kit == 'tired' then
            player:getStats():set(CharacterStat.FATIGUE, TestKit.TIRED_FATIGUE)
            return string.format('tired: tiredness set to %.2f', TestKit.TIRED_FATIGUE)
        end
        if kit == 'horde' then
            local asked = count or TestKit.HORDE_COUNT
            local n = horde(player, asked)
            return string.format('horde spawned %d of %d zombies %d-%d tiles off', n, asked, TestKit.HORDE_MIN_DIST,
                TestKit.HORDE_MAX_DIST)
        end
        return add(player, kit)
    end)
    if ok then return result end
    return kit .. ' failed: ' .. tostring(result)
end

TestKit.BANNER_MS = 6000   -- a revive / clearzombies result stays on the banner this long

--- The banner line for a testkit result (tsk_28): revive, clearzombies and horde; nil for the
--- item kits, which scenarios use quietly. { text, color }.
function TestKit.bannerLine(kit, result)
    if kit == 'horde' or kit == 'tired' then
        local Banner = require('JevPlays/Banner')
        local failed = string.find(result, ' failed: ', 1, true) or string.find(result, 'spawned 0 of', 1, true)
        return { text = result, color = failed and Banner.RED or Banner.GREEN }
    end
    if kit ~= 'revive' and kit ~= 'nozombies' then return nil end
    local name = kit == 'revive' and 'revive' or 'clearzombies'
    local Banner = require('JevPlays/Banner')
    if string.find(result, ' failed: ', 1, true) then
        local why = string.find(result, 'already dead', 1, true)
            and 'the player is dead; click CONTINUE WITH NEW CHARACTER on the death screen'
            or string.match(result, ' failed: (.*)$')
        return { text = name .. ' failed: ' .. why, color = Banner.RED }
    end
    local n, r = string.match(result, 'removed (%d+) zombies? within (%d+) tiles')
    if kit == 'revive' then
        local was = string.match(result, '%(was: (.-)%)') or ''
        return { text = string.format('revive: healed (was: %s); removed %s zombies within %s tiles', was, n or '?', r or '?'),
            color = Banner.GREEN }
    end
    return { text = string.format('clearzombies: removed %s zombies within %s tiles', n or '?', r or '?'), color = Banner.GREEN }
end

function TestKit.readFile()
    return Action.readFile(TestKit.FILE)
end

return TestKit
