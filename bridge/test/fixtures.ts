export function sampleState(seq = 1042) {
  return {
    seq,
    ts: 1765467000123,
    player: {
      health: 0.82, hunger: 0.35, thirst: 0.1, fatigue: 0.4, panic: 0.6,
      injured: true, bitten: false, x: 10612, y: 9876, z: 0, indoors: false,
    },
    threats: { countWithin20: 7, nearest: [{ dist: 3.2, dir: 'N' }, { dist: 5.8, dir: 'NE' }] },
    inventory: { food: 2, drinks: 1, weapon: 'Baseball Bat', weaponCondition: 0.7 },
    world: { hour: 21, isNight: true, unlootedContainersNearby: 4 },
    skill: { name: 'wait', status: 'running', elapsedSec: 6 },
  };
}
