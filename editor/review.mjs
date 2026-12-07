import { actionLabel, obstacleLabel } from '../rules/moves.mjs';
import { node, optionList } from './forms.mjs';

function list(tag, rows) {
  const el = node(tag);
  el.append(...rows.map(text => node('li', text)));
  return el;
}

export function drawPlan(root, badge, design, plan) {
  root.replaceChildren();
  const empty = !design.joints.length;
  badge.textContent = empty ? '等待接合' : plan.solved ? '可完成' : '全局锁死';
  badge.classList.toggle('blocked', !empty && !plan.solved);
  if (empty) {
    root.append(node('p', '添加至少一道接合后即可校核。'));
    return;
  }

  const names = new Map(design.joints.map(j => [j.id, j.name]));
  const steps = plan.steps.map(id => {
    const joint = design.joints.find(j => j.id === id);
    return actionLabel(design, { kind: 'insert', direction: joint.direction, joint: id });
  });
  root.append(node('h3', plan.solved ? '从散件出发的安装步骤' : '一条走到锁死的路线'));
  root.append(steps.length ? list('ol', steps) : node('p', '从散件开始便无法推入。'));
  if (plan.blockedAtEnd.length) {
    root.append(node('h3', '锁死位置'));
    root.append(list('ul', plan.blockedAtEnd.map(({ joint, obstacles }) =>
      names.get(joint) + '：' + obstacles.map(o => obstacleLabel(design, o)).join('，'))));
  }
  if (plan.candidates.length) {
    root.append(node('h3', '散件状态的可行起手'));
    root.append(list('ul', plan.candidates.map(choice =>
      names.get(choice.joint) + (choice.canFinish ? '可继续装完' : '会进入死路'))));
  }
}

export function drawRun(root, design, run, report, onStep) {
  const total = design.joints.length;
  const finished = total > 0 && run.installed.size === total;
  const status = !total ? '暂无动作' : finished ? '接合已全数到位' :
    report.continuation.solved ? '从当前位置仍可继续装完' : '从当前位置无法只靠推入装完';
  root.replaceChildren(node('p', '已接合 ' + run.installed.size + ' / ' + total + ' · ' + status));
  const continuation = new Map(report.continuation.candidates.map(c => [c.joint, c.canFinish]));
  for (const action of report.choices) {
    const row = node('div', null, { class: 'move' });
    const btn = node('button', actionLabel(design, action), { type: 'button', 'data-move': action.joint,
      'data-kind': action.kind });
    btn.disabled = !action.ok;
    btn.addEventListener('click', () => onStep(action));
    row.append(btn);
    if (!action.ok) {
      const why = action.obstacles.map(o => obstacleLabel(design, o)).join('，');
      row.append(node('small', why, { class: 'warn' }));
    } else if (action.kind === 'insert' && continuation.get(action.joint) === false) {
      row.append(node('small', '推入后无装完续路', { class: 'warn' }));
    }
    root.append(row);
  }
  if (run.history.length) {
    const history = node('details');
    history.append(node('summary', '操作记录（' + run.history.length + ' 步）'),
      list('ol', run.history.map(({ action }) => actionLabel(design, action))));
    root.append(history);
  }
}

export function drawHandover(root, badge, design, observed, survey, onMark) {
  root.replaceChildren();
  const empty = !design.joints.length;
  badge.textContent = empty ? '等待接合' : survey.matches ? survey.matches + ' 个符合状态' : '无匹配';
  badge.classList.toggle('blocked', !empty && !survey.matches);
  if (empty) {
    root.append(node('p', '添加接合后，可按接班观察核对状态。'));
    return;
  }
  root.append(node('p', '看不清的接合保持「未确认」，只标确定装上或确定未装的。'));
  const grid = node('div', null, { class: 'observe-grid' });
  for (const joint of design.joints) {
    const select = optionList(node('select', null, { 'aria-label': '观察：' + joint.name }), [
      ['', '未确认'], ['installed', '确定装上'], ['absent', '确定未装'],
    ], observed.installed.has(joint.id) ? 'installed' : observed.absent.has(joint.id) ? 'absent' : '');
    select.addEventListener('change', () => onMark(joint.id, select.value));
    const label = node('label');
    label.append(node('span', joint.name + ' [' + joint.id + ']'), select);
    grid.append(label);
  }
  root.append(grid);
  if (!survey.matches) {
    const why = survey.contradiction ? '同一接合被同时标为确定装上和确定未装。'
      : '没有从散件按规则可达且符合全部观察的状态。';
    root.append(node('p', '无匹配：' + why + '请核对观察。', { class: 'warn' }));
    return;
  }
  root.append(node('p', '符合观察的可达状态：' + survey.matches + ' / ' + survey.reachable + ' 个。'));
  if (survey.matches === 1) {
    const names = survey.settled.installed.map(id => design.joints.find(j => j.id === id).name);
    root.append(node('p', '状态唯一确定，已接合：' + (names.join('、') || '无') + '。'));
  }
  if (survey.common.length) {
    const heading = survey.matches > 1 ? '每个符合状态都能执行的共同下一步' : '可执行的下一步';
    root.append(node('h3', heading),
      list('ul', survey.common.map(action => actionLabel(design, action))));
  } else if (survey.matches > 1) {
    root.append(node('p', '这些状态没有共同可执行的下一步，补一条观察可缩小范围。', { class: 'warn' }));
  }
}
