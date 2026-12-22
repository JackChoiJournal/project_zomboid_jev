-- JevPlays entry point.
-- Every 1000 ms (real time): write the player's state to Zomboid/Lua/JevPlays/state.json.
-- Every 250 ms (real time): read Zomboid/Lua/JevPlays/action.txt and start the skill it asks for.
-- Every tick: move the running skill on. Every frame, paused or not: keep the person's mouse clicks
-- off the character while the game is not paused (MouseGuard.lua).
-- TEST ONLY: every 250 ms also read Zomboid/Lua/JevPlays/testkit.txt (TestKit.lua) and
-- scenario.txt (Scenario.lua), and move a running scenario on every tick.

local Json = require('JevPlays/Json')
local State = require('JevPlays/State')
local Action = require('JevPlays/Action')
local Skills = require('JevPlays/Skills')
local TestKit = require('JevPlays/TestKit')
local Scenario = require('JevPlays/Scenario')
local MouseGuard = require('JevPlays/MouseGuard')
local Banner = require('JevPlays/Banner')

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
    -- The same for scenario.txt; scenario = { seq, lines } carries the result lines to the bridge.
    lastScenarioSeq = nil,
    scenario = nil,
}

local SCENARIO_MAX_LINES = 40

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
    state.scenario = JevPlays.scenario
    -- M3: the bridge does not ask Jev while a scenario runs (it owns the character then).
    state.scenarioRunning = Scenario.running()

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
    JevPlays.run = Skills.start(cmd.skill, player, now, cmd.seq, cmd)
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
    local result = TestKit.run(player, cmd.kit, cmd.range, cmd.count)
    print('[JevPlays] testkit: ' .. result)
    local line = TestKit.bannerLine(cmd.kit, result)
    if line then pcall(Banner.set, { line }, TestKit.BANNER_MS, getTimestampMs()) end
    JevPlays.testkit = { seq = cmd.seq, result = result }
end

-- What Scenario.lua may do to the running skill, and where its result lines go.
local scenarioCtx = {
    startSkill = function(name)
        local player, now = getPlayer(), getTimestampMs()
        Skills.stop(JevPlays.run, player, now)
        JevPlays.run = Skills.start(name, player, now, nil)
        return JevPlays.run
    end,
    stopSkill = function()
        if JevPlays.run and JevPlays.run.status == 'running' and JevPlays.run.name ~= 'wait' then
            local player, now = getPlayer(), getTimestampMs()
            Skills.stop(JevPlays.run, player, now)
            JevPlays.run = Skills.start('wait', player, now, nil)
        end
    end,
    report = function(line)
        local s = JevPlays.scenario
        if not s then return end
        s.lines[#s.lines + 1] = line
        if #s.lines > SCENARIO_MAX_LINES then table.remove(s.lines, 1) end
    end,
}

local function readScenario(player, now)
    local text = Scenario.readFile()
    if not text then
        if JevPlays.lastScenarioSeq == nil then JevPlays.lastScenarioSeq = 0 end
        return
    end
    if JevPlays.lastScenarioSeq == nil then
        local cmd = Scenario.parse(text, nil)
        if cmd then
            JevPlays.lastScenarioSeq = cmd.seq
            print('[JevPlays] scenario.txt at seq ' .. cmd.seq .. ' (' .. cmd.name .. ') left from before; waiting for a newer one')
        end
        return
    end
    local cmd = Scenario.parse(text, JevPlays.lastScenarioSeq)
    if not cmd then return end
    JevPlays.lastScenarioSeq = cmd.seq
    JevPlays.scenario = { seq = cmd.seq, lines = Json.array({}) }
    Scenario.start(cmd.name, cmd.seq, player, now, scenarioCtx, cmd.times)
end

local function onTick()
    local now = getTimestampMs()
    local player = getPlayer()
    if not player or player:isDead() then
        pcall(Skills.restoreCamera) -- a fight that held the camera will not end now
        -- `revive` must still answer, if only to say it is too late.
        if player and now - JevPlays.lastReadMs >= ACTION_INTERVAL_MS then
            JevPlays.lastReadMs = now
            local okK, errK = pcall(readTestkit, player)
            if not okK then logThrottled('testkit', now, 'failed to read testkit: ' .. tostring(errK)) end
        end
        -- A scenario still running must say the player died and clean up.
        if player and Scenario.running() then
            local okSc, errSc = pcall(Scenario.update, player, now, scenarioCtx)
            if not okSc then logThrottled('scenario-update', now, 'scenario update failed: ' .. tostring(errSc)) end
        end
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
        local okS, errS = pcall(readScenario, player, now)
        if not okS then logThrottled('scenario', now, 'failed to read scenario: ' .. tostring(errS)) end
    end

    local okSc, errSc = pcall(Scenario.update, player, now, scenarioCtx)
    if not okSc then logThrottled('scenario-update', now, 'scenario update failed: ' .. tostring(errSc)) end

    local ok, err = pcall(Skills.update, JevPlays.run, player, now)
    if not ok then logThrottled('skill', now, 'skill update failed: ' .. tostring(err)) end

    if now - JevPlays.lastWriteMs >= STATE_INTERVAL_MS then
        JevPlays.lastWriteMs = now
        local okW, errW = pcall(writeState, player, now)
        if not okW then logThrottled('write', now, 'failed to write state: ' .. tostring(errW)) end
    end
end

-- The mouse guard must also hide when the game is paused, and OnTick stops while paused
-- (IngameState.updateInternal sends OnTickEvenPaused every frame, OnTick only when running).
local function onTickEvenPaused()
    local player = getPlayer()
    local alive = player ~= nil and not player:isDead()
    local ok, err = pcall(MouseGuard.update, alive)
    if not ok then logThrottled('mouse-guard', getTimestampMs(), 'mouse guard failed: ' .. tostring(err)) end
    local paused = isGamePaused and isGamePaused() or false
    local okB, errB = pcall(Banner.update, getTimestampMs(), paused)
    if not okB then logThrottled('banner', getTimestampMs(), 'banner failed: ' .. tostring(errB)) end
end

Events.OnTick.Add(onTick)
if Events.OnTickEvenPaused then
    Events.OnTickEvenPaused.Add(onTickEvenPaused)
else
    print('[JevPlays] no OnTickEvenPaused event: the mouse guard runs on OnTick and may stay on while paused')
    Events.OnTick.Add(onTickEvenPaused)
end
print('[JevPlays] loaded build ' .. BUILD .. '; writing ' .. STATE_FILE .. ' every ' .. STATE_INTERVAL_MS
    .. ' ms, reading ' .. Action.FILE .. ' every ' .. ACTION_INTERVAL_MS .. ' ms')

return JevPlays
