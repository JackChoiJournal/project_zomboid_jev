// Runs the mod's Lua (Action.lua, Skills.lua, Main.lua) in fengari with stand-ins for the game's
// globals. fengari is Lua 5.3 and the game uses Kahlua (Lua 5.1); the mod sticks to what both have.
// This checks the mod's own logic (parsing, seq handling, skill lifecycle, interrupts), not the
// game's timed actions, which only the in-game test can check.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error fengari ships no types
import fengari from 'fengari';

const { lua, lauxlib, lualib, to_luastring, to_jsstring } = fengari;

const luaRoot = fileURLToPath(new URL('../../mod/JevPlays/42/media/lua/client/', import.meta.url));
const modDir = path.join(luaRoot, 'JevPlays');

// Stand-ins for the game globals the mod touches. Kept small: only what these tests reach.
const STUBS = String.raw`
-- Kahlua (Lua 5.1) has math.atan2; Lua 5.3 folded it into math.atan.
math.atan2 = math.atan2 or function(y, x) return math.atan(y, x) end
LOG = {}
print = function(s) LOG[#LOG + 1] = tostring(s) end
-- Game events the mod listens to: HANDLERS[name] holds what it added; FIRE_EVENT calls them.
HANDLERS = {}
Events = setmetatable({}, { __index = function(t, name)
  local e = { Add = function(f) HANDLERS[name] = HANDLERS[name] or {}; table.insert(HANDLERS[name], f) end }
  rawset(t, name, e)
  return e
end })
function FIRE_EVENT(name, ...)
  for _, f in ipairs(HANDLERS[name] or {}) do f(...) end
end
-- Core options: "Pan Camera While Aiming" is on, as in a default install.
PAN_CAMERA = true
CORE = {}
function CORE:getOptionPanCameraWhileAiming() return PAN_CAMERA end
function CORE:setOptionPanCameraWhileAiming(v) PAN_CAMERA = v end
getCore = function() return CORE end

local queue = {}
CLEARED = 0
ISTimedActionQueue = {
  add = function(a) queue[#queue + 1] = a; return queue end,
  hasAction = function(a)
    for _, v in ipairs(queue) do if v == a then return true end end
    return false
  end,
  clear = function() queue = {}; CLEARED = CLEARED + 1 end,
}
ISTimedActionQueue.getTimedActionQueue = function() return { queue = queue } end
function QUEUE() return queue end
function FINISH_QUEUE() queue = {} end
-- Every queued action runs to its end (perform), then the queue is empty.
function RUN_QUEUE()
  local q = queue
  queue = {}
  for _, a in ipairs(q) do if a.perform then a:perform() end end
end

function LIST(t)
  return { size = function() return #t end, get = function(_, i) return t[i + 1] end }
end

ZOMBIES = {}
function ZOMBIE(x, y)
  local z = { x = x, y = y }
  function z:getX() return self.x end
  function z:getY() return self.y end
  function z:getZ() return 0 end
  -- z.dead: dead; z.down: lying on the ground (IsoGameCharacter.isOnFloor).
  function z:isDead() return self.dead == true end
  function z:isOnFloor() return self.down == true or self.crawling == true end
  -- z.crawling: a crawler, on the ground and still coming (IsoZombie.isCrawling).
  function z:isCrawling() return self.crawling == true end
  ZOMBIES[#ZOMBIES + 1] = z
  return z
end
function SQUARE(x, y)
  local s = { x = x, y = y }
  function s:getX() return self.x end
  function s:getY() return self.y end
  function s:isFree() return true end
  function s:isWaterSquare() return false end
  function s:getObjects() return LIST({}) end
  return s
end
getCell = function()
  return {
    getZombieList = function() return LIST(ZOMBIES) end,
    getGridSquare = function(_, x, y) return SQUARE(x, y) end,
  }
end
ISWalkToTimedAction = {
  new = function(self, player, sq) return { __class = 'ISWalkToTimedAction', target = sq } end,
}
instanceof = function(o, cls) return type(o) == 'table' and o.__class == cls end
CharacterStat = { HUNGER = {}, THIRST = {} }

PLAYER = { x = 100.5, y = 100.5, swings = 0 }
function PLAYER:getX() return self.x end
function PLAYER:getY() return self.y end
function PLAYER:getZ() return 0 end
function PLAYER:isDead() return false end
function PLAYER:getStats()
  return { get = function(_, e) if e == CharacterStat.HUNGER then return 0.5 end return 0.1 end }
end
-- INV: the items the player carries (bags included); LOOSE: loose rounds of any gun's ammo.
INV = {}
LOOSE = 0
function PLAYER:getInventory()
  return {
    getFirstEvalRecurse = function() return nil end,
    getAllEvalRecurse = function(_, f)
      local out = {}
      for _, item in ipairs(INV) do if f(item) then out[#out + 1] = item end end
      return LIST(out)
    end,
    getItemCountRecurse = function() return LOOSE end,
  }
end
function PLAYER:faceThisObject(z)
  self.faced = z
  self.fwd = { x = z:getX() - self.x, y = z:getY() - self.y }
end
-- Where the player faces; FACE_MOUSE stands for the game turning the player toward the mouse.
function PLAYER:getForwardDirection()
  local f = FACE_MOUSE or self.fwd or { x = 1, y = 0 }
  return { getX = function() return f.x end, getY = function() return f.y end }
end
-- A melee weapon in hand by default (fight fails without one).
KNIFE = { __class = 'HandWeapon' }
function KNIFE:isRanged() return false end
function KNIFE:isAimedFirearm() return false end
function KNIFE:isBroken() return false end
function KNIFE:getConditionMax() return 10 end
function KNIFE:getCondition() return 10 end
function KNIFE:getMaxDamage() return 1 end
function KNIFE:getMaxRange() return 1.0 end
function KNIFE:getDisplayName() return 'Knife' end
function KNIFE:isTwoHandWeapon() return false end
HELD = KNIFE
function PLAYER:getPrimaryHandItem() return HELD end
function PLAYER:isAttacking() return false end
function PLAYER:setIsAiming(v) self.aiming = v end
-- SWINGING = true: the swing animation still plays. The game's isAiming() is then true whatever
-- setIsAiming said (IsoGameCharacter.isAiming reads isPerformingHostileAnimation).
SWINGING = false
function PLAYER:isAiming() return SWINGING or self.aiming == true or self.forceAim == true end
-- The game's aim toggle (CharacterInputComponent forceAim): the aim key held down for the player.
function PLAYER:setForceAim(v) self.forceAim = v end
function PLAYER:DoAttack() self.swings = self.swings + 1 end
-- The game's attack button (IsoLivingCharacter.AttemptAttack), reduced: with a gun in hand a
-- target closer than the gun's minimum range is shoved (no attack hook, so no shot or its
-- sound); otherwise the attack hook runs. SHOVES counts the shoves.
SHOVES = 0
-- The shove button sets doShove before AttemptAttack; a shove at a zombie on the ground is a
-- stomp. STOMPS counts shoves asked for while a zombie on the ground is nearer than 0.6 tiles.
STOMPS = 0
function PLAYER:setDoShove(v) self.doShove = v end
function PLAYER:isDoShove() return self.doShove == true end
function PLAYER:AttemptAttack(c)
  local w = HELD
  if self.doShove then
    SHOVES = SHOVES + 1
    for _, z in ipairs(ZOMBIES) do
      if z.down and math.sqrt((z.x - self.x) ^ 2 + (z.y - self.y) ^ 2) < 0.6 then STOMPS = STOMPS + 1; break end
    end
    if w then return self:DoAttack(c) end
    return false
  end
  if w and w.isRanged and w:isRanged() then
    local near = nil
    for _, z in ipairs(ZOMBIES) do
      local d = math.sqrt((z.x - self.x) ^ 2 + (z.y - self.y) ^ 2)
      if not near or d < near then near = d end
    end
    if near and near < w:getMinRange() then
      SHOVES = SHOVES + 1
      return self:DoAttack(c)
    end
    return ISReloadWeaponAction.attackHook(self, c, w)
  end
  return self:DoAttack(c)
end
-- NOT_READY: what attackBlocker reads, e.g. { recoil = 1 } or { ready = false }.
NOT_READY = {}
function PLAYER:getRecoilDelay() return NOT_READY.recoil or 0 end
function PLAYER:isWeaponReady() return NOT_READY.ready ~= false end
-- Line of sight and the way to a zombie. z.hidden: a wall or closed door between (cannot see it);
-- z.walled: something in the way, e.g. a window (can see it, cannot walk to it).
function PLAYER:CanSee(z) return not z.hidden end
LosUtil = {
  lineClearCollide = function(x1, y1)
    for _, z in ipairs(ZOMBIES) do
      if (z.hidden or z.walled) and math.floor(z.x) == x1 and math.floor(z.y) == y1 then return true end
    end
    return false
  end,
}
-- B42: the swing needs the player's BallisticsController (tsk_4). BALLISTICS = nil means the
-- game has none; updateBallistics makes one when BALLISTICS_ON_UPDATE is set.
BALLISTICS = {}
BALLISTICS_ON_UPDATE = nil
function PLAYER:getBallisticsController() return BALLISTICS end
function PLAYER:updateBallistics() if BALLISTICS_ON_UPDATE then BALLISTICS = BALLISTICS_ON_UPDATE end end
function PLAYER:setRunning(v) self.running = v end
getPlayer = function() return PLAYER end

luautils = { haveToBeTransfered = function() return false end }
ISEquipWeaponAction = {
  new = function(self, player, item)
    return { __class = 'ISEquipWeaponAction', item = item, perform = function(a) HELD = a.item end }
  end,
}
-- A gun without a magazine (a shotgun): ammo in the tube, a round in the chamber or not.
function GUN(o)
  local g = { __class = 'HandWeapon', ammo = 0, max = 8, chambered = false, name = 'Shotgun' }
  for k, v in pairs(o or {}) do g[k] = v end
  function g:isRanged() return true end
  function g:isAimedFirearm() return true end
  function g:isBroken() return false end
  function g:isJammed() return self.jammed == true end
  function g:getMagazineType() return self.magType end
  function g:getBestMagazine() return self.bestMag end
  function g:isContainsClip() return self.clip == true end
  function g:getAmmoType() return { getItemKey = function() return 'Base.ShotgunShells' end } end
  function g:getCurrentAmmoCount() return self.ammo end
  function g:haveChamber() return true end
  function g:isRoundChambered() return self.chambered end
  function g:getMaxAmmo() return self.max end
  function g:getMaxRange() return 10 end
  function g:getMinRange() return 0.61 end
  function g:isTwoHandWeapon() return true end
  function g:getDisplayName() return self.name end
  return g
end
-- The game's reload code, reduced to what a gun without a magazine does.
SHOTS = 0
ISReloadWeaponAction = {
  canShoot = function(_, g) return g.chambered end,
  canRack = function(g) return not g.chambered and g.ammo > 0 end,
  -- DUD = true: the game takes the attack but no shot goes off (seen in console.txt, tsk_7).
  attackHook = function(p, _, g)
    SHOTS = SHOTS + 1
    if DUD then return end
    g.chambered = false
    FIRE_EVENT('OnWeaponSwingHitPoint', p, g)
  end,
  BeginAutomaticReload = function(_, g)
    local n = math.min(LOOSE, g.max - g.ammo)
    if n <= 0 then return end
    ISTimedActionQueue.add({ __class = 'ISReloadWeaponAction',
      perform = function() g.ammo = g.ammo + n; LOOSE = LOOSE - n end })
  end,
}
ISRackFirearm = {
  new = function(self, _, g)
    return { __class = 'ISRackFirearm', perform = function()
      if g.ammo > 0 then g.ammo = g.ammo - 1; g.chambered = true end
    end }
  end,
}
function BAT()
  local bat = { __class = 'HandWeapon' }
  function bat:isRanged() return false end
  function bat:isAimedFirearm() return false end
  function bat:isBroken() return false end
  function bat:getConditionMax() return 10 end
  function bat:getCondition() return 10 end
  function bat:getMaxDamage() return 2 end
  function bat:getMaxRange() return 1.2 end
  function bat:isTwoHandWeapon() return true end
  function bat:getDisplayName() return 'Bat' end
  return bat
end
`;

// The mod has the firearm off (Skills.WEAPON_ORDER = { 'melee' }, tsk_19). Tests of the gun code
// turn it back on the way the comment there says, so the code stays tested for when it returns.
const GUNS_ON = "Skills.WEAPON_ORDER = { 'firearm', 'melee' }";

/** Run body with the mod on package.path and the stubs loaded; body returns a value for Json.encode. */
function runLua(body: string): unknown {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const src = [
    `package.path = ${JSON.stringify(luaRoot.replace(/\\/g, '/') + '?.lua')} .. ';' .. package.path`,
    STUBS,
    `local Json = require('JevPlays/Json')`,
    `local result = (function() ${body}\nend)()`,
    `return Json.encode(result)`,
  ].join('\n');
  if (lauxlib.luaL_loadstring(L, to_luastring(src)) !== lua.LUA_OK) {
    throw new Error(to_jsstring(lua.lua_tostring(L, -1)));
  }
  if (lua.lua_pcall(L, 0, 1, 0) !== lua.LUA_OK) {
    throw new Error(to_jsstring(lua.lua_tostring(L, -1)));
  }
  return JSON.parse(to_jsstring(lua.lua_tostring(L, -1)));
}

describe('mod Lua files', () => {
  it('all compile', () => {
    const files = readdirSync(modDir).filter((f) => f.endsWith('.lua'));
    expect(files).toEqual(
      expect.arrayContaining(['Action.lua', 'Json.lua', 'Main.lua', 'MouseGuard.lua', 'Scenario.lua', 'Skills.lua', 'State.lua', 'TestKit.lua']),
    );
    for (const f of files) {
      const L = lauxlib.luaL_newstate();
      const status = lauxlib.luaL_loadstring(L, to_luastring(readFileSync(path.join(modDir, f), 'utf8')));
      expect(status, `${f}: ${status !== lua.LUA_OK ? to_jsstring(lua.lua_tostring(L, -1)) : ''}`).toBe(lua.LUA_OK);
    }
  });
});

describe('Action.lua parse', () => {
  const parse = (text: string, lastSeq: number | null) =>
    runLua(`
      local Action = require('JevPlays/Action')
      local cmd, reason = Action.parse(${JSON.stringify(text)}, ${lastSeq === null ? 'nil' : lastSeq})
      return cmd or { reason = reason }
    `);

  it('reads a complete file and ignores other keys', () => {
    expect(parse('seq=318\nskill=flee\nconfidence=0.91\n', null)).toEqual({ seq: 318, skill: 'flee' });
  });

  it('reads CRLF files and millisecond-sized seqs', () => {
    expect(parse('seq=1765467000123\r\nskill=eat\r\n', null)).toEqual({ seq: 1765467000123, skill: 'eat' });
  });

  it('skips half-written files', () => {
    const full = 'seq=318\nskill=fight\n';
    for (const cut of [0, 3, 6, 8, 12, 15, 17]) {
      expect(parse(full.slice(0, cut), null)).toEqual({ reason: 'incomplete' });
    }
    expect(parse('seq=5\nskill=dance\n', null)).toEqual({ reason: 'incomplete' });
    expect(parse('seq=-5\nskill=eat\n', null)).toEqual({ reason: 'incomplete' });
  });

  it('skips a seq that did not change or went down, accepts a larger one', () => {
    expect(parse('seq=10\nskill=eat\n', 10)).toEqual({ reason: 'stale' });
    expect(parse('seq=9\nskill=eat\n', 10)).toEqual({ reason: 'stale' });
    expect(parse('seq=11\nskill=eat\n', 10)).toEqual({ seq: 11, skill: 'eat' });
  });
});

