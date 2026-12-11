-- JevPlays entry point: once per real-time second, write the player's state to
-- Zomboid/Lua/JevPlays/state.json for jev-zomboid-bridge to read.

local Json = require('JevPlays/Json')
local State = require('JevPlays/State')

local STATE_FILE = 'JevPlays/state.json'
local INTERVAL_MS = 1000

local JevPlays = {
    seq = 0,
    lastWriteMs = 0,
    lastErrorMs = 0,
    -- M1 never runs a skill; M2 replaces this with the active skill.
    skill = { name = 'wait', status = 'running', elapsedSec = 0 },
    skillStartMs = nil,
}

local function writeState(player, now)
    if not JevPlays.skillStartMs then JevPlays.skillStartMs = now end
    JevPlays.skill.elapsedSec = math.floor((now - JevPlays.skillStartMs) / 1000)

    local state = State.build(player, JevPlays.skill)
    JevPlays.seq = JevPlays.seq + 1
    state.seq = JevPlays.seq
    state.ts = now

    local text = Json.encode(state)
    -- createIfNull = true, append = false: overwrite the whole file each time.
    local writer = getFileWriter(STATE_FILE, true, false)
    writer:write(text)
    writer:close()
end

local function onTick()
    local now = getTimestampMs()
    if now - JevPlays.lastWriteMs < INTERVAL_MS then return end
    JevPlays.lastWriteMs = now

    local player = getPlayer()
    if not player or player:isDead() then return end

    local ok, err = pcall(writeState, player, now)
    if not ok and now - JevPlays.lastErrorMs > 10000 then
        JevPlays.lastErrorMs = now
        print('[JevPlays] failed to write state: ' .. tostring(err))
    end
end

Events.OnTick.Add(onTick)
print('[JevPlays] loaded; writing ' .. STATE_FILE .. ' every ' .. INTERVAL_MS .. ' ms')

return JevPlays
