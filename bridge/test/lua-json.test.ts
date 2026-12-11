// Runs the mod's Json.lua in fengari (a Lua VM in JS) and checks its output with JSON.parse.
// fengari is Lua 5.3 and the game uses Kahlua (Lua 5.1), so this checks the encoder's logic,
// not Kahlua quirks; Json.lua sticks to features both have.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error fengari ships no types
import fengari from 'fengari';

const { lua, lauxlib, lualib, to_luastring, to_jsstring } = fengari;

const jsonLuaPath = fileURLToPath(
  new URL('../../mod/JevPlays/42/media/lua/client/JevPlays/Json.lua', import.meta.url),
);
const jsonLua = readFileSync(jsonLuaPath, 'utf8');

/** Run `body` with `Json` in scope; body must return a string. */
function runLua(body: string): string {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const src = `local Json = (function() ${jsonLua}\nend)()\n${body}`;
  if (lauxlib.luaL_loadstring(L, to_luastring(src)) !== lua.LUA_OK) {
    throw new Error(to_jsstring(lua.lua_tostring(L, -1)));
  }
  if (lua.lua_pcall(L, 0, 1, 0) !== lua.LUA_OK) {
    throw new Error(to_jsstring(lua.lua_tostring(L, -1)));
  }
  return to_jsstring(lua.lua_tostring(L, -1));
}

const encode = (luaExpr: string) => runLua(`return Json.encode(${luaExpr})`);

describe('Json.lua encoder', () => {
  it('encodes a state-shaped table that JSON.parse reads back', () => {
    const out = encode(`{
      seq = 3, ts = 1765467000123,
      player = { health = 0.82, injured = true, bitten = false, x = 10612 },
      threats = { countWithin20 = 2, nearest = { { dist = 3.2, dir = "N" }, { dist = 5.8, dir = "NE" } } },
      skill = { name = "wait", status = "running", elapsedSec = 0 },
    }`);
    expect(JSON.parse(out)).toEqual({
      seq: 3,
      ts: 1765467000123,
      player: { health: 0.82, injured: true, bitten: false, x: 10612 },
      threats: { countWithin20: 2, nearest: [{ dist: 3.2, dir: 'N' }, { dist: 5.8, dir: 'NE' }] },
      skill: { name: 'wait', status: 'running', elapsedSec: 0 },
    });
  });

  it('writes integers without a decimal point and rounds fractions to 4 places', () => {
    expect(encode('42')).toBe('42');
    expect(encode('-7')).toBe('-7');
    expect(encode('1/3')).toBe('0.3333');
    expect(encode('0.5')).toBe('0.5');
    expect(encode('-0.00001')).toBe('0');
  });

  it('writes NaN and infinity as null', () => {
    expect(encode('0/0')).toBe('null');
    expect(encode('math.huge')).toBe('null');
  });

  it('escapes quotes, backslashes and control characters', () => {
    const out = encode('"a \\"b\\" c\\\\d\\n\\t" .. string.char(1)');
    expect(JSON.parse(out)).toBe('a "b" c\\d\n\t\u0001');
  });

  it('keeps UTF-8 text as is', () => {
    expect(JSON.parse(encode('"球棒"'))).toBe('球棒');
  });

  it('encodes empty tables as {} and Json.array() as []', () => {
    expect(encode('{}')).toBe('{}');
    expect(encode('Json.array()')).toBe('[]');
    expect(encode('{ nearest = Json.array() }')).toBe('{"nearest":[]}');
  });

  it('sorts object keys so output is stable', () => {
    expect(encode('{ b = 1, a = 2, c = 3 }')).toBe('{"a":2,"b":1,"c":3}');
  });

  it('refuses non-string keys in objects and unsupported types', () => {
    expect(() => encode('{ [1] = 1, [3] = 3 }')).toThrow(/keys must be strings/);
    expect(() => encode('{ f = function() end }')).toThrow(/cannot encode/);
  });
});
