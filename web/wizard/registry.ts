// web/wizard/registry.ts —— 面板登记表（纯 TS，不含 JSX）
//
// 为什么单独一个文件：`panels.tsx` 里有 JSX，Node 的 type-stripping 跑不了它，
// 于是「每个决策步都必须有面板」这条断言就进不了 `node --test`。
// 把 key 列表抽出来之后，检查在**两处**同时生效：
//
//   · 编译期 —— panels.tsx 的 PANELS 声明成 `{ [K in PanelKey]: Panel }`，
//     多一个 key 或少一个 key 都是类型错误
//   · 测试期 —— wizard-coverage.test.ts 拿 steps/*.ts 的 meta 逐条比对本表
//
// 少一个面板 = 界面上少一个决策 = M3 验收第 2 条「606 步全部可操作、无死路」不成立。
// 而这种缺失在界面上是**看不见**的，所以必须靠机器盯着。

export const PANEL_KEYS = [
  // 年初
  'yearStart:8', // 申请长期贷款

  // 每季（D4 六阶段）
  'quarter:3', // 申请短期贷款 / 其他贷款
  'quarter:4', // 原材料入库（自动步，但要确认金额 —— image13 备注）
  'quarter:5', // 下原料订单
  'quarter:6', // 购买 / 租用厂房
  'quarter:8', // 新建 / 在建 / 转产 / 变卖生产线
  'quarter:9', // 紧急采购（随时进行）
  'quarter:10', // 开始下一批生产
  'quarter:12', // 按订单交货
  'quarter:13', // 产品研发投资
  'quarter:14', // 厂房处置
  'quarter:15', // 新市场开拓 / ISO 资格投资
  'quarter:17', // 出售库存（随时进行）
  'quarter:18', // 厂房贴现（随时进行）
  'quarter:19', // 应收款贴现（随时进行）
] as const;

export type PanelKey = (typeof PANEL_KEYS)[number];

/**
 * 年初第 3 步（广告投放）与第 4 步（登记订单）**故意不在这里**。
 *
 * 它们不是普通的表单决策，而是订货会两轮制的产物：广告表在密封的幕布后面填、
 * 订单是蛇形轮次制选出来的。整段流程由 `meeting/Meeting.tsx` 承担，
 * 结束时一次性提交这两步的动作。所以它们「有界面」但不是「有面板」。
 */
export const MEETING_STEPS = ['yearStart:3', 'yearStart:4'] as const;
