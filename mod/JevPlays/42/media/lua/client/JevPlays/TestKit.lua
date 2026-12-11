-- TEST ONLY. Puts the weapons the fight test needs into the player's inventory.
-- The bridge writes Zomboid/Lua/JevPlays/testkit.txt (`npm run cmd -- testkit <kit>`):
--   seq=1765467000123
--   kit=gun
-- This is not a skill: it is not in Action.SKILLS and never reaches the skill list Jev picks from.
-- Every item it adds is marked in its modData, so `clear` takes back only what testkit added.
-- Item names are from the B42 scripts (media/scripts/generated/items/weapon.txt, normal.txt).

local Action = require('JevPlays/Action')

local TestKit = {}

TestKit.FILE = 'JevPlays/testkit.txt'
TestKit.MARK = 'JevPlaysTestkit'

-- No kit name is a prefix of another, so a cut-off kit line never reads as a different kit.
TestKit.KITS = { gun = true, emptygun = true, melee = true, all = true, clear = true }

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
    if lastSeq and seq <= lastSeq then return nil, 'stale' end
    return { seq = seq, kit = kit }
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

--- Carry out one kit. Returns the result line (without the "[JevPlays] testkit: " prefix).
function TestKit.run(player, kit)
    local ok, result = pcall(function()
        if kit == 'clear' then return clear(player) end
        return add(player, kit)
    end)
    if ok then return result end
    return kit .. ' failed: ' .. tostring(result)
end

function TestKit.readFile()
    return Action.readFile(TestKit.FILE)
end

return TestKit
