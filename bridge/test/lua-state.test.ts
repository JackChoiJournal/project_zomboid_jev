// Checks State.lua's compass in fengari, and that the mod's Lua avoids the % operator.
// Kahlua (the game's Lua) implements % like Java: the result keeps the sign of the dividend,
// so -3 % 8 is -3 there but 5 in fengari. Code that relies on % would pass here and break in game.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error fengari ships no types
import fengari from 'fengari';
import { DIRECTIONS } from '../src/state.js';

const { lua, lauxlib, lualib, to_luastring, to_jsstring } = fengari;

const luaRoot = fileURLToPath(new URL('../../mod/JevPlays/42/media/lua/client/', import.meta.url));
const modDir = path.join(luaRoot, 'JevPlays');

function runLua(body: string): string {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const src = [
    `package.path = ${JSON.stringify(luaRoot.replace(/\\/g, '/') + '?.lua')} .. ';' .. package.path`,
    // Kahlua (Lua 5.1) has math.atan2; Lua 5.3 folded it into math.atan.
    'math.atan2 = math.atan2 or function(y, x) return math.atan(y, x) end',
    `local State = require('JevPlays/State')`,
    body,
  ].join('\n');
  if (lauxlib.luaL_loadstring(L, to_luastring(src)) !== lua.LUA_OK) {
    throw new Error(to_jsstring(lua.lua_tostring(L, -1)));
  }
  if (lua.lua_pcall(L, 0, 1, 0) !== lua.LUA_OK) {
    throw new Error(to_jsstring(lua.lua_tostring(L, -1)));
  }
  return to_jsstring(lua.lua_tostring(L, -1));
}

describe('State.compass', () => {
  it('names the 8 directions (north is -y)', () => {
    const out = runLua(`
      local c = State.compass
      return table.concat({ c(0, -5), c(5, -5), c(5, 0), c(5, 5), c(0, 5), c(-5, 5), c(-5, 0), c(-5, -5) }, ',')
    `);
    expect(out).toBe('N,NE,E,SE,S,SW,W,NW');
  });

  it('gives a valid direction all the way round', () => {
    const out = runLua(`
      local dirs = {}
      for deg = 0, 359 do
        local a = math.rad(deg)
        dirs[#dirs + 1] = tostring(State.compass(math.cos(a) * 10, math.sin(a) * 10))
      end
      return table.concat(dirs, ',')
    `).split(',');
    expect(out).toHaveLength(360);
    for (const d of out) expect(DIRECTIONS).toContain(d);
  });
});

describe('State.isEdibleFood (what inventory.food counts and the eat skill eats)', () => {
  it('counts only food the eat skill can eat now', () => {
    const out = runLua(`
      local function food(o)
        return {
          IsFood = function() return true end,
          getHungChange = function() return o.hung or -0.1 end,
          isRotten = function() return o.rotten or false end,
          isFrozen = function() return o.frozen or false end,
          isbDangerousUncooked = function() return o.raw or false end,
          isCooked = function() return o.cooked or false end,
          getRequireInHandOrInventory = function() return o.needs end,
        }
      end
      local cases = {
        food({}), food({ rotten = true }), food({ frozen = true }), food({ raw = true }),
        food({ raw = true, cooked = true }), food({ needs = 'CanOpener' }), food({ hung = 0 }),
      }
      local out = {}
      for _, item in ipairs(cases) do
        out[#out + 1] = tostring(State.isEdibleFood(item)) .. '/' .. tostring(State.isFood(item))
      end
      return table.concat(out, ',')
    `);
    // fresh, rotten, frozen, raw, cooked raw, canned (needs an opener), not food
    expect(out).toBe('true/true,false/true,false/true,false/true,true/true,false/true,false/false');
  });
});

describe('mod Lua', () => {
  it('does not use the % operator (Kahlua gives negative results)', () => {
    for (const f of readdirSync(modDir).filter((n) => n.endsWith('.lua'))) {
      const code = readFileSync(path.join(modDir, f), 'utf8')
        .replace(/--.*$/gm, '') // comments
        .replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, '""'); // string literals (Lua patterns use %)
      expect(code, f).not.toMatch(/%/);
    }
  });
});