describe('Skills.lua lifecycle', () => {
  it('wait keeps running and counts seconds', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local run = Skills.start('wait', PLAYER, 1000, 1)
        Skills.update(run, PLAYER, 6500)
        return Skills.report(run, 6500)
      `),
    ).toEqual({ name: 'wait', status: 'running', elapsedSec: 5 });
  });

  it('flee is done at once when no zombie is within 20 tiles', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        ZOMBIE(130, 100)
        local run = Skills.start('flee', PLAYER, 0, 1)
        return { report = Skills.report(run, 0), reason = run.reason }
      `),
    ).toEqual({ report: { name: 'flee', status: 'done', elapsedSec: 0 }, reason: 'no zombie within 20' });
  });

  it('eat fails when there is nothing to eat or drink', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local run = Skills.start('eat', PLAYER, 0, 1)
        return { status = run.status, reason = run.reason }
      `),
    ).toEqual({ status: 'failed', reason: 'nothing to eat or drink' });
  });

  it('fight swings at a zombie in reach and fails after 20 s, clearing the queue', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        ZOMBIE(101.3, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        Skills.update(run, PLAYER, 500)   -- too soon for a second swing
        Skills.update(run, PLAYER, 1000)
        local swings, aiming = PLAYER.swings, PLAYER.aiming
        local clearedBefore = CLEARED
        Skills.update(run, PLAYER, 20001)
        return {
          swings = swings, aiming = aiming, status = run.status, reason = run.reason,
          elapsedSec = Skills.report(run, 99999).elapsedSec,
          cleared = CLEARED - clearedBefore, aimingAfter = PLAYER.aiming,
        }
      `),
    ).toEqual({
      swings: 2,
      aiming: true,
      status: 'failed',
      reason: 'timeout after 20 s',
      elapsedSec: 20,
      cleared: 1,
      aimingAfter: false,
    });
  });

  it('fight does not swing without a ballistics controller: it fails instead of crashing the game', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        BALLISTICS = nil
        ZOMBIE(101.3, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        return { swings = PLAYER.swings, status = run.status, reason = run.reason }
      `),
    ).toEqual({
      swings: 0, status: 'failed',
      reason: 'no usable weapon (melee: cannot swing: player has no ballistics controller)',
    });
  });

  it('fight swings once updateBallistics makes the controller', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        BALLISTICS = nil
        BALLISTICS_ON_UPDATE = {}
        ZOMBIE(101.3, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        return { swings = PLAYER.swings, status = run.status }
      `),
    ).toEqual({ swings: 1, status: 'running' });
  });

  it('fight does not swing when the game has no getBallisticsController', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        PLAYER.getBallisticsController = nil
        PLAYER.updateBallistics = nil
        ZOMBIE(101.3, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        return { swings = PLAYER.swings, status = run.status }
      `),
    ).toEqual({ swings: 0, status: 'failed' });
  });

  it('fight fails without crashing when only an empty gun is held and there are no rounds', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        HELD = GUN()
        ZOMBIE(101.3, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        return { swings = PLAYER.swings, shots = SHOTS, status = run.status, reason = run.reason }
      `),
    ).toEqual({
      swings: 0, shots: 0, status: 'failed',
      reason: 'no usable weapon (firearm: no gun with ammo; melee: no melee weapon)',
    });
  });

  it('the firearm is off by default: a loaded gun alone is no usable weapon, nothing is fired or aimed', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        local order = Skills.WEAPON_ORDER
        HELD = GUN({ chambered = true, ammo = 5 })
        ZOMBIE(103.5, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        return { order = order, shots = SHOTS, aiming = PLAYER:isAiming(), forceAim = PLAYER.forceAim == true,
                 queued = #QUEUE(), status = run.status, reason = run.reason }
      `),
    ).toEqual({
      order: ['melee'], shots: 0, aiming: false, forceAim: false, queued: 0, status: 'failed',
      reason: 'no usable weapon (melee: no melee weapon)',
    });
  });

  it('with only a loaded gun (firearm off), a zombie on the ground is stomped and fight ends done', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        HELD = GUN({ chambered = true, ammo = 5 })
        local z = ZOMBIE(100.9, 100.5)
        z.down = true
        local run = Skills.start('fight', PLAYER, 0, 1)
        local afterStart = run.status
        RUN_QUEUE()
        PLAYER.x, PLAYER.y = 100.6, 100.5            -- beside it
        for t = 100, 3000, 100 do
          Skills.update(run, PLAYER, t)
          if STOMPS > 0 and not z.dead then z.dead = true end
          if run.status ~= 'running' then break end
        end
        return { afterStart = afterStart, stomps = STOMPS > 0, shots = SHOTS, status = run.status, reason = run.reason }
      `),
    ).toEqual({ afterStart: 'running', stomps: true, shots: 0, status: 'done', reason: 'no zombie within 6' });
  });

  it('fight never swings with a gun still in hand', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        HELD = GUN()
        INV = { BAT() }
        ZOMBIE(101.3, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        local queued = QUEUE()[1] and QUEUE()[1].__class
        FINISH_QUEUE()                            -- the equip ended but the gun is still in hand
        Skills.update(run, PLAYER, 100)
        return { queued = queued, swings = PLAYER.swings, status = run.status, reason = run.reason }
      `),
    ).toEqual({
      queued: 'ISEquipWeaponAction', swings: 0, status: 'failed',
      reason: 'no usable weapon (melee: cannot swing: a gun is in hand)',
    });
  });

  it('fight fails on the first standing zombie with no weapon at all', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        HELD = nil
        ZOMBIE(101.3, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        return { swings = PLAYER.swings, status = run.status, reason = run.reason }
      `),
    ).toEqual({
      swings: 0, status: 'failed',
      reason: 'no usable weapon (melee: no melee weapon)',
    });
  });

  it('fight tries a gun first, as WEAPON_ORDER says', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        HELD = KNIFE
        local gun = GUN({ chambered = true, ammo = 2 })
        INV = { KNIFE, gun }
        ZOMBIE(102.5, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        local queued = QUEUE()[1] and QUEUE()[1].item == gun
        RUN_QUEUE()
        return { order = Skills.WEAPON_ORDER, kind = run.kind, equippedGun = queued, held = HELD == gun }
      `),
    ).toEqual({ order: ['firearm', 'melee'], kind: 'firearm', equippedGun: true, held: true });
  });

  it('fight uses melee first when WEAPON_ORDER puts it first', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        Skills.WEAPON_ORDER = { 'melee', 'firearm' }
        local bat = BAT()
        HELD = GUN({ chambered = true, ammo = 2 })
        INV = { HELD, bat }
        ZOMBIE(101.3, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        RUN_QUEUE()
        Skills.update(run, PLAYER, 100)
        return { kind = run.kind, held = HELD == bat, swings = PLAYER.swings, shots = SHOTS }
      `),
    ).toEqual({ kind: 'melee', held: true, swings: 1, shots: 0 });
  });

  it('fight aims, then shoots the nearest zombie with a loaded gun, even one still coming', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local z = ZOMBIE(105.5, 100.5)            -- 5 tiles: inside the fight range and the gun's range
        HELD = GUN({ chambered = true, ammo = 2 })
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        local early = { shots = SHOTS, aiming = PLAYER.aiming, faced = PLAYER.faced == z }
        Skills.update(run, PLAYER, 800)
        return { early = early, shots = SHOTS, swings = PLAYER.swings, status = run.status }
      `),
    ).toEqual({ early: { shots: 0, aiming: true, faced: true }, shots: 1, swings: 0, status: 'running' });
  });

  it('fight does not shoot without a ballistics controller and gives the gun up after 2 s', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        BALLISTICS = nil
        HELD = GUN({ chambered = true, ammo = 2 })
        ZOMBIE(102.5, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        Skills.update(run, PLAYER, 800)
        Skills.update(run, PLAYER, 1500)
        local before = { shots = SHOTS, status = run.status }
        Skills.update(run, PLAYER, 2200)
        return { before = before, shots = SHOTS, status = run.status, reason = run.reason }
      `),
    ).toEqual({
      before: { shots: 0, status: 'running' }, shots: 0, status: 'failed',
      reason: 'no usable weapon (firearm: cannot shoot: player has no ballistics controller; melee: no melee weapon)',
    });
  });

  it('fight racks the next round between shots, with the gun lowered', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local gun = GUN({ chambered = true, ammo = 3 })
        HELD = gun
        ZOMBIE(102.5, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        Skills.update(run, PLAYER, 700)            -- shot 1
        Skills.update(run, PLAYER, 800)            -- empty chamber: rack
        local racking = { queued = QUEUE()[1] and QUEUE()[1].__class, aiming = PLAYER.aiming }
        Skills.update(run, PLAYER, 900)            -- still racking: no shot
        RUN_QUEUE()
        Skills.update(run, PLAYER, 1000)           -- aim again
        Skills.update(run, PLAYER, 1500)           -- aimed only 0.5 s: no shot yet
        local mid = SHOTS
        Skills.update(run, PLAYER, 1700)           -- shot 2
        return { racking = racking, mid = mid, shots = SHOTS, ammo = gun.ammo, status = run.status }
      `),
    ).toEqual({
      racking: { queued: 'ISRackFirearm', aiming: false }, mid: 1, shots: 2, ammo: 2, status: 'running',
    });
  });

  it('fight reloads an empty gun from rounds in the bag, racks, then shoots', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local gun = GUN()
        LOOSE = 2
        INV = { gun }
        HELD = nil
        ZOMBIE(102.5, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        local kind = run.kind
        RUN_QUEUE()                                 -- equip
        Skills.update(run, PLAYER, 100)
        local reload = QUEUE()[1] and QUEUE()[1].__class
        RUN_QUEUE()
        Skills.update(run, PLAYER, 200)
        local rack = QUEUE()[1] and QUEUE()[1].__class
        RUN_QUEUE()
        Skills.update(run, PLAYER, 300)
        Skills.update(run, PLAYER, 900)
        return { kind = kind, reload = reload, rack = rack, shots = SHOTS, loose = LOOSE, ammo = gun.ammo }
      `),
    ).toEqual({ kind: 'firearm', reload: 'ISReloadWeaponAction', rack: 'ISRackFirearm', shots: 1, loose: 0, ammo: 1 });
  });

  it('fight swaps an empty gun for a melee weapon when there are no rounds', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local bat = BAT()
        HELD = GUN()
        INV = { HELD, bat }
        ZOMBIE(101.3, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        local kind = run.kind
        RUN_QUEUE()
        Skills.update(run, PLAYER, 100)
        return { kind = kind, held = HELD == bat, swings = PLAYER.swings, shots = SHOTS, status = run.status }
      `),
    ).toEqual({ kind: 'melee', held: true, swings: 1, shots: 0, status: 'running' });
  });

  // console.txt is the only view into a fight in the real game, so every step must leave a line.
  const FIGHT_LOG = String.raw`
    function FIGHT_LOG()
      local out = {}
      for _, line in ipairs(LOG) do
        if string.find(line, '[JevPlays] fight: ', 1, true) then
          out[#out + 1] = string.sub(line, #'[JevPlays] fight: ' + 1)
        end
      end
      return out
    end
  `;

  it('fight logs each step with a gun: aiming, waiting for ballistics, firing', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        BALLISTICS = nil
        HELD = GUN({ chambered = true, ammo = 2 })
        ZOMBIE(102.5, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        Skills.update(run, PLAYER, 800)
        Skills.update(run, PLAYER, 900)           -- still waiting: logged once only
        BALLISTICS = {}
        Skills.update(run, PLAYER, 1000)
        return FIGHT_LOG()
      `),
    ).toEqual([
      'Shotgun holds 3 rounds',
      'using firearm Shotgun',
      'aiming Shotgun at a zombie 2.0 tiles away',
      'waiting for the ballistics controller before shooting',
      'try 1: firing Shotgun at a zombie 2.0 tiles away, facing off by 0 deg, 3 rounds',
      'try 1 went off: shot 1, facing off by 0 deg, 2 rounds left',
    ]);
  });

  it('fight keeps the camera on the player: pan-while-aiming is off while it runs, then put back', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        HELD = GUN({ chambered = true, ammo = 2 })
        ZOMBIE(102.5, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        local during = { pan = PAN_CAMERA, aiming = PLAYER.aiming }
        Skills.update(run, PLAYER, 21000)          -- times out
        local after = { pan = PAN_CAMERA, status = run.status }
        -- A person who turned the option off keeps it off.
        PAN_CAMERA = false
        local run2 = Skills.start('fight', PLAYER, 0, 2)
        Skills.update(run2, PLAYER, 100)
        Skills.stop(run2, PLAYER, 200)
        return { during = during, after = after, offStaysOff = PAN_CAMERA }
      `),
    ).toEqual({ during: { pan: false, aiming: true }, after: { pan: true, status: 'failed' }, offStaysOff: false });
  });

  it('fight that ends mid-swing keeps the camera setting off until the swing is over', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local z = ZOMBIE(101.3, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)            -- swings
        SWINGING = true
        z.x = 200                                  -- the hit put it down: no zombie within 6
        Skills.update(run, PLAYER, 3100)
        local ended = { status = run.status, pan = PAN_CAMERA }
        Skills.update(run, PLAYER, 3300)           -- the swing still plays
        local midSwing = PAN_CAMERA
        SWINGING = false
        Skills.update(run, PLAYER, 3500)           -- swing over
        local camLine
        for _, line in ipairs(LOG) do
          if string.find(line, 'camera:', 1, true) then camLine = line end
        end
        return { ended = ended, midSwing = midSwing, after = PAN_CAMERA, line = camLine }
      `),
    ).toEqual({
      ended: { status: 'done', pan: false },
      midSwing: false,
      after: true,
      line: '[JevPlays] camera: pan-while-aiming setting put back 400 ms after the fight ended (player stopped aiming)',
    });
  });

  it('fight puts the camera setting back after 5 s even if the player still aims', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local run = Skills.start('fight', PLAYER, 0, 1)
        SWINGING = true
        Skills.stop(run, PLAYER, 1000)
        local wait = Skills.start('wait', PLAYER, 1000, 2)
        Skills.update(wait, PLAYER, 5900)
        local before = PAN_CAMERA
        Skills.update(wait, PLAYER, 6000)
        return { before = before, after = PAN_CAMERA }
      `),
    ).toEqual({ before: false, after: true });
  });

  it("a new fight while the setting waits to go back keeps the person's setting", () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local run = Skills.start('fight', PLAYER, 0, 1)
        SWINGING = true
        Skills.stop(run, PLAYER, 1000)
        local run2 = Skills.start('fight', PLAYER, 1000, 2)
        Skills.update(run2, PLAYER, 5000)          -- held again: no 5 s release from fight 1
        local during = PAN_CAMERA
        SWINGING = false
        Skills.update(run2, PLAYER, 5100)          -- no zombie: fight 2 ends, not aiming
        return { during = during, after = PAN_CAMERA }
      `),
    ).toEqual({ during: false, after: true });
  });

  it('fight puts the camera setting back when it fails for want of a weapon', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        HELD = nil
        ZOMBIE(101.3, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        return { status = run.status, pan = PAN_CAMERA }
      `),
    ).toEqual({ status: 'failed', pan: true });
  });

  it('fight logs whether each shot went off, where the player faced, and the rounds before and after', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local gun = GUN({ chambered = true, ammo = 1 })
        HELD = gun
        local z = ZOMBIE(102.5, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        Skills.update(run, PLAYER, 700)            -- try 1 goes off
        FIRE_EVENT('OnHitZombie', z, PLAYER, nil, gun)
        Skills.update(run, PLAYER, 800)            -- empty chamber: rack
        RUN_QUEUE()
        Skills.update(run, PLAYER, 900)            -- aim again
        DUD = true
        FACE_MOUSE = { x = 0, y = 1 }              -- the game turned the player to the mouse
        Skills.update(run, PLAYER, 1500)           -- try 2: the game takes it, nothing fires
        Skills.update(run, PLAYER, 2000)           -- not 1.5 s yet: no verdict
        local early = #FIGHT_LOG()
        Skills.update(run, PLAYER, 3000)           -- 1.5 s: did not fire; try 3 starts
        Skills.stop(run, PLAYER, 3100)             -- try 3 is still unanswered: said at the end
        local log = FIGHT_LOG()
        table.insert(log, 1, early)
        return log
      `),
    ).toEqual([
      9,
      'Shotgun holds 2 rounds',
      'using firearm Shotgun',
      'aiming Shotgun at a zombie 2.0 tiles away',
      'try 1: firing Shotgun at a zombie 2.0 tiles away, facing off by 0 deg, 2 rounds',
      'try 1 went off: shot 1, facing off by 0 deg, 1 rounds left',
      'hit a standing zombie 2.0 tiles away with Shotgun (hit 1)',
      'racking Shotgun',
      'aiming Shotgun at a zombie 2.0 tiles away',
      'try 2: firing Shotgun at a zombie 2.0 tiles away, facing off by 90 deg, 1 rounds',
      'try 2 did not fire (attackStarted=?, attacking=false, aiming=true, shove=false, canShoot=true, rounds 1)',
      'try 3: firing Shotgun at a zombie 2.0 tiles away, facing off by 90 deg, 1 rounds',
      'try 3 did not fire (attackStarted=?, attacking=false, aiming=false, shove=false, canShoot=true, rounds 1)',
      'summary: 3 tries, 1 shots went off, 1 hits, rounds 2 -> 1',
    ]);
  });

  it('fight ignores shots and hits that are not its own', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local gun = GUN({ chambered = true, ammo = 1 })
        FIRE_EVENT('OnWeaponSwingHitPoint', PLAYER, gun)   -- no fight running
        FIRE_EVENT('OnHitZombie', ZOMBIE(1, 1), PLAYER, nil, gun)
        HELD = gun
        local run = Skills.start('fight', PLAYER, 0, 1)
        FIRE_EVENT('OnWeaponSwingHitPoint', PLAYER, KNIFE) -- a swing, not a shot
        FIRE_EVENT('OnHitZombie', ZOMBIE(2, 2), {}, nil, gun) -- somebody else's hit
        return { shots = run.shots, hits = run.hits }
      `),
    ).toEqual({ shots: 0, hits: 0 });
  });

  it('fight logs why a kind is skipped and each melee swing', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local bat = BAT()
        HELD = GUN()
        INV = { HELD, bat }
        ZOMBIE(101.3, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        RUN_QUEUE()
        Skills.update(run, PLAYER, 100)
        return FIGHT_LOG()
      `),
    ).toEqual([
      'skipping firearm: no gun with ammo',
      'equipping Bat',
      'using melee Bat',
      'swinging Bat at a zombie 0.8 tiles away',
    ]);
  });

  it('fight switches to melee when the gun runs dry mid-fight', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local bat = BAT()
        HELD = GUN({ chambered = true, ammo = 0 })
        INV = { HELD, bat }
        ZOMBIE(101.8, 100.5)                        -- 1.3 tiles: too far to shove, in the bat's reach
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        Skills.update(run, PLAYER, 700)             -- the last round
        Skills.update(run, PLAYER, 800)             -- out of ammo: equip the bat
        local kind, aiming = run.kind, PLAYER.aiming
        RUN_QUEUE()
        Skills.update(run, PLAYER, 900)
        return { shots = SHOTS, kind = kind, aimingAtSwitch = aiming, held = HELD == bat, swings = PLAYER.swings }
      `),
    ).toEqual({ shots: 1, kind: 'melee', aimingAtSwitch: false, held: true, swings: 1 });
  });

  it('gunState reads magazines the way the game reload does', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local mag = { getCurrentAmmoCount = function() return 5 end }
        local emptyMag = { getCurrentAmmoCount = function() return 0 end }
        LOOSE = 0
        local a = Skills.gunState(PLAYER, GUN({ magType = 'Base.9mmClip', bestMag = mag }))
        local b = Skills.gunState(PLAYER, GUN({ magType = 'Base.9mmClip', bestMag = emptyMag }))
        local c = Skills.gunState(PLAYER, GUN({ magType = 'Base.9mmClip', clip = true }))
        LOOSE = 10
        local d = Skills.gunState(PLAYER, GUN({ magType = 'Base.9mmClip', clip = true }))
        local e = Skills.gunState(PLAYER, GUN({ magType = 'Base.9mmClip' }))
        local f = Skills.gunState(PLAYER, GUN({ jammed = true }))
        local g = Skills.gunState(PLAYER, GUN({ ammo = 1 }))
        return { a = a, b = b or 'none', c = c or 'none', d = d, e = e or 'none', f = f or 'none', g = g }
      `),
    ).toEqual({ a: 'reload', b: 'none', c: 'none', d: 'reload', e: 'none', f: 'none', g: 'rack' });
  });

  it('an error inside a skill update only fails that skill', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        ZOMBIE(101.3, 100.5)
        PLAYER.faceThisObject = function() error('boom') end
        local run = Skills.start('fight', PLAYER, 0, 1)
        local ok = pcall(Skills.update, run, PLAYER, 100)
        return { ok = ok, status = run.status, hasError = run.reason:find('boom') ~= nil }
      `),
    ).toEqual({ ok: true, status: 'failed', hasError: true });
  });

  it('fight is done when no zombie is within Skills.FIGHT_RANGE (6) tiles', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        ZOMBIE(107, 100.5)                         -- 6.5 tiles: outside the range
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        return { range = Skills.FIGHT_RANGE, status = run.status, reason = run.reason }
      `),
    ).toEqual({ range: 6, status: 'done', reason: 'no zombie within 6' });
  });

  // tsk_11: a zombie behind a closed door, a wall or a window is not a target.
  it('fight passes over a nearer zombie behind a closed door and shoots the one it can see', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local door = ZOMBIE(102.5, 100.5); door.hidden = true   -- 2 tiles, behind a closed door
        local seen = ZOMBIE(100.5, 104.5)                        -- 4 tiles, in the open
        HELD = GUN({ chambered = true, ammo = 2 })
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        Skills.update(run, PLAYER, 800)
        return { faced = PLAYER.faced == seen, shots = SHOTS, log = FIGHT_LOG() }
      `),
    ).toEqual({
      faced: true,
      shots: 1,
      log: [
        'Shotgun holds 3 rounds',
        'using firearm Shotgun',
        'passing over 1 nearer zombie behind a wall, door or window',
        'aiming Shotgun at a zombie 4.0 tiles away',
        'try 1: firing Shotgun at a zombie 4.0 tiles away, facing off by 0 deg, 3 rounds',
        'try 1 went off: shot 1, facing off by 0 deg, 2 rounds left',
      ],
    });
  });

  it('melee walks to the zombie it can reach, not the nearer one behind a window', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local win = ZOMBIE(102.5, 100.5); win.walled = true     -- seen through a window, no way to it
        ZOMBIE(100.5, 104.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        local walk = QUEUE()[1]
        return { status = run.status, walkTo = walk and { walk.target.x, walk.target.y } }
      `),
    ).toEqual({ status: 'running', walkTo: [100, 104] });
  });

  it('fight is done when the only zombies within 6 are behind a closed door or a wall', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local a = ZOMBIE(102.5, 100.5); a.hidden = true
        local b = ZOMBIE(100.5, 103.5); b.walled = true
        HELD = GUN({ chambered = true, ammo = 2 })
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        Skills.update(run, PLAYER, 800)
        return { status = run.status, reason = run.reason, shots = SHOTS, aiming = PLAYER.aiming == true }
      `),
    ).toEqual({
      status: 'done',
      reason: 'no zombie within 6 that the player can see and reach (2 behind a wall, door or window)',
      shots: 0,
      aiming: false,
    });
  });

  // tsk_11: the gun's sound with no shot came from calling the attack hook for an attack the game
  // then turned into a shove (zombie inside the gun's minimum range) or did not take at all.
  it('fight lets the game shove a zombie inside the gun minimum range: no shot, no shot sound', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        ZOMBIE(101.0, 100.5)                       -- 0.5 tiles: inside the 0.61-tile minimum range
        HELD = GUN({ chambered = true, ammo = 2 })
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        Skills.update(run, PLAYER, 800)
        return { hooks = SHOTS, shoves = SHOVES, chambered = HELD.chambered, log = FIGHT_LOG() }
      `),
    ).toEqual({
      hooks: 0,
      shoves: 2,
      chambered: true,
      log: [
        'Shotgun holds 3 rounds',
        'using firearm Shotgun',
        'aiming Shotgun at a zombie 0.5 tiles away',
        'shoving a zombie 0.5 tiles away with Shotgun (shove 1 on it)',
        "try 1: zombie 0.5 tiles away is inside Shotgun's 0.61-tile minimum range: the game shoves it instead of shooting",
      ],
    });
  });

  it('with a loaded gun, a standing zombie at arm\'s length is shoved first, then shot once it is off', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local z = ZOMBIE(101.3, 100.5)                                    -- 0.8 tiles
        HELD = GUN({ chambered = true, ammo = 2 })
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)                                   -- shove 1
        local first = { shoves = SHOVES, shots = SHOTS, doShove = PLAYER.doShove }
        z.x = 102.8                                                       -- pushed off: 2.3 tiles
        Skills.update(run, PLAYER, 800)
        return { first = first, shoves = SHOVES, shots = SHOTS, runShoves = run.shoves, log = FIGHT_LOG() }
      `),
    ).toEqual({
      first: { shoves: 1, shots: 0, doShove: false },
      shoves: 1,
      shots: 1,
      runShoves: 1,
      log: [
        'Shotgun holds 3 rounds',
        'using firearm Shotgun',
        'aiming Shotgun at a zombie 0.8 tiles away',
        'shoving a zombie 0.8 tiles away with Shotgun (shove 1 on it)',
        'try 1: firing Shotgun at a zombie 2.3 tiles away, facing off by 0 deg, 3 rounds',
        'try 1 went off: shot 1, facing off by 0 deg, 2 rounds left',
      ],
    });
  });

  it('the same zombie is shoved at most twice in a row, and again only after it has been off', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local z = ZOMBIE(101.3, 100.5)                                    -- 0.8 tiles, stays there
        HELD = GUN({ chambered = true, ammo = 8 })
        DUD = true                                                        -- shots never go off
        local run = Skills.start('fight', PLAYER, 0, 1)
        for t = 100, 6100, 500 do Skills.update(run, PLAYER, t) end
        local stuck = run.shoves
        z.x = 103.0                                                       -- off: 2.5 tiles
        Skills.update(run, PLAYER, 6600)
        z.x = 101.3                                                       -- back at arm's length
        Skills.update(run, PLAYER, 9000)
        DUD = false
        return { stuck = stuck, after = run.shoves }
      `),
    ).toEqual({ stuck: 2, after: 3 });
  });

  it('a shove waits for an attack still playing and for the shove delay', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        ZOMBIE(101.3, 100.5)
        HELD = GUN({ chambered = true, ammo = 2 })
        PLAYING, MELEE_DELAY = true, 0
        function PLAYER:isPerformingAttackAnimation() return PLAYING end
        function PLAYER:getMeleeDelay() return MELEE_DELAY end
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        PLAYING, MELEE_DELAY = false, 3
        Skills.update(run, PLAYER, 200)
        local waited = SHOVES
        MELEE_DELAY = 0
        Skills.update(run, PLAYER, 300)
        local log = {}
        for _, l in ipairs(FIGHT_LOG()) do if string.find(l, 'shove', 1, true) then log[#log + 1] = l end end
        return { waited = waited, shoves = SHOVES, shots = SHOTS, log = log }
      `),
    ).toEqual({
      waited: 0,
      shoves: 1,
      shots: 0,
      log: [
        'waiting to shove: an attack is still playing',
        'waiting to shove: shove delay',
        'shoving a zombie 0.8 tiles away with Shotgun (shove 1 on it)',
      ],
    });
  });

  it('fight does not ask for a shot while the game would not take one (recoil, gun not ready)', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        ZOMBIE(102.5, 100.5)
        HELD = GUN({ chambered = true, ammo = 2 })
        NOT_READY = { recoil = 1 }
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        Skills.update(run, PLAYER, 800)
        Skills.update(run, PLAYER, 900)           -- still waiting: logged once
        NOT_READY = { ready = false }
        Skills.update(run, PLAYER, 1000)
        local before = SHOTS
        NOT_READY = {}
        Skills.update(run, PLAYER, 1100)
        return { before = before, after = SHOTS, log = FIGHT_LOG() }
      `),
    ).toEqual({
      before: 0,
      after: 1,
      log: [
        'Shotgun holds 3 rounds',
        'using firearm Shotgun',
        'aiming Shotgun at a zombie 2.0 tiles away',
        'waiting to shoot: recoil',
        'waiting to shoot: the gun is not ready in hand',
        'try 1: firing Shotgun at a zombie 2.0 tiles away, facing off by 0 deg, 3 rounds',
        'try 1 went off: shot 1, facing off by 0 deg, 2 rounds left',
      ],
    });
  });

  it('melee walks up to a zombie 4-6 tiles away, then stops walking and swings', () => {
    const out = runLua(`
      local Skills = require('JevPlays/Skills')
      ${GUNS_ON}
      local z = ZOMBIE(105.5, 100.5)             -- 5 tiles; the knife reaches 1.0
      local run = Skills.start('fight', PLAYER, 0, 1)
      Skills.update(run, PLAYER, 100)
      local walk = QUEUE()[1]
      local first = { status = run.status, kind = run.kind, swings = PLAYER.swings,
        walking = walk ~= nil and walk.__class == 'ISWalkToTimedAction',
        target = walk and { walk.target:getX(), walk.target:getY() } }
      Skills.update(run, PLAYER, 300)            -- still walking, zombie where it was: same walk
      local kept = QUEUE()[1] == walk and #QUEUE() == 1
      z.x, z.y = 103.5, 102.5                    -- it moved 2.8 tiles: walk to where it is now
      Skills.update(run, PLAYER, 500)
      local rewalk = QUEUE()[1]
      local repathed = rewalk ~= walk and { rewalk.target:getX(), rewalk.target:getY() }
      PLAYER.x, PLAYER.y = 103.5, 101.7          -- the walk got there: 0.8 tiles, in reach
      local clearedBefore = CLEARED
      Skills.update(run, PLAYER, 700)
      return { first = first, kept = kept, repathed = repathed, swings = PLAYER.swings,
        stoppedWalk = CLEARED > clearedBefore, faced = PLAYER.faced == z }
    `);
    expect(out).toEqual({
      first: { status: 'running', kind: 'melee', swings: 0, walking: true, target: [105, 100] },
      kept: true,
      repathed: [103, 102],
      swings: 1,
      stoppedWalk: true,
      faced: true,
    });
  });

  // tsk_12: shots missed zombies on the ground, and a fallen zombie was taken before one at hand.
  it('fight shoots a standing zombie before a nearer helpless one on the ground', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local fallen = ZOMBIE(102.5, 100.5); fallen.down = true   -- 2 tiles, knocked down
        local standing = ZOMBIE(100.5, 104.5)                      -- 4 tiles, standing
        HELD = GUN({ chambered = true, ammo = 2 })
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        Skills.update(run, PLAYER, 800)
        return { faced = PLAYER.faced == standing, shots = SHOTS, log = FIGHT_LOG() }
      `),
    ).toEqual({
      faced: true,
      shots: 1,
      log: [
        'Shotgun holds 3 rounds',
        'using firearm Shotgun',
        'taking the standing zombie 4.0 tiles away over 1 nearer helpless on the ground',
        'aiming Shotgun at a zombie 4.0 tiles away',
        'try 1: firing Shotgun at a zombie 4.0 tiles away, facing off by 0 deg, 3 rounds',
        'try 1 went off: shot 1, facing off by 0 deg, 2 rounds left',
      ],
    });
  });

  it('a crawler is a threat: taken by distance with standing ones, hit with melee, not shot', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local crawler = ZOMBIE(102.5, 100.5); crawler.crawling = true   -- 2 tiles, crawling
        ZOMBIE(100.5, 104.5)                                             -- 4 tiles, standing
        HELD = GUN({ chambered = true, ammo = 2 })
        local bat = BAT(); INV = { bat }
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        local equip = QUEUE()[1]
        return { shots = SHOTS, kind = Skills.zombieKind(crawler),
          equipsBat = equip ~= nil and equip.item == bat, log = FIGHT_LOG() }
      `),
    ).toEqual({
      shots: 0,
      kind: 'crawler',
      equipsBat: true,
      log: [
        'Shotgun holds 3 rounds',
        'using firearm Shotgun',
        'target is a zombie crawling on the ground 2.0 tiles away',
        'equipping Bat',
      ],
    });
  });

  // tsk_31: swings at a crawler from 1.3-1.5 tiles hit nothing while the standing zombie closed in.
  it('melee swings at a crawler only inside reach (max range x range mod), walking up first', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        local bat = BAT(); function bat:getRangeMod() return 1.0 end
        INV = { bat }; HELD = bat
        local crawler = ZOMBIE(101.8, 100.5); crawler.crawling = true   -- 1.3 tiles; bat reaches 1.2
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        local walk = QUEUE()[1]
        local far = { swings = PLAYER.swings, walking = walk ~= nil and walk.__class == 'ISWalkToTimedAction' }
        PLAYER.x = 100.8                                                  -- now 1.0 tiles away
        Skills.update(run, PLAYER, 300)
        return { far = far, swings = PLAYER.swings }
      `),
    ).toEqual({ far: { swings: 0, walking: true }, swings: 1 });
  });

  it("a standing zombie after the player inside the game's ignore-prone range is taken before a nearer crawler", () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        function CORE:getIgnoreProneZombieRange() return 1.5 end
        local bat = BAT(); INV = { bat }; HELD = bat
        local crawler = ZOMBIE(101.5, 100.5); crawler.crawling = true   -- 1 tile, crawling
        local standing = ZOMBIE(100.5, 101.9)                            -- 1.4 tiles, standing
        function standing:getTarget() return PLAYER end
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        local tookStanding = PLAYER.faced == standing
        standing.target = nil
        function standing:getTarget() return nil end                     -- not after anybody
        Skills.update(run, PLAYER, 1000)
        local logged
        for _, l in ipairs(FIGHT_LOG()) do if l:find('ignore%-prone') then logged = l end end
        return { tookStanding = tookStanding, thenCrawler = PLAYER.faced == crawler, logged = logged }
      `),
    ).toEqual({
      tookStanding: true,
      thenCrawler: true,
      logged: "a standing zombie 1.4 tiles away is inside the game's 1.5-tile ignore-prone range: taking it before the one on the ground",
    });
  });

  // tsk_32: the game's swing takes any standing zombie in its arc with a bone inside reach over one
  // on the ground; six swings at a crawler 0.8 tiles away missed with a standing one just past 1.5.
  it('a standing zombie after the player in front and inside reach plus bones is taken before a crawler', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        function CORE:getIgnoreProneZombieRange() return 1.5 end
        local bat = BAT(); INV = { bat }; HELD = bat
        local crawler = ZOMBIE(101.3, 100.5); crawler.crawling = true   -- 0.8 tiles east
        local standing = ZOMBIE(102.1, 100.8)                            -- 1.6 tiles, nearly east (bat 1.2 + 0.5)
        function standing:getTarget() return PLAYER end
        local behind = ZOMBIE(98.8, 100.5)                               -- 1.7 tiles west: not in the arc
        function behind:getTarget() return PLAYER end
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        local tookStanding = run.walkTo ~= nil and run.walkTo.x == standing.x   -- 1.6: walks up to it
        standing.x, standing.y = 100.5, 103.0                            -- walked off to the south, 2.5 tiles
        Skills.update(run, PLAYER, 1000)
        local logged
        for _, l in ipairs(FIGHT_LOG()) do if l:find('inside the swing') then logged = l end end
        return { tookStanding = tookStanding, thenCrawler = PLAYER.faced == crawler,
          standingFirst = run.standingFirst, logged = logged }
      `),
    ).toEqual({
      tookStanding: true,
      thenCrawler: true,
      standingFirst: true,
      logged: "a standing zombie 1.6 tiles away is in front and inside the swing's reach: the game would hit it, so taking it before the one on the ground",
    });
  });

  it('a standing zombie taken over a crawler for the game rule is swung at without holding', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        function CORE:getIgnoreProneZombieRange() return 1.5 end
        local bat = BAT(); INV = { bat }; HELD = bat
        local crawler = ZOMBIE(101.2, 100.5); crawler.crawling = true   -- 0.7 tiles east
        local standing = ZOMBIE(101.5, 100.6)                            -- 1.0 tiles east
        function standing:getTarget() return PLAYER end
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        return { faced = PLAYER.faced == standing, swings = PLAYER.swings }
      `),
    ).toEqual({ faced: true, swings: 1 });
  });

  // tsk_32 downed-mixed: a swing at a standing zombie 1.1 tiles away hit the one lying nearer.
  it('holds the swing at a standing zombie while one on the ground lies nearer, inside reach and in front', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        local bat = BAT(); INV = { bat }; HELD = bat
        local fallen = ZOMBIE(101.2, 100.6); fallen.down = true          -- 0.7 tiles east, on the ground
        local standing = ZOMBIE(101.6, 100.7)                            -- 1.1 tiles east, standing
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        local held = { faced = PLAYER.faced == standing, swings = PLAYER.swings }
        standing.x, standing.y = 100.5, 101.1                            -- came round: 0.6 tiles south
        Skills.update(run, PLAYER, 1000)
        local logged
        for _, l in ipairs(FIGHT_LOG()) do if l:find('holding') then logged = l end end
        return { held = held, swings = PLAYER.swings, logged = logged }
      `),
    ).toEqual({
      held: { faced: true, swings: 0 },
      swings: 1,
      logged: 'holding the swing at the standing zombie 1.1 tiles away: one on the ground 0.7 tiles away is nearer and inside reach, and the game would hit that one',
    });
  });

  it('holds a swing for a zombie on the ground at most FIGHT_HOLD_MS, then swings', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        local bat = BAT(); INV = { bat }; HELD = bat
        local fallen = ZOMBIE(101.0, 100.5); fallen.down = true          -- 0.5 tiles east, on the ground
        ZOMBIE(101.4, 100.5)                                              -- 0.9 tiles east, standing
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        Skills.update(run, PLAYER, 1500)
        local early = PLAYER.swings
        Skills.update(run, PLAYER, 2200)
        return { early = early, later = PLAYER.swings }
      `),
    ).toEqual({ early: 0, later: 1 });
  });

  it('a standing zombie nearer than a crawler is taken first', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local crawler = ZOMBIE(104.5, 100.5); crawler.crawling = true   -- 4 tiles, crawling
        local standing = ZOMBIE(100.5, 102.5)                            -- 2 tiles, standing
        HELD = GUN({ chambered = true, ammo = 2 })
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        Skills.update(run, PLAYER, 800)
        return { faced = PLAYER.faced == standing, shots = SHOTS }
      `),
    ).toEqual({ faced: true, shots: 1 });
  });

  it('helpless zombies on the ground come after standing and crawling ones', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local fallen = ZOMBIE(101.5, 100.5); fallen.down = true          -- 1 tile, knocked down
        local crawler = ZOMBIE(100.5, 103.5); crawler.crawling = true    -- 3 tiles, crawling
        ZOMBIE(105.5, 100.5)                                              -- 5 tiles, standing
        local near = Skills.zombiesNear(PLAYER, 6)
        local order = {}
        for _, z in ipairs(near) do order[#order + 1] = z.kind end
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        local walk = QUEUE()[1]
        return { order = order, walkTo = walk and { walk.target.x, walk.target.y } }
      `),
    ).toEqual({ order: ['crawler', 'standing', 'helpless'], walkTo: [100, 103] });
  });

  it('with only a helpless zombie left, melee walks up and finishes it off', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local fallen = ZOMBIE(103.5, 100.5); fallen.down = true          -- 3 tiles, knocked down
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        local walk = QUEUE()[1]
        local walkTo = walk and { walk.target.x, walk.target.y }
        PLAYER.x = 102.7                                                  -- got there: 0.8 tiles
        Skills.update(run, PLAYER, 300)
        Skills.update(run, PLAYER, 1200)
        local swings = PLAYER.swings
        fallen.dead = true
        Skills.update(run, PLAYER, 1400)
        return { walkTo = walkTo, swings = swings, status = run.status, reason = run.reason, log = FIGHT_LOG() }
      `),
    ).toEqual({
      walkTo: [103, 100],
      swings: 2,
      status: 'done',
      reason: 'no zombie within 6',
      log: [
        'skipping firearm: no gun with ammo',
        'using melee Knife',
        'finishing off a helpless zombie on the ground 3.0 tiles away',
        'walking up to a zombie 3.0 tiles away',
        'swinging Knife at a zombie 0.8 tiles away',
        'swinging Knife at a zombie 0.8 tiles away',
      ],
    });
  });

  it('with no melee weapon, a zombie on the ground is stomped, not shot; it is shot once it stands', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local z = ZOMBIE(103.5, 100.5); z.down = true                    -- 3 tiles, knocked down
        HELD = GUN({ chambered = true, ammo = 2 })
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        local walk = QUEUE()[1]
        local walkTo = walk and { walk.target.x, walk.target.y }
        PLAYER.x = 103.3                                                  -- on its square: 0.2 tiles
        Skills.update(run, PLAYER, 300)
        local stomped = { stomps = STOMPS, shots = SHOTS, shoveAfter = PLAYER.doShove }
        z.down = false; z.x = 105.5                                       -- it gets up, 2.2 tiles off
        Skills.update(run, PLAYER, 1200)
        Skills.update(run, PLAYER, 1900)
        return { walkTo = walkTo, stomped = stomped, shots = SHOTS, shoveAtShot = PLAYER.doShove,
          log = FIGHT_LOG() }
      `),
    ).toEqual({
      walkTo: [103, 100],
      stomped: { stomps: 1, shots: 0, shoveAfter: true },
      shots: 1,
      shoveAtShot: false,
      log: [
        'Shotgun holds 3 rounds',
        'using firearm Shotgun',
        'finishing off a helpless zombie on the ground 3.0 tiles away',
        'walking up to a zombie 3.0 tiles away',
        'stomping a zombie on the ground 0.2 tiles away',
        'aiming Shotgun at a zombie 2.2 tiles away',
        'try 1: firing Shotgun at a zombie 2.2 tiles away, facing off by 0 deg, 3 rounds',
        'try 1 went off: shot 1, facing off by 0 deg, 2 rounds left',
      ],
    });
  });

  it('stomp walks to a spot beside the zombie on the player\'s side, and stops aiming first so the game does not drop the walk', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        ISPathFindAction = { pathToLocationF = function(self, p, x, y, z)
          return { __class = 'ISPathFindAction', x = x, y = y, aimingWhenAsked = p:isAiming() } end }
        local z = ZOMBIE(103.5, 100.5); z.down = true                    -- 3 tiles, knocked down
        HELD = GUN({ chambered = true, ammo = 2 })
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        local first = QUEUE()[1]
        PLAYER.x = 102.6                                                  -- 0.9 tiles: not yet in reach
        FINISH_QUEUE()
        Skills.update(run, PLAYER, 200)
        local at09 = { stomps = STOMPS, walk = QUEUE()[1] and QUEUE()[1].__class }
        PLAYER.x = 102.85                                                 -- 0.65 tiles: near enough
        FINISH_QUEUE()
        Skills.update(run, PLAYER, 300)
        local stomped = { stomps = run.stomps, walk = QUEUE()[1] ~= nil, aiming = PLAYER:isAiming() }
        z.x = 104.5                                                       -- pushed off: 1.65 tiles
        Skills.update(run, PLAYER, 1200)
        local again = QUEUE()[1]
        return { first = { first.__class, first.x, first.y }, at09 = at09, stomped = stomped,
          again = { again.__class, again.x, again.aimingWhenAsked }, shots = SHOTS }
      `),
    ).toEqual({
      first: ['ISPathFindAction', 103.2, 100.5],
      at09: { stomps: 0, walk: 'ISPathFindAction' },
      stomped: { stomps: 1, walk: false, aiming: false },
      again: ['ISPathFindAction', 104.2, false],
      shots: 0,
    });
  });

  it('the next stomp waits for the last one to play out, and so does a walk', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        ISPathFindAction = { pathToLocationF = function(self, p, x, y, z)
          return { __class = 'ISPathFindAction', x = x, y = y } end }
        local z = ZOMBIE(101.0, 100.5); z.down = true                    -- 0.5 tiles
        HELD = GUN({ chambered = true, ammo = 2 })
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)                                   -- stomp 1
        SWINGING = true                                                   -- still playing
        Skills.update(run, PLAYER, 1000)
        z.x = 102.5                                                       -- 2 tiles off now
        Skills.update(run, PLAYER, 1500)
        local during = { stomps = run.stomps, walk = QUEUE()[1] ~= nil }
        SWINGING = false
        Skills.update(run, PLAYER, 1600)
        local after = { stomps = run.stomps, walk = QUEUE()[1] and QUEUE()[1].__class }
        return { during = during, after = after }
      `),
    ).toEqual({
      during: { stomps: 1, walk: false },
      after: { stomps: 1, walk: 'ISPathFindAction' },
    });
  });

  it('a stomp the game turns into a shove (not aimed at the floor) moves to the next spot', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        ISPathFindAction = { pathToLocationF = function(self, p, x, y, z)
          return { __class = 'ISPathFindAction', x = x, y = y } end }
        local z = ZOMBIE(103.5, 100.5); z.down = true
        function z:getForwardDirection() return { getX = function() return 0 end, getY = function() return 2 end } end
        HELD = GUN({ chambered = true, ammo = 2 })
        AIM_FLOOR = false
        function PLAYER:isAimAtFloor() return AIM_FLOOR end
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        PLAYER.x = 103.1                                                  -- 0.4 tiles off its point
        FINISH_QUEUE()
        Skills.update(run, PLAYER, 200)                                   -- stomp 1: a shove
        Skills.update(run, PLAYER, 1100)
        local nearer = QUEUE()[1]
        PLAYER.x = 103.4                                                  -- 0.1 tiles off its point
        FINISH_QUEUE()
        Skills.update(run, PLAYER, 1200)                                  -- stomp 2: a shove
        Skills.update(run, PLAYER, 2100)
        local endOf = QUEUE()[1]
        PLAYER.x, PLAYER.y = 103.5, 100.9                                 -- 0.1 tiles off one end
        FINISH_QUEUE()
        AIM_FLOOR = true
        Skills.update(run, PLAYER, 2200)                                  -- stomp 3: a stomp
        Skills.update(run, PLAYER, 3100)                                  -- stomp 4: same spot
        local log = {}
        for _, l in ipairs(FIGHT_LOG()) do if string.find(l, 'stomp', 1, true) then log[#log + 1] = l end end
        return { nearer = { nearer.x, nearer.y }, endOf = { endOf.x, endOf.y }, stomps = run.stomps,
          shoves = run.stompShoves, spot = run.stompSpot, log = log }
      `),
    ).toEqual({
      nearer: [103.4, 100.5],
      endOf: [103.5, 101],
      stomps: 4,
      shoves: 2,
      spot: 3,
      log: [
        'stomping a zombie on the ground 0.4 tiles away',
        'stomp 1 came out as a shove from beside it, 0.10 tiles off it; next from nearer',
        'stomping a zombie on the ground 0.1 tiles away',
        'stomp 2 came out as a shove from nearer, 0.00 tiles off it; next from one end of the body',
        'stomping a zombie on the ground 0.4 tiles away',
        'stomping a zombie on the ground 0.4 tiles away',
      ],
    });
  });

  it('a melee swing that leaves the player aiming does not keep the next walk from going', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local z = ZOMBIE(101.3, 100.5)                                    -- 0.8 tiles: in reach
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        local swung = { swings = PLAYER.swings, aiming = PLAYER:isAiming() }
        z.x = 104.5                                                       -- it steps back: 4 tiles
        Skills.update(run, PLAYER, 300)
        local walk = QUEUE()[1]
        return { swung = swung, walk = walk and walk.__class, aiming = PLAYER:isAiming() }
      `),
    ).toEqual({ swung: { swings: 1, aiming: true }, walk: 'ISWalkToTimedAction', aiming: false });
  });

  it('a rack the game drops at once is asked again only after 0.6 s; the gun is given up after 4', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local gun = GUN({ chambered = false, ammo = 3, jammed = true })  -- jammed: racking never helps
        ISReloadWeaponAction.canRack = function(g) return true end
        HELD = gun
        ZOMBIE(102.5, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        local racks = {}
        local function racked(now)
          Skills.update(run, PLAYER, now)
          local n = #QUEUE()
          FINISH_QUEUE()                                                  -- the game drops it
          racks[#racks + 1] = n
        end
        for _, now in ipairs({ 100, 116, 133, 700, 716, 1300, 1900, 2500 }) do racked(now) end
        return { racks = racks, status = run.status, reason = run.reason }
      `),
    ).toEqual({
      racks: [1, 0, 0, 1, 0, 1, 1, 0],
      status: 'failed',
      reason: 'no usable weapon (firearm: the gun still cannot fire after reloading; melee: no melee weapon)',
    });
  });

  it('a rack waits for the shot animation to end before it is asked', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local gun = GUN({ chambered = true, ammo = 3 })
        HELD = gun
        ZOMBIE(102.5, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        Skills.update(run, PLAYER, 700)                                   -- shot 1
        SWINGING = true                                                   -- the shot animation still plays
        Skills.update(run, PLAYER, 800)
        local during = #QUEUE()
        SWINGING = false
        Skills.update(run, PLAYER, 850)
        return { shots = SHOTS, during = during, after = QUEUE()[1] and QUEUE()[1].__class }
      `),
    ).toEqual({ shots: 1, during: 0, after: 'ISRackFirearm' });
  });

  it('fight holds aim until the gun points at the zombie and the aiming delay runs out, levels the aim', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        LOOK, DELAY, VERT = 0.5, 0, nil                                   -- the body still turning: 29 deg off
        function PLAYER:getLookAngleRadians() return LOOK end
        function PLAYER:getAimingDelay() return DELAY end
        function PLAYER:getCurrentVerticalAimAngle() return VERT or 12 end
        function PLAYER:setTargetVerticalAimAngle(v) VERT = v end
        ZOMBIE(105.5, 100.5)                                              -- 5 tiles east
        HELD = GUN({ chambered = true, ammo = 2 })
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        Skills.update(run, PLAYER, 800)
        local turning = SHOTS
        LOOK, DELAY = 0, 5
        Skills.update(run, PLAYER, 900)
        local delayed = SHOTS
        DELAY = 0
        Skills.update(run, PLAYER, 1000)
        return { turning = turning, delayed = delayed, shots = SHOTS, vert = VERT, log = FIGHT_LOG() }
      `),
    ).toEqual({
      turning: 0,
      delayed: 0,
      shots: 1,
      vert: 0,
      log: [
        'Shotgun holds 3 rounds',
        'using firearm Shotgun',
        'aiming Shotgun at a zombie 5.0 tiles away',
        'holding aim: the gun points 2.40 tiles beside the zombie (29 deg)',
        'try 1: firing Shotgun at a zombie 5.0 tiles away, facing off by 0 deg, 3 rounds, gun off by 0 deg, aiming delay 0.0, vertical aim 0 deg',
        'try 1 went off: shot 1, facing off by 0 deg, 2 rounds left',
      ],
    });
  });

  it('fight holds the gun up with the aim toggle and puts the mouse on the zombie\'s chest', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        -- The game's projection at zoom 1, camera at 0,0 (IsoUtils.XToScreen/YToScreen, XToIso/YToIso).
        MOUSE = { x = 5, y = 7 }
        MOUSE_FROZEN = false
        function isoToScreenX(_, x, y, z) return 64 * (x - y) end
        function isoToScreenY(_, x, y, z) return 32 * (x + y) - 192 * z end
        function screenToIsoX(_, sx, sy, f) return (sx + 2 * sy) / 128 + 3 * f end
        function screenToIsoY(_, sx, sy, f) return (sx - 2 * sy) / -128 + 3 * f end
        function getMouseX() return MOUSE.x end
        function getMouseY() return MOUSE.y end
        function setMouseXY(x, y) if not MOUSE_FROZEN then MOUSE.x, MOUSE.y = x, y end end
        ZOMBIE(105.5, 100.5)                                              -- 5 tiles east
        HELD = GUN({ chambered = true, ammo = 2 })
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        local aimed = { forceAim = PLAYER.forceAim, mouse = { MOUSE.x, MOUSE.y } }
        Skills.update(run, PLAYER, 800)
        local shot = SHOTS
        Skills.stop(run, PLAYER, 900)
        local stopped = { forceAim = PLAYER.forceAim, aiming = PLAYER:isAiming() }
        -- A game window without focus: the mouse does not move.
        ZOMBIES = {}; ZOMBIE(105.5, 100.5)
        HELD = GUN({ chambered = true, ammo = 2 })
        MOUSE, MOUSE_FROZEN = { x = 5, y = 7 }, true
        local run2 = Skills.start('fight', PLAYER, 1000, 2)
        Skills.update(run2, PLAYER, 1100)                                 -- mouse put on the zombie
        Skills.update(run2, PLAYER, 1200)                                 -- it has not moved
        Skills.update(run2, PLAYER, 1750)                                 -- still not, 550 ms on
        Skills.update(run2, PLAYER, 1760)
        local stuck = 0
        for _, l in ipairs(FIGHT_LOG()) do if string.find(l, 'the mouse stays', 1, true) then stuck = stuck + 1 end end
        local tryLine
        for _, l in ipairs(FIGHT_LOG()) do if string.find(l, 'try 1: firing', 1, true) then tryLine = tryLine or l end end
        Skills.stop(run2, PLAYER, 1800)
        return { aimed = aimed, shot = shot, stopped = stopped, stuck = stuck, tryLine = tryLine }
      `),
    ).toEqual({
      // 105.5,100.5 drawn at chest height (0.495): 64 * 5 = 320, 32 * 206 - 192 * 0.495 = 6496.96
      aimed: { forceAim: true, mouse: [320, 6497] },
      shot: 1,
      stopped: { forceAim: false, aiming: false },
      stuck: 1,
      tryLine: 'try 1: firing Shotgun at a zombie 5.0 tiles away, facing off by 0 deg, 3 rounds, mouse 0.00 tiles off',
    });
  });

  it('fight shoots anyway after 1.5 s when the aim never settles', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        function PLAYER:getLookAngleRadians() return 0.5 end
        ZOMBIE(105.5, 100.5)
        HELD = GUN({ chambered = true, ammo = 2 })
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        Skills.update(run, PLAYER, 800)
        Skills.update(run, PLAYER, 2200)
        local early = SHOTS
        Skills.update(run, PLAYER, 2300)
        local log = FIGHT_LOG()
        return { early = early, shots = SHOTS, line = log[5] }
      `),
    ).toEqual({
      early: 0, shots: 1,
      line: 'shooting after 1.5 s of aim: the gun points 2.40 tiles beside the zombie (29 deg)',
    });
  });

  it('after a melee weapon was taken out for a zombie on the ground, the gun comes back for a standing one', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local fallen = ZOMBIE(101.3, 100.5); fallen.down = true          -- 0.8 tiles, knocked down
        local gun = GUN({ chambered = true, ammo = 2 })
        HELD = gun
        local bat = BAT(); INV = { bat }
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)                                  -- equips the bat
        RUN_QUEUE()
        Skills.update(run, PLAYER, 200)                                  -- swings at the fallen one
        local first = { held = HELD == bat, swings = PLAYER.swings, shots = SHOTS }
        fallen.dead = true
        local standing = ZOMBIE(100.5, 104.5)                            -- a standing one, 4 tiles
        Skills.update(run, PLAYER, 1000)                                 -- takes the gun out again
        RUN_QUEUE()
        Skills.update(run, PLAYER, 1100)
        Skills.update(run, PLAYER, 1800)
        return { first = first, held = HELD == gun, shots = SHOTS, faced = PLAYER.faced == standing,
          kind = run.kind }
      `),
    ).toEqual({ first: { held: true, swings: 1, shots: 0 }, held: true, shots: 1, faced: true, kind: 'firearm' });
  });

  it('melee turns from a zombie on the ground to a standing one that walks up', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local fallen = ZOMBIE(101.3, 100.5); fallen.down = true    -- 0.8 tiles, on the ground, in reach
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)                            -- only one on the ground: swing at it
        local first = { swings = PLAYER.swings, faced = PLAYER.faced == fallen }
        local walker = ZOMBIE(100.5, 101.4)                        -- a standing one comes up: 0.9 tiles
        Skills.update(run, PLAYER, 2000)
        return { first = first, swings = PLAYER.swings, faced = PLAYER.faced == walker, status = run.status }
      `),
    ).toEqual({ first: { swings: 1, faced: true }, swings: 2, faced: true, status: 'running' });
  });

  it('melee walks to a standing zombie rather than a nearer one on the ground', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local fallen = ZOMBIE(102.5, 100.5); fallen.down = true    -- 2 tiles, on the ground
        ZOMBIE(100.5, 104.5)                                       -- 4 tiles, standing
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        local walk = QUEUE()[1]
        return { swings = PLAYER.swings, walkTo = walk and { walk.target.x, walk.target.y } }
      `),
    ).toEqual({ swings: 0, walkTo: [100, 104] });
  });

  it('fight does not count dead zombies', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local dead = ZOMBIE(101.5, 100.5); dead.dead = true        -- 1 tile, dead
        local alive = ZOMBIE(100.5, 104.5)                         -- 4 tiles
        HELD = GUN({ chambered = true, ammo = 2 })
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        Skills.update(run, PLAYER, 800)
        local first = { faced = PLAYER.faced == alive, shots = SHOTS }
        alive.dead = true
        Skills.update(run, PLAYER, 1600)
        return { first = first, status = run.status, reason = run.reason }
      `),
    ).toEqual({ first: { faced: true, shots: 1 }, status: 'done', reason: 'no zombie within 6' });
  });

  it('melee lets the game shove a standing zombie inside the weapon minimum range', () => {
    expect(
      runLua(`
        ${FIGHT_LOG}
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        function KNIFE:getMinRange() return 0.61 end
        local attempts = 0
        local attempt = PLAYER.AttemptAttack
        function PLAYER:AttemptAttack(c) attempts = attempts + 1; return attempt(self, c) end
        ZOMBIE(101.0, 100.5)                                       -- 0.5 tiles
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        return { attempts = attempts, log = FIGHT_LOG() }
      `),
    ).toEqual({
      attempts: 1,
      log: [
        'skipping firearm: no gun with ammo',
        'using melee Knife',
        "zombie 0.5 tiles away is inside Knife's 0.61-tile minimum range: the game shoves it",
      ],
    });
  });

  it('stop interrupts a running skill and clears the queue', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ${GUNS_ON}
        local run = Skills.start('wait', PLAYER, 0, 1)
        local before = CLEARED
        Skills.stop(run, PLAYER, 3000)
        return { report = Skills.report(run, 9000), reason = run.reason, cleared = CLEARED - before }
      `),
    ).toEqual({ report: { name: 'wait', status: 'failed', elapsedSec: 3 }, reason: 'interrupted', cleared: 1 });
  });
});

