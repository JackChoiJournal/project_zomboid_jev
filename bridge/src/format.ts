import type { GameState } from './state.js';

const pct = (v: number) => `${Math.round(v * 100)}%`.padStart(4);

/** One terminal line per state, so changes are easy to follow while walking around. */
export function formatState(s: GameState): string {
  const p = s.player;
  const flags = [p.injured && 'injured', p.bitten && 'BITTEN', p.indoors ? 'indoors' : 'outside']
    .filter(Boolean)
    .join(',');
  const nearest = s.threats.nearest.map((n) => `${n.dist.toFixed(1)}${n.dir}`).join(' ') || '-';
  const weapon = s.inventory.weapon
    ? `${s.inventory.weapon}${s.inventory.weaponCondition != null ? ` ${pct(s.inventory.weaponCondition).trim()}` : ''}`
    : 'none';
  return [
    `#${s.seq}`,
    `hp ${pct(p.health)} hun ${pct(p.hunger)} thi ${pct(p.thirst)} fat ${pct(p.fatigue)} pan ${pct(p.panic)}`,
    `@${p.x},${p.y},${p.z} ${flags}`,
    `zeds ${s.threats.countWithin20} [${nearest}]`,
    `food ${s.inventory.food} drink ${s.inventory.drinks} weapon ${weapon}`,
    `${String(s.world.hour).padStart(2, '0')}h${s.world.isNight ? ' night' : ''} containers ${s.world.unlootedContainersNearby}`,
    `skill ${s.skill.name}/${s.skill.status} ${s.skill.elapsedSec}s`,
  ].join(' | ');
}

type SkillReport = GameState['skill'];

/**
 * A line to print when the skill or its status changed between two states, or null.
 * The mod clears a finished skill only when the next command arrives, so each change shows once.
 */
export function describeSkillChange(prev: SkillReport | null, next: SkillReport): string | null {
  if (prev && prev.name === next.name && prev.status === next.status) return null;
  if (prev && prev.name === next.name && prev.status === 'running') {
    return `[skill] ${next.name}: ${prev.status} -> ${next.status} after ${next.elapsedSec}s`;
  }
  return `[skill] ${prev ? `${prev.name}/${prev.status} -> ` : ''}${next.name}/${next.status}`;
}
