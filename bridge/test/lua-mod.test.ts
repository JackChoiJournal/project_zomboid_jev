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
function QUEUE() return queue end
function FINISH_QUEUE() queue = {} end

function LIST(t)
  return { size = function() return #t end, get = function(_, i) return t[i + 1] end }
end

ZOMBIES = {}
function ZOMBIE(x, y)
  local z = { x = x, y = y }
  function z:getX() return self.x end
  function z:getY() return self.y end
  function z:getZ() return 0 end
  function z:isDead() return false end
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
function PLAYER:getInventory()
  return {
    getFirstEvalRecurse = function() return nil end,
    getAllEvalRecurse = function() return LIST({}) end,
  }
end
function PLAYER:faceThisObject(z) self.faced = z end
-- A melee weapon in hand by default (fight fails without one).
KNIFE = { __class = 'HandWeapon' }
function KNIFE:isRanged() return false end
function KNIFE:isAimedFirearm() return false end
function KNIFE:isBroken() return false end
function KNIFE:getConditionMax() return 10 end
function KNIFE:getCondition() return 10 end
function KNIFE:getMaxDamage() return 1 end
function KNIFE:getMaxRange() return 1.0 end
function PLAYER:getPrimaryHandItem() return KNIFE end
function PLAYER:isAttacking() return false end
function PLAYER:setIsAiming(v) self.aiming = v end
function PLAYER:DoAttack() self.swings = self.swings + 1 end
-- B42: the swing needs the player's BallisticsController (tsk_4). BALLISTICS = nil means the
-- game has none; updateBallistics makes one when BALLISTICS_ON_UPDATE is set.
BALLISTICS = {}
BALLISTICS_ON_UPDATE = nil
function PLAYER:getBallisticsController() return BALLISTICS end
function PLAYER:updateBallistics() if BALLISTICS_ON_UPDATE then BALLISTICS = BALLISTICS_ON_UPDATE end end
function PLAYER:setRunning(v) self.running = v end
getPlayer = function() return PLAYER end
`;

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
    expect(files).toEqual(expect.arrayContaining(['Action.lua', 'Json.lua', 'Main.lua', 'Skills.lua', 'State.lua']));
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
        local run = Skills.start('eat', PLAYER, 0, 1)
        return { status = run.status, reason = run.reason }
      `),
    ).toEqual({ status: 'failed', reason: 'nothing to eat or drink' });
  });

  it('fight swings at a zombie in reach and fails after 20 s, clearing the queue', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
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
        BALLISTICS = nil
        ZOMBIE(101.3, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        return { swings = PLAYER.swings, status = run.status, reason = run.reason }
      `),
    ).toEqual({ swings: 0, status: 'failed', reason: 'cannot swing: player has no ballistics controller' });
  });

  it('fight swings once updateBallistics makes the controller', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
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
        PLAYER.getBallisticsController = nil
        PLAYER.updateBallistics = nil
        ZOMBIE(101.3, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        return { swings = PLAYER.swings, status = run.status }
      `),
    ).toEqual({ swings: 0, status: 'failed' });
  });

  it('fight fails without crashing when only a gun is held', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        local gun = { __class = 'HandWeapon' }
        function gun:isRanged() return true end
        function gun:isAimedFirearm() return true end
        function gun:isBroken() return false end
        PLAYER.getPrimaryHandItem = function() return gun end
        ZOMBIE(101.3, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        return { swings = PLAYER.swings, status = run.status, reason = run.reason }
      `),
    ).toEqual({ swings: 0, status: 'failed', reason: 'only a gun, no melee weapon (shooting not supported yet)' });
  });

  it('fight never swings with a gun still in hand', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        local gun = { __class = 'HandWeapon' }
        function gun:isRanged() return true end
        function gun:isAimedFirearm() return true end
        function gun:isBroken() return false end
        function gun:getMaxRange() return 10 end
        local bat = { __class = 'HandWeapon' }
        function bat:isRanged() return false end
        function bat:isAimedFirearm() return false end
        function bat:isBroken() return false end
        function bat:getConditionMax() return 10 end
        function bat:getCondition() return 10 end
        function bat:getMaxDamage() return 1 end
        function bat:isTwoHandWeapon() return true end
        function bat:getDisplayName() return 'Bat' end
        PLAYER.getPrimaryHandItem = function() return gun end
        PLAYER.getInventory = function()
          return { getAllEvalRecurse = function(_, f) return LIST(f(bat) and { bat } or {}) end }
        end
        luautils = { haveToBeTransfered = function() return false end }
        ISEquipWeaponAction = { new = function() return { __class = 'ISEquipWeaponAction' } end }
        ZOMBIE(101.3, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        local queued = QUEUE()[1] and QUEUE()[1].__class
        FINISH_QUEUE()                            -- the equip ended but the gun is still in hand
        Skills.update(run, PLAYER, 100)
        return { queued = queued, swings = PLAYER.swings, status = run.status, reason = run.reason }
      `),
    ).toEqual({
      queued: 'ISEquipWeaponAction', swings: 0, status: 'failed',
      reason: 'cannot swing: a gun is in hand (shooting not supported yet)',
    });
  });

  it('fight fails at once with no weapon at all', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        PLAYER.getPrimaryHandItem = function() return nil end
        ZOMBIE(101.3, 100.5)
        local run = Skills.start('fight', PLAYER, 0, 1)
        return { swings = PLAYER.swings, status = run.status, reason = run.reason }
      `),
    ).toEqual({ swings: 0, status: 'failed', reason: 'no weapon' });
  });

  it('an error inside a skill update only fails that skill', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        ZOMBIE(101.3, 100.5)
        PLAYER.faceThisObject = function() error('boom') end
        local run = Skills.start('fight', PLAYER, 0, 1)
        local ok = pcall(Skills.update, run, PLAYER, 100)
        return { ok = ok, status = run.status, hasError = run.reason:find('boom') ~= nil }
      `),
    ).toEqual({ ok: true, status: 'failed', hasError: true });
  });

  it('fight is done when no zombie is within 3 tiles', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        local run = Skills.start('fight', PLAYER, 0, 1)
        Skills.update(run, PLAYER, 100)
        return { status = run.status, reason = run.reason }
      `),
    ).toEqual({ status: 'done', reason: 'no zombie within 3' });
  });

  it('stop interrupts a running skill and clears the queue', () => {
    expect(
      runLua(`
        local Skills = require('JevPlays/Skills')
        local run = Skills.start('wait', PLAYER, 0, 1)
        local before = CLEARED
        Skills.stop(run, PLAYER, 3000)
        return { report = Skills.report(run, 9000), reason = run.reason, cleared = CLEARED - before }
      `),
    ).toEqual({ report: { name: 'wait', status: 'failed', elapsedSec: 3 }, reason: 'interrupted', cleared: 1 });
  });
});

describe('Main.lua command loop', () => {
  // Drives Main.lua's OnTick with a fake clock, an in-memory action.txt and a captured state.json.
  const LOOP = String.raw`
    NOW = 0
    getTimestampMs = function() return NOW end
    ACTION = nil
    getFileReader = function(name, create)
      if ACTION == nil then return nil end
      local lines, i = {}, 0
      for line in string.gmatch(ACTION, '[^\n]+') do lines[#lines + 1] = line end
      return { readLine = function() i = i + 1; return lines[i] end, close = function() end }
    end
    STATE = nil
    getFileWriter = function()
      return { write = function(_, text) STATE = text end, close = function() end }
    end
    local tick
    Events = { OnTick = { Add = function(fn) tick = fn end } }
    require('JevPlays/Main')
    function STEP(ms) NOW = NOW + ms; tick() end
    function SKILL()
      local s = string.match(STATE, '"skill":(%b{})')
      return s
    end
  `;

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
