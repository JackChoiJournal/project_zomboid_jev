-- Reads the bridge's command file Zomboid/Lua/JevPlays/action.txt.
-- Format: key=value, one per line, for example
--   seq=318
--   skill=flee
--   confidence=0.91
-- Only seq and skill are used; other keys are for debugging.
-- Action.parse is plain Lua 5.1 with no game globals, so it is tested outside the game (fengari).

local Action = {}

Action.FILE = 'JevPlays/action.txt'

Action.SKILLS = { flee = true, fight = true, loot = true, eat = true, wait = true }

local function trim(s)
    return (string.match(s, '^%s*(.-)%s*$'))
end

--- Parse the text of action.txt.
-- Returns { seq = n, skill = name } for a new command, or nil and a reason:
--   'incomplete' - seq or skill missing or malformed (a half-written file); read again later
--   'stale'      - seq is not larger than lastSeq; already handled
-- No skill name is a prefix of another, so a cut-off skill line never reads as a different skill.
function Action.parse(text, lastSeq)
    if type(text) ~= 'string' or text == '' then return nil, 'incomplete' end
    local values = {}
    for line in string.gmatch(text, '[^\r\n]+') do
        local key, value = string.match(line, '^%s*([%w_]+)%s*=(.*)$')
        if key then values[key] = trim(value) end
    end
    local seq = values.seq and string.match(values.seq, '^%d+$') and tonumber(values.seq)
    local skill = values.skill
    if not seq or seq <= 0 or not skill or not Action.SKILLS[skill] then
        return nil, 'incomplete'
    end
    if lastSeq and seq <= lastSeq then
        return nil, 'stale'
    end
    return { seq = seq, skill = skill }
end

--- Read the whole file with the game's getFileReader. Returns the text, or nil if there is no file.
function Action.readFile()
    local reader = getFileReader(Action.FILE, false)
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
