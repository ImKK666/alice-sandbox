// web/wizard/panels.tsx —— 每个决策步的表单
//
// 一个步一个面板，**按 (阶段, 步号) 派发**。派发表下面那张 `PANELS` 是唯一的登记处；
// `wizard-coverage.test.ts` 会拿 steps/*.ts 的 meta 逐条比对：
// 凡是 `actions.length > 0 && !auto` 的步，这里必须有面板 ——
// 少一个面板 = 界面上少一个决策 = M3 验收第 2 条「606 步全部可操作、无死路」不成立，
// 而这种缺失在界面上是**看不见**的（玩家只会觉得「这局怎么不能建线」）。
//
// 面板只做三件事：读自己席位的状态、拼一个 Action、丢进排队。
// 合法性判断一概不做 —— 那是引擎的事，而且 D6 定的是「放行 + 提示」不是「拦」。

import { useState } from 'react';

import { availableCredit } from '../../engine/ledger.ts';
import { FEN_PER_W } from '../../engine/money.ts';
import type { Rules } from '../../engine/rules.ts';
import { FACTORY_TYPES, ISOS, LINE_TYPES, MARKETS, MATERIALS, PRODUCTS } from '../../engine/structure.ts';
import type { Action, FactoryTypeId, IsoId, LineTypeId, MarketId, MaterialId, ProductId, Seat } from '../../engine/types.ts';
import { Money } from '../components/Money.tsx';
import { MoneyInput } from '../components/MoneyInput.tsx';
import { formatW } from '../components/money.ts';
import {
  FACTORY_NAMES,
  ISO_NAMES,
  LINE_NAMES,
  MARKET_NAMES,
  MATERIAL_NAMES,
  PRODUCT_NAMES,
  T,
} from '../i18n/text.ts';
import type { PanelKey } from './registry.ts';

export type PanelProps = {
  readonly seat: Seat;
  readonly rules: Rules;
  readonly step: number;
  readonly add: (action: Omit<Action, 'seatId' | 'step'>, label: string) => void;
};

type Panel = (props: PanelProps) => React.JSX.Element;

// ============================================================================
// 小工具
// ============================================================================