// Drives Main.lua's OnTick with a fake clock, in-memory action.txt/testkit.txt and a captured state.json.
const LOOP_FOR_KIT = String.raw`
    NOW = 0
    getTimestampMs = function() return NOW end
    ACTION = nil
    TESTKIT = nil
    getFileReader = function(name, create)
      local text = ACTION
      if name == 'JevPlays/testkit.txt' then text = TESTKIT end
      if text == nil then return nil end
      local lines, i = {}, 0
      for line in string.gmatch(text, '[^\n]+') do lines[#lines + 1] = line end
      return { readLine = function() i = i + 1; return lines[i] end, close = function() end }
    end
    STATE = nil
    getFileWriter = function()
      return { write = function(_, text) STATE = text end, close = function() end }
    end
    local tick, tickEvenPaused
    Events = {
      OnTick = { Add = function(fn) tick = fn end },
      OnTickEvenPaused = { Add = function(fn) tickEvenPaused = fn end },
    }
    require('JevPlays/Main')
    -- PAUSED: the game is paused; only OnTickEvenPaused fires (IngameState.updateInternal).
    PAUSED = false
    isGamePaused = function() return PAUSED end
    function STEP(ms) NOW = NOW + ms; tickEvenPaused(); if not PAUSED then tick() end end
    function SKILL()
      local s = string.match(STATE, '"skill":(%b{})')
      return s
    end
  `;

// A stand-in for the game's ISUIElement: records what MouseGuard does to it.
const UI_STUB = String.raw`
    UI = {}
    SCREEN = { w = 1920, h = 1080 }
    function CORE:getScreenWidth() return SCREEN.w end
    function CORE:getScreenHeight() return SCREEN.h end
    ISUIElement = {}
    ISUIElement.__index = ISUIElement
    function ISUIElement:new(x, y, w, h)
      local o = setmetatable({ x = x, y = y, w = w, h = h, visible = true, tops = 0 }, ISUIElement)
      return o
    end
    function ISUIElement:initialise() end
    function ISUIElement:setAlwaysOnTop(b) self.alwaysOnTop = b end
    function ISUIElement:addToUIManager() UI[#UI + 1] = self end
    function ISUIElement:setVisible(b) self.visible = b end
    function ISUIElement:getWidth() return self.w end
    function ISUIElement:getHeight() return self.h end
    function ISUIElement:setWidth(w) self.w = w end
    function ISUIElement:setHeight(h) self.h = h end
    function ISUIElement:bringToTop() self.tops = self.tops + 1 end
`;

