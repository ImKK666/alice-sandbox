// web/tour/bus.ts —— 「从头看一遍引导」这一下，从右栏传到页签行
//
// 引导的入口有两个，而**引导只能有一份**（两份 = 两层遮罩叠在一起）：
//
//   · 页签行的〔新手引导〕按钮 —— 任何页签下都在，学生找得回来
//   · 右栏「现在做什么」里的〔从头看一遍〕 —— 他真正会去看的那个地方
//
// 两个入口分处组件树的两条枝（外壳 / 向导里），中间隔着 `Wizard`、`App`、`Online`
// 三层。把 `startTour` 一路当 prop 传下去要动三个文件的签名，而且两套外壳各传一遍 ——
// 传错一处的表现是「点了没反应」，没有报错。
//
// 十行的模块级订阅表更小也更好测：谁按都行，只有一个 `TourHost` 在听。
// 不引任何库；这里没有状态，只有一组回调 —— 所以它不违反「引导改不了状态」那条纪律。

type Listener = () => void;

const listeners = new Set<Listener>();

/** 请求从头开始走一遍引导。没有人在听（比如还没进对局）时静默丢掉 */
export function requestTour(): void {
  for (const listen of [...listeners]) listen();
}

/** `TourHost` 挂载时订阅，卸载时退订。返回退订函数，直接给 useEffect 用 */
export function onTourRequested(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 只给测试用：当前有几个在听。一个都没有 = 入口按了会没反应 */
export function listenerCount(): number {
  return listeners.size;
}
