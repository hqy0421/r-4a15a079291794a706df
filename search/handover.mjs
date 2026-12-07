import { directions } from '../design/model.mjs';

// A handover survey treats the current assembly as unknown: any installed set
// reachable from loose parts by legal inserts and removes could be the true
// state. Observations filter that set, and only moves legal in every remaining
// state are reported as shared next steps.

function compile(design) {
  const bit = new Map(design.joints.map((joint, i) => [joint.id, 1 << i]));
  const maskOf = ids => [...ids].reduce((mask, id) => mask | (bit.get(id) ?? 0), 0);
  const entries = design.joints.map(joint => ({
    id: joint.id, bit: bit.get(joint.id),
    requires: maskOf(joint.requires), blocks: maskOf(joint.blocks),
  }));
  return { bit, maskOf, entries };
}

// The opening condition is shared by both directions of a move and a joint
// never references itself, so one mask check covers insert and remove alike.
function legalMoves(entries, mask) {
  const moves = [];
  for (const entry of entries) {
    if ((mask & entry.requires) !== entry.requires || (mask & entry.blocks)) continue;
    moves.push({ id: entry.id, kind: mask & entry.bit ? 'remove' : 'insert', bit: entry.bit });
  }
  return moves;
}

function reach(entries) {
  const seen = new Set([0]);
  const order = [0];
  for (let head = 0; head < order.length; head++) {
    for (const move of legalMoves(entries, order[head])) {
      const next = order[head] ^ move.bit;
      if (seen.has(next)) continue;
      seen.add(next);
      order.push(next);
    }
  }
  return order;
}

export function reachableStates(design) {
  return reach(compile(design).entries);
}

export function surveyHandover(design, observed = {}) {
  const { bit, maskOf, entries } = compile(design);
  const installed = new Set([...observed.installed ?? []].filter(id => bit.has(id)));
  const absent = new Set([...observed.absent ?? []].filter(id => bit.has(id)));
  const need = maskOf(installed);
  const ban = maskOf(absent);
  const states = reach(entries);
  const matches = states.filter(mask => (mask & need) === need && !(mask & ban));

  let shared = null;
  for (const mask of matches) {
    const here = legalMoves(entries, mask);
    shared = shared === null ? here
      : shared.filter(move => here.some(other => other.id === move.id && other.kind === move.kind));
  }
  const andAll = matches.reduce((acc, mask) => acc & mask, ~0);
  const orAll = matches.reduce((acc, mask) => acc | mask, 0);
  return {
    reachable: states.length,
    matches: matches.length,
    contradiction: [...installed].some(id => absent.has(id)),
    common: (shared ?? []).map(move => {
      const joint = design.joints.find(j => j.id === move.id);
      const direction = move.kind === 'insert'
        ? joint.direction : directions[joint.direction].opposite;
      return { joint: move.id, kind: move.kind, direction };
    }),
    settled: matches.length ? {
      installed: design.joints.filter((_, i) => andAll & (1 << i)).map(j => j.id),
      absent: design.joints.filter((_, i) => !(orAll & (1 << i))).map(j => j.id),
    } : null,
  };
}