describe('MouseGuard.lua', () => {
  it('covers the screen and takes every click while the game runs; hides when paused or the player is dead', () => {
    expect(
      runLua(`
        ${UI_STUB}
        PAUSED = false
        isGamePaused = function() return PAUSED end
        local MouseGuard = require('JevPlays/MouseGuard')
        MouseGuard.update(true)
        local g = UI[1]
        local running = {
          count = #UI, visible = g.visible, onTop = g.alwaysOnTop, size = { g.x, g.y, g.w, g.h },
          eats = { g:onMouseDown(10, 10), g:onMouseUp(10, 10), g:onRightMouseDown(10, 10),
                   g:onRightMouseUp(10, 10), g:onMouseDoubleClick(10, 10), g:onMouseMove(3, 4) },
          wheel = g.onMouseWheel == nil, on = MouseGuard.isOn(),
        }
        MouseGuard.update(true)
        local topsRunning = g.tops
        PAUSED = true
        MouseGuard.update(true)
        local paused = { visible = g.visible, on = MouseGuard.isOn(), tops = g.tops }
        PAUSED = false
        SCREEN = { w = 1280, h = 720 }                        -- the window was resized
        MouseGuard.update(true)
        local resumed = { visible = g.visible, size = { g.w, g.h }, count = #UI }
        MouseGuard.update(false)                              -- the player died
        local dead = { visible = g.visible, on = MouseGuard.isOn() }
        local log = {}
        for _, l in ipairs(LOG) do if string.find(l, 'mouse guard', 1, true) then log[#log + 1] = l end end
        return { running = running, topsRunning = topsRunning, paused = paused, resumed = resumed, dead = dead, log = log }
      `),
    ).toEqual({
      running: {
        count: 1, visible: true, onTop: true, size: [0, 0, 1920, 1080],
        eats: [true, true, true, true, true, true], wheel: true, on: true,
      },
      topsRunning: 2,
      paused: { visible: false, on: false, tops: 2 },
      resumed: { visible: true, size: [1280, 720], count: 1 },
      dead: { visible: false, on: false },
      log: [
        '[JevPlays] mouse guard on: clicks in the game window are ignored until the game is paused',
        '[JevPlays] mouse guard off: the mouse works',
        '[JevPlays] mouse guard on: clicks in the game window are ignored until the game is paused',
        '[JevPlays] mouse guard off: the mouse works',
      ],
    });
  });

  it('makes nothing while paused from the start, and does nothing where the game has no ISUIElement', () => {
    expect(
      runLua(`
        ${UI_STUB}
        isGamePaused = function() return true end
        local MouseGuard = require('JevPlays/MouseGuard')
        MouseGuard.update(true)
        local made = #UI
        ISUIElement = nil
        isGamePaused = function() return false end
        MouseGuard.update(true)
        return { made = made, on = MouseGuard.isOn() }
      `),
    ).toEqual({ made: 0, on: false });
  });

  it('Main.lua shows the guard while the game runs and hides it while paused, when OnTick does not fire', () => {
    expect(
      runLua(`
        ${UI_STUB}
        ${LOOP_FOR_KIT}
        STEP(100)
        local running = UI[1] and UI[1].visible
        PAUSED = true
        STEP(100)
        local paused = UI[1].visible
        PAUSED = false
        STEP(100)
        return { running = running, paused = paused, resumed = UI[1].visible }
      `),
    ).toEqual({ running: true, paused: false, resumed: true });
  });
});

describe('Main.lua command loop', () => {
  const LOOP = LOOP_FOR_KIT;

  it('ignores a command left from before, then runs, keeps and replaces skills', () => {
    const out = runLua(`
      ${LOOP}
      local seen = {}
      ACTION = 'seq=50\\nskill=fight\\n'         -- written before the game loaded
      STEP(1000)
      seen[#seen + 1] = SKILL()
      ZOMBIE(110, 100)                          -- 9.5 tiles away: flee has something to run from
      ACTION = 'seq=51\\nskill=flee\\n'
      STEP(1000)
      seen[#seen + 1] = SKILL()
      local queued = #QUEUE()
      ACTION = 'seq=52\\nskill=flee\\n'           -- same skill while running: keeps going
      STEP(1000)
      seen[#seen + 1] = SKILL()
      ACTION = 'seq=53\\nskill=eat\\n'            -- different skill: interrupts flee
      local clearedBefore = CLEARED
      STEP(1000)
      seen[#seen + 1] = SKILL()
      ACTION = 'seq=52\\nskill=flee\\n'           -- lower seq: ignored
      STEP(1000)
      seen[#seen + 1] = SKILL()
      return { seen = seen, queuedByFlee = queued, clearedOnInterrupt = CLEARED - clearedBefore }
    `) as { seen: string[]; queuedByFlee: number; clearedOnInterrupt: number };
    expect(out.seen.map((s) => JSON.parse(s))).toEqual([
      { elapsedSec: 0, name: 'wait', status: 'running' },
      { elapsedSec: 0, name: 'flee', status: 'running' },
      { elapsedSec: 1, name: 'flee', status: 'running' },
      { elapsedSec: 0, name: 'eat', status: 'failed' },
      { elapsedSec: 0, name: 'eat', status: 'failed' },
    ]);
    expect(out.queuedByFlee).toBe(1);
    expect(out.clearedOnInterrupt).toBeGreaterThanOrEqual(1);
  });

  it('says which build it loaded: the deployed Build.lua, else dev', () => {
    const loadedLine = `
      for _, line in ipairs(LOG) do
        if string.find(line, '[JevPlays] loaded', 1, true) then return line end
      end
    `;
    const dev = runLua(`${LOOP}\n${loadedLine}`) as string;
    expect(dev).toMatch(/^\[JevPlays\] loaded build dev; writing /);
    const built = runLua(`
      package.preload['JevPlays/Build'] = function() return 'abc1234' end
      ${LOOP}
      ${loadedLine}
    `) as string;
    expect(built).toMatch(/^\[JevPlays\] loaded build abc1234; writing /);
  });

  it('runs the first command when there was no action.txt at load', () => {
    const out = runLua(`
      ${LOOP}
      STEP(1000)
      ACTION = 'seq=1765467000123\\nskill=eat\\n'
      STEP(1000)
      return { skill = SKILL() }
    `) as { skill: string };
    expect(JSON.parse(out.skill)).toEqual({ elapsedSec: 0, name: 'eat', status: 'failed' });
  });
});

// TEST ONLY kit (tsk_9): a stand-in inventory that AddItem fills, with the item setters testkit uses.
const KIT_INV = String.raw`
  ADDED = {}
  local function item(fullType)
    local it = { __class = 'InventoryItem', fullType = fullType, modData = {}, ammo = 3, chambered = false,
      clip = false, max = 15 }
    if fullType == 'Base.Pistol' or fullType == 'Base.Revolver' then
      it.__class = 'HandWeapon'
      if fullType == 'Base.Revolver' then it.max = 6 end
    end
    function it:getModData() return self.modData end
    function it:getDisplayName() return self.fullType end
    function it:isAimedFirearm() return self.__class == 'HandWeapon' end
    function it:setContainsClip(v) self.clip = v end
    function it:setCurrentAmmoCount(n) self.ammo = n end
    function it:getCurrentAmmoCount() return self.ammo end
    function it:getMaxAmmo() return self.max end
    function it:setRoundChambered(v) self.chambered = v end
    function it:isRoundChambered() return self.chambered end
    function it:haveChamber() return self.fullType == 'Base.Pistol' end
    function it:getContainer() return CONTAINER end
    return it
  end
  CONTAINER = {
    AddItem = function(_, fullType)
      if fullType == 'Base.Missing' then return nil end
      local it = item(fullType)
      INV[#INV + 1] = it
      return it
    end,
    DoRemoveItem = function(_, it)
      for i, v in ipairs(INV) do if v == it then table.remove(INV, i); return end end
    end,
    getAllEvalRecurse = function(_, f)
      local out = {}
      for _, it in ipairs(INV) do if f(it) then out[#out + 1] = it end end
      return LIST(out)
    end,
  }
  function PLAYER:getInventory() return CONTAINER end
  function PLAYER:getSecondaryHandItem() return nil end
  function PLAYER:removeFromHands(it) if HELD == it then HELD = nil end end
  -- Jack's own bat, unmarked: clear must leave it.
  OWN = item('Base.BaseballBat')
  OWN.modData = {}
  function OWN:getModData() return {} end
  INV = { OWN }
  function NAMES()
    local out = {}
    for _, it in ipairs(INV) do out[#out + 1] = it.fullType end
    return out
  end
`;

describe('TestKit.lua (test only)', () => {
  it('parses testkit.txt like action.txt, and testkit is not a skill', () => {
    expect(
      runLua(`
        local TestKit = require('JevPlays/TestKit')
        local Action = require('JevPlays/Action')
        local a = TestKit.parse('seq=9\\nkit=all\\n', nil)
        local _, cut = TestKit.parse('seq=9\\nkit=emp', nil)
        local _, bad = TestKit.parse('seq=9\\nkit=rocket\\n', nil)
        local _, stale = TestKit.parse('seq=9\\nkit=gun\\n', 9)
        local _, asSkill = Action.parse('seq=9\\nskill=testkit\\n', nil)
        return { a = a, cut = cut, bad = bad, stale = stale, asSkill = asSkill }
      `),
    ).toEqual({ a: { seq: 9, kit: 'all' }, cut: 'incomplete', bad: 'incomplete', stale: 'stale', asSkill: 'incomplete' });
  });

  it('gun adds a loaded, chambered pistol and a box of rounds; emptygun an empty revolver', () => {
    const out = runLua(`
      ${KIT_INV}
      local TestKit = require('JevPlays/TestKit')
      local gunMsg = TestKit.run(PLAYER, 'gun')
      local emptyMsg = TestKit.run(PLAYER, 'emptygun')
      local pistol, revolver = INV[2], INV[4]
      return { gunMsg = gunMsg, emptyMsg = emptyMsg, names = NAMES(),
        pistol = { ammo = pistol.ammo, clip = pistol.clip, chambered = pistol.chambered },
        revolver = { ammo = revolver.ammo, chambered = revolver.chambered },
        marked = INV[3].modData.JevPlaysTestkit }
    `);
    expect(out).toEqual({
      gunMsg: 'gun added Base.Pistol (16 rounds), Base.Bullets9mmBox',
      emptyMsg: 'emptygun added Base.Revolver (0 rounds)',
      names: ['Base.BaseballBat', 'Base.Pistol', 'Base.Bullets9mmBox', 'Base.Revolver'],
      pistol: { ammo: 15, clip: true, chambered: true },
      revolver: { ammo: 0, chambered: false },
      marked: true,
    });
  });

  it('all adds every kit; clear takes back only testkit items, out of the hands too', () => {
    const out = runLua(`
      ${KIT_INV}
      local TestKit = require('JevPlays/TestKit')
      local allMsg = TestKit.run(PLAYER, 'all')
      local afterAll = NAMES()
      HELD = INV[2]                                  -- the testkit pistol in hand
      local clearMsg = TestKit.run(PLAYER, 'clear')
      local again = TestKit.run(PLAYER, 'clear')
      return { allMsg = allMsg, afterAll = afterAll, clearMsg = clearMsg, again = again,
        left = NAMES(), held = HELD == nil }
    `);
    expect(out).toEqual({
      allMsg: 'all added Base.Pistol (16 rounds), Base.Bullets9mmBox, Base.Revolver (0 rounds), Base.BaseballBat',
      afterAll: ['Base.BaseballBat', 'Base.Pistol', 'Base.Bullets9mmBox', 'Base.Revolver', 'Base.BaseballBat'],
      clearMsg: 'clear removed 4: Base.Pistol, Base.Bullets9mmBox, Base.Revolver, Base.BaseballBat',
      again: 'clear removed nothing (no testkit items)',
      left: ['Base.BaseballBat'],
      held: true,
    });
  });

  it('reports a failure instead of throwing', () => {
    expect(
      runLua(`
        ${KIT_INV}
        CONTAINER.AddItem = function() error('no room') end
        return require('JevPlays/TestKit').run(PLAYER, 'melee')
      `),
    ).toMatch(/^melee failed: .*no room/);
  });

  it('Main.lua ignores a testkit.txt left from before, runs a newer one, logs it and puts it in state.json', () => {
    const out = runLua(`
      ${KIT_INV}
      ${LOOP_FOR_KIT}
      TESTKIT = 'seq=5\\nkit=melee\\n'
      STEP(1000)
      local before = NAMES()
      TESTKIT = 'seq=6\\nkit=melee\\n'
      STEP(1000)
      local line
      for _, l in ipairs(LOG) do if string.find(l, 'testkit: ', 1, true) then line = l end end
      return { before = before, after = NAMES(), line = line,
        state = string.match(STATE, '"testkit":(%b{})'), skill = SKILL() }
    `) as { before: string[]; after: string[]; line: string; state: string; skill: string };
    expect(out.before).toEqual(['Base.BaseballBat']);
    expect(out.after).toEqual(['Base.BaseballBat', 'Base.BaseballBat']);
    expect(out.line).toBe('[JevPlays] testkit: melee added Base.BaseballBat');
    expect(JSON.parse(out.state)).toEqual({ seq: 6, result: 'melee added Base.BaseballBat' });
    // The kit is not a skill: the running skill (wait) is left alone.
    expect(JSON.parse(out.skill)).toMatchObject({ name: 'wait', status: 'running' });
  });
});

// TEST ONLY scenarios (tsk_14): the game's spawn and removal calls, reduced to the ZOMBIES list.
const SCENARIO_WORLD = String.raw`
  SPAWNED = {}
  addZombiesInOutfit = function(x, y, z, n, outfit, female, crawler, fallOnFront, fakeDead, knocked)
    local zed = ZOMBIE(x + 0.5, y + 0.5)
    zed.__class = 'IsoZombie'
    zed.crawling = crawler
    zed.down = knocked or crawler
    zed.modData = {}
    function zed:getModData() return self.modData end
    function zed:knockDown() self.down = true end
    function zed:getHealth() return self.dead and 0 or 1 end
    function zed:removeFromWorld() self.removed = true end
    function zed:removeFromSquare()
      for i, v in ipairs(ZOMBIES) do if v == self then table.remove(ZOMBIES, i); return end end
    end
    SPAWNED[#SPAWNED + 1] = { x = x, y = y, crawler = crawler, knocked = knocked }
    return LIST({ zed })
  end
  GOD = false
  function PLAYER:setGodMod(v) GOD = v end
  function PLAYER:isGodMod() return GOD end
  HEALED = 0
  function PLAYER:getBodyDamage() return { RestoreToFullHealth = function() HEALED = HEALED + 1 end } end
  function SCENARIO_LINES()
    local out = {}
    for _, l in ipairs(LOG) do if string.find(l, '[JevPlays] scenario ', 1, true) and string.find(l, ': ', 1, true)
      and (string.find(l, 'PASS', 1, true) or string.find(l, 'FAIL', 1, true) or string.find(l, 'SKIP', 1, true)) then
      out[#out + 1] = l end end
    return out
  end
`;

// A body that can be bitten, infected and hurt; RestoreToFullHealth heals it and, like the game,
// resets the stats (hunger, thirst), which Rescue.heal must put back.
const BODY = String.raw`
  BODY = { infected = false, bites = 0, health = 100, restored = 0 }
  STATS = STATS or { hunger = 0.5, thirst = 0.1 }
  function PLAYER:getStats()
    return {
      get = function(_, e) if e == CharacterStat.HUNGER then return STATS.hunger end return STATS.thirst end,
      set = function(_, e, v) if e == CharacterStat.HUNGER then STATS.hunger = v else STATS.thirst = v end end,
    }
  end
  function PLAYER:getBodyDamage()
    return {
      IsInfected = function() return BODY.infected end,
      getNumPartsBitten = function() return BODY.bites end,
      getOverallBodyHealth = function() return BODY.health end,
      RestoreToFullHealth = function()
        BODY.infected, BODY.bites, BODY.health, BODY.restored = false, 0, 100, BODY.restored + 1
        STATS.hunger, STATS.thirst = 0, 0
      end,
    }
  end
`;

// The character's inventory and loot windows (ISInventoryPage), open to begin with.
// Like ISInventoryPage: unpinned, collapsed; setPinned / collapse flip the pin.
const WINDOWS = `
  local function window()
    local w = { visible = true, pin = false, isCollapsed = true }
    function w:setVisible(b) self.visible = b end
    function w:setPinned() self.pin = true end
    function w:collapse() self.pin = false end
    function w:setForceSelectedContainer(c, ms) self.forced, self.forcedMs = c, ms end
    return w
  end
  INV_WINDOW, LOOT_WINDOW = window(), window()
  getPlayerInventory = function(n) return INV_WINDOW end
  getPlayerLoot = function(n) return LOOT_WINDOW end
  DIRTY = 0
  ISInventoryPage = { dirtyUI = function() DIRTY = DIRTY + 1 end }
`;

