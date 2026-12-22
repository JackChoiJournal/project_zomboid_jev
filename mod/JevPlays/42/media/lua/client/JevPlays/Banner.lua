-- TEST ONLY. A box at the top centre of the screen that says what the test tools are doing
-- (tsk_28: Jack could not tell what a scenario was testing). Only Scenario.lua and the testkit
-- commands revive / clearzombies write to it; Jev's own play never shows it.
--
-- It is a plain UI element: not always-on-top, so MouseGuard (always-on-top, covering the screen)
-- stays above it and still takes every click while the game runs; and it does not consume mouse
-- events (UIElement.setConsumeMouseEvents(false)), so while paused a click on it goes through.
-- It is drawn while the game is paused too (UI is drawn every frame), and what it shows does not
-- run out while paused.

local Banner = {}

Banner.TOP = 24          -- pixels from the top of the screen
Banner.PAD = 12          -- pixels round the text
Banner.FONT = 'Large'    -- UIFont: readable at 1080p

-- Colours: { r, g, b }
Banner.WHITE = { 1, 1, 1 }
Banner.GREY = { 0.8, 0.8, 0.8 }
Banner.GREEN = { 0.45, 1, 0.45 }
Banner.RED = { 1, 0.45, 0.45 }
Banner.YELLOW = { 1, 0.9, 0.4 }

local lines = {}         -- { { text = '...', color = Banner.WHITE }, ... }
local untilMs = nil      -- when it goes away (nil: when replaced)
local el = nil           -- the UI element, made on first use
local changed = false

--- Show these lines for holdMs (nil: until replaced). now: getTimestampMs().
function Banner.set(newLines, holdMs, now)
    lines = newLines or {}
    untilMs = holdMs and ((now or 0) + holdMs) or nil
    changed = true
end

function Banner.clear()
    lines, untilMs, changed = {}, nil, true
end

--- The texts shown now (for tests and logs).
function Banner.texts()
    local out = {}
    for i, l in ipairs(lines) do out[i] = l.text end
    return out
end

local function font()
    return (UIFont and UIFont[Banner.FONT]) or (UIFont and UIFont.Large)
end

Banner.MAX_SHARE = 0.8   -- the box is never wider than this share of the screen

--- Cut text to fit maxW with '...' on the end (a single word too long for a line).
local function cut(text, measure, maxW)
    if measure(text) <= maxW then return text end
    local n = #text
    while n > 0 and measure(string.sub(text, 1, n) .. '...') > maxW do n = n - 1 end
    return string.sub(text, 1, n) .. '...'
end

--- Wrap lines to fit maxW pixels of text, word by word. measure(text) gives a text's width.
--- Returns the wrapped lines ({ text, color }) and the widest one's width.
function Banner.layout(input, measure, maxW)
    local out, widest = {}, 0
    local function add(text, color)
        text = cut(text, measure, maxW)
        out[#out + 1] = { text = text, color = color }
        widest = math.max(widest, measure(text))
    end
    for _, l in ipairs(input) do
        local cur = nil
        for word in string.gmatch(l.text, '%S+') do
            local try = cur and (cur .. ' ' .. word) or word
            if cur and measure(try) > maxW then
                add(cur, l.color)
                cur = word
            else
                cur = try
            end
        end
        if cur then add(cur, l.color) end
    end
    return out, widest
end

--- The box for the current lines on a screen sw pixels wide: { x, y, w, h, lines, lineH }.
function Banner.box(sw, measure, lineH)
    local maxW = math.floor(sw * Banner.MAX_SHARE) - Banner.PAD * 2
    local wrapped, widest = Banner.layout(lines, measure, maxW)
    local w = math.ceil(widest) + Banner.PAD * 2
    local h = #wrapped * lineH + Banner.PAD * 2
    return { x = math.floor((sw - w) / 2), y = Banner.TOP, w = w, h = h, lines = wrapped, lineH = lineH }
end

local function draw(self)
    if #lines == 0 then return end
    local tm = getTextManager()
    local f = font()
    local b = Banner.box(getCore():getScreenWidth(), function(t) return tm:MeasureStringX(f, t) end,
        tm:getFontHeight(f))
    self:setX(b.x)
    self:setY(b.y)
    self:setWidth(b.w)
    self:setHeight(b.h)
    self:drawRect(0, 0, b.w, b.h, 0.8, 0.05, 0.05, 0.05)
    self:drawRectBorder(0, 0, b.w, b.h, 0.9, 0.6, 0.6, 0.6)
    for i, l in ipairs(b.lines) do
        local c = l.color or Banner.WHITE
        self:drawText(l.text, Banner.PAD, Banner.PAD + (i - 1) * b.lineH, c[1], c[2], c[3], 1, f)
    end
end

local function ensure()
    if el or not ISUIElement then return el end
    el = ISUIElement:new(0, 0, 10, 10)
    el:initialise()
    el.jevBanner = true
    el.prerender = draw
    el.render = function() end
    el:addToUIManager()
    pcall(function() el.javaObject:setConsumeMouseEvents(false) end)
    el:setVisible(false)
    return el
end

local lastNow = nil

--- Every frame, paused or not. Lines run out only while the game runs: paused time is added on.
function Banner.update(now, paused)
    if paused and untilMs and lastNow then untilMs = untilMs + (now - lastNow) end
    lastNow = now
    if not paused and untilMs and now >= untilMs then
        lines, untilMs, changed = {}, nil, true
    end
    if not changed then return end
    changed = false
    local ok, e = pcall(ensure)
    if not ok or not e then return end
    -- No bringToTop: MouseGuard must stay above it.
    e:setVisible(#lines > 0)
end

return Banner
