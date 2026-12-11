-- JevPlays entry point.
-- Every 1000 ms (real time): write the player's state to Zomboid/Lua/JevPlays/state.json.
-- Every 250 ms (real time): read Zomboid/Lua/JevPlays/action.txt and start the skill it asks for.
-- Every tick: move the running skill on.
-- TEST ONLY: every 250 ms also read Zomboid/Lua/JevPlays/testkit.txt (TestKit.lua).

local Json = require('JevPlays/Json')
local State = require('JevPlays/State')
local Action = require('JevPlays/Action')
local Skills = require('JevPlays/Skills')
local TestKit = require('JevPlays/TestKit')

-- Build.lua is written by `npm run deploy` (bridge/src/deploy.ts) into the deployed copy only:
-- it returns the git commit, so console.txt shows which code the game really loaded.
local BUILD = 'dev'
do
    local ok, b = pcall(require, 'JevPlays/Build')
    if ok and type(b) == 'string' and b ~= '' then BUILD = b end
end

local STATE_FILE = 'JevPlays/state.json'
local STATE_INTERVAL_MS = 1000
local ACTION_INTERVAL_MS = 250

local JevPlays = {
    seq = 0,
    lastWriteMs = 0,
    lastReadMs = 0,
    lastErrorMs = {},
    -- seq of the last command handled. nil until action.txt is first read after loading:
    -- that first read only sets the baseline, so a command left over from an earlier session
    -- does not run by itself.
    lastActionSeq = nil,
    run = nil,
    -- The same for testkit.txt, and the last kit's result, which state.json carries to the bridge.
    lastTestkitSeq = nil,
    testkit = nil,
}

local function logThrottled(key, now, msg)
    local last = JevPlays.lastErrorMs[key] or 0
    if now - last > 10000 then
        JevPlays.lastErrorMs[key] = now
        print('[JevPlays] ' .. msg)
    end
end

local function writeState(player, now)
    local state = State.build(player, Skills.report(JevPlays.run, now))
    JevPlays.seq = JevPlays.seq + 1
    state.seq = JevPlays.seq
    state.ts = now
    state.testkit = JevPlays.testkit

    local text = Json.encode(state)
    -- createIfNull = true, append = false: overwrite the whole file each time.
    local writer = getFileWriter(STATE_FILE, true, false)
    writer:write(text)
    writer:close()
end

--- A new command: a different skill replaces the running one (the queue is cleared);
-- the same skill while it is still running keeps going. flee is never blocked.
local function handleCommand(player, now, cmd)
    local run = JevPlays.run
    if run.status == 'running' and run.name == cmd.skill then
        print('[JevPlays] seq ' .. cmd.seq .. ': ' .. cmd.skill .. ' is already running')
        return
    end
    Skills.stop(run, player, now)
    JevPlays.run = Skills.start(cmd.skill, player, now, cmd.seq)
end

local function readAction(player, now)
    local text = Action.readFile()
    if not text then
        -- No file yet: the first command written from now on is new.
        if JevPlays.lastActionSeq == nil then JevPlays.lastActionSeq = 0 end
        return
    end
    if JevPlays.lastActionSeq == nil then
        local cmd = Action.parse(text, nil)
        if cmd then
            JevPlays.lastActionSeq = cmd.seq
            print('[JevPlays] action.txt at seq ' .. cmd.seq .. ' (' .. cmd.skill .. ') left from before; waiting for a newer one')
        end
        return
    end
    local cmd = Action.parse(text, JevPlays.lastActionSeq)
    if not cmd then return end -- incomplete (read again next time) or already handled
    JevPlays.lastActionSeq = cmd.seq
    handleCommand(player, now, cmd)
end

local function readTestkit(player)
    local text = TestKit.readFile()
    if not text then
        if JevPlays.lastTestkitSeq == nil then JevPlays.lastTestkitSeq = 0 end
        return
    end
    if JevPlays.lastTestkitSeq == nil then
        local cmd = TestKit.parse(text, nil)
        if cmd then
            JevPlays.lastTestkitSeq = cmd.seq
            print('[JevPlays] testkit.txt at seq ' .. cmd.seq .. ' (' .. cmd.kit .. ') left from before; waiting for a newer one')
        end
        return
    end
    local cmd = TestKit.parse(text, JevPlays.lastTestkitSeq)
    if not cmd then return end
    JevPlays.lastTestkitSeq = cmd.seq
    local result = TestKit.run(player, cmd.kit)
    print('[JevPlays] testkit: ' .. result)
    JevPlays.testkit = { seq = cmd.seq, result = result }
end

local function onTick()
    local now = getTimestampMs()
    local player = getPlayer()
    if not player or player:isDead() then
        pcall(Skills.restoreCamera) -- a fight that held the camera will not end now
        return
    end

    if not JevPlays.run then
        JevPlays.run = Skills.start('wait', player, now, nil)
    end

    if now - JevPlays.lastReadMs >= ACTION_INTERVAL_MS then
        JevPlays.lastReadMs = now
        local ok, err = pcall(readAction, player, now)
        if not ok then logThrottled('read', now, 'failed to read action: ' .. tostring(err)) end
        local okK, errK = pcall(readTestkit, player)
        if not okK then logThrottled('testkit', now, 'failed to read testkit: ' .. tostring(errK)) end
    end

    local ok, err = pcall(Skills.update, JevPlays.run, player, now)
    if not ok then logThrottled('skill', now, 'skill update failed: ' .. tostring(err)) end

    if now - JevPlays.lastWriteMs >= STATE_INTERVAL_MS then
        JevPlays.lastWriteMs = now
        local okW, errW = pcall(writeState, player, now)
        if not okW then logThrottled('write', now, 'failed to write state: ' .. tostring(errW)) end
    end
end

Events.OnTick.Add(onTick)
print('[JevPlays] loaded build ' .. BUILD .. '; writing ' .. STATE_FILE .. ' every ' .. STATE_INTERVAL_MS
    .. ' ms, reading ' .. Action.FILE .. ' every ' .. ACTION_INTERVAL_MS .. ' ms')

return JevPlays