describe('Scenario.lua (test only)', () => {
  it('parses scenario.txt like action.txt, and scenario is not a skill', () => {
    expect(
      runLua(`
        local Scenario = require('JevPlays/Scenario')
        local Action = require('JevPlays/Action')
        local a = Scenario.parse('seq=9\\nname=downed-mixed\\n', nil)
        local _, cut = Scenario.parse('seq=9\\nname=downed-', nil)
        local _, bad = Scenario.parse('seq=9\\nname=rocket\\n', nil)
        local _, stale = Scenario.parse('seq=9\\nname=all\\n', 9)
        local _, asSkill = Action.parse('seq=9\\nskill=scenario\\n', nil)
        local names = {}
        for _, s in ipairs(Scenario.LIST) do names[#names + 1] = s.name end
        return { a = a, cut = cut, bad = bad, stale = stale, asSkill = asSkill, names = names }
      `),
    ).toEqual({
      a: { seq: 9, name: 'downed-mixed', times: 1 },
      cut: 'incomplete',
      bad: 'incomplete',
      stale: 'stale',
      asSkill: 'incomplete',
      names: ['gun', 'melee-walk', 'emptygun', 'downed-mixed', 'downed-only', 'crawler', 'stomp', 'door',
        'flee', 'cornered', 'loot', 'eat', 'drink', 'idle'],
    });
  });

  it('reads times from scenario.txt (tsk_21): 1 to 20, 1 when left out, and all runs once', () => {
    expect(
      runLua(`
        local Scenario = require('JevPlays/Scenario')
        local five = Scenario.parse('seq=9\\ntimes=5\\nname=flee\\n', nil)
        local all = Scenario.parse('seq=9\\ntimes=5\\nname=all\\n', nil)
        local _, zero = Scenario.parse('seq=9\\ntimes=0\\nname=flee\\n', nil)
        local _, many = Scenario.parse('seq=9\\ntimes=21\\nname=flee\\n', nil)
        local _, word = Scenario.parse('seq=9\\ntimes=five\\nname=flee\\n', nil)
        return { five = five, all = all, zero = zero, many = many, word = word }
      `),
    ).toEqual({
      five: { seq: 9, name: 'flee', times: 5 },
      all: { seq: 9, name: 'all', times: 1 },
      zero: 'incomplete',
      many: 'incomplete',
      word: 'incomplete',
    });
  });

  it('judges each scenario against what fight should do', () => {
    const judge = (name: string, obs: string) =>
      runLua(`
        local Scenario = require('JevPlays/Scenario')
        local ok, line = Scenario.judge('${name}', ${obs})
        return { ok = ok, line = line }
      `) as { ok: boolean; line: string };
    const done = `status = 'done', reason = 'no zombie within 6', secs = 4, alive = {}`;
    // The firearm is off (tsk_19): with only a loaded gun, fight fails and fires nothing.
    const gunOnly = `status = 'failed', reason = 'no usable weapon (melee: no melee weapon)', secs = 0, hits = {}, alive = { standing = true }`;
    expect(judge('gun', `{ ${gunOnly} }`).ok).toBe(true);
    expect(judge('gun', `{ ${done}, kind = 'firearm', shots = 3, shotHits = 1, hits = { 'standing' } }`).line).toMatch(
      /^FAIL \(a shot went off; fight done after 4 s/,
    );
    expect(judge('gun', `{ ${done}, hits = {} }`).line).toMatch(/^FAIL \(expected failed: no usable weapon;/);
    expect(judge('melee-walk', `{ ${done}, kind = 'melee', walked = true, meleeHits = 2, hits = { 'standing', 'standing' } }`).ok).toBe(true);
    expect(judge('melee-walk', `{ ${done}, kind = 'melee', walked = false, meleeHits = 2, hits = { 'standing' } }`).line).toMatch(
      /^FAIL \(did not walk up to the zombie;/,
    );
    const noWeapon = `status = 'failed', reason = 'no usable weapon (firearm: out of ammo; melee: no melee weapon)', secs = 0, hits = {}, alive = { standing = true }`;
    expect(judge('emptygun', `{ ${noWeapon} }`).ok).toBe(true);
    expect(judge('emptygun', `{ ${done}, hits = {} }`).ok).toBe(false);
    expect(judge('downed-mixed', `{ ${done}, hits = { 'standing', 'downed' } }`).ok).toBe(true);
    expect(judge('downed-mixed', `{ ${done}, hits = { 'downed', 'standing' } }`).line).toMatch(
      /^FAIL \(hit the zombie on the ground before the standing one;/,
    );
    expect(
      judge('downed-mixed', `{ status = 'failed', reason = 'timeout after 20 s', secs = 20, hits = { 'standing', 'downed' }, alive = { downed = true } }`).line,
    ).toMatch(/^FAIL \(expected done;.*alive: downed\)$/);
    expect(judge('downed-only', `{ ${done}, hits = { 'downed' } }`).ok).toBe(true);
    expect(judge('downed-only', `{ ${done}, hits = {} }`).ok).toBe(false);
    expect(judge('crawler', `{ ${done}, hits = { 'crawler', 'standing' } }`).ok).toBe(true);
    expect(judge('crawler', `{ ${done}, hits = { 'standing', 'crawler' } }`).line).toMatch(
      /^FAIL \(hit the standing zombie before the nearer crawler;/,
    );
    // tsk_32: fight took the standing zombie in the swing first on purpose; the crawler still gets hit.
    expect(judge('crawler', `{ ${done}, standingFirst = true, hits = { 'standing', 'crawler' } }`).line).toMatch(
      /^PASS \(.*took a standing zombie in the swing first/,
    );
    expect(judge('crawler', `{ ${done}, standingFirst = true, hits = { 'standing' } }`).line).toMatch(
      /^FAIL \(never hit the crawler;/,
    );
    // tsk_15: crawler passed with the crawler still alive.
    expect(judge('crawler', `{ status = 'done', reason = 'no zombie within 6', secs = 13, hits = { 'crawler', 'standing' }, alive = { crawler = true } }`).line).toMatch(
      /^FAIL \(done while a zombie is still alive;.*alive: crawler\)$/,
    );
    expect(judge('stomp', `{ ${done}, stomps = 3, hits = {} }`).ok).toBe(true);
    expect(judge('stomp', `{ status = 'failed', reason = 'timeout after 20 s', secs = 20, stomps = 0, hits = {}, alive = { downed = true } }`).line).toMatch(
      /^FAIL \(never stomped;/,
    );
    expect(judge('stomp', `{ ${done}, stomps = 1, shots = 1, hits = {} }`).line).toMatch(/^FAIL \(a shot went off;/);
    const behind = `status = 'done', reason = 'no zombie within 6 that the player can see and reach (1 behind a wall, door or window)', secs = 0, alive = { standing = true }`;
    expect(judge('door', `{ ${behind}, hits = {} }`).ok).toBe(true);
    expect(judge('door', `{ ${behind}, hits = { 'standing' } }`).ok).toBe(false);
  });

  it('runs emptygun through Main.lua: spawns a marked zombie, runs fight, prints PASS, cleans up', () => {
    const out = runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      HELD = nil
      ${LOOP_FOR_KIT}
      STEP(1000)                                   -- no scenario.txt at load
      local wild = ZOMBIE(130, 130)                -- a zombie the scenario did not spawn
      ACTION = nil
      getFileReader = (function(orig)
        return function(name, create)
          if name == 'JevPlays/scenario.txt' then
            if not SCENARIO then return nil end
            local lines, i = {}, 0
            for line in string.gmatch(SCENARIO, '[^\\n]+') do lines[#lines + 1] = line end
            return { readLine = function() i = i + 1; return lines[i] end, close = function() end }
          end
          return orig(name, create)
        end
      end)(getFileReader)
      SCENARIO = 'seq=7\\nname=emptygun\\n'
      STEP(250)                                    -- read, set up and spawned in the same tick
      local zombiesDuring = #ZOMBIES
      for _ = 1, 20 do STEP(250) end
      return { spawned = SPAWNED, lines = SCENARIO_LINES(), healed = HEALED, god = GOD,
        left = #ZOMBIES, wildLeft = ZOMBIES[1] == wild, zombiesDuring = zombiesDuring, inv = NAMES(),
        state = string.match(STATE, '"scenario":(%b{})') }
    `) as {
      spawned: { x: number; y: number; knocked: boolean }[];
      lines: string[];
      healed: number;
      god: boolean;
      left: number;
      wildLeft: boolean;
      zombiesDuring: number;
      inv: string[];
      state: string;
    };
    expect(out.spawned).toHaveLength(1);
    // 5 tiles east of the player at 100.5,100.5, the way the player faces.
    expect(out.spawned[0]).toMatchObject({ x: 105, y: 100, knocked: false });
    expect(out.zombiesDuring).toBe(2);
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0]).toMatch(/^\[JevPlays\] scenario emptygun: PASS \(fight failed after 0 s: no usable weapon/);
    expect(out.healed).toBe(1);
    expect(out.god).toBe(false);                   // back to how it was
    expect(out.left).toBe(1);
    expect(out.wildLeft).toBe(true);               // only marked zombies are removed
    expect(out.inv).toEqual(['Base.BaseballBat']); // testkit clear took the revolver back
    const state = JSON.parse(out.state) as { seq: number; lines: string[] };
    expect(state.seq).toBe(7);
    expect(state.lines[0]).toMatch(/^scenario emptygun: PASS/);
  });

  // tsk_20: a standing zombie the scenario did not spawn turned stomp into a different fight.
  it('takes away zombies it did not spawn within 10 tiles before it spawns its own, and leaves farther ones', () => {
    const out = runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      local Scenario = require('JevPlays/Scenario')
      local function wild(x, y)
        local w = ZOMBIE(x, y)
        w.__class = 'IsoZombie'
        function w:getModData() return {} end
        function w:removeFromWorld() self.removed = true end
        function w:removeFromSquare()
          for i, v in ipairs(ZOMBIES) do if v == self then table.remove(ZOMBIES, i); return end end
        end
        return w
      end
      local near, far = wild(104.5, 100.5), wild(130, 130)
      local ctx = { startSkill = function() return { status = 'running', startMs = 0 } end, stopSkill = function() end }
      Scenario.start('stomp', 3, PLAYER, 0, ctx)
      Scenario.update(PLAYER, 0, ctx)
      local roles = {}
      for _, z in ipairs(ZOMBIES) do roles[#roles + 1] = z.modData and z.modData.JevPlaysScenario or 'wild' end
      local said
      for _, l in ipairs(LOG) do if string.find(l, 'did not spawn', 1, true) then said = l end end
      return { nearRemoved = near.removed == true, farRemoved = far.removed == true, roles = roles, said = said }
    `) as { nearRemoved: boolean; farRemoved: boolean; roles: string[]; said: string };
    expect(out.nearRemoved).toBe(true);
    expect(out.farRemoved).toBe(false);
    expect(out.roles).toEqual(['wild', 'downed']);
    expect(out.said).toBe('[JevPlays] scenario stomp: removed 1 zombie it did not spawn within 10 tiles');
  });

  it('melee-walk spawns its standing zombie 4 tiles off, so it is still within fight range once the bat is in hand', () => {
    const out = runLua(`
      local Scenario = require('JevPlays/Scenario')
      for _, s in ipairs(Scenario.LIST) do if s.name == 'melee-walk' then return s.zombies[1].dist end end
    `);
    expect(out).toBe(4);
  });

  // tsk_16: gun and melee-walk spawned their zombie where fight passed it over as "behind a wall".
  const runEmptygunWith = (world: string) =>
    runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      HELD = nil
      ${LOOP_FOR_KIT}
      STEP(1000)
      ${world}
      getFileReader = (function(orig)
        return function(name, create)
          if name == 'JevPlays/scenario.txt' then
            if not SCENARIO then return nil end
            local lines, i = {}, 0
            for line in string.gmatch(SCENARIO, '[^\\n]+') do lines[#lines + 1] = line end
            return { readLine = function() i = i + 1; return lines[i] end, close = function() end }
          end
          return orig(name, create)
        end
      end)(getFileReader)
      SCENARIO = 'seq=7\\nname=emptygun\\n'
      STEP(250)
      local left = {}
      for _, z in ipairs(ZOMBIES) do left[#left + 1] = { math.floor(z.x), math.floor(z.y) } end
      local tries = {}
      for _, l in ipairs(LOG) do if string.find(l, 'trying another way', 1, true) then tries[#tries + 1] = l end end
      return { spawned = SPAWNED, during = left, tries = tries }
    `) as { spawned: { x: number; y: number }[]; during: number[][]; tries: string[] };

  it('does not spawn a scenario zombie on a square the player cannot see (LosUtil.lineClear: Blocked)', () => {
    const out = runEmptygunWith(`
      local BLOCKED = setmetatable({}, { __tostring = function() return 'Blocked' end })
      local CLEAR = setmetatable({}, { __tostring = function() return 'Clear' end })
      LosUtil.lineClear = function(_, px, py, pz, x, y) if x == 105 and y == 100 then return BLOCKED end return CLEAR end
    `);
    // East (105,100) is behind a wall; the next way round, 45 degrees on, is 104,104.
    expect(out.spawned).toEqual([expect.objectContaining({ x: 104, y: 104 })]);
    expect(out.tries).toEqual({});           // an empty Lua table
  });

  it('takes a spawned zombie away and tries another way when fight could not see or reach it', () => {
    const out = runEmptygunWith(`
      addZombiesInOutfit = (function(orig)
        return function(x, y, ...)
          local list = orig(x, y, ...)
          if x == 105 and y == 100 then list:get(0).hidden = true end
          return list
        end
      end)(addZombiesInOutfit)
    `);
    expect(out.spawned.map((s) => [s.x, s.y])).toEqual([[105, 100], [104, 104]]);
    expect(out.during).toEqual([[104, 104]]);
    expect(out.tries).toEqual([
      '[JevPlays] scenario emptygun: fight cannot see or reach a zombie spawned at 105,100; trying another way',
    ]);
  });

  it('crawler: spawns a crawler and a standing zombie, records hits from OnWeaponHitCharacter in order', () => {
    const out = runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      local Scenario = require('JevPlays/Scenario')
      local fightRun = { name = 'fight', status = 'running', startMs = 0, kind = 'melee', shots = 0 }
      local reported, started = {}, 0
      local ctx = { startSkill = function() started = started + 1; return fightRun end, stopSkill = function() end,
        report = function(l) reported[#reported + 1] = l end }
      NOW = 0
      Scenario.start('crawler', 3, PLAYER, NOW, ctx)
      Scenario.update(PLAYER, NOW, ctx)              -- set up: spawn
      local crawler, standing = ZOMBIES[1], ZOMBIES[2]
      NOW = 600; Scenario.update(PLAYER, NOW, ctx)   -- settled: fight starts
      local bat = { __class = 'HandWeapon' }
      function bat:isRanged() return false end
      FIRE_EVENT('OnWeaponHitCharacter', PLAYER, crawler, bat)
      FIRE_EVENT('OnWeaponHitCharacter', PLAYER, (function() local w = ZOMBIE(120, 120); w.__class = 'IsoZombie'; function w:getModData() return {} end; return w end)(), bat)  -- not spawned by the scenario
      FIRE_EVENT('OnWeaponHitCharacter', PLAYER, standing, bat)
      crawler.dead, standing.dead = true, true
      fightRun.status, fightRun.reason, fightRun.endMs = 'done', 'no zombie within 6', 5000
      NOW = 5000; Scenario.update(PLAYER, NOW, ctx)
      return { spawned = SPAWNED, started = started, reported = reported, roles = { crawler.modData.JevPlaysScenario,
        standing.modData.JevPlaysScenario } }
    `) as { spawned: { x: number; y: number; crawler: boolean; knocked: boolean }[]; started: number; reported: string[]; roles: string[] };
    // Crawler 2.5 tiles east; standing 5 tiles at 45 degrees (south-east: +y is south).
    expect(out.spawned).toEqual([
      { x: 103, y: 100, crawler: true, knocked: false },
      { x: 104, y: 104, crawler: false, knocked: false },
    ]);
    expect(out.roles).toEqual(['crawler', 'standing']);
    expect(out.started).toBe(1);
    expect(out.reported).toEqual([
      'scenario crawler: PASS (fight done after 5 s: no zombie within 6; weapon melee; shots 0, shot hits 0, hits 2, stomps 0; first hit crawler; all dead)',
    ]);
  });

  it('crawler: a zombie gone from the zombie list counts as dead; one still there and alive fails it', () => {
    const run = (standingDies: boolean) => runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      local Scenario = require('JevPlays/Scenario')
      local fightRun = { name = 'fight', status = 'running', startMs = 0, kind = 'melee', shots = 0 }
      local reported = {}
      local ctx = { startSkill = function() return fightRun end, stopSkill = function() end,
        report = function(l) reported[#reported + 1] = l end }
      Scenario.start('crawler', 3, PLAYER, 0, ctx)
      Scenario.update(PLAYER, 0, ctx)
      local crawler, standing = ZOMBIES[1], ZOMBIES[2]
      Scenario.update(PLAYER, 600, ctx)
      local bat = { __class = 'HandWeapon' }
      function bat:isRanged() return false end
      FIRE_EVENT('OnWeaponHitCharacter', PLAYER, crawler, bat)
      FIRE_EVENT('OnWeaponHitCharacter', PLAYER, standing, bat)
      crawler:removeFromSquare()                -- died: became a corpse, its old object never says dead
      if ${standingDies} then standing.dead = true end
      fightRun.status, fightRun.reason, fightRun.endMs = 'done', 'no zombie within 6', 5000
      Scenario.update(PLAYER, 5000, ctx)
      return reported
    `) as string[];
    expect(run(true)).toEqual([
      'scenario crawler: PASS (fight done after 5 s: no zombie within 6; weapon melee; shots 0, shot hits 0, hits 2, stomps 0; first hit crawler; all dead)',
    ]);
    expect(run(false)[0]).toMatch(/^scenario crawler: FAIL \(done while a zombie is still alive;.*alive: standing\)$/);
  });

  // tsk_21: the other skills. OTHER_WORLD adds what their set-ups touch: stats, items with a full
  // type, the action queue, and a crate (IsoObject) with its own container.
  const OTHER_WORLD = String.raw`
    STATS = { hunger = 0.1, thirst = 0.1 }
    function PLAYER:getStats()
      return {
        get = function(_, e) if e == CharacterStat.HUNGER then return STATS.hunger end return STATS.thirst end,
        set = function(_, e, v) if e == CharacterStat.HUNGER then STATS.hunger = v else STATS.thirst = v end end,
      }
    end
    BITES = 0
    function PLAYER:getBodyDamage()
      return { RestoreToFullHealth = function() end, getNumPartsBitten = function() return BITES end }
    end
    local addItem = CONTAINER.AddItem
    CONTAINER.AddItem = function(c, fullType)
      local it = addItem(c, fullType)
      if it then function it:getFullType() return self.fullType end end
      return it
    end
    QUEUE = {}
    ISTimedActionQueue = ISTimedActionQueue or {}
    ISTimedActionQueue.getTimedActionQueue = function() return { queue = QUEUE } end
    function MARKED()
      local n = 0
      for _, it in ipairs(INV) do if it.modData and it.modData.JevPlaysTestkit then n = n + 1 end end
      return n
    end
    CRATES = {}
    IsoObject = { new = function(sq, sprite)
      local items = {}
      local box = {
        explored = false,
        setExplored = function(self, v) self.explored = v end,
        AddItem = function(_, fullType)
          local it = { fullType = fullType, modData = {} }
          function it:getModData() return self.modData end
          function it:getFullType() return self.fullType end
          function it:getDisplayName() return self.fullType end
          items[#items + 1] = it
          return it
        end,
        getAllEvalRecurse = function(_, f)
          local out = {}
          for _, it in ipairs(items) do if f(it) then out[#out + 1] = it end end
          return LIST(out)
        end,
      }
      local obj = { sprite = sprite, square = sq, box = box, items = items }
      function obj:getContainer() return self.box end
      CRATES[#CRATES + 1] = obj
      return obj
    end }
    local square = SQUARE
    SQUARE = function(x, y)
      local s = square(x, y)
      function s:getZ() return 0 end
      function s:AddTileObject(o) self.added = o end
      function s:getObjects() return { indexOf = function() return 0 end } end
      function s:transmitRemoveItemFromSquare(o) o.removed = true end
      return s
    end
    local Scenario = require('JevPlays/Scenario')
    function RUN(name, times, skill)
      local reported, started = {}, {}
      local ctx = { startSkill = function(n) started[#started + 1] = n; SKILL = skill(n); return SKILL end,
        stopSkill = function() end, report = function(l) reported[#reported + 1] = l end }
      NOW = 0
      Scenario.start(name, 1, PLAYER, NOW, ctx, times)
      return reported, started, ctx
    end
  `;

  it('judges flee, loot, eat, drink and idle on what was seen', () => {
    const judge = (name: string, obs: string) =>
      runLua(`
        local Scenario = require('JevPlays/Scenario')
        local ok, line = Scenario.judge('${name}', ${obs})
        return { ok = ok, line = line }
      `) as { ok: boolean; line: string };
    const fled = `skill = 'flee', status = 'done', reason = 'arrived', secs = 5, moved = 12, nearStart = 3, nearEnd = 9, bitten = 0`;
    expect(judge('flee', `{ ${fled} }`).ok).toBe(true);
    expect(judge('flee', `{ ${fled}, moved = 5 }`).line).toMatch(/^FAIL \(moved less than 8 tiles;/);
    expect(judge('flee', `{ ${fled}, nearEnd = 2 }`).line).toMatch(/^FAIL \(the zombies are no farther away;/);
    expect(judge('flee', `{ ${fled}, bitten = 1 }`).line).toMatch(/^FAIL \(bitten while fleeing;/);
    expect(judge('flee', `{ ${fled}, status = 'failed' }`).line).toMatch(/^FAIL \(expected done;/);
    const looted = `skill = 'loot', status = 'done', reason = 'took 3 item(s)', secs = 4, walked = true,
      taken = { 'Base.Apple', 'Base.BaseballBat', 'Base.WaterBottle' }, left = { 'Base.RippedSheets' }`;
    expect(judge('loot', `{ ${looted} }`).ok).toBe(true);
    expect(judge('loot', `{ ${looted}, walked = false }`).line).toMatch(/^FAIL \(did not walk to the crate;/);
    expect(judge('loot', `{ ${looted}, taken = { 'Base.Apple' } }`).line).toMatch(/^FAIL \(did not take Base.WaterBottle;/);
    expect(judge('loot', `{ ${looted}, taken = { 'Base.Apple', 'Base.BaseballBat', 'Base.WaterBottle', 'Base.RippedSheets' } }`).line)
      .toMatch(/^FAIL \(took Base.RippedSheets, which loot does not want;/);
    const ate = `skill = 'eat', status = 'done', reason = 'eat finished', secs = 9, kind = 'eat', item = 'Apple', hungerStart = 0.5, hungerEnd = 0.34, thirstStart = 0.05, thirstEnd = 0.02`;
    expect(judge('eat', `{ ${ate} }`).ok).toBe(true);
    expect(judge('eat', `{ ${ate}, hungerEnd = 0.48 }`).line).toMatch(/^FAIL \(hunger did not go down;/);
    expect(judge('eat', `{ ${ate}, kind = 'drink' }`).line).toMatch(/^FAIL \(expected to eat, not drink;/);
    const drank = `skill = 'eat', status = 'done', reason = 'drink finished', secs = 9, kind = 'drink', hungerStart = 0.05, hungerEnd = 0.05, thirstStart = 0.5, thirstEnd = 0.1`;
    expect(judge('drink', `{ ${drank} }`).ok).toBe(true);
    expect(judge('drink', `{ ${drank}, thirstEnd = 0.49 }`).line).toMatch(/^FAIL \(thirst did not go down;/);
    const idled = `skill = 'wait', status = 'running', reason = nil, secs = 10, moved = 0.1, queued = 0`;
    expect(judge('idle', `{ ${idled} }`).line).toMatch(/^PASS \(wait running after 10 s: nil; moved 0.1 tiles\)$/);
    expect(judge('idle', `{ ${idled}, moved = 2 }`).line).toMatch(/^FAIL \(the player moved;/);
    expect(judge('idle', `{ ${idled}, queued = 1 }`).line).toMatch(/^FAIL \(actions were queued;/);
    expect(judge('idle', `{ ${idled}, status = 'done' }`).line).toMatch(/^FAIL \(wait ended by itself/);
  });

  it('flee: spawns three standing zombies, runs flee, and measures how far the player got', () => {
    const out = runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      ${OTHER_WORLD}
      local reported, started, ctx = RUN('flee', 1, function(n) return { name = n, status = 'running', startMs = 0 } end)
      Scenario.update(PLAYER, NOW, ctx)                 -- set up: spawn
      local spawned = #SPAWNED
      NOW = 600; Scenario.update(PLAYER, NOW, ctx)      -- flee starts
      PLAYER.x = PLAYER.x - 12                          -- ran 12 tiles west, the zombies stay
      SKILL.status, SKILL.reason, SKILL.endMs = 'done', 'arrived', 5600
      NOW = 5600; Scenario.update(PLAYER, NOW, ctx)
      return { spawned = spawned, started = started, reported = reported }
    `) as { spawned: number; started: string[]; reported: string[] };
    expect(out.spawned).toBe(3);
    expect(out.started).toEqual(['flee']);
    expect(out.reported).toHaveLength(1);
    expect(out.reported[0]).toMatch(/^scenario flee: PASS \(flee done after 5 s: arrived; moved 12\.0 tiles; nearest zombie 3\.0 -> 15\.0 tiles; bitten 0\)$/);
  });

  it('loot: places a crate 3 tiles off with marked items, hides other containers, removes the crate after', () => {
    const out = runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      ${OTHER_WORLD}
      ${WINDOWS}
      local State = require('JevPlays/State')
      State.findContainers = function() return { { key = 'other' }, { key = '103,100,0,0,0' } } end
      local reported, started, ctx = RUN('loot', 1, function(n) return { name = n, status = 'running', startMs = 0 } end)
      Scenario.update(PLAYER, NOW, ctx)
      local crate = CRATES[1]
      local windowsDuring = INV_WINDOW.visible and LOOT_WINDOW.visible and INV_WINDOW.pin and LOOT_WINDOW.pin
        and not LOOT_WINDOW.isCollapsed and LOOT_WINDOW.forced == crate.box and DIRTY > 0
      local hiddenDuring = State.lootedContainers['other'] == true
      local crateFree = State.lootedContainers['103,100,0,0,0'] == nil
      NOW = 600; Scenario.update(PLAYER, NOW, ctx)
      SKILL.walk = {}
      -- loot moves the wanted items into the inventory
      for i = #crate.items, 1, -1 do
        local it = crate.items[i]
        if it.fullType ~= 'Base.RippedSheets' then
          table.remove(crate.items, i)
          local got = CONTAINER:AddItem(it.fullType); got.modData = it.modData
        end
      end
      SKILL.status, SKILL.reason, SKILL.endMs = 'done', 'took 3 item(s)', 4600
      NOW = 4600; Scenario.update(PLAYER, NOW, ctx)
      NOW = 6000; Scenario.update(PLAYER, NOW, ctx)       -- the queue is empty: clean up
      return { reported = reported, sprite = crate.sprite, explored = crate.box.explored,
        x = crate.square.x, y = crate.square.y, removed = crate.removed == true, hiddenDuring = hiddenDuring,
        crateFree = crateFree, hiddenAfter = State.lootedContainers['other'] == true, inv = MARKED(),
        windowsDuring = windowsDuring, windowsAfter = INV_WINDOW.visible or LOOT_WINDOW.visible,
        pinAfter = INV_WINDOW.pin or LOOT_WINDOW.pin }
    `) as Record<string, unknown> & { reported: string[] };
    expect(out).toMatchObject({ sprite: 'carpentry_01_19', explored: true, x: 103, y: 100, removed: true,
      hiddenDuring: true, crateFree: true, hiddenAfter: false, inv: 0 });
    // tsk_28: the inventory and loot windows are open for loot and closed when it ends
    // tsk_30: pinned open (an unpinned page collapses to its title bar) with the crate selected; the pin put back
    expect(out).toMatchObject({ windowsDuring: true, windowsAfter: false, pinAfter: false });
    expect(out.reported[0]).toBe(
      'scenario loot: PASS (loot done after 4 s: took 3 item(s); moved 0.0 tiles; took Base.Apple, Base.BaseballBat, Base.WaterBottle; left Base.RippedSheets)',
    );
  });

  it('eat and drink: set hunger and thirst, put the food in the inventory, and read the drop', () => {
    const out = runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      ${OTHER_WORLD}
      local function run(name)
        local reported, _, ctx = RUN(name, 1, function(n) return { name = n, status = 'running', startMs = 0 } end)
        Scenario.update(PLAYER, NOW, ctx)
        local set = { hunger = STATS.hunger, thirst = STATS.thirst, item = INV[#INV] and INV[#INV].fullType }
        NOW = 600; Scenario.update(PLAYER, NOW, ctx)
        if name == 'eat' then STATS.hunger = STATS.hunger - 0.16 else STATS.thirst = STATS.thirst - 0.4 end
        SKILL.status, SKILL.reason, SKILL.endMs = 'done', 'x finished', 9600
        SKILL.kind, SKILL.itemName = name, set.item
        NOW = 9600; Scenario.update(PLAYER, NOW, ctx)
        NOW = 11000; Scenario.update(PLAYER, NOW, ctx)
        set.line, set.left = reported[1], MARKED()
        return set
      end
      return { eat = run('eat'), drink = run('drink') }
    `) as Record<string, { hunger: number; thirst: number; item: string; line: string; left: number }>;
    expect(out.eat).toMatchObject({ hunger: 0.5, thirst: 0.05, item: 'Base.Apple', left: 0 });
    expect(out.eat!.line).toMatch(/^scenario eat: PASS \(eat done after 9 s: x finished; moved 0\.0 tiles; eat Base\.Apple; hunger 0\.50 -> 0\.34; thirst 0\.05 -> 0\.05\)$/);
    expect(out.drink).toMatchObject({ hunger: 0.05, thirst: 0.5, item: 'Base.WaterBottle', left: 0 });
    expect(out.drink!.line).toMatch(/^scenario drink: PASS \(eat done after 9 s: x finished; moved 0\.0 tiles; drink Base\.WaterBottle;/);
  });

  it('idle: runs wait for 10 s, then judges it still running, the player where it stood', () => {
    const out = runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      ${OTHER_WORLD}
      local reported, started, ctx = RUN('idle', 1, function(n) return { name = n, status = 'running', startMs = 0 } end)
      Scenario.update(PLAYER, NOW, ctx)
      NOW = 600; Scenario.update(PLAYER, NOW, ctx)
      NOW = 9000; Scenario.update(PLAYER, NOW, ctx)
      local early = #reported
      NOW = 10700; Scenario.update(PLAYER, NOW, ctx)
      return { started = started, early = early, reported = reported }
    `) as { started: string[]; early: number; reported: string[] };
    expect(out.started).toEqual(['wait']);
    expect(out.early).toBe(0);
    expect(out.reported).toEqual(['scenario idle: PASS (wait running after 10 s: nil; moved 0.0 tiles)']);
  });

  it('repeat: runs one scenario 5 times, numbers each run and sums up N/5 PASS', () => {
    const out = runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      ${OTHER_WORLD}
      local n = 0
      local reported, started, ctx = RUN('idle', 5, function(name)
        n = n + 1
        return { name = name, status = n == 3 and 'done' or 'running', reason = n == 3 and 'odd' or nil, startMs = NOW }
      end)
      for _ = 1, 200 do NOW = NOW + 500; Scenario.update(PLAYER, NOW, ctx) end
      return { reported = reported, running = Scenario.running(), started = #started }
    `) as { reported: string[]; running: boolean; started: number };
    expect(out.running).toBe(false);
    expect(out.started).toBe(5);
    expect(out.reported).toHaveLength(6);
    expect(out.reported[0]).toMatch(/^scenario idle \(1\/5\): PASS/);
    expect(out.reported[2]).toMatch(/^scenario idle \(3\/5\): FAIL \(wait ended by itself \(done\);/);
    expect(out.reported[5]).toBe('scenario idle x5: 4/5 PASS');
  });

  it('infected mid-repeat (tsk_25): healed at once and counted, and the repeat goes on', () => {
    const out = runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      ${OTHER_WORLD}
      ${BODY}
      local reported, started, ctx = RUN('idle', 3, function(name)
        return { name = name, status = 'running', startMs = NOW }
      end)
      for _ = 1, 30 do NOW = NOW + 500; Scenario.update(PLAYER, NOW, ctx) end   -- run 1 passes, run 2 is running
      BODY.infected, BODY.bites = true, 1
      for _ = 1, 60 do NOW = NOW + 500; Scenario.update(PLAYER, NOW, ctx) end
      return { reported = reported, running = Scenario.running(), started = #started, log = LOG, body = BODY }
    `) as { reported: string[]; running: boolean; started: number; log: string[]; body: Record<string, unknown> };
    expect(out.started).toBe(3);
    expect(out.running).toBe(false);
    expect(out.body).toMatchObject({ infected: false, bites: 0, health: 100 });
    expect(out.log.filter((l) => l.includes('[JevPlays] revived: '))).toEqual(['[JevPlays] revived: infected']);
    expect(out.reported[1]).toMatch(/^scenario idle \(2\/3\): PASS \(.*; revived 1\)$/);
    expect(out.reported[3]).toBe('scenario idle x3: 3/3 PASS');
  });

  it('flee bitten (tsk_25): the bite is healed, and flee still fails as bitten', () => {
    const out = runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      ${OTHER_WORLD}
      ${BODY}
      local reported, _, ctx = RUN('flee', 1, function(n) return { name = n, status = 'running', startMs = 0 } end)
      Scenario.update(PLAYER, NOW, ctx)
      NOW = 600; Scenario.update(PLAYER, NOW, ctx)
      BODY.bites = 1
      NOW = 700; Scenario.update(PLAYER, NOW, ctx)        -- healed here
      local bitesAfterHeal = BODY.bites
      PLAYER.x = PLAYER.x - 12
      SKILL.status, SKILL.reason, SKILL.endMs = 'done', 'arrived', 5600
      NOW = 5600; Scenario.update(PLAYER, NOW, ctx)
      return { reported = reported, bitesAfterHeal = bitesAfterHeal }
    `) as { reported: string[]; bitesAfterHeal: number };
    expect(out.bitesAfterHeal).toBe(0);
    expect(out.reported[0]).toMatch(/^scenario flee: FAIL \(bitten while fleeing; .*bitten 1; revived 1\)$/);
  });

  it('low health in a fight (tsk_25): healed, hunger and thirst kept, and the fight scenario still passes', () => {
    const out = runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      ${OTHER_WORLD}
      ${BODY}
      local reported, _, ctx = RUN('emptygun', 1, function(n) return { name = n, status = 'running', startMs = 0 } end)
      Scenario.update(PLAYER, NOW, ctx)
      NOW = 600; Scenario.update(PLAYER, NOW, ctx)
      STATS.hunger, STATS.thirst = 0.3, 0.2
      BODY.health = 20
      NOW = 700; Scenario.update(PLAYER, NOW, ctx)
      local kept = { hunger = STATS.hunger, thirst = STATS.thirst, health = BODY.health }
      SKILL.status, SKILL.reason, SKILL.endMs = 'failed', 'no usable weapon (melee: no melee weapon)', 4600
      NOW = 4600; Scenario.update(PLAYER, NOW, ctx)
      return { reported = reported, kept = kept, log = LOG }
    `) as { reported: string[]; kept: Record<string, number>; log: string[] };
    expect(out.kept).toEqual({ hunger: 0.3, thirst: 0.2, health: 100 });
    expect(out.log.some((l) => l === '[JevPlays] revived: health 20')).toBe(true);
    expect(out.reported[0]).toMatch(/^scenario emptygun: PASS \(.*; revived 1\)$/);
  });

  it('died during all (tsk_23): fails the scenario it died in and runs no more', () => {
    const out = runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      ${OTHER_WORLD}
      DEAD = false
      function PLAYER:isDead() return DEAD end
      local reported, started, ctx = RUN('all', 1, function(name)
        return { name = name, status = 'running', startMs = NOW }
      end)
      Scenario.update(PLAYER, NOW, ctx)                  -- gun: set up
      NOW = 600; Scenario.update(PLAYER, NOW, ctx)       -- gun: fight starts
      DEAD = true
      NOW = 1100; Scenario.update(PLAYER, NOW, ctx)
      for _ = 1, 30 do NOW = NOW + 1000; Scenario.update(PLAYER, NOW, ctx) end
      return { reported = reported, running = Scenario.running(), started = started }
    `) as { reported: string[]; running: boolean; started: string[] };
    expect(out.started).toEqual(['fight']);
    expect(out.running).toBe(false);
    expect(out.reported[0]).toMatch(/^scenario gun: FAIL \(player died; /);
    expect(out.reported[1]).toBe('scenario all: stopped (player died; 0/1 PASS; 13 not run)');
    expect(out.reported[2]).toBe('scenario stopped: start a new test character');
    expect(out.reported).toHaveLength(3);
  });

  it('drink (tsk_26): the game auto-drink is held off while the scenario sets thirst, then let go', () => {
    const out = runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      ${OTHER_WORLD}
      local hooks = {}
      Hook = { AutoDrink = {
        Add = function(f) hooks[#hooks + 1] = f end,
        Remove = function(f) for i, h in ipairs(hooks) do if h == f then table.remove(hooks, i) end end end,
      } }
      local reported, _, ctx = RUN('drink', 1, function(n) return { name = n, status = 'running', startMs = 0 } end)
      Scenario.update(PLAYER, NOW, ctx)
      local during = #hooks
      NOW = 600; Scenario.update(PLAYER, NOW, ctx)
      STATS.thirst = STATS.thirst - 0.4
      SKILL.status, SKILL.reason, SKILL.endMs, SKILL.kind = 'done', 'drink finished', 9600, 'drink'
      NOW = 9600; Scenario.update(PLAYER, NOW, ctx)
      local afterRun = #hooks
      NOW = 11000; Scenario.update(PLAYER, NOW, ctx)
      return { during = during, afterRun = afterRun, after = #hooks, line = reported[1] }
    `) as { during: number; afterRun: number; after: number; line: string };
    expect(out).toMatchObject({ during: 1, afterRun: 0, after: 0 });
    expect(out.line).toMatch(/^scenario drink: PASS/);
  });

  it('repeat (tsk_26): each run starts where the scenario started, so flee has room again', () => {
    const out = runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      ${OTHER_WORLD}
      local moves = {}
      function PLAYER:teleportTo(x, y, z) moves[#moves + 1] = { x = x, y = y }; self.x, self.y = x, y end
      local homeX, homeY = PLAYER.x, PLAYER.y
      local reported, _, ctx = RUN('flee', 2, function(n) return { name = n, status = 'running', startMs = NOW } end)
      Scenario.update(PLAYER, NOW, ctx)                     -- run 1: set up where it stands
      local first = #moves
      NOW = 600; Scenario.update(PLAYER, NOW, ctx)
      PLAYER.x = PLAYER.x - 12
      SKILL.status, SKILL.reason, SKILL.endMs = 'done', 'arrived', 5600
      NOW = 5600; Scenario.update(PLAYER, NOW, ctx)
      NOW = 7000; Scenario.update(PLAYER, NOW, ctx)        -- run 2: set up, back home first
      return { first = first, moves = moves, homeX = homeX, homeY = homeY, x = PLAYER.x, reported = reported,
        log = LOG }
    `) as { first: number; moves: { x: number; y: number }[]; homeX: number; homeY: number; x: number;
      reported: string[]; log: string[] };
    expect(out.first).toBe(0);
    expect(out.moves).toEqual([{ x: out.homeX, y: out.homeY }]);
    expect(out.x).toBe(out.homeX);
    expect(out.reported[0]).toMatch(/^scenario flee \(1\/2\): PASS/);
    expect(out.log.some((l) => l.includes('scenario flee: moved the player back 12.0 tiles to where the scenario started'))).toBe(true);
  });

  it('cornered (tsk_27): stands the player against a wall with the zombies on the open side', () => {
    const out = runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      ${OTHER_WORLD}
      local square = SQUARE
      SQUARE = function(x, y)
        local s = square(x, y)
        function s:getZ() return 0 end
        -- a wall between x = 104 and x = 105, from y = 90 to y = 110
        function s:isWallTo(o) return math.min(x, o:getX()) == 104 and math.max(x, o:getX()) == 105 and y >= 90 and y <= 110 end
        return s
      end
      function PLAYER:teleportTo(x, y) self.x, self.y = x, y end
      local reported, started, ctx = RUN('cornered', 1, function(n) return { name = n, status = 'running', startMs = 0 } end)
      Scenario.update(PLAYER, NOW, ctx)
      return { x = PLAYER.x, y = PLAYER.y, spawned = SPAWNED, reported = reported }
    `) as { x: number; y: number; spawned: { x: number; y: number }[]; reported: string[] };
    expect(out.x).toBe(104.5);
    expect(out.y).toBe(100.5);
    expect(out.spawned).toHaveLength(3);
    for (const z of out.spawned) expect(z.x).toBeLessThan(104); // all on the open (west) side
    expect(Object.keys(out.reported)).toHaveLength(0); // set up, nothing judged yet
  });

  it('cornered (tsk_28): passes over a wall spot with no room for the zombies, and ends back where it started', () => {
    const out = runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      ${OTHER_WORLD}
      local square = SQUARE
      SQUARE = function(x, y)
        local s = square(x, y)
        function s:getZ() return 0 end
        -- the nearest wall (x = 104|105) has no room on its open side off the middle row;
        -- a second wall (x = 93|94) farther west has room
        function s:isWallTo(o)
          local lo, hi = math.min(x, o:getX()), math.max(x, o:getX())
          return ((lo == 104 and hi == 105) or (lo == 93 and hi == 94)) and y >= 90 and y <= 110
        end
        -- the zombie squares off the middle row are taken on both sides of the near wall
        function s:isFree() return not ((x == 101 or x == 108) and y ~= 100) end
        return s
      end
      function PLAYER:teleportTo(x, y) self.x, self.y = x, y end
      local reported, _, ctx = RUN('cornered', 1, function(n) return { name = n, status = 'running', startMs = 0 } end)
      Scenario.update(PLAYER, NOW, ctx)
      local stood = { x = PLAYER.x, y = PLAYER.y }
      NOW = 600; Scenario.update(PLAYER, NOW, ctx)
      PLAYER.x = PLAYER.x + 12
      SKILL.status, SKILL.reason, SKILL.endMs = 'done', 'arrived', 5600
      NOW = 5600; Scenario.update(PLAYER, NOW, ctx)
      NOW = 7000; Scenario.update(PLAYER, NOW, ctx)       -- queue empty: finish
      return { stood = stood, after = { x = PLAYER.x, y = PLAYER.y }, running = Scenario.running(), reported = reported }
    `) as { stood: { x: number; y: number }; after: { x: number; y: number }; running: boolean; reported: string[] };
    expect(out.stood).toEqual({ x: 94.5, y: 100.5 });
    expect(out.running).toBe(false);
    expect(out.after).toEqual({ x: 100.5, y: 100.5 });
    expect(out.reported[0]).toMatch(/^scenario cornered: PASS/);
  });

  it('cornered with no wall spot that fits (tsk_28): SKIP, and the player is back where it started', () => {
    const out = runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      ${OTHER_WORLD}
      local square = SQUARE
      SQUARE = function(x, y)
        local s = square(x, y)
        function s:getZ() return 0 end
        function s:isWallTo(o) return math.min(x, o:getX()) == 104 and math.max(x, o:getX()) == 105 and y >= 90 and y <= 110 end
        -- the zombie squares off the middle row are taken on both sides of the near wall
        function s:isFree() return not ((x == 101 or x == 108) and y ~= 100) end
        return s
      end
      function PLAYER:teleportTo(x, y) self.x, self.y = x, y end
      local reported, _, ctx = RUN('cornered', 1, function(n) return { name = n, status = 'running', startMs = 0 } end)
      Scenario.update(PLAYER, NOW, ctx)
      return { x = PLAYER.x, y = PLAYER.y, reported = reported }
    `) as { x: number; y: number; reported: string[] };
    expect({ x: out.x, y: out.y }).toEqual({ x: 100.5, y: 100.5 });
    expect(out.reported[0]).toBe('scenario cornered: SKIP (no wall spot within 10 tiles with room for the zombies on the open side)');
  });

  it('a scenario sent while another runs waits its turn instead of cutting it short (tsk_27)', () => {
    const out = runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      ${OTHER_WORLD}
      local reported, started, ctx = RUN('idle', 2, function(n) return { name = n, status = 'running', startMs = NOW } end)
      NOW = NOW + 500; Scenario.update(PLAYER, NOW, ctx)
      Scenario.start('idle', 2, PLAYER, NOW, ctx, 1)          -- sent while idle x2 runs
      for _ = 1, 120 do NOW = NOW + 500; Scenario.update(PLAYER, NOW, ctx) end
      return { reported = reported, started = #started, running = Scenario.running(), log = LOG }
    `) as { reported: string[]; started: number; running: boolean; log: string[] };
    expect(out.log.some((l) => l === '[JevPlays] scenario idle queued: starts after idle')).toBe(true);
    expect(out.started).toBe(3);
    expect(out.running).toBe(false);
    expect(out.reported).toEqual([
      expect.stringMatching(/^scenario idle \(1\/2\): PASS/),
      expect.stringMatching(/^scenario idle \(2\/2\): PASS/),
      'scenario idle x2: 2/2 PASS',
      expect.stringMatching(/^scenario idle: PASS/),
    ]);
  });

  it('a new scenario sent in the gap after the last run (tsk_26) still gets the N/M PASS line', () => {
    const out = runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      ${OTHER_WORLD}
      local reported, _, ctx = RUN('idle', 2, function(n) return { name = n, status = 'running', startMs = NOW } end)
      for _ = 1, 50 do
        NOW = NOW + 500; Scenario.update(PLAYER, NOW, ctx)
        if #reported == 2 then break end                      -- run 2 judged; the summary waits for the gap
      end
      Scenario.start('idle', 2, PLAYER, NOW, ctx, 1)
      return { reported = reported }
    `) as { reported: string[] };
    expect(out.reported).toHaveLength(3);
    expect(out.reported[2]).toBe('scenario idle x2: 2/2 PASS');
  });

  it('all skips every scenario when the player carries a weapon of their own, and sums up', () => {
    const out = runLua(`
      ${KIT_INV}
      ${SCENARIO_WORLD}
      local Scenario = require('JevPlays/Scenario')
      local mine = { __class = 'HandWeapon', modData = {} }
      function mine:getModData() return self.modData end
      function mine:getDisplayName() return 'Axe' end
      INV[#INV + 1] = mine
      local reported = {}
      local started = {}
      local ctx = { startSkill = function(name)
          if name == 'fight' then error('no fight should start') end
          started[#started + 1] = name
          return { name = name, status = 'failed', reason = 'test', startMs = NOW, endMs = NOW }
        end, stopSkill = function() end,
        report = function(l) reported[#reported + 1] = l end }
      NOW = 0
      Scenario.start('all', 1, PLAYER, NOW, ctx)
      for _ = 1, 60 do NOW = NOW + 1000; Scenario.update(PLAYER, NOW, ctx) end
      return { reported = reported, running = Scenario.running(), started = started }
    `) as { reported: string[]; running: boolean; started: string[] };
    expect(out.running).toBe(false);
    expect(out.reported).toHaveLength(15);
    expect(out.reported[0]).toBe(
      'scenario gun: SKIP (the player carries weapons testkit did not add (Axe): fight would use them; drop them or use another save)',
    );
    // Only fight cares about the player's own weapons: the other skills still run.
    expect(out.reported.slice(0, 8).every((l) => l.includes(': SKIP ('))).toBe(true);
    // cornered (9) needs a wall, and this world has none.
    expect(out.reported[9]).toMatch(/^scenario cornered: SKIP \(no wall with open ground before it within 10 tiles\)$/);
    expect([8, 10, 11, 12, 13].some((i) => out.reported[i]!.includes(': SKIP ('))).toBe(false);
    expect(out.reported[14]).toBe('scenario all: 0/5 PASS (9 skipped)');
  });

  describe('the banner at the top of the screen (tsk_28)', () => {
    it('says what runs, what it tests and the phase; then the result; then the summary; and closes the inventory', () => {
      const out = runLua(`
        ${KIT_INV}
        ${SCENARIO_WORLD}
        ${OTHER_WORLD}
        ${WINDOWS}
        local Banner = require('JevPlays/Banner')
        local seen = {}
        local function snap(key) seen[key] = Banner.texts() end
        local reported, started, ctx = RUN('idle', 2, function(name)
          return { name = name, status = 'running', startMs = NOW }
        end)
        snap('start')
        Scenario.update(PLAYER, NOW, ctx); snap('setup')
        local windows = INV_WINDOW.visible or LOOT_WINDOW.visible
        while #reported == 0 do
          NOW = NOW + 500; Scenario.update(PLAYER, NOW, ctx)
          if not seen.running and #started > 0 then snap('running') end
        end
        NOW = NOW + 500; Scenario.update(PLAYER, NOW, ctx); snap('result')
        Scenario.start('flee', 99, PLAYER, NOW, ctx, 3)       -- queued behind idle
        NOW = NOW + 500; Scenario.update(PLAYER, NOW, ctx); snap('queued')
        while #reported < 3 do NOW = NOW + 500; Scenario.update(PLAYER, NOW, ctx) end
        snap('summary')
        return { seen = seen, windows = windows, reported = reported }
      `) as { seen: Record<'setup' | 'running' | 'result' | 'queued' | 'summary', string[]>; windows: boolean; reported: string[] };
      expect(out.windows).toBe(false);
      expect(out.seen.setup).toEqual(['Test idle 1/2 - setting up', 'Idle: stay put for 10 seconds']);
      expect(out.seen.running).toEqual(['Test idle 1/2 - running', 'Idle: stay put for 10 seconds']);
      expect(out.seen.result[0]).toMatch(/^Test idle 2\/2 - /);
      expect(out.seen.result).toContain('Last: idle (1/2): PASS');
      expect(out.seen.queued).toContain('Next: flee x3');
      expect(out.reported[2]).toBe('scenario idle x2: 2/2 PASS');
      // the queued flee starts at once, so its banner replaces the summary
      expect(out.seen.summary[0]).toMatch(/^Test flee 1\/3 - /);
      expect(out.seen.summary).toContain('Flee: 3 zombies nearby; run 8+ tiles away, no bites');
    });

    it('a summary stays 15 s, and paused time does not count', () => {
      const out = runLua(`
        local Banner = require('JevPlays/Banner')
        local seen = {}
        Banner.set({ { text = 'idle x2 done: 2/2 PASS' } }, 15000, 0)
        Banner.update(0, false)
        Banner.update(10000, true)      -- paused at 0..10 s: the 15 s now end at 25 s
        Banner.update(20000, false); seen[1] = #Banner.texts()
        Banner.update(24900, false); seen[2] = #Banner.texts()
        Banner.update(25100, false); seen[3] = #Banner.texts()
        Banner.set({ { text = 'x' } }, nil, 0)
        Banner.update(999999, false); seen[4] = #Banner.texts()   -- no hold: until replaced
        return seen
      `) as number[];
      expect(out).toEqual([1, 1, 0, 1]);
    });

    it('shows a one-line summary for a single run, and the reason when it stops', () => {
      const out = runLua(`
        ${KIT_INV}
        ${SCENARIO_WORLD}
        ${OTHER_WORLD}
        local Banner = require('JevPlays/Banner')
        local reported, started, ctx = RUN('idle', 1, function(name)
          return { name = name, status = 'done', reason = 'odd', startMs = NOW }
        end)
        for _ = 1, 40 do NOW = NOW + 500; Scenario.update(PLAYER, NOW, ctx) end
        return { banner = Banner.texts(), running = Scenario.running() }
      `) as { banner: string[]; running: boolean };
      expect(out.running).toBe(false);
      expect(out.banner).toEqual(['idle done: FAIL: wait ended by itself (done)']);
    });

    it('shortens a result line to PASS, or FAIL / SKIP and the reason', () => {
      const out = runLua(`
        local Scenario = require('JevPlays/Scenario')
        return {
          Scenario.shortResult('PASS (flee done after 8 s: arrived; moved 11.9 tiles)'),
          Scenario.shortResult('FAIL (moved less than 8 tiles; flee done after 3 s)'),
          Scenario.shortResult('FAIL (no free squares in a clear line from the player for the zombies)'),
          Scenario.shortResult('SKIP (no door with a free square behind it within 5 tiles)'),
          Scenario.shortResult('FAIL (something new; facts)'),
        }
      `) as string[];
      expect(out).toEqual(['PASS', 'FAIL: moved less than 8 tiles',
      'FAIL: no free squares in a clear line from the player for the zombies',
      'SKIP: no door with a free square behind it within 5 tiles', 'FAIL: something new']);
    });

    it('every string literal in the mod Lua is ASCII (tsk_30: Kahlua garbles the rest)', () => {
    const bad: string[] = [];
    for (const f of readdirSync(modDir).filter((n) => n.endsWith('.lua'))) {
      readFileSync(path.join(modDir, f), 'utf8').split('\n').forEach((line, i) => {
        const code = line.replace(/--.*$/, '');
        if (/[^\x00-\x7f]/.test(code)) bad.push(`${f}:${i + 1}`);
      });
    }
    expect(bad).toEqual([]);
  });

  it('wraps long lines so every line fits inside the box, at most 80% of the screen', () => {
    const out = runLua(`
      local Banner = require('JevPlays/Banner')
      local measure = function(t) return #t * 11 end     -- 11 px a character
      local res = {}
      for _, sw in ipairs({ 1280, 1920, 3840, 400 }) do
        Banner.set({
          { text = 'Test cornered 3/5 - running' },
          { text = 'Flee: wall behind, zombies from the open side; get round them and away, ' ..
            'and this sentence goes on much longer than any screen is wide so it has to wrap ' ..
            'over several lines before it ends' },
          { text = 'FAIL: ' .. string.rep('x', 400) },
        }, nil, 0)
        local b = Banner.box(sw, measure, 20)
        local fits, widest = true, 0
        for _, l in ipairs(b.lines) do
          local w = measure(l.text)
          widest = math.max(widest, w)
          if Banner.PAD + w > b.w - Banner.PAD then fits = false end
        end
        res[#res + 1] = { sw = sw, w = b.w, h = b.h, n = #b.lines, fits = fits, x = b.x,
          share = b.w / sw, tight = b.w - 2 * Banner.PAD - widest }
      end
      return res
    `) as { sw: number; w: number; h: number; n: number; fits: boolean; x: number; share: number; tight: number }[];
    for (const b of out) {
      expect(b.fits).toBe(true);
      expect(b.share).toBeLessThanOrEqual(0.8);
      expect(b.tight).toBeLessThan(1);            // the box is as wide as its widest line
      expect(b.h).toBe(b.n * 20 + 24);            // height from the number of lines
      expect(b.x).toBe(Math.floor((b.sw - b.w) / 2));
      expect(b.n).toBeGreaterThan(3);             // the long lines wrapped
    }
  });

  it('every scenario has a description', () => {
      const out = runLua(`
        local Scenario = require('JevPlays/Scenario')
        local missing = {}
        for _, def in ipairs(Scenario.LIST) do if not Scenario.DESC[def.name] then missing[#missing + 1] = def.name end end
        return { n = #missing, missing = table.concat(missing, ',') }
      `) as { n: number; missing: string };
      expect(out).toEqual({ n: 0, missing: '' });
    });

    it('revive and clearzombies get one line; the item kits none', () => {
      const out = runLua(`
        local TestKit = require('JevPlays/TestKit')
        local Rescue = require('JevPlays/Rescue')
        local function t(kit, result) local l = TestKit.bannerLine(kit, result); return l and l.text or 'none' end
        return {
          t('revive', 'revive healed the player (was: bitten 1); removed 2 zombies within 10 tiles'),
          t('revive', 'revive healed the player (was: nothing wrong); removed 0 zombies within 10 tiles'),
          t('nozombies', 'clearzombies removed 1 zombie within 20 tiles'),
          t('nozombies', 'clearzombies failed: ' .. Rescue.DEAD_ADVICE),
          t('gun', 'gun added M9'),
        }
      `) as string[];
      expect(out).toEqual([
        'revive: healed (was: bitten 1); removed 2 zombies within 10 tiles',
        'revive: healed (was: nothing wrong); removed 0 zombies within 10 tiles',
        'clearzombies: removed 1 zombies within 20 tiles',
        'clearzombies failed: the player is dead; click CONTINUE WITH NEW CHARACTER on the death screen',
        'none',
      ]);
    });
  });
});

describe('Rescue.lua and the revive / clearzombies kits (test only, tsk_25)', () => {
  const WORLD = String.raw`
    ${KIT_INV}
    function NEAR(x, y)
      local z = ZOMBIE(x, y)
      function z:removeFromWorld() self.removed = true end
      function z:removeFromSquare()
        for i, v in ipairs(ZOMBIES) do if v == self then table.remove(ZOMBIES, i); return end end
      end
      return z
    end
  `;

  it('danger names what is wrong; nothing when healthy or already dead', () => {
    const out = runLua(`
      ${WORLD}
      ${BODY}
      local Rescue = require('JevPlays/Rescue')
      local r = { ok = Rescue.danger(PLAYER) or 'nil' }
      BODY.health = 49.6; r.low = Rescue.danger(PLAYER)
      BODY.bites = 2; r.bitten = Rescue.danger(PLAYER)
      BODY.infected = true; r.infected = Rescue.danger(PLAYER)
      function PLAYER:isDead() return true end
      r.dead = Rescue.danger(PLAYER) or 'nil'
      return r
    `);
    expect(out).toEqual({ ok: 'nil', low: 'health 49', bitten: 'bitten 2', infected: 'infected', dead: 'nil' });
  });

  it('parses range for nozombies: 1 to 50, and clearzombies is not sent as a prefix of clear', () => {
    const out = runLua(`
      local TestKit = require('JevPlays/TestKit')
      local a = TestKit.parse('seq=9\\nrange=30\\nkit=nozombies\\n', nil)
      local b = TestKit.parse('seq=9\\nkit=revive\\n', nil)
      local _, big = TestKit.parse('seq=9\\nrange=51\\nkit=nozombies\\n', nil)
      local _, zero = TestKit.parse('seq=9\\nrange=0\\nkit=nozombies\\n', nil)
      local _, word = TestKit.parse('seq=9\\nrange=lots\\nkit=nozombies\\n', nil)
      local prefixes = {}
      for k in pairs(TestKit.KITS) do
        for o in pairs(TestKit.KITS) do
          if k ~= o and string.sub(o, 1, #k) == k then prefixes[#prefixes + 1] = k .. '<' .. o end
        end
      end
      return { a = a, b = b, big = big, zero = zero, word = word, prefixes = #prefixes }
    `);
    expect(out).toEqual({
      a: { seq: 9, kit: 'nozombies', range: 30 },
      b: { seq: 9, kit: 'revive' },
      big: 'incomplete',
      zero: 'incomplete',
      word: 'incomplete',
      prefixes: 0,
    });
  });

  it('revive heals, keeps hunger and thirst, and clears every zombie within 10 tiles', () => {
    const out = runLua(`
      ${WORLD}
      ${BODY}
      local TestKit = require('JevPlays/TestKit')
      STATS.hunger, STATS.thirst = 0.4, 0.3
      BODY.infected, BODY.bites, BODY.health = true, 1, 30
      local near, marked, far = NEAR(105, 100), NEAR(100, 108), NEAR(120, 100)
      marked.modData = { JevPlaysScenario = 'standing' }
      local line = TestKit.run(PLAYER, 'revive')
      return { line = line, body = BODY, stats = STATS, near = near.removed == true, marked = marked.removed == true,
        far = far.removed == true }
    `);
    expect(out).toMatchObject({
      line: 'revive healed the player (was: infected); removed 2 zombies within 10 tiles',
      body: { infected: false, bites: 0, health: 100, restored: 1 },
      stats: { hunger: 0.4, thirst: 0.3 },
      near: true,
      marked: true,
      far: false,
    });
  });

  it('nozombies clears within its range only, 10 when none is given', () => {
    const out = runLua(`
      ${WORLD}
      local TestKit = require('JevPlays/TestKit')
      NEAR(105, 100); NEAR(125, 100); NEAR(140, 100)
      local ten = TestKit.run(PLAYER, 'nozombies')
      local thirty = TestKit.run(PLAYER, 'nozombies', 30)
      return { ten = ten, thirty = thirty, left = #ZOMBIES }
    `);
    expect(out).toEqual({
      ten: 'clearzombies removed 1 zombie within 10 tiles',
      thirty: 'clearzombies removed 1 zombie within 30 tiles',
      left: 1,
    });
  });

  it('on a dead player, revive and clearzombies say plainly it is too late and how to go on', () => {
    const out = runLua(`
      ${WORLD}
      local TestKit = require('JevPlays/TestKit')
      function PLAYER:isDead() return true end
      return { revive = TestKit.run(PLAYER, 'revive'), clear = TestKit.run(PLAYER, 'nozombies', 20) }
    `) as { revive: string; clear: string };
    expect(out.revive).toMatch(/^revive failed: the player is already dead .*click CONTINUE WITH NEW CHARACTER/);
    expect(out.clear).toMatch(/^clearzombies failed: the player is already dead/);
  });
});

describe('flee picks a way out it can walk to and go on from (tsk_27)', () => {
  // The player stands at 100.5,100.5; one zombie 3.5 tiles west, so straight away is east.
  const WORLD = String.raw`
    local Skills = require('JevPlays/Skills')
    ZOMBIE(97, 100.5)
    function TARGET(run) return run.target and { x = run.target:getX(), y = run.target:getY() } end
  `;

  it('turns aside from water instead of running into the sea', () => {
    const out = runLua(`
      ${WORLD}
      local square = SQUARE
      SQUARE = function(x, y)
        local s = square(x, y)
        -- As strict as Kahlua: an extra argument, even nil, is an error.
        function s:isWaterSquare(...) if select('#', ...) > 0 then error('expected 0 arguments, got 1') end return x >= 106 end
        function s:isOutside(...) if select('#', ...) > 0 then error('expected 0 arguments, got 1') end return true end
        return s
      end
      local run = Skills.start('flee', PLAYER, 0, 1)
      local inWater = 0
      for key, node in pairs(Skills.fleeReachable(PLAYER)) do if node.x >= 106 then inWater = inWater + 1 end end
      return { status = run.status, target = TARGET(run), inWater = inWater }
    `) as { status: string; target: { x: number; y: number }; inWater: number };
    expect(out.status).toBe('running');
    expect(out.inWater).toBe(0); // the search never steps into the water
    expect(out.target.x).toBeLessThan(106);
    expect(Math.abs(out.target.y - 100)).toBeGreaterThanOrEqual(8); // round the water, not into it
  });

  it('does not run into a room: an outdoor square beats a nearer-away indoor one', () => {
    const out = runLua(`
      ${WORLD}
      local square = SQUARE
      SQUARE = function(x, y)
        local s = square(x, y)
        function s:isOutside() return not (x >= 105 and y >= 92 and y <= 108) end
        return s
      end
      local run = Skills.start('flee', PLAYER, 0, 1)
      return { target = TARGET(run) }
    `) as { target: { x: number; y: number } };
    const indoors = out.target.x >= 105 && out.target.y >= 92 && out.target.y <= 108;
    expect(indoors).toBe(false);
  });

  it('goes round a wall it cannot pass: never picks a square the walk cannot reach', () => {
    const out = runLua(`
      ${WORLD}
      local square = SQUARE
      SQUARE = function(x, y)
        local s = square(x, y)
        -- a long wall between x = 102 and x = 103, from y = 80 to y = 120
        function s:isWallTo(o) return math.min(x, o:getX()) == 102 and math.max(x, o:getX()) == 103 and y >= 80 and y <= 120 end
        return s
      end
      local run = Skills.start('flee', PLAYER, 0, 1)
      return { target = TARGET(run), reachable = Skills.fleeReachable(PLAYER)['110,100'] ~= nil }
    `) as { target: { x: number; y: number }; reachable: boolean };
    expect(out.reachable).toBe(false);
    expect(out.target.x).toBeLessThanOrEqual(102);
  });

  it('gives up a walk that makes no progress for 2.5 s and heads somewhere else', () => {
    const out = runLua(`
      ${WORLD}
      local run = Skills.start('flee', PLAYER, 0, 1)
      local first = TARGET(run)
      Skills.update(run, PLAYER, 500)
      Skills.update(run, PLAYER, 2000)
      local before = CLEARED
      Skills.update(run, PLAYER, 3100)      -- 2.6 s with no step nearer
      return { first = first, second = TARGET(run), cleared = CLEARED - before, tries = run.tries,
        status = run.status, stuck = (function() for _, l in ipairs(LOG) do if string.find(l, 'flee: stuck', 1, true) then return true end end return false end)() }
    `) as { first: { x: number; y: number }; second: { x: number; y: number }; cleared: number; tries: number; status: string; stuck: boolean };
    expect(out.status).toBe('running');
    expect(out.stuck).toBe(true);
    expect(out.cleared).toBe(1);
    expect(out.tries).toBe(2);
    expect(Math.hypot(out.second.x - out.first.x, out.second.y - out.first.y)).toBeGreaterThan(3);
  });
});

describe('M3: state for Jev and the horde kit (tsk_34)', () => {
  it('state.json counts melee weapons besides the one in hand, and says whether a scenario runs', () => {
    const out = runLua(`
      local broken = BAT()
      function broken:isBroken() return true end
      INV = { BAT(), BAT(), broken, GUN(), KNIFE }   -- KNIFE is the one in hand
      local getInv = PLAYER.getInventory
      function PLAYER:getInventory()
        local inv = getInv(self)
        inv.getItems = function() return LIST(INV) end
        return inv
      end
      CharacterStat = { HUNGER = {}, THIRST = {} }
      ${LOOP_FOR_KIT}
      STEP(1000)
      local inv = string.match(STATE, '"inventory":(%b{})')
      local running = string.match(STATE, '"scenarioRunning":(%a+)')
      return { inv = inv, running = running }
    `) as { inv: string; running: string };
    expect(JSON.parse(out.inv)).toMatchObject({ weapon: 'Knife', meleeWeapons: 2 });
    expect(out.running).toBe('false');
  });

  it('tired (tsk_48) sets tiredness to 0.9 and is shown on the banner', () => {
    const out = runLua(`
      local TestKit = require('JevPlays/TestKit')
      CharacterStat.FATIGUE = {}
      local set = {}
      function PLAYER:getStats() return { set = function(_, e, v) set[#set + 1] = { fatigue = e == CharacterStat.FATIGUE, v = v } end } end
      local parsed = TestKit.parse('seq=4\\nkit=tired\\n', nil)
      local line = TestKit.run(PLAYER, 'tired')
      local banner = TestKit.bannerLine('tired', line)
      return { parsed = parsed, line = line, set = set, banner = banner and banner.text }
    `);
    expect(out).toEqual({
      parsed: { seq: 4, kit: 'tired' },
      line: 'tired: tiredness set to 0.90',
      set: [{ fatigue: true, v: 0.9 }],
      banner: 'tired: tiredness set to 0.90',
    });
  });

  it('parses count for horde: 1 to 40', () => {
    const out = runLua(`
      local TestKit = require('JevPlays/TestKit')
      local a = TestKit.parse('seq=9\\ncount=15\\nkit=horde\\n', nil)
      local b = TestKit.parse('seq=9\\nkit=horde\\n', nil)
      local _, big = TestKit.parse('seq=9\\ncount=41\\nkit=horde\\n', nil)
      local _, zero = TestKit.parse('seq=9\\ncount=0\\nkit=horde\\n', nil)
      return { a = a, b = b, big = big, zero = zero }
    `);
    expect(out).toEqual({ a: { seq: 9, kit: 'horde', count: 15 }, b: { seq: 9, kit: 'horde' }, big: 'incomplete', zero: 'incomplete' });
  });

  it('horde spawns 6-12 tiles off over the half circle in front, passes over blocked squares, and sets each on the player', () => {
    const out = runLua(`
      local TestKit = require('JevPlays/TestKit')
      PLAYER.fwd = { x = 0, y = -1 }   -- facing north
      SPAWNED = {}
      function addZombiesInOutfit(x, y)
        local z = ZOMBIE(x + 0.5, y + 0.5)
        z.md = {}
        function z:getModData() return self.md end
        function z:spotted(p, b) self.spottedBy = p end
        function z:pathToCharacter(p) self.chasing = p end
        SPAWNED[#SPAWNED + 1] = z
        return LIST({ z })
      end
      -- A wall 6 tiles north: that square is blocked, so the zombie there goes one farther.
      local cell = getCell()
      getCell = function()
        return { getZombieList = cell.getZombieList, getGridSquare = function(_, x, y)
          local s = SQUARE(x, y)
          if x == 100 and y == 94 then function s:isFree() return false end end
          return s
        end }
      end
      local line = TestKit.run(PLAYER, 'horde', nil, 9)
      local dists, front, set = {}, true, true
      for _, z in ipairs(SPAWNED) do
        local dx, dy = z.x - PLAYER.x, z.y - PLAYER.y
        dists[#dists + 1] = math.floor(math.sqrt(dx * dx + dy * dy) + 0.5)
        if dy > 0.6 then front = false end
        if z.spottedBy ~= PLAYER or z.chasing ~= PLAYER or z.md.JevPlaysTestkit ~= 'horde' then set = false end
      end
      local wall = false
      for _, z in ipairs(SPAWNED) do if z.x == 100.5 and z.y == 94.5 then wall = true end end
      return { line = line, n = #SPAWNED, dists = dists, front = front, set = set, onWall = wall,
        banner = TestKit.bannerLine('horde', line) ~= nil }
    `) as { line: string; n: number; dists: number[]; front: boolean; set: boolean; onWall: boolean; banner: boolean };
    expect(out.line).toBe('horde spawned 9 of 9 zombies 6-12 tiles off');
    expect(out.n).toBe(9);
    for (const d of out.dists) {
      expect(d).toBeGreaterThanOrEqual(5);
      expect(d).toBeLessThanOrEqual(13);
    }
    expect(new Set(out.dists).size).toBeGreaterThan(2); // spread over distances, not one ring
    expect(out.front).toBe(true);
    expect(out.set).toBe(true);
    expect(out.onWall).toBe(false);
    expect(out.banner).toBe(true);
  });
});

describe('loot looks farther when no container is within 8 tiles (tsk_43)', () => {
  // A world with containers at CONTAINERS["x,y"] (each { explored, items }), a free square beside each.
  // Not hungry or thirsty, so the far search stays at 40 tiles (100 when in need: tsk_44 tests).
  const WORLD = String.raw`
    CONTAINERS = {}
    function PLAYER:getStats() return { get = function() return 0.1 end } end
    function getCell()
      return {
        getZombieList = function() return LIST(ZOMBIES) end,
        getGridSquare = function(_, x, y)
          local s = SQUARE(x, y)
          local c = CONTAINERS[x .. ',' .. y]
          function s:DistToProper(o) local dx, dy = self.x - o.x, self.y - o.y; return math.sqrt(dx * dx + dy * dy) end
          function s:getObjects()
            if not c then return LIST({}) end
            local box = {
              isExplored = function() return c.explored == true end,
              getItems = function() return LIST(c.items or {}) end,
            }
            return LIST({ { getContainerCount = function() return 1 end, getContainerByIndex = function() return box end } })
          end
          return s
        end,
      }
    end
    function PLAYER:getCurrentSquare() return SQUARE(math.floor(self.x), math.floor(self.y)) end
    AdjacentFreeTileFinder = { Find = function(sq) return SQUARE(sq.x - 1, sq.y) end }
    getGameTime = function() return { getHour = function() return 6 end, isNight = function() return true end } end
    local State = require('JevPlays/State')
    local Skills = require('JevPlays/Skills')
  `;

  it('state.json counts containers up to 40 tiles off when none is within 8, with the nearest distance', () => {
    const out = runLua(`
      ${WORLD}
      CONTAINERS['125,100'] = {}    -- 25 tiles east (square centres)
      CONTAINERS['100,135'] = {}    -- 35 tiles south
      CONTAINERS['150,100'] = {}    -- 50 tiles: past 40
      local far = State.build(PLAYER, {}).world
      CONTAINERS['104,100'] = {}    -- 4 tiles
      local near = State.build(PLAYER, {}).world
      return { far = far, near = near }
    `) as { far: Record<string, unknown>; near: Record<string, unknown> };
    expect(out.far).toMatchObject({ unlootedContainersNearby: 2, nearestContainerTiles: 25 });
    expect(out.near).toMatchObject({ unlootedContainersNearby: 1, nearestContainerTiles: 4 });
  });

  it('loot walks to the nearest far container, with a timeout grown to the distance', () => {
    const out = runLua(`
      ${WORLD}
      CONTAINERS['125,100'] = {}
      CONTAINERS['100,135'] = {}
      local run = Skills.start('loot', PLAYER, 0, 1)
      local walkTo = run.walk and run.walk.target
      return { status = run.status, x = walkTo and walkTo.x, y = walkTo and walkTo.y, timeoutMs = run.timeoutMs,
        t5 = Skills.lootTimeoutMs(5), t40 = Skills.lootTimeoutMs(40), t80 = Skills.lootTimeoutMs(80),
        logged = LOG[#LOG] }
    `) as Record<string, unknown>;
    expect(out).toMatchObject({ status: 'running', x: 124, y: 100, timeoutMs: 15000 + 25 * 1500 });
    expect(out).toMatchObject({ t5: 30000, t40: 75000, t80: 135000 });
    expect(out.logged).toBe('[JevPlays] loot: nothing within 8 tiles; walking to a container 25.0 tiles away (timeout 52 s)');
  });

  it('the grown timeout ends a long loot walk, not the 30 s one', () => {
    const out = runLua(`
      ${WORLD}
      CONTAINERS['125,100'] = {}
      local run = Skills.start('loot', PLAYER, 0, 1)
      Skills.update(run, PLAYER, 31000)
      local at31 = run.status
      Skills.update(run, PLAYER, 53000)
      return { at31 = at31, at53 = run.status, reason = run.reason }
    `);
    expect(out).toEqual({ at31: 'running', at53: 'failed', reason: 'timeout after 52 s' });
  });

  it('a container loot could not reach is not counted again, and with none left loot fails at once', () => {
    const out = runLua(`
      ${WORLD}
      CONTAINERS['125,100'] = {}
      AdjacentFreeTileFinder = { Find = function() return nil end }
      local run = Skills.start('loot', PLAYER, 0, 1)
      local w = State.build(PLAYER, {}).world
      return { status = run.status, reason = run.reason, count = w.unlootedContainersNearby, same = Skills.unreachable == State.unreachableContainers }
    `);
    expect(out).toEqual({ status: 'failed', reason: 'no reachable container within 40 tiles', count: 0, same: true });
  });
});

describe('hungry or thirsty: loot goes for food first, eat drinks from clean water (tsk_44)', () => {
  // CONTAINERS["x,y"] = { type, room, explored, items }; WATER["x,y"] = { tainted }.
  const WORLD = String.raw`
    CONTAINERS, WATER = {}, {}
    NEEDS = { hunger = 0.5, thirst = 0.1 }
    function PLAYER:getStats()
      return { get = function(_, e) if e == CharacterStat.HUNGER then return NEEDS.hunger end return NEEDS.thirst end }
    end
    function getCell()
      return {
        getZombieList = function() return LIST(ZOMBIES) end,
        getGridSquare = function(_, x, y)
          local s = SQUARE(x, y)
          local c, w = CONTAINERS[x .. ',' .. y], WATER[x .. ',' .. y]
          function s:DistToProper(o) local dx, dy = self.x - o.x, self.y - o.y; return math.sqrt(dx * dx + dy * dy) end
          function s:getFloor() return nil end
          function s:getRoom() return c and c.room and { getName = function() return c.room end } or nil end
          function s:getObjects()
            local objs = {}
            if c then
              local box = {
                isExplored = function() return c.explored == true end,   -- never opened unless said
                setExplored = function() end,
                getItems = function() return LIST(c.items or {}) end,
                getType = function() return c.type or 'crate' end,
              }
              objs[#objs + 1] = { getContainerCount = function() return 1 end, getContainerByIndex = function() return box end }
            end
            if w then
              objs[#objs + 1] = { getContainerCount = function() return 0 end, square = s,
                hasWater = function() return true end, isTaintedWater = function() return w.tainted == true end,
                getSquare = function(o) return o.square end }
            end
            return LIST(objs)
          end
          return s
        end,
      }
    end
    function PLAYER:getCurrentSquare() return SQUARE(math.floor(self.x), math.floor(self.y)) end
    AdjacentFreeTileFinder = { Find = function(sq) return SQUARE(sq.x - 1, sq.y) end }
    getGameTime = function() return { getHour = function() return 12 end, isNight = function() return false end } end
    function FOOD(name) return { name = name, IsFood = function() return true end, getHungChange = function() return -10 end,
      getThirstChange = function() return 0 end } end
    local State = require('JevPlays/State')
    local Skills = require('JevPlays/Skills')
  `;

  it('hungry: a fridge 6 tiles off goes before a crate 3 tiles off; not hungry: the crate', () => {
    const out = runLua(`
      ${WORLD}
      CONTAINERS['103,100'] = { type = 'crate' }
      CONTAINERS['106,100'] = { type = 'fridge' }
      local hungry = Skills.start('loot', PLAYER, 0, 1).target.square.x
      NEEDS.hunger = 0.1
      local fed = Skills.start('loot', PLAYER, 0, 2).target.square.x
      NEEDS.thirst = 0.3
      CONTAINERS['106,100'] = { type = 'counter', room = 'kitchen' }
      local thirsty = Skills.start('loot', PLAYER, 0, 3).target.square.x
      return { hungry = hungry, fed = fed, thirsty = thirsty }
    `);
    expect(out).toEqual({ hungry: 106, fed: 103, thirsty: 106 });
  });

  it('loot moves food and drinks before weapons', () => {
    const out = runLua(`
      ${WORLD}
      CONTAINERS['101,100'] = { explored = true, items = { BAT(), FOOD('Apple'), BAT(), FOOD('Bread') } }
      local getInv = PLAYER.getInventory
      function PLAYER:getInventory() local inv = getInv(self); inv.hasRoomFor = function() return true end; return inv end
      ISInventoryTransferUtil = { newInventoryTransferAction = function(_, item) return { item = item } end }
      isMeleeWeapon = nil
      local run = Skills.start('loot', PLAYER, 0, 1)
      Skills.update(run, PLAYER, 100)
      local order = {}
      for i, a in ipairs(run.transfers or {}) do order[i] = a.item.name or a.item:getDisplayName() end
      return order
    `);
    expect(out).toEqual(['Apple', 'Bread', 'Bat', 'Bat']);
  });

  it('state.json gives the nearest clean water; tainted water and water past 20 tiles do not count', () => {
    const out = runLua(`
      ${WORLD}
      NEEDS.hunger, NEEDS.thirst = 0.1, 0.2   -- thirsty icon not yet shown: the 20-tile search
      WATER['104,100'] = { tainted = true }
      WATER['130,100'] = {}
      local none = State.build(PLAYER, {}).world.waterSourceTiles
      State.forgetWater()
      WATER['106,100'] = {}
      return { none = none or 'nil', near = State.build(PLAYER, {}).world.waterSourceTiles }
    `);
    expect(out).toEqual({ none: 'nil', near: 6 });
  });

  it('thirsty with no drink: eat walks to the water and drinks there; not thirsty: nothing to eat or drink', () => {
    const out = runLua(`
      ${WORLD}
      WATER['106,100'] = {}
      luautils.walkAdjObject = function(p, o) WALKED_TO = o:getSquare().x; return true end
      ISTakeWaterAction = { new = function(_, p, item, obj, tainted) return { __class = 'ISTakeWaterAction', obj = obj,
        isStarted = function() return true end } end }
      NEEDS.hunger, NEEDS.thirst = 0.1, 0.3
      local run = Skills.start('eat', PLAYER, 0, 1)
      local queuedTake = QUEUE()[1] and QUEUE()[1].__class
      FINISH_QUEUE()
      local drank = { status = run.status, walked = WALKED_TO, queued = queuedTake, log = LOG[#LOG] }
      NEEDS.thirst = 0.05
      local dry = Skills.start('eat', PLAYER, 0, 2)
      return { drank = drank, dry = { status = dry.status, reason = dry.reason } }
    `);
    expect(out).toEqual({
      drank: { status: 'running', walked: 106, queued: 'ISTakeWaterAction', log: '[JevPlays] eat: drink from a water source 6.0 tiles away' },
      dry: { status: 'failed', reason: 'nothing to eat or drink' },
    });
  });

  it('hungry or thirsty: containers count up to 100 tiles off and water up to 60; state.json says how far it looked', () => {
    const out = runLua(`
      ${WORLD}
      CONTAINERS['190,100'] = {}        -- 90 tiles east
      WATER['100,150'] = {}             -- 50 tiles south
      NEEDS.hunger, NEEDS.thirst = 0.1, 0.1
      local fed = State.build(PLAYER, {}).world
      NEEDS.hunger = 0.47
      local hungry = State.build(PLAYER, {}).world
      return {
        fed = { count = fed.unlootedContainersNearby, c = fed.containerSearchTiles, w = fed.waterSearchTiles, water = fed.waterSourceTiles or 'nil' },
        hungry = { count = hungry.unlootedContainersNearby, nearest = hungry.nearestContainerTiles, c = hungry.containerSearchTiles,
          w = hungry.waterSearchTiles, water = hungry.waterSourceTiles },
      }
    `);
    expect(out).toEqual({
      fed: { count: 0, c: 40, w: 20, water: 'nil' },
      hungry: { count: 1, nearest: 90, c: 100, w: 60, water: 50 },
    });
  });

  it('hungry: loot walks to a container 90 tiles off with a 150 s timeout; with none reachable it names 100 tiles', () => {
    const out = runLua(`
      ${WORLD}
      CONTAINERS['190,100'] = {}
      local run = Skills.start('loot', PLAYER, 0, 1)
      local walking = { status = run.status, x = run.walk and run.walk.target.x, timeoutMs = run.timeoutMs }
      AdjacentFreeTileFinder = { Find = function() return nil end }
      CONTAINERS['150,100'] = {}
      local stuck = Skills.start('loot', PLAYER, 0, 2)
      return { walking = walking, stuck = { status = stuck.status, reason = stuck.reason }, t100 = Skills.lootTimeoutMs(100) }
    `);
    expect(out).toEqual({
      walking: { status: 'running', x: 189, timeoutMs: 15000 + 90 * 1500 },
      stuck: { status: 'failed', reason: 'no reachable container within 100 tiles' },
      t100: 165000,
    });
  });

  it('thirsty: eat walks to water 50 tiles off, and its timeout grows to the walk (60 s near, 105 s at 50 tiles)', () => {
    const out = runLua(`
      ${WORLD}
      WATER['100,150'] = {}
      luautils.walkAdjObject = function() return true end
      ISTakeWaterAction = { new = function() return { isStarted = function() return true end } end }
      NEEDS.hunger, NEEDS.thirst = 0.1, 0.55
      local run = Skills.start('eat', PLAYER, 0, 1)
      Skills.update(run, PLAYER, 61000)
      return { status = run.status, timeoutMs = run.timeoutMs, log = LOG[#LOG], t5 = Skills.eatWaterTimeoutMs(5), t60 = Skills.eatWaterTimeoutMs(60) }
    `);
    expect(out).toEqual({
      status: 'running', timeoutMs: 105000, log: '[JevPlays] eat: drink from a water source 50.0 tiles away',
      t5: 60000, t60: 120000,
    });
  });

  it('a water source it could not walk to fails eat and is not counted again', () => {
    const out = runLua(`
      ${WORLD}
      WATER['106,100'] = {}
      luautils.walkAdjObject = function() return true end
      ISTakeWaterAction = { new = function() return { isStarted = function() return false end } end }
      NEEDS.hunger, NEEDS.thirst = 0.1, 0.3
      local run = Skills.start('eat', PLAYER, 0, 1)
      FINISH_QUEUE()                    -- the walk found no path: the queue emptied before drinking
      Skills.update(run, PLAYER, 500)
      return { status = run.status, reason = run.reason, water = State.build(PLAYER, {}).world.waterSourceTiles or 'nil' }
    `);
    expect(out).toEqual({ status: 'failed', reason: 'could not reach the water source', water: 'nil' });
  });

  it('tsk_47: loot that cannot reach a container goes on to the next nearest in the same run, and the count drops', () => {
    const out = runLua(`
      ${WORLD}
      NEEDS.hunger = 0.1
      CONTAINERS['103,100'] = {}
      CONTAINERS['106,100'] = {}
      local before = State.build(PLAYER, {}).world.unlootedContainersNearby
      local run = Skills.start('loot', PLAYER, 0, 1)
      local first = run.target.square.x
      FINISH_QUEUE()                    -- no path: the walk left the queue with the player where it was
      Skills.update(run, PLAYER, 300)
      local w = State.build(PLAYER, {}).world
      return { before = before, first = first, status = run.status, second = run.target and run.target.square.x,
        walking = QUEUE()[1] and QUEUE()[1].__class, count = w.unlootedContainersNearby, nearest = w.nearestContainerTiles,
        logged = LOG[#LOG] }
    `);
    expect(out).toEqual({ before: 2, first: 103, status: 'running', second: 106, walking: 'ISWalkToTimedAction', count: 1, nearest: 6,
      logged: '[JevPlays] loot: could not reach the container; trying the next one' });
  });

  it('tsk_47: loot gives up after REACH_RETRIES containers it could not reach', () => {
    const out = runLua(`
      ${WORLD}
      NEEDS.hunger = 0.1
      for x = 102, 107 do CONTAINERS[x .. ',100'] = {} end
      local run = Skills.start('loot', PLAYER, 0, 1)
      local t = 0
      while run.status == 'running' and t < 20000 do
        FINISH_QUEUE(); t = t + 250; Skills.update(run, PLAYER, t)
      end
      return { status = run.status, reason = run.reason, retries = Skills.REACH_RETRIES,
        left = State.build(PLAYER, {}).world.unlootedContainersNearby }
    `);
    expect(out).toEqual({ status: 'failed', reason: 'could not reach the container (4 tried)', retries: 3, left: 2 });
  });

  it('tsk_47: with the last container unreachable loot fails naming both', () => {
    const out = runLua(`
      ${WORLD}
      NEEDS.hunger = 0.1
      CONTAINERS['103,100'] = {}
      local run = Skills.start('loot', PLAYER, 0, 1)
      FINISH_QUEUE(); Skills.update(run, PLAYER, 250)
      return { status = run.status, reason = run.reason }
    `);
    expect(out).toEqual({ status: 'failed', reason: 'could not reach the container; no reachable container within 40 tiles' });
  });

  it('tsk_47: eat that cannot reach a water source walks to the next one and is not counted again', () => {
    const out = runLua(`
      ${WORLD}
      WATER['104,100'] = {}
      WATER['109,100'] = {}
      local walks = {}
      luautils.walkAdjObject = function(_, obj) walks[#walks + 1] = obj.square.x; return true end
      ISTakeWaterAction = { new = function() return { isStarted = function() return false end } end }
      NEEDS.hunger, NEEDS.thirst = 0.1, 0.3
      local run = Skills.start('eat', PLAYER, 0, 1)
      FINISH_QUEUE()
      Skills.update(run, PLAYER, 400)
      return { status = run.status, walks = walks, water = State.build(PLAYER, {}).world.waterSourceTiles,
        grown = run.timeoutMs == 400 + Skills.eatWaterTimeoutMs(8.5) }
    `);
    expect(out).toEqual({ status: 'running', walks: [104, 109], water: 9, grown: true });
  });
});

describe('explore walks one leg toward the heading the bridge sent (tsk_46)', () => {
  // The player stands at 100.5,100.5. Compass degrees: 0 north (y down), 90 east (x up).
  const TARGET = 'function TARGET(run) return run.target and { x = run.target:getX(), y = run.target:getY() } end';

  it('reads heading and leg from action.txt', () => {
    expect(
      runLua(`
        local Action = require('JevPlays/Action')
        return Action.parse('seq=7\\nskill=explore\\nheading=225\\nleg=30\\nconfidence=0.41\\n', 6)
      `),
    ).toEqual({ seq: 7, skill: 'explore', heading: 225, leg: 30 });
  });

  it('walks leg tiles toward the heading and is done on arrival', () => {
    const out = runLua(`
      local Skills = require('JevPlays/Skills')
      ${TARGET}
      local run = Skills.start('explore', PLAYER, 0, 1, { heading = 90, leg = 30 })
      local first = { status = run.status, target = TARGET(run), walk = QUEUE()[1] and QUEUE()[1].__class }
      PLAYER.x, PLAYER.y = 129.5, 100.5
      Skills.update(run, PLAYER, 20000)
      local r = { first = first, status = run.status, reason = run.reason }
      PLAYER.x, PLAYER.y = 100.5, 100.5
      return r
    `) as { first: { status: string; target: { x: number; y: number }; walk: string }; status: string; reason: string };
    expect(out.first).toEqual({ status: 'running', target: { x: 130, y: 100 }, walk: 'ISWalkToTimedAction' });
    expect(out.status).toBe('done');
    expect(out.reason).toBe('walked 29 tiles toward the east');
  });

  it('turns a little when the leg ends in water, and shortens it when it must', () => {
    const out = runLua(`
      local Skills = require('JevPlays/Skills')
      ${TARGET}
      local square = SQUARE
      SQUARE = function(x, y)
        local s = square(x, y)
        function s:isWaterSquare() return y < 80 and x < 115 end   -- a lake north, 20 tiles off
        return s
      end
      local run = Skills.start('explore', PLAYER, 0, 1, { heading = 0, leg = 30 })
      return { target = TARGET(run), turn = run.turn }
    `) as { target: { x: number; y: number }; turn: number };
    expect(out.turn).not.toBe(0);
    expect(out.target.y >= 80 || out.target.x >= 115).toBe(true);
  });

  it('a walk stuck for 4 s tries another way; with nowhere to go it fails', () => {
    const out = runLua(`
      local Skills = require('JevPlays/Skills')
      ${TARGET}
      local run = Skills.start('explore', PLAYER, 0, 1, { heading = 180, leg = 30 })
      local first = TARGET(run)
      Skills.update(run, PLAYER, 500)
      Skills.update(run, PLAYER, 4600)          -- 4.1 s with no step nearer
      local second = TARGET(run)
      local tries = run.tries
      local square = SQUARE
      SQUARE = function(x, y) local s = square(x, y); function s:isFree() return false end; return s end
      local stuck = Skills.start('explore', PLAYER, 0, 2, { heading = 180 })
      return { first = first, second = second, tries = tries, status = run.status,
        stuckStatus = stuck.status, stuckReason = stuck.reason }
    `) as { first: { x: number; y: number }; second: { x: number; y: number }; tries: number; status: string; stuckStatus: string; stuckReason: string };
    expect(out.status).toBe('running');
    expect(out.tries).toBe(2);
    expect(Math.hypot(out.second.x - out.first.x, out.second.y - out.first.y)).toBeGreaterThan(3);
    expect(out.stuckStatus).toBe('failed');
    expect(out.stuckReason).toBe('no square to walk to toward the south');
  });

  it('Main passes the command on, so explore gets its heading', () => {
    const src = readFileSync(path.join(modDir, 'Main.lua'), 'utf8');
    expect(src).toMatch(/Skills\.start\(cmd\.skill, player, now, cmd\.seq, cmd\)/);
  });
});

describe('zombies that noticed the player, loot avoiding zombies, and sneak (tsk_45)', () => {
  // Containers at CONTAINERS["x,y"] as in the tsk_43 tests; the player at 100.5,100.5, not hungry.
  const WORLD = String.raw`
    CONTAINERS = {}
    function PLAYER:getStats() return { get = function() return 0.1 end } end
    function getCell()
      return {
        getZombieList = function() return LIST(ZOMBIES) end,
        getGridSquare = function(_, x, y)
          local s = SQUARE(x, y)
          local c = CONTAINERS[x .. ',' .. y]
          function s:DistToProper(o) local dx, dy = self.x - o.x, self.y - o.y; return math.sqrt(dx * dx + dy * dy) end
          function s:getObjects()
            if not c then return LIST({}) end
            local box = {
              isExplored = function() return c.explored == true end,
              getItems = function() return LIST(c.items or {}) end,
              getType = function() return 'crate' end,
            }
            return LIST({ { getContainerCount = function() return 1 end, getContainerByIndex = function() return box end } })
          end
          return s
        end,
      }
    end
    function PLAYER:getCurrentSquare() return SQUARE(math.floor(self.x), math.floor(self.y)) end
    function PLAYER:setSneaking(v) self.sneaking = v end
    AdjacentFreeTileFinder = { Find = function(sq) return SQUARE(sq.x - 1, sq.y) end }
    getGameTime = function() return { getHour = function() return 6 end, isNight = function() return false end } end
    -- a zombie whose target is the player: it has noticed it
    function NOTICING(x, y) local z = ZOMBIE(x, y); function z:getTarget() return PLAYER end; return z end
    local State = require('JevPlays/State')
    local Skills = require('JevPlays/Skills')
  `;

  it('state.json says which zombies noticed the player (their target is the player) and how many', () => {
    const out = runLua(`
      ${WORLD}
      ZOMBIE(100.5, 91.5)                  -- 9 tiles north, walking about
      local other = ZOMBIE(110.5, 100.5)   -- 10 tiles east, after something else
      function other:getTarget() return {} end
      NOTICING(100.5, 104.5)               -- 4 tiles south, coming
      return State.build(PLAYER, {}).threats
    `);
    expect(out).toEqual({
      countWithin20: 3,
      noticedCount: 1,
      nearest: [
        { dist: 4, dir: 'S', noticed: true },
        { dist: 9, dir: 'N', noticed: false },
        { dist: 10, dir: 'E', noticed: false },
      ],
    });
  });

  it('loot takes the container away from the zombies when two are about as near', () => {
    const out = runLua(`
      ${WORLD}
      CONTAINERS['105,100'] = {}           -- 4.5 east, a zombie right next to it
      CONTAINERS['100,106'] = {}           -- 5.5 south, nobody near
      ZOMBIE(106.5, 100.5)
      local run = Skills.start('loot', PLAYER, 0, 1)
      return { x = run.target.square:getX(), y = run.target.square:getY(),
        penalty = Skills.zombiePenalty(run.target, {}) }
    `);
    expect(out).toEqual({ x: 100, y: 106, penalty: 0 });
  });

  it('with no zombie near, loot still takes the nearest', () => {
    const out = runLua(`
      ${WORLD}
      CONTAINERS['105,100'] = {}
      CONTAINERS['100,106'] = {}
      local run = Skills.start('loot', PLAYER, 0, 1)
      return { x = run.target.square:getX(), y = run.target.square:getY() }
    `);
    expect(out).toEqual({ x: 105, y: 100 });
  });

  it('sneak crouches and goes round an unnoticed zombie on the way, then is done next to the container', () => {
    const out = runLua(`
      ${WORLD}
      CONTAINERS['115,100'] = {}           -- 14.5 tiles east; the walk ends beside it at 114,100
      ZOMBIE(107.5, 100.5)                 -- halfway, on the straight way, has not noticed
      local run = Skills.start('sneak', PLAYER, 0, 1)
      local first = { status = run.status, sneaking = PLAYER.sneaking, x = run.walk.target.x, y = run.walk.target.y,
        timeoutMs = run.timeoutMs }
      FINISH_QUEUE()                       -- at the point round the zombie
      Skills.update(run, PLAYER, 5000)
      local second = { x = run.walk.target.x, y = run.walk.target.y }
      FINISH_QUEUE()
      PLAYER.x, PLAYER.y = 114.5, 100.5
      Skills.update(run, PLAYER, 15000)
      local r = { first = first, second = second, status = run.status, reason = run.reason, sneaking = PLAYER.sneaking }
      PLAYER.x, PLAYER.y = 100.5, 100.5
      return r
    `) as { first: { status: string; sneaking: boolean; x: number; y: number; timeoutMs: number }; second: { x: number; y: number }; status: string; reason: string; sneaking: boolean };
    expect(out.first.status).toBe('running');
    expect(out.first.sneaking).toBe(true);
    expect(Math.abs(out.first.y - 100)).toBeGreaterThanOrEqual(5); // to the side of the zombie, not through it
    expect(out.first.timeoutMs).toBe(20000 + 15 * 3000);
    expect(out.second).toEqual({ x: 114, y: 100 });
    expect(out.status).toBe('done');
    expect(out.reason).toBe('next to the container, not noticed');
    expect(out.sneaking).toBe(false); // stands up when it ends
  });

  it('sneak fails as soon as a zombie notices the player, and does not start when one already has', () => {
    const out = runLua(`
      ${WORLD}
      CONTAINERS['115,100'] = {}
      local z = ZOMBIE(100.5, 109.5)
      local run = Skills.start('sneak', PLAYER, 0, 1)
      local started = run.status
      function z:getTarget() return PLAYER end
      Skills.update(run, PLAYER, 1000)
      local again = Skills.start('sneak', PLAYER, 2000, 2)
      return { started = started, status = run.status, reason = run.reason, sneaking = PLAYER.sneaking,
        again = again.status, againReason = again.reason }
    `);
    expect(out).toEqual({
      started: 'running',
      status: 'failed',
      reason: 'noticed by a zombie 9.0 tiles away',
      sneaking: false,
      again: 'failed',
      againReason: 'a zombie 9.0 tiles away has noticed the survivor',
    });
  });

  it('sneak with no zombie near is done at once; with no container it fails', () => {
    const out = runLua(`
      ${WORLD}
      CONTAINERS['115,100'] = {}
      local calm = Skills.start('sneak', PLAYER, 0, 1)
      CONTAINERS = {}
      ZOMBIE(100.5, 109.5)
      local none = Skills.start('sneak', PLAYER, 0, 2)
      return { calm = calm.status .. ': ' .. calm.reason, none = none.status .. ': ' .. none.reason }
    `);
    expect(out).toEqual({ calm: 'done: no zombie within 20', none: 'failed: no container to sneak to' });
  });

  it('flee replacing sneak stands the player up', () => {
    const out = runLua(`
      ${WORLD}
      CONTAINERS['115,100'] = {}
      ZOMBIE(100.5, 109.5)
      local run = Skills.start('sneak', PLAYER, 0, 1)
      Skills.stop(run, PLAYER, 1000)
      return { sneaking = PLAYER.sneaking, status = run.status }
    `);
    expect(out).toEqual({ sneaking: false, status: 'failed' });
  });
});

describe('sleep lies down on a bed or sofa, else the floor, and wakes for zombies (tsk_48)', () => {
  // BEDS["x,y"] = true: a sprite with the game's bed flag there. The game's sleep is a stand-in that
  // records the bed and puts the player to sleep unless SLEEP_REFUSED.
  const WORLD = String.raw`
    BEDS, SLEPT = {}, {}
    IsoFlagType = { bed = 'bed' }
    function getCell()
      return {
        getZombieList = function() return LIST(ZOMBIES) end,
        getGridSquare = function(_, x, y)
          local s = SQUARE(x, y)
          function s:getObjects()
            if not BEDS[x .. ',' .. y] then return LIST({}) end
            local props = { has = function(_, f) return f == IsoFlagType.bed end }
            return LIST({ { square = s, getSprite = function() return { getProperties = function() return props end } end } })
          end
          return s
        end,
      }
    end
    function PLAYER:getCurrentSquare() return SQUARE(math.floor(self.x), math.floor(self.y)) end
    function PLAYER:getPlayerNum() return 0 end
    function PLAYER:isAsleep() return self.asleep == true end
    function PLAYER:forceAwake() self.asleep = false; self.woken = true end
    AdjacentFreeTileFinder = {
      Find = function(sq) return SQUARE(sq.x - 1, sq.y) end,
      isTileOrAdjacent = function(a, b) return math.abs(a.x - b.x) <= 1 and math.abs(a.y - b.y) <= 1 end,
    }
    ISWorldObjectContextMenu = { onSleepWalkToComplete = function(num, bed)
      SLEPT[#SLEPT + 1] = bed and (bed.square.x .. ',' .. bed.square.y) or 'floor'
      if not SLEEP_REFUSED then PLAYER.asleep = true end
    end }
    PLAYER.asleep, PLAYER.woken = false, false
    local Skills = require('JevPlays/Skills')
  `;

  it('walks to the nearest bed, then lies down with the game sleep', () => {
    const out = runLua(`
      ${WORLD}
      BEDS['106,100'] = true
      BEDS['112,100'] = true
      local run = Skills.start('sleep', PLAYER, 0, 1)
      local walkTo = run.walk and run.walk.target
      local first = { status = run.status, x = walkTo and walkTo.x, slept = #SLEPT }
      PLAYER.x = 105.5
      FINISH_QUEUE()
      Skills.update(run, PLAYER, 5000)
      Skills.update(run, PLAYER, 6000)
      local r = { first = first, status = run.status, slept = SLEPT, asleep = PLAYER.asleep, logged = LOG[#LOG] }
      PLAYER.x = 100.5
      return r
    `);
    expect(out).toEqual({
      first: { status: 'running', x: 105, slept: 0 },
      status: 'running',
      slept: ['106,100'],
      asleep: true,
      logged: '[JevPlays] sleep: lying down on a bed 6.0 tiles away',
    });
  });

  it('no bed within 20 tiles: sleeps on the floor where it stands', () => {
    const out = runLua(`
      ${WORLD}
      BEDS['125,100'] = true          -- 25 tiles: too far
      local run = Skills.start('sleep', PLAYER, 0, 1)
      return { status = run.status, slept = SLEPT, asleep = PLAYER.asleep }
    `);
    expect(out).toEqual({ status: 'running', slept: ['floor'], asleep: true });
  });

  it('a bed it cannot walk to: sleeps on the floor after the walk fails', () => {
    const out = runLua(`
      ${WORLD}
      BEDS['106,100'] = true
      local run = Skills.start('sleep', PLAYER, 0, 1)
      FINISH_QUEUE()                    -- no path: the player did not move
      Skills.update(run, PLAYER, 300)
      return { status = run.status, slept = SLEPT }
    `);
    expect(out).toEqual({ status: 'running', slept: ['floor'] });
  });

  it('done when the game wakes the player rested', () => {
    const out = runLua(`
      ${WORLD}
      local run = Skills.start('sleep', PLAYER, 0, 1)
      Skills.update(run, PLAYER, 1000)
      local mid = run.status
      PLAYER.asleep = false             -- the game woke the player at its wake-up time
      Skills.update(run, PLAYER, 90000)
      return { mid = mid, status = run.status, reason = run.reason }
    `);
    expect(out).toEqual({ mid: 'running', status: 'done', reason: 'woke up rested' });
  });

  it('a zombie within 10 tiles, or one that noticed the player, wakes it and sleep fails', () => {
    const out = runLua(`
      ${WORLD}
      local run = Skills.start('sleep', PLAYER, 0, 1)
      Skills.update(run, PLAYER, 1000)
      local far = ZOMBIE(115.5, 100.5)  -- 15 tiles, has not noticed
      Skills.update(run, PLAYER, 2000)
      local mid = { status = run.status, asleep = PLAYER.asleep }
      far.x = 108.5                     -- 8 tiles
      Skills.update(run, PLAYER, 3000)
      local near = { status = run.status, reason = run.reason, woken = PLAYER.woken }
      -- another night: a zombie 15 tiles off that noticed the player
      PLAYER.woken = false
      far.x = 115.5
      function far:getTarget() return PLAYER end
      local run2 = Skills.start('sleep', PLAYER, 4000, 2)
      return { mid = mid, near = near, second = { status = run2.status, reason = run2.reason } }
    `);
    expect(out).toEqual({
      mid: { status: 'running', asleep: true },
      near: { status: 'failed', reason: 'woken by a zombie 8.0 tiles away', woken: true },
      second: { status: 'failed', reason: 'a zombie 15.0 tiles away' },
    });
  });

  it('the game will not let the player sleep: sleep fails', () => {
    const out = runLua(`
      ${WORLD}
      SLEEP_REFUSED = true
      local run = Skills.start('sleep', PLAYER, 0, 1)
      Skills.update(run, PLAYER, 500)
      SLEEP_REFUSED = nil
      return { status = run.status, reason = run.reason }
    `);
    expect(out).toEqual({ status: 'failed', reason: 'the game would not let the survivor sleep (zombies in sight, panic or pain)' });
  });

  it('stopped by the bridge (flee or fight) while asleep: the player is woken', () => {
    const out = runLua(`
      ${WORLD}
      local run = Skills.start('sleep', PLAYER, 0, 1)
      Skills.update(run, PLAYER, 1000)
      Skills.stop(run, PLAYER, 2000)
      return { status = run.status, woken = PLAYER.woken, asleep = PLAYER.asleep }
    `);
    expect(out).toEqual({ status: 'failed', woken: true, asleep: false });
  });

  it('action.txt accepts sleep', () => {
    expect(runLua(`return require('JevPlays/Action').parse('seq=3\\nskill=sleep\\n', 2)`)).toEqual({ seq: 3, skill: 'sleep' });
  });
});

describe('explore heads for the nearest house not visited, then the road, then random (tsk_49, Jack "A->B->C")', () => {
  // HOUSES = { { id, x, y, w, h, explored } } from the map; ROADS["x,y"] = true: a street floor there.
  // The player stands at 100.5,100.5. Compass degrees: 0 north (y down), 90 east (x up).
  const WORLD = String.raw`
    HOUSES, ROADS, INSIDE = {}, {}, nil
    ArrayList = { new = function()
      local t = {}
      return { add = function(_, v) t[#t + 1] = v end, size = function() return #t end, get = function(_, i) return t[i + 1] end }
    end }
    function DEF(h)
      return { getID = function() return h.id end, getX = function() return h.x end, getY = function() return h.y end,
        getX2 = function() return h.x + h.w end, getY2 = function() return h.y + h.h end,
        isAllExplored = function() return h.explored == true end }
    end
    getWorld = function() return { getMetaGrid = function() return {
      getBuildingsIntersecting = function(_, x, y, w, h, list)
        for _, b in ipairs(HOUSES) do
          if b.x + b.w >= x and b.x <= x + w and b.y + b.h >= y and b.y <= y + h then list:add(DEF(b)) end
        end
      end } end } end
    function getCell()
      return {
        getZombieList = function() return LIST(ZOMBIES) end,
        getGridSquare = function(_, x, y)
          local s = SQUARE(x, y)
          function s:getFloor()
            local name = ROADS[x .. ',' .. y] and 'blends_street_01_48' or 'blends_natural_01_16'
            return { getSprite = function() return { getName = function() return name end } end }
          end
          return s
        end,
      }
    end
    function PLAYER:getCurrentSquare()
      local s = SQUARE(math.floor(self.x), math.floor(self.y))
      function s:getBuilding() return INSIDE and { getDef = function() return DEF(INSIDE) end } or nil end
      return s
    end
    local State = require('JevPlays/State')
    local Skills = require('JevPlays/Skills')
    function FRESH() State.forgetExploreTarget() end
  `;

  it('A: the nearest house not visited, from the map even when far off; state.json says so; the leg heads there', () => {
    const out = runLua(`
      ${WORLD}
      HOUSES[1] = { id = 1, x = 180, y = 95, w = 10, h = 10 }     -- about 85 tiles east
      HOUSES[2] = { id = 2, x = 95, y = 250, w = 10, h = 10 }     -- about 150 tiles south
      HOUSES[3] = { id = 3, x = 500, y = 100, w = 10, h = 10 }    -- past 300
      local e = State.build(PLAYER, {}).explore
      local run = Skills.start('explore', PLAYER, 0, 1, { heading = 270, leg = 30 })
      return { e = e, heading = math.floor(run.heading + 0.5), x = run.target:getX(), logged = LOG[#LOG] }
    `);
    expect(out).toEqual({
      e: { kind: 'house', tiles: 85, heading: 90 },
      heading: 90,
      x: 130,
      logged: '[JevPlays] explore: walking 30 tiles toward the nearest house not visited, 85 tiles to the east',
    });
  });

  it('a house the player stood in, or the game marks all explored, is passed over', () => {
    const out = runLua(`
      ${WORLD}
      HOUSES[1] = { id = 1, x = 180, y = 95, w = 10, h = 10 }
      HOUSES[2] = { id = 2, x = 95, y = 250, w = 10, h = 10 }
      HOUSES[3] = { id = 3, x = 95, y = 20, w = 10, h = 10, explored = true }   -- nearer, but explored
      INSIDE = HOUSES[1]
      State.build(PLAYER, {})                                    -- stood inside house 1
      INSIDE = nil
      FRESH()
      return State.build(PLAYER, {}).explore
    `);
    expect(out).toEqual({ kind: 'house', tiles: 155, heading: 180 });
  });

  it('a house it gets no nearer to in 3 legs is skipped as unreachable; then the road (B)', () => {
    const out = runLua(`
      ${WORLD}
      HOUSES[1] = { id = 1, x = 180, y = 95, w = 10, h = 10 }
      for y = 60, 140 do ROADS['100,' .. y] = true end           -- a road north-south through the player
      local kinds = {}
      for i = 1, 3 do
        FRESH()
        local run = Skills.start('explore', PLAYER, i * 1000, i, { heading = 0, leg = 30 })
        kinds[#kinds + 1] = run.aim and run.aim.kind or 'random'
        local t = i * 1000
        while run.status == 'running' and t < i * 1000 + 900 do    -- no path: the player never moves
          FINISH_QUEUE(); t = t + 100; Skills.update(run, PLAYER, t)
        end
      end
      FRESH()
      local e = State.build(PLAYER, {}).explore
      local gaveUp = false
      for _, l in ipairs(LOG) do if l:find('gave up on a house', 1, true) then gaveUp = l end end
      return { kinds = kinds, e = e, gaveUp = gaveUp }
    `) as { kinds: string[]; e: { kind: string }; gaveUp: string };
    expect(out.kinds).toEqual(['house', 'house', 'house']);
    expect(out.gaveUp).toBe('[JevPlays] explore: gave up on a house 85 tiles away (no nearer in 3 legs)');
    expect(out.e.kind).toBe('road');
  });

  it('B: no house: walks along the road and keeps its way, never turning back', () => {
    const out = runLua(`
      ${WORLD}
      for x = 60, 140 do ROADS[x .. ',100'] = true end           -- a road east-west through the player
      State.roadHeading = 90                                     -- the last road leg went east
      FRESH()
      local east = State.build(PLAYER, {}).explore
      State.roadHeading = 270                                    -- went west
      FRESH()
      local west = State.build(PLAYER, {}).explore
      State.roadHeading = nil
      FRESH()
      local run = Skills.start('explore', PLAYER, 0, 1, { heading = 0, leg = 30 })
      return { east = east.heading, west = west.heading, kind = run.aim.kind, roadHeading = State.roadHeading,
        logged = LOG[#LOG] }
    `) as Record<string, unknown>;
    expect(out.east).toBe(90);
    expect(out.west).toBe(270);
    expect(out.kind).toBe('road');
    expect([90, 270]).toContain(Math.round(out.roadHeading as number));
    expect(out.logged).toMatch(/^\[JevPlays\] explore: walking 30 tiles toward the road, \d+ tiles to the (east|west)$/);
  });

  it('C: no house and no road: the random heading the bridge sent, as before', () => {
    const out = runLua(`
      ${WORLD}
      FRESH()
      local e = State.build(PLAYER, {}).explore
      local run = Skills.start('explore', PLAYER, 0, 1, { heading = 225, leg = 30 })
      return { e = e, heading = run.heading, aim = run.aim == nil, logged = LOG[#LOG] }
    `);
    expect(out).toEqual({
      e: { kind: 'random' },
      heading: 225,
      aim: true,
      logged: '[JevPlays] explore: walking 30 tiles toward the south-west (heading 225, random)',
    });
  });
});