function Select<V extends string | number>(props: {
  readonly value: V | '';
  readonly onChange: (v: V) => void;
  readonly options: readonly { readonly value: V; readonly label: string }[];
  readonly label: string;
}): React.JSX.Element {
  return (
    <label>
      {props.label}
      <select
        value={String(props.value)}
        onChange={(e) => {
          const raw = e.target.value;
          const found = props.options.find((o) => String(o.value) === raw);
          if (found !== undefined) props.onChange(found.value);
        }}
      >
        <option value="">{T.fields.choose}</option>
        {props.options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function NumberInput(props: {
  readonly value: number;
  readonly onChange: (v: number) => void;
  readonly label: string;
  readonly min?: number;
}): React.JSX.Element {
  return (
    <label>
      {props.label}
      <input
        type="number"
        className="money"
        style={{ width: '70px' }}
        min={props.min ?? 1}
        value={props.value}
        onChange={(e) => props.onChange(Math.trunc(Number(e.target.value)))}
      />
    </label>
  );
}

/**
 * 空状态（M8）。
 *
 * 原来是一行灰字。课堂上一行灰字会被读成「卡住了」而不是「这里本来就没东西」——
 * 于是老师去点刷新，或者举手叫人。虚线框把它围起来，是在说「这块地方是对的，
 * 只是现在没有内容」，那是两种完全不同的意思。
 */
function Empty(text: string): React.JSX.Element {
  return <div className="empty-state">{text}</div>;
}

// ============================================================================
// 融资
// ============================================================================

const ShortLoanPanel: Panel = ({ seat, rules, add }) => {
  const [amountFen, setAmount] = useState<number | null>(rules.loans.minAmountFen ?? null);
  const [kind, setKind] = useState<'applyShortTermLoan' | 'applyOtherLoan'>('applyShortTermLoan');
  const credit = availableCredit(seat, seat.priorYearEquityFen, rules);
  return (
    <div className="stack">
      <p className="hint">{T.panels.creditAvailable(Math.trunc(credit / FEN_PER_W))}</p>
      <p className="hint">{T.panels.creditNote}</p>
      <div className="row">
        <Select
          label={T.fields.choose}
          value={kind}
          options={[
            { value: 'applyShortTermLoan' as const, label: T.actions.applyShortTermLoan ?? '' },
            { value: 'applyOtherLoan' as const, label: T.actions.applyOtherLoan ?? '' },
          ]}
          onChange={setKind}
        />
        <label>
          {T.fields.amount}
          <MoneyInput valueFen={amountFen} onChange={setAmount} ariaLabel={T.fields.amount} />
        </label>
        <button
          disabled={amountFen === null || amountFen <= 0}
          onClick={() => {
            if (amountFen === null) return;
            add(
              { type: kind, amount: Math.trunc(amountFen / FEN_PER_W) },
              `${kind === 'applyOtherLoan' ? T.actions.applyOtherLoan : T.actions.applyShortTermLoan} ${formatW(amountFen)}W`,
            );
          }}
        >
          {T.wizard.add}
        </button>
      </div>
    </div>
  );
};

const LongLoanPanel: Panel = ({ seat, rules, add }) => {
  const [amountFen, setAmount] = useState<number | null>(null);
  const [years, setYears] = useState(rules.loans.longTermMaxTermYears);
  const credit = availableCredit(seat, seat.priorYearEquityFen, rules);
  return (
    <div className="stack">
      <p className="hint">{T.panels.creditAvailable(Math.trunc(credit / FEN_PER_W))}</p>
      <div className="row">
        <label>
          {T.fields.amount}
          <MoneyInput valueFen={amountFen} onChange={setAmount} ariaLabel={T.fields.amount} />
        </label>
        <NumberInput label={T.fields.termYears} value={years} onChange={setYears} min={1} />
        <button
          disabled={amountFen === null || amountFen <= 0}
          onClick={() => {
            if (amountFen === null) return;
            add(
              { type: 'applyLongTermLoan', amount: Math.trunc(amountFen / FEN_PER_W), termYears: years },
              `${T.actions.applyLongTermLoan} ${formatW(amountFen)}W · ${T.labels.termOf(years)}`,
            );
          }}
        >
          {T.wizard.add}
        </button>
      </div>
    </div>
  );
};

// ============================================================================
// 采购与产能
// ============================================================================

const ReceiveMaterialPanel: Panel = ({ seat }) => {
  if (seat.materialOrders.length === 0) return Empty(T.panels.noTarget);
  return (
    <table className="compact">
      <thead>
        <tr>
          <th>{T.fields.material}</th>
          <th className="money">{T.fields.qty}</th>
          <th>{T.hud.year}</th>
          <th>{T.hud.quarter}</th>
        </tr>
      </thead>
      <tbody>
        {seat.materialOrders.map((o, i) => (
          <tr key={i}>
            <td>{MATERIAL_NAMES[o.material]}</td>
            <td className="money">{o.qty}</td>
            <td>{o.arrivesYear}</td>
            <td>{o.arrivesQuarter}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
};

const OrderMaterialPanel: Panel = ({ rules, add }) => {
  const [material, setMaterial] = useState<MaterialId | ''>('');
  const [qty, setQty] = useState(1);
  return (
    <div className="row">
      <Select
        label={T.fields.material}
        value={material}
        options={MATERIALS.map((m) => ({
          value: m,
          label: `${MATERIAL_NAMES[m]} · ${formatW(rules.materials[m].unitPriceFen)}${T.units.perGrain} · ${T.labels.lead(rules.materials[m].leadTimeQuarters)}`,
        }))}
        onChange={setMaterial}
      />
      <NumberInput label={T.fields.qty} value={qty} onChange={setQty} />
      <button
        disabled={material === ''}
        onClick={() => {
          if (material === '') return;
          add({ type: 'orderMaterial', material, qty }, `${T.actions.orderMaterial} ${MATERIAL_NAMES[material]} × ${qty}`);
        }}
      >
        {T.wizard.add}
      </button>
    </div>
  );
};

const FactoryPanel: Panel = ({ rules, add }) => {
  const [type, setType] = useState<FactoryTypeId | ''>('');
  const [mode, setMode] = useState<'rentFactory' | 'buyFactory'>('rentFactory');
  return (
    <div className="row">
      <Select
        label={T.fields.choose}
        value={mode}
        options={[
          { value: 'rentFactory' as const, label: T.actions.rentFactory ?? '' },
          { value: 'buyFactory' as const, label: T.actions.buyFactory ?? '' },
        ]}
        onChange={setMode}
      />
      <Select
        label={T.fields.factory}
        value={type}
        options={FACTORY_TYPES.map((f) => ({
          value: f,
          label: `${FACTORY_NAMES[f]} · ${mode === 'rentFactory' ? T.labels.rentOf(formatW(rules.factories[f].rentPerYearFen)) : T.labels.buyOf(formatW(rules.factories[f].buyPriceFen))} · ${T.labels.slots(rules.factories[f].lineCapacity)}`,
        }))}
        onChange={setType}
      />
      <button
        disabled={type === ''}
        onClick={() => {
          if (type === '') return;
          add({ type: mode, factory: type }, `${mode === 'rentFactory' ? T.actions.rentFactory : T.actions.buyFactory} ${FACTORY_NAMES[type]}`);
        }}
      >
        {T.wizard.add}
      </button>
    </div>
  );
};

const LinePanel: Panel = ({ seat, rules, add }) => {
  const [mode, setMode] = useState<'buildLine' | 'changeoverLine' | 'sellLine'>('buildLine');
  const [lineType, setLineType] = useState<LineTypeId | ''>('');
  const [product, setProduct] = useState<ProductId | ''>('');
  const [lineId, setLineId] = useState<number | ''>('');

  const lineLabel = (id: number): string => {
    const l = seat.lines.find((x) => x.id === id);
    if (l === undefined) return `#${id}`;
    const tag = l.product === null ? T.panels.noProduct : PRODUCT_NAMES[l.product];
    const state = l.built ? T.panels.built : T.panels.installProgress(l.installPaidPhases, l.installTotalPhases);
    return `#${l.id} ${LINE_NAMES[l.type]} · ${tag} · ${state}`;
  };
  const unbuilt = seat.lines.filter((l) => !l.built);

  return (
    <div className="stack">
      <div className="row">
        <Select
          label={T.fields.choose}
          value={mode}
          options={[
            { value: 'buildLine' as const, label: T.actions.buildLine ?? '' },
            { value: 'changeoverLine' as const, label: T.actions.changeoverLine ?? '' },
            { value: 'sellLine' as const, label: T.actions.sellLine ?? '' },
          ]}
          onChange={setMode}
        />
      </div>

      {mode === 'buildLine' && (
        <div className="stack">
          {unbuilt.length > 0 && (
            <p className="note">
              {T.panels.continueInstallHint} {unbuilt.map((l) => lineLabel(l.id)).join('、')}
            </p>
          )}
          <div className="row">
            <Select
              label={T.fields.lineId}
              value={lineId}
              options={unbuilt.map((l) => ({ value: l.id, label: lineLabel(l.id) }))}
              onChange={setLineId}
            />
            <Select
              label={T.fields.lineType}
              value={lineType}
              options={LINE_TYPES.map((t) => ({
                value: t,
                label: `${LINE_NAMES[t]} · ${formatW(rules.lines[t].purchaseCostFen)}W · ${T.labels.installOf(rules.lines[t].installTotalPhases)} · ${T.labels.batchOf(rules.lines[t].productionQuarters)}`,
              }))}
              onChange={setLineType}
            />
            <Select
              label={T.fields.product}
              value={product}
              options={PRODUCTS.map((p) => ({ value: p, label: PRODUCT_NAMES[p] }))}
              onChange={setProduct}
            />
            <button
              disabled={lineId === '' && lineType === ''}
              onClick={() => {
                const a: Omit<Action, 'seatId' | 'step'> = {
                  type: 'buildLine',
                  ...(lineId === '' ? {} : { lineId }),
                  ...(lineType === '' ? {} : { lineType }),
                  ...(product === '' ? {} : { product }),
                };
                add(a, lineId === '' ? `${T.actions.buildLine} ${lineType === '' ? '' : LINE_NAMES[lineType]}` : `${T.actions.buildLine} ${lineLabel(lineId)}`);
              }}
            >
              {T.wizard.add}
            </button>
          </div>
        </div>
      )}

      {mode === 'changeoverLine' && (
        <div className="row">
          <Select
            label={T.fields.lineId}
            value={lineId}
            options={seat.lines.map((l) => ({ value: l.id, label: lineLabel(l.id) }))}
            onChange={setLineId}
          />
          <Select
            label={T.fields.to}
            value={product}
            options={PRODUCTS.map((p) => ({ value: p, label: PRODUCT_NAMES[p] }))}
            onChange={setProduct}
          />
          <button
            disabled={lineId === '' || product === ''}
            onClick={() => {
              if (lineId === '' || product === '') return;
              add({ type: 'changeoverLine', lineId, to: product }, `${T.actions.changeoverLine} ${lineLabel(lineId)} → ${PRODUCT_NAMES[product]}`);
            }}
          >
            {T.wizard.add}
          </button>
        </div>
      )}

      {mode === 'sellLine' && (
        <div className="row">
          <Select
            label={T.fields.lineId}
            value={lineId}
            options={seat.lines.map((l) => ({ value: l.id, label: lineLabel(l.id) }))}
            onChange={setLineId}
          />
          <button
            disabled={lineId === ''}
            onClick={() => {
              if (lineId === '') return;
              add({ type: 'sellLine', lineId }, `${T.actions.sellLine} ${lineLabel(lineId)}`);
            }}
          >
            {T.wizard.add}
          </button>
        </div>
      )}
    </div>
  );
};

// ============================================================================
// 生产
// ============================================================================

const EmergencyPurchasePanel: Panel = ({ rules, add }) => {
  const [material, setMaterial] = useState<MaterialId | ''>('');
  const [qty, setQty] = useState(1);
  return (
    <div className="stack">
      <p className="hint">{T.steps.anytimeHint}</p>
      <div className="row">
        <Select
          label={T.fields.material}
          value={material}
          options={MATERIALS.map((m) => ({
            value: m,
            label: `${MATERIAL_NAMES[m]} · ${T.labels.surcharged(formatW(rules.materials[m].unitPriceFen * rules.emergencyPurchase.priceMultiplier))}`,
          }))}
          onChange={setMaterial}
        />
        <NumberInput label={T.fields.qty} value={qty} onChange={setQty} />
        <button
          disabled={material === ''}
          onClick={() => {
            if (material === '') return;
            add({ type: 'emergencyPurchase', material, qty }, `${T.actions.emergencyPurchase} ${MATERIAL_NAMES[material]} × ${qty}`);
          }}
        >
          {T.wizard.add}
        </button>
      </div>
    </div>
  );
};

const StartProductionPanel: Panel = ({ seat, add }) => {
  const [lineId, setLineId] = useState<number | ''>('');
  const [product, setProduct] = useState<ProductId | ''>('');
  const idle = seat.lines.filter((l) => l.built && l.inProgress === null);
  if (idle.length === 0) return Empty(T.panels.noTarget);
  return (
    <div className="row">
      <Select
        label={T.fields.lineId}
        value={lineId}
        options={idle.map((l) => ({
          value: l.id,
          label: `#${l.id} ${LINE_NAMES[l.type]} · ${l.product === null ? T.panels.noProduct : PRODUCT_NAMES[l.product]}`,
        }))}
        onChange={setLineId}
      />
      <Select
        label={T.fields.product}
        value={product}
        options={PRODUCTS.map((p) => ({ value: p, label: PRODUCT_NAMES[p] }))}
        onChange={setProduct}
      />
      <button
        disabled={lineId === ''}
        onClick={() => {
          if (lineId === '') return;
          const line = idle.find((l) => l.id === lineId);
          add(
            { type: 'startProduction', lineId, units: 1, ...(product === '' ? {} : { product }) },
            `${T.actions.startProduction} #${lineId} ${line?.product ?? product}`,
          );
        }}
      >
        {T.wizard.add}
      </button>
    </div>
  );
};

// ============================================================================
// 交付与回款
// ============================================================================

const DeliverOrderPanel: Panel = ({ seat, add }) => {
  const open = seat.orders.filter((o) => o.deliveredQuarter === 0 && !o.defaulted);
  if (open.length === 0) return Empty(T.panels.noTarget);
  return (
    <table className="compact">
      <thead>
        <tr>
          <th>{T.fields.market}</th>
          <th>{T.fields.product}</th>
          <th className="money">{T.fields.qty}</th>
          <th className="money">{T.panels.totalPrice}</th>
          <th>{T.panels.dueQuarter(0).slice(0, 2)}</th>
          <th>{T.fields.choose}</th>
        </tr>
      </thead>
      <tbody>
        {open.map((o) => {
          const have = seat.finishedGoods[o.product];
          const canDeliver = have >= o.qty && (o.isoRequired === null || seat.isoQualified.includes(o.isoRequired));
          return (
            <tr key={o.id}>
              <td>{MARKET_NAMES[o.market]}</td>
              <td>
                {PRODUCT_NAMES[o.product]}
                {o.isoRequired !== null && <span className="badge bad">{T.panels.isoRequired(ISO_NAMES[o.isoRequired])}</span>}
              </td>
              <td className="money">
                {o.qty} / {have}
              </td>
              <td className="money">
                <Money fen={o.totalPriceFen} />
              </td>
              <td>
                {T.panels.dueQuarter(o.deliveryDeadlineQuarter)} · {T.panels.paymentTerm(o.paymentTermQuarters)}
              </td>
              <td>
                <button
                  className={canDeliver ? 'small primary' : 'small'}
                  onClick={() => add({ type: 'deliverOrder', orderId: o.id }, `${T.actions.deliverOrder} #${o.id} ${MARKET_NAMES[o.market]}${PRODUCT_NAMES[o.product]}×${o.qty}`)}
                >
                  {canDeliver ? T.panels.deliverable : T.panels.notDeliverable}
                </button>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
};

// ============================================================================
// 投资与费用
// ============================================================================

const RnDPanel: Panel = ({ seat, rules, add }) => {
  const [product, setProduct] = useState<ProductId | ''>('');
  return (
    <div className="stack">
      <div className="row">
        {PRODUCTS.map((p) => (
          <span key={p} className="badge">
            {PRODUCT_NAMES[p]} {seat.rndPhases[p]} / {rules.products[p].devQuarters}
            {seat.licenses.includes(p) ? ' ✓' : ''}
          </span>
        ))}
      </div>
      <div className="row">
        <Select
          label={T.fields.product}
          value={product}
          options={PRODUCTS.map((p) => ({
            value: p,
            label: `${PRODUCT_NAMES[p]} · ${formatW(rules.products[p].devCostPerQuarterFen)}${T.units.perPhase} · ${T.labels.totalPhases(rules.products[p].devQuarters)}`,
          }))}
          onChange={setProduct}
        />
        <button
          disabled={product === ''}
          onClick={() => {
            if (product === '') return;
            add({ type: 'investRnD', product }, `${T.actions.investRnD} ${PRODUCT_NAMES[product]}`);
          }}
        >
          {T.wizard.add}
        </button>
      </div>
    </div>
  );
};

const DisposeFactoryPanel: Panel = ({ seat, add }) => {
  const [factoryId, setFactoryId] = useState<number | ''>('');
  if (seat.factories.length === 0) return Empty(T.panels.noTarget);
  return (
    <div className="row">
      <Select
        label={T.fields.factoryId}
        value={factoryId}
        options={seat.factories.map((f) => ({
          value: f.id,
          label: `#${f.id} ${FACTORY_NAMES[f.type]} · ${f.owned ? T.labels.owned : T.labels.rented}`,
        }))}
        onChange={setFactoryId}
      />
      <button
        disabled={factoryId === ''}
        onClick={() => {
          if (factoryId === '') return;
          add({ type: 'disposeFactory', factoryId }, `${T.actions.disposeFactory} #${factoryId}`);
        }}
      >
        {T.wizard.add}
      </button>
    </div>
  );
};

const MarketIsoPanel: Panel = ({ seat, rules, add }) => {
  const [market, setMarket] = useState<MarketId | ''>('');
  const [iso, setIso] = useState<IsoId | ''>('');
  return (
    <div className="stack">
      <p className="hint">
        {MARKETS.map((m) => `${MARKET_NAMES[m]} ${seat.marketPhases[m]}/${rules.markets[m].phasesRequired}`).join(' · ')}
      </p>
      <div className="row">
        <Select
          label={T.fields.market}
          value={market}
          options={MARKETS.filter((m) => !seat.marketAccess.includes(m)).map((m) => ({
            value: m,
            label: `${MARKET_NAMES[m]} · ${formatW(rules.marketDevelopment.costPerPhaseFen)}${T.units.perPhase} · ${T.labels.totalPhases(rules.markets[m].phasesRequired)}`,
          }))}
          onChange={setMarket}
        />
        <button
          disabled={market === ''}
          onClick={() => {
            if (market === '') return;
            add({ type: 'developMarket', market }, `${T.actions.developMarket} ${MARKET_NAMES[market]}`);
          }}
        >
          {T.wizard.add}
        </button>
      </div>
      <div className="row">
        <Select
          label={T.fields.iso}
          value={iso}
          options={ISOS.filter((i) => !seat.isoQualified.includes(i)).map((i) => ({
            value: i,
            label: `${ISO_NAMES[i]} · ${formatW(rules.iso.costPerPhaseFen)}${T.units.perPhase} · ${T.labels.totalPhases(rules.iso.phasesRequired[i])}`,
          }))}
          onChange={setIso}
        />
        <button
          disabled={iso === ''}
          onClick={() => {
            if (iso === '') return;
            add({ type: 'investISO', iso }, `${T.actions.investISO} ${ISO_NAMES[iso]}`);
          }}
        >
          {T.wizard.add}
        </button>
      </div>
    </div>
  );
};

// ============================================================================
// 对账（三条应急抽屉）
// ============================================================================

const SellInventoryPanel: Panel = ({ seat, add }) => {
  const [what, setWhat] = useState<string>('');
  const [qty, setQty] = useState(1);
  const options = [
    ...MATERIALS.filter((m) => seat.materials[m] > 0).map((m) => ({ value: `R:${m}`, label: `${MATERIAL_NAMES[m]} × ${seat.materials[m]}` })),
    ...PRODUCTS.filter((p) => seat.finishedGoods[p] > 0).map((p) => ({ value: `P:${p}`, label: `${PRODUCT_NAMES[p]} × ${seat.finishedGoods[p]}` })),
  ];
  if (options.length === 0) return Empty(T.panels.noTarget);
  return (
    <div className="stack">
      <p className="hint">{T.steps.anytimeHint}</p>
      <div className="row">
        <Select label={T.fields.choose} value={what} options={options} onChange={setWhat} />
        <NumberInput label={T.fields.qty} value={qty} onChange={setQty} />
        <button
          disabled={what === ''}
          onClick={() => {
            const [kind, id] = what.split(':');
            if (kind === undefined || id === undefined) return;
            const a: Omit<Action, 'seatId' | 'step'> =
              kind === 'R'
                ? { type: 'sellInventory', material: id as MaterialId, qty }
                : { type: 'sellInventory', product: id as ProductId, qty };
            add(a, `${T.actions.sellInventory} ${id} × ${qty}`);
          }}
        >
          {T.wizard.add}
        </button>
      </div>
    </div>
  );
};

const DiscountFactoryPanel: Panel = ({ seat, add }) => {
  const [factoryId, setFactoryId] = useState<number | ''>('');
  const owned = seat.factories.filter((f) => f.owned);
  if (owned.length === 0) return Empty(T.panels.noTarget);
  return (
    <div className="stack">
      <p className="hint">{T.steps.anytimeHint}</p>
      <div className="row">
        <Select
          label={T.fields.factoryId}
          value={factoryId}
          options={owned.map((f) => ({ value: f.id, label: `#${f.id} ${FACTORY_NAMES[f.type]}` }))}
          onChange={setFactoryId}
        />
        <button
          disabled={factoryId === ''}
          onClick={() => {
            if (factoryId === '') return;
            add({ type: 'discountFactory', factoryId }, `${T.actions.discountFactory} #${factoryId}`);
          }}
        >
          {T.wizard.add}
        </button>
      </div>
    </div>
  );
};

const DiscountReceivablePanel: Panel = ({ seat, add }) => {
  const [faceFen, setFace] = useState<number | null>(null);
  const total = seat.receivablesFen.reduce((a, b) => a + b, 0);
  return (
    <div className="stack">
      <p className="hint">{T.steps.anytimeHint}</p>
      <p className="hint">
        {seat.receivablesFen.map((v, i) => `${T.panels.receivableAging(i + 1)} ${formatW(v)}W`).join(' · ')} ·{' '}
        {T.common.total} {formatW(total)}W
      </p>
      <div className="row">
        <label>
          {T.fields.faceValue}
          <MoneyInput valueFen={faceFen} onChange={setFace} ariaLabel={T.fields.faceValue} />
        </label>
        <button
          disabled={faceFen === null || faceFen <= 0}
          onClick={() => {
            if (faceFen === null) return;
            add({ type: 'discountReceivable', faceValue: Math.trunc(faceFen / FEN_PER_W) }, `${T.actions.discountReceivable} ${formatW(faceFen)}W`);
          }}
        >
          {T.wizard.add}
        </button>
      </div>
    </div>
  );
};

// ============================================================================
// 派发表 —— 唯一登记处
// ============================================================================

/**
 * (阶段, 步号) → 面板。key 形如 'quarter:8'。
 *
 * 类型写成 `{ [K in PanelKey]: Panel }` 而不是 `Record<string, Panel>` ——
 * 这样多一个 key 或少一个 key **都是编译期错误**，登记表与实现不会各说各话。
 */
export const PANELS: { readonly [K in PanelKey]: Panel } = {
  'yearStart:8': LongLoanPanel,

  'quarter:3': ShortLoanPanel,
  'quarter:4': ReceiveMaterialPanel,
  'quarter:5': OrderMaterialPanel,
  'quarter:6': FactoryPanel,
  'quarter:8': LinePanel,
  'quarter:9': EmergencyPurchasePanel,
  'quarter:10': StartProductionPanel,
  'quarter:12': DeliverOrderPanel,
  'quarter:13': RnDPanel,
  'quarter:14': DisposeFactoryPanel,
  'quarter:15': MarketIsoPanel,
  'quarter:17': SellInventoryPanel,
  'quarter:18': DiscountFactoryPanel,
  'quarter:19': DiscountReceivablePanel,
};

export function panelFor(phase: string, step: number): Panel | null {
  const key = `${phase}:${step}`;
  return (PANELS as Readonly<Record<string, Panel>>)[key] ?? null;
}
