-- Reads the bridge's command file Zomboid/Lua/JevPlays/action.txt.
-- Format: key=value, one per line, for example
--   seq=318
--   skill=flee
--   confidence=0.91
-- seq and skill are what every command has; explore also reads heading= (compass degrees) and
-- leg= (tiles), tsk_46. Other keys are for debugging.
-- Action.parse is plain Lua 5.1 with no game globals, so it is tested outside the game (fengari).

local Action = {}

Action.FILE = 'JevPlays/action.txt'

Action.SKILLS = { flee = true, fight = true, loot = true, eat = true, sneak = true, sleep = true, wait = true, explore = true }

local function trim(s)
    return (string.match(s, '^%s*(.-)%s*$'))
end

--- The key=value lines of a command file as a table (TestKit.lua reads its file with this too).
function Action.values(text)
    local values = {}
    if type(text) ~= 'string' then return values end
    for line in string.gmatch(text, '[^\r\n]+') do
        local key, value = string.match(line, '^%s*([%w_]+)%s*=(.*)$')
        if key then values[key] = trim(value) end
    end
    return values
end

--- Parse the text of action.txt.
-- Returns { seq = n, skill = name } for a new command, or nil and a reason:
--   'incomplete' - seq or skill missing or malformed (a half-written file); read again later
--   'stale'      - seq is not larger than lastSeq; already handled
-- No skill name is a prefix of another, so a cut-off skill line never reads as a different skill.
function Action.parse(text, lastSeq)
    if type(text) ~= 'string' or text == '' then return nil, 'incomplete' end
    local values = Action.values(text)
    local seq = values.seq and string.match(values.seq, '^%d+$') and tonumber(values.seq)
    local skill = values.skill
    if not seq or seq <= 0 or not skill or not Action.SKILLS[skill] then
        return nil, 'incomplete'
    end
    if lastSeq and seq <= lastSeq then
        return nil, 'stale'
    end
    local cmd = { seq = seq, skill = skill }
    for _, key in ipairs({ 'heading', 'leg' }) do
        local n = values[key] and string.match(values[key], '^%d+%.?%d*$') and tonumber(values[key])
        if n then cmd[key] = n end
    end
    return cmd
end

--- Read the whole file (action.txt unless another is named) with the game's getFileReader.
-- Returns the text, or nil if there is no file.
function Action.readFile(name)
    local reader = getFileReader(name or Action.FILE, false)
    if not reader then return nil end
    local lines = {}
    local ok, err = pcall(function()
        while true do
            local line = reader:readLine()
            if line == nil then break end
            lines[#lines + 1] = line
        end
    end)
    reader:close()
    if not ok then error(err) end
    return table.concat(lines, '\n')
end

return Action
