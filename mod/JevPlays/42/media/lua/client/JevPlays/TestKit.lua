-- TEST ONLY. Puts the weapons the fight test needs into the player's inventory.
-- The bridge writes Zomboid/Lua/JevPlays/testkit.txt (`npm run cmd -- testkit <kit>`):
--   seq=1765467000123
--   range=30            (optional, nozombies only: tiles, 1 to Rescue.MAX_RANGE; 10 when left out)
--   kit=gun
-- Kits: gun, emptygun, melee, all, clear (weapons), and two that keep a test going (Rescue.lua):
--   revive     heal the player fully (wounds, bites, infection) and clear zombies within 10 tiles;
--   nozombies  clear zombies within `range` tiles (`npm run cmd -- clearzombies [n]`).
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
    nozombies = true }
TestKit.REVIVE_RANGE = 10   -- revive clears zombies this close, as a scenario does before it starts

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
    local range = nil
    if values.range then
        range = string.match(values.range, '^%d+$') and tonumber(values.range)
        if not range or range < 1 or range > Rescue.MAX_RANGE then return nil, 'incomplete' end
    end
    if lastSeq and seq <= lastSeq then return nil, 'stale' end
    return { seq = seq, kit = kit, range = range }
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

--- Carry out one kit. Returns the result line (without the "[JevPlays] testkit: " prefix).
--- `range` is for nozombies only.
function TestKit.run(player, kit, range)
    if Rescue.isDead(player) then
        return (kit == 'nozombies' and 'clearzombies' or kit) .. ' failed: ' .. Rescue.DEAD_ADVICE
    end
    local ok, result = pcall(function()
        if kit == 'clear' then return clear(player) end
        if kit == 'revive' then return revive(player) end
        if kit == 'nozombies' then return noZombies(player, range) end
        return add(player, kit)
    end)
    if ok then return result end
    return kit .. ' failed: ' .. tostring(result)
end

TestKit.BANNER_MS = 6000   -- a revive / clearzombies result stays on the banner this long

--- The banner line for a testkit result (tsk_28): revive and clearzombies only; nil for the
--- item kits, which scenarios use quietly. { text, color }.
function TestKit.bannerLine(kit, result)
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
