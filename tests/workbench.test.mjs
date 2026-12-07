import assert from 'node:assert/strict';
import { test } from 'node:test';
import { example } from '../design/examples.mjs';
import { deleteJoint, deletePart, requireDesign, validateDesign } from '../design/model.mjs';
import { applyMove, moveChoices } from '../rules/moves.mjs';
import { analyze } from '../search/plan.mjs';
import { reachableStates, surveyHandover } from '../search/handover.mjs';
import { begin, report, takeStep, undo } from '../run/rehearsal.mjs';
import { instructionPacket, readDesign, replay, writeDesign } from '../packet/files.mjs';

test('v1 materializes fresh examples and round trips an edited drawing', () => {
  const design = example('stand');
  design.parts[0].x = 210;
  design.joints[0].direction = 'E';
  assert.deepEqual(readDesign(writeDesign(design)), design);
  assert.equal(example('stand').parts[0].x, 160);
  assert.deepEqual(validateDesign(example('empty')), []);
});

test('drawing validation rejects broken or contradictory cross-joint references', () => {
  const design = example('stand');
  assert.throws(() => deleteJoint(design, 'B'), /引用/);
  assert.throws(() => deletePart(design, 'shelf'), /仍有接合/);
  design.joints[1].requires = ['B'];
  assert.throws(() => requireDesign(design), /同时/);
  design.joints[1].requires = ['no_such_joint'];
  assert.throws(() => readDesign(JSON.stringify(design)), /无效引用/);
  design.joints[1].requires = [];
  design.joints[1].direction = ['W'];
  assert.throws(() => readDesign(JSON.stringify(design)), /方向无效/);
});

test('two local starts disagree on global continuation and the solver takes the viable route', () => {
  const design = example('stand');
  const plan = analyze(design);
  assert.equal(plan.solved, true);
  assert.deepEqual(plan.steps, ['S', 'B', 'P']);
  assert.deepEqual(plan.candidates, [
    { joint: 'B', canFinish: false }, { joint: 'S', canFinish: true },
  ]);
});

test('mutual blocking reports an actually reachable terminal witness', () => {
  const design = example('mutual');
  const plan = analyze(design);
  assert.equal(plan.solved, false);
  assert.equal(plan.steps.length, 1);
  assert.deepEqual(plan.candidates.map(x => x.canFinish), [false, false]);
  const [followed] = plan.steps;
  const missing = followed === 'B' ? 'S' : 'B';
  assert.deepEqual(plan.blockedAtEnd, [
    { joint: missing, obstacles: [{ kind: 'blocked', id: followed }] },
  ]);
  assert.throws(() => instructionPacket(design, plan.steps), /未完成/);
});

test('rehearsal refuses a blocked step without mutation and undo restores the last state', () => {
  const design = example('stand');
  const initial = begin();
  const inserted = takeStep(design, initial, { kind: 'insert', joint: 'B' }).run;
  assert.deepEqual([...initial.installed], []);
  const rejected = takeStep(design, inserted, { kind: 'insert', joint: 'S' });
  assert.equal(rejected.run, inserted);
  assert.deepEqual(rejected.result.obstacles, [{ kind: 'blocked', id: 'B' }]);
  assert.equal(report(design, inserted).continuation.solved, false);
  const removed = takeStep(design, inserted, { kind: 'remove', joint: 'B' });
  assert.equal(removed.result.direction, 'S');
  assert.equal(report(design, removed.run).continuation.solved, true);
  assert.deepEqual([...undo(removed.run).installed], ['B']);
});

test('reversal uses the other direction and each state is verified for export', () => {
  const design = example('stand');
  const packet = instructionPacket(design, analyze(design).steps);
  assert.deepEqual(packet.assembly.map(s => [s.joint, s.direction, s.installed]), [
    ['S', 'W', ['S']], ['B', 'N', ['B', 'S']], ['P', 'W', ['B', 'P', 'S']],
  ]);
  assert.deepEqual(packet.teardown.map(s => [s.joint, s.direction, s.installed]), [
    ['P', 'E', ['B', 'S']], ['B', 'S', ['S']], ['S', 'E', []],
  ]);
  assert.match(packet.text, /铭牌 向右/);
  assert.throws(() => instructionPacket(design, ['B', 'S', 'P']), /第 2 步/);
  assert.throws(() => replay(design, [{ kind: 'remove', joint: 'S' }], new Set(['B', 'P', 'S'])), /第 1 步/);
});

