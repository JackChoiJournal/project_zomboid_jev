-- TEST ONLY. Keeps the test character alive and the area clear while a person tests the mod
-- (tsk_25): used by Scenario.lua while a scenario runs and by the testkit commands `revive` and
-- `nozombies` (`npm run cmd -- revive`, `npm run cmd -- clearzombies [n]`). Nothing else calls it:
-- Jev's own play never heals or clears zombies this way.
--
-- What the game allows (B42, decompiled):
-- - BodyDamage.RestoreToFullHealth heals every body part, clears bites and infection and sets
--   health to 100, but also resets the player's stats (hunger, thirst...): heal puts those two back.
-- - Once the player is dead there is no way back from Lua: IsoPlayer.OnDeath deletes the
--   character's save file and the body becomes a corpse. The death screen's 新角色 button
--   (CONTINUE WITH NEW CHARACTER) goes on in the same world.

local Rescue = {}

Rescue.SAFE_HEALTH = 50   -- overall body health (0-100) under which the player is healed
Rescue.MAX_RANGE = 50     -- clearzombies range limit, so one command never walks a huge area
Rescue.DEAD_ADVICE = 'the player is already dead and the game cannot bring them back '
    .. '(it made a corpse and deleted this character\'s save); on the death screen click '
    .. '新角色 (CONTINUE WITH NEW CHARACTER) to go on in the same world'

local function bodyDamage(player)
    local ok, bd = pcall(function() return player:getBodyDamage() end)
    return ok and bd or nil
end

function Rescue.isDead(player)
    local ok, dead = pcall(function() return player:isDead() end)
    return ok and dead == true
end

function Rescue.bites(player)
    local bd = bodyDamage(player)
    local ok, n = pcall(function() return bd:getNumPartsBitten() end)
    return ok and tonumber(n) or 0
end

--- Why the player needs healing now ('infected', 'bitten 1', 'health 32'), or nil.
function Rescue.danger(player)
    if Rescue.isDead(player) then return nil end
    local bd = bodyDamage(player)
    if not bd then return nil end
    local okI, infected = pcall(function() return bd:IsInfected() end)
    if okI and infected then return 'infected' end
    local bites = Rescue.bites(player)
    if bites > 0 then return 'bitten ' .. bites end
    local okH, health = pcall(function() return bd:getOverallBodyHealth() end)
    if okH and tonumber(health) and health < Rescue.SAFE_HEALTH then
        return string.format('health %d', math.floor(health))
    end
    return nil
end

--- Full health, no wounds, bites or infection; hunger and thirst stay what they were.
--- Returns true when the game took it.
function Rescue.heal(player)
    local bd = bodyDamage(player)
    if not bd then return false end
    local stats = player:getStats()
    local okS, hunger, thirst = pcall(function()
        return stats:get(CharacterStat.HUNGER), stats:get(CharacterStat.THIRST)
    end)
    local ok = pcall(function() bd:RestoreToFullHealth() end)
    if okS then
        pcall(function()
            stats:set(CharacterStat.HUNGER, hunger)
            stats:set(CharacterStat.THIRST, thirst)
        end)
    end
    return ok
end

--- Remove live zombies within `radius` tiles of the player on its floor, except those `keep(z)`
--- says to leave. Returns how many went.
function Rescue.clearZombies(player, radius, keep)
    local px, py, pz = player:getX(), player:getY(), player:getZ()
    local zombies = getCell():getZombieList()
    local gone = {}
    for i = 0, zombies:size() - 1 do
        local z = zombies:get(i)
        if z and not z:isDead() and not (keep and keep(z)) and math.abs(z:getZ() - pz) < 1 then
            local dx, dy = z:getX() - px, z:getY() - py
            if dx * dx + dy * dy <= radius * radius then gone[#gone + 1] = z end
        end
    end
    for _, z in ipairs(gone) do
        z:removeFromWorld()
        z:removeFromSquare()
    end
    return #gone
end

return Rescue
