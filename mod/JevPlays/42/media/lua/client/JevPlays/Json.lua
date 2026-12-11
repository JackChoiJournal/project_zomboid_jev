-- Minimal JSON encoder for JevPlays.
-- Supports tables (objects and arrays), strings, numbers, booleans and nil (as null).
-- Written for Lua 5.1 semantics so it runs on Kahlua (Project Zomboid) and in plain Lua.

local Json = {}

local ARRAY_MT = { __jevJsonArray = true }

-- Mark a table as a JSON array, so an empty table encodes as [] instead of {}.
function Json.array(t)
    return setmetatable(t or {}, ARRAY_MT)
end

local ESCAPES = {
    ['"'] = '\\"',
    ['\\'] = '\\\\',
    ['\b'] = '\\b',
    ['\f'] = '\\f',
    ['\n'] = '\\n',
    ['\r'] = '\\r',
    ['\t'] = '\\t',
}

local function escapeChar(c)
    local e = ESCAPES[c]
    if e then return e end
    return string.format('\\u%04x', string.byte(c))
end

local function encodeString(s)
    return '"' .. string.gsub(s, '[%c"\\]', escapeChar) .. '"'
end

local function encodeNumber(n)
    -- NaN and infinities are not valid JSON.
    if n ~= n or n == math.huge or n == -math.huge then
        return 'null'
    end
    if n == math.floor(n) and n > -1e15 and n < 1e15 then
        return string.format('%.0f', n)
    end
    local s = string.format('%.4f', n)
    s = string.gsub(s, '0+$', '')
    s = string.gsub(s, '%.$', '')
    if s == '-0' then s = '0' end
    return s
end

local function isArray(t)
    if getmetatable(t) == ARRAY_MT then return true end
    local n = 0
    for _ in pairs(t) do n = n + 1 end
    if n == 0 then return false end
    for i = 1, n do
        if t[i] == nil then return false end
    end
    return true
end

local encodeValue

local function encodeTable(t, depth)
    if depth > 32 then
        error('Json.encode: table nested too deeply (cycle?)')
    end
    local parts = {}
    if isArray(t) then
        for i = 1, #t do
            parts[#parts + 1] = encodeValue(t[i], depth + 1)
        end
        return '[' .. table.concat(parts, ',') .. ']'
    end
    local keys = {}
    for k in pairs(t) do
        if type(k) ~= 'string' then
            error('Json.encode: object keys must be strings, got ' .. type(k))
        end
        keys[#keys + 1] = k
    end
    table.sort(keys)
    for i = 1, #keys do
        local k = keys[i]
        parts[#parts + 1] = encodeString(k) .. ':' .. encodeValue(t[k], depth + 1)
    end
    return '{' .. table.concat(parts, ',') .. '}'
end

encodeValue = function(v, depth)
    local tv = type(v)
    if v == nil then return 'null' end
    if tv == 'boolean' then return v and 'true' or 'false' end
    if tv == 'number' then return encodeNumber(v) end
    if tv == 'string' then return encodeString(v) end
    if tv == 'table' then return encodeTable(v, depth) end
    error('Json.encode: cannot encode value of type ' .. tv)
end

function Json.encode(v)
    return encodeValue(v, 0)
end

return Json