test('solver feasibility agrees with direct enumeration on multiple overlapping rules and starts', () => {
  const design = example('stand');
  const extra = { id: 'X', name: '辅助榫', fixed: 'upright', moving: 'plate', direction: 'E',
    requires: ['S'], blocks: ['P'] };
  design.joints.push(extra);

  function brute(installed) {
    if (installed.size === design.joints.length) return true;
    for (const { id, requires, blocks } of design.joints) {
      if (installed.has(id) || requires.some(x => !installed.has(x)) || blocks.some(x => installed.has(x))) continue;
      if (brute(new Set([...installed, id]))) return true;
    }
    return false;
  }

  for (let mask = 0; mask < 16; mask++) {
    const installed = new Set(design.joints.filter((_, bit) => mask & (1 << bit)).map(j => j.id));
    const result = analyze(design, installed);
    assert.equal(result.solved, brute(installed), 'mask ' + mask);
    for (const branch of result.candidates) {
      assert.equal(branch.canFinish, brute(new Set([...installed, branch.joint])));
    }
    let end = installed;
    for (const joint of result.steps) {
      const step = applyMove(design, end, { kind: 'insert', joint });
      assert.equal(step.ok, true);
      end = step.installed;
    }
    if (result.solved) assert.equal(end.size, 4);
    else assert.ok(result.blockedAtEnd.every(row => row.obstacles.length > 0));
  }
});

test('handover survey agrees with independent move-by-move enumeration on every observation mix', () => {
  const design = example('stand');
  const ids = design.joints.map(j => j.id);

  // Independent enumerator: BFS from loose parts applying moves one at a time.
  const states = [];
  const seen = new Set(['']);
  const queue = [new Set()];
  while (queue.length) {
    const state = queue.shift();
    states.push(state);
    for (const joint of ids) {
      for (const kind of ['insert', 'remove']) {
        const step = applyMove(design, state, { joint, kind });
        if (!step.ok) continue;
        const key = [...step.installed].sort().join(',');
        if (!seen.has(key)) {
          seen.add(key);
          queue.push(step.installed);
        }
      }
    }
  }

  const keyOf = mask => ids.filter((_, i) => mask & (1 << i)).sort().join(',');
  assert.deepEqual(reachableStates(design).map(keyOf).sort(),
    states.map(s => [...s].sort().join(',')).sort());

  for (const a of ['', 'installed', 'absent']) {
    for (const b of ['', 'installed', 'absent']) {
      for (const c of ['', 'installed', 'absent']) {
        const observed = { installed: [], absent: [] };
        [a, b, c].forEach((mark, i) => mark && observed[mark].push(ids[i]));
        const survey = surveyHandover(design, observed);
        const expect = states.filter(s =>
          observed.installed.every(id => s.has(id)) && observed.absent.every(id => !s.has(id)));
        assert.equal(survey.reachable, states.length);
        assert.equal(survey.matches, expect.length, JSON.stringify(observed));
        assert.equal(survey.contradiction,
          observed.installed.some(id => observed.absent.includes(id)));

        let shared = null;
        for (const state of expect) {
          const ok = moveChoices(design, state).filter(x => x.ok).map(x => x.kind + ':' + x.joint);
          shared = shared === null ? new Set(ok) : new Set([...shared].filter(k => ok.includes(k)));
        }
        assert.deepEqual(new Set(survey.common.map(x => x.kind + ':' + x.joint)),
          shared ?? new Set(), JSON.stringify(observed));

        if (!expect.length) {
          assert.equal(survey.settled, null);
          continue;
        }
        assert.deepEqual(survey.settled.installed, ids.filter(id => expect.every(s => s.has(id))));
        assert.deepEqual(survey.settled.absent, ids.filter(id => expect.every(s => !s.has(id))));
      }
    }
  }
});

test('handover observations narrow the matching states and only shared next steps survive', () => {
  const design = example('stand');
  const full = surveyHandover(design, {});
  assert.equal(full.reachable, 8);
  assert.equal(full.matches, 8);
  assert.deepEqual(full.common, []);

  const shelfIn = surveyHandover(design, { installed: ['S'] });
  assert.equal(shelfIn.matches, 4);

  const plateOut = surveyHandover(design, { installed: ['S'], absent: ['P'] });
  assert.equal(plateOut.matches, 2);
  assert.deepEqual(plateOut.common, []);

  const stopOut = surveyHandover(design, { installed: ['S'], absent: ['P', 'B'] });
  assert.equal(stopOut.matches, 1);
  assert.deepEqual(stopOut.settled.installed, ['S']);
  assert.deepEqual(stopOut.common.map(x => [x.joint, x.kind, x.direction]), [
    ['B', 'insert', 'N'], ['S', 'remove', 'E'],
  ]);
});

test('contradictory or unreachable observations report no match', () => {
  const design = example('stand');
  const direct = surveyHandover(design, { installed: ['S'], absent: ['S'] });
  assert.equal(direct.contradiction, true);
  assert.equal(direct.matches, 0);
  assert.deepEqual(direct.common, []);
  assert.equal(direct.settled, null);

  const mutual = example('mutual');
  assert.equal(surveyHandover(mutual, {}).matches, 3);
  const blocked = surveyHandover(mutual, { installed: ['B', 'S'] });
  assert.equal(blocked.contradiction, false);
  assert.equal(blocked.matches, 0);
});
