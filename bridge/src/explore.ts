// tsk_46 (Jack, cnv_132 msg_24): "如果 X 距離內沒有就先隨機往一個方向先一直走". When every skill has
// nothing to work on and no zombie is within 20 tiles, the bridge sends `explore` instead of `wait`.
// Jev does not pick explore: it is the bridge's stand-in for standing still.
//
// The mod walks one leg (EXPLORE_LEG_TILES, 30 tiles) toward a compass heading and ends; the bridge
// asks Jev again after every leg, so loot, eat or flee take over as soon as there is something. The
// heading is kept here, across legs and across the skills that interrupt it, so the character keeps
// going one way. A new random heading (at least 90 degrees off the old one) is picked when:
//   - it has gone headingTiles (EXPLORE_HEADING_TILES, 150) from where the heading started, or
//   - the heading is older than headingMs (EXPLORE_HEADING_SEC, 300 s), or
//   - the last explore failed (no way on toward it: water, a wall, the map edge).
import type { JevSkill } from './jev.js';
import { JEV_SKILLS } from './jev.js';
import type { GameState } from './state.js';

export interface ExploreSettings {
  /** Tiles one explore leg walks (sent as leg=). */
  legTiles: number;
  /** Straight-line tiles from the heading's start before a new heading. */
  headingTiles: number;
  /** Real time before a new heading. */
  headingMs: number;
}

export const DEFAULT_EXPLORE: ExploreSettings = { legTiles: 30, headingTiles: 150, headingMs: 300000 };

/**
 * Explore instead of wait: every Jev skill unusable or cooling, and no zombie coming for the survivor:
 * none within 20 tiles, or (tsk_45) none of them has noticed it and none is within unnoticedSafeTiles.
 * fight does not count then: an unnoticed zombie is no reason to stand still.
 */
export function canExplore(s: GameState, blocked: ReadonlySet<JevSkill>, unnoticedSafeTiles = 5): boolean {
  const calm = s.threats.countWithin20 === 0;
  const unnoticed =
    !calm && s.threats.noticedCount === 0 && (s.threats.nearest[0]?.dist ?? 0) > unnoticedSafeTiles;
  if (!calm && !unnoticed) return false;
  return JEV_SKILLS.every((k) => blocked.has(k) || (unnoticed && k === 'fight'));
}

export type HeadingChange = 'first' | 'distance' | 'time' | 'failed' | null;

export class Heading {
  private deg: number | null = null;
  private fromX = 0;
  private fromY = 0;
  private since = 0;
  /** Why the last call to next() picked a new heading, or null when it kept the old one. */
  lastChange: HeadingChange = null;

  constructor(
    private readonly settings: ExploreSettings,
    private readonly random: () => number = Math.random,
  ) {}

  get current(): number | null {
    return this.deg;
  }

  /** The heading for the next explore leg, from the state it is sent on. */
  next(s: GameState, now: number): number {
    const moved = Math.hypot(s.player.x - this.fromX, s.player.y - this.fromY);
    let why: HeadingChange = null;
    if (this.deg === null) why = 'first';
    else if (s.skill.name === 'explore' && s.skill.status === 'failed') why = 'failed';
    else if (moved >= this.settings.headingTiles) why = 'distance';
    else if (now - this.since >= this.settings.headingMs) why = 'time';
    this.lastChange = why;
    if (why) {
      this.deg =
        this.deg === null
          ? Math.floor(this.random() * 360)
          : Math.floor(this.deg + 90 + this.random() * 180) % 360;
      this.fromX = s.player.x;
      this.fromY = s.player.y;
      this.since = now;
    }
    return this.deg!;
  }
}
