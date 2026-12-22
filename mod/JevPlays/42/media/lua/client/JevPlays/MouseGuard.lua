-- Keeps the person's mouse clicks off the character while the game runs (tsk_19: Jev plays,
-- so Jack's mouse must not make the character attack, aim or turn).
--
-- How the game reads the mouse (decompiled B42):
-- - The Attack and Aim key bindings are mouse buttons by default. CharacterInputKeyBinding
--   .isKeyDownInWorld -> GameKeyboard.isKeyDown -> Mouse.isButtonDownUICheck, which is false
--   while the press was taken by a UI element (UIManager.updateMouseButtons ->
--   Mouse.UIBlockButtonDown). Right-click menus (OnObjectRightMouseButtonUp) and OnMouseDown
--   are not sent for a press a UI element took either.
-- - With no aim key held, the character never turns toward the cursor (IsoPlayer.getAimVector
--   is zero), so blocking the aim button also stops the turning. A raised gun is the exception:
--   the game aims it at the real cursor every frame (IsoGameCharacter.update -> setAngleFromAim
--   -> AimingReticle -> Mouse.getXA), which Lua cannot change, so fight does not use guns (tsk_19).
--
-- So while the game is not paused, an invisible element covering the whole screen sits on top
-- of every other UI element and takes every left and right press and every mouse move. When
-- the game is paused (or there is no living player: death screen, menus) it is hidden and the
-- mouse works as usual. The wheel is left alone: it only zooms the camera.

local MouseGuard = {}

local guard = nil       -- the element, made on first use
local shown = false

local function eat() return true end

local function screenSize()
    local core = getCore()
    return core:getScreenWidth(), core:getScreenHeight()
end

local function create()
    if not ISUIElement then return nil end
    local w, h = screenSize()
    local el = ISUIElement:new(0, 0, w, h)
    el:initialise()
    el.jevMouseGuard = true
    el.prerender = function() end
    el.render = function() end
    el.onMouseDown = eat
    el.onMouseUp = eat
    el.onMouseDoubleClick = eat
    el.onRightMouseDown = eat
    el.onRightMouseUp = eat
    el.onMouseMove = eat
    el:setAlwaysOnTop(true)
    el:addToUIManager()
    el:setVisible(false)
    return el
end

local function logChange(on)
    print('[JevPlays] mouse guard ' .. (on and 'on: clicks in the game window are ignored until the game is paused'
        or 'off: the mouse works'))
end

--- Every tick. active: there is a living player whose game Jev plays.
function MouseGuard.update(active)
    local paused = isGamePaused and isGamePaused() or false
    local want = active and not paused
    if want and not guard then guard = create() end
    if not guard then return end
    if want then
        local w, h = screenSize()
        if guard:getWidth() ~= w or guard:getHeight() ~= h then
            guard:setWidth(w)
            guard:setHeight(h)
        end
        if not shown then guard:setVisible(true) end
        -- Windows opened later go on top of it; put it back over them.
        guard:bringToTop()
    elseif shown then
        guard:setVisible(false)
    end
    if want ~= shown then
        shown = want
        logChange(want)
    end
end

function MouseGuard.isOn()
    return shown
end

return MouseGuard
