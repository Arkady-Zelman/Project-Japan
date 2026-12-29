/**
 * The asset map's estimate formulas as TeX, and what each symbol means.
 *
 * They follow `apps/worker/assetmap/estimate.py` and `snapshot.py`; keep the
 * two in step. Constants carry their value in the definition, so a changed
 * constant there is a changed line here.
 *
 * Symbols are written with `v(key)`, which tags them so `<Equation>` can show
 * the definition on hover. One symbol means one thing in every formula.
 */

import type { Language } from "@/lib/i18n/dictionary";

import type { AssetKind } from "./types";

type Text = Record<Language, string>;
type Variable = {
  tex: string;
  name: Text;
  /** Unit, or the value for a constant. */
  unit?: Text;
  def: Text;
};

const same = (x: string): Text => ({ en: x, ja: x });

export const VARIABLES = {
  P: {
    tex: "P_i",
    name: { en: "Estimated plant output", ja: "発電所の推定出力" },
    unit: same("MW"),
    def: {
      en: "Output shown for plant i. Negative means a pumped-storage plant is pumping.",
      ja: "発電所 i に表示する出力。負の値は揚水運転を表します。",
    },
  },
  w: {
    tex: "w_i",
    name: { en: "Plant weight", ja: "発電所の重み" },
    unit: same("MW"),
    def: {
      en: "Available capacity Aᵢ for a plant on HJKS, registry capacity Kᵢ for any other operating plant.",
      ja: "HJKS 掲載の発電所では利用可能容量 Aᵢ、その他の運転中の発電所では登録容量 Kᵢ。",
    },
  },
  wj: {
    tex: "w_j",
    name: { en: "Weight of each plant", ja: "各発電所の重み" },
    unit: same("MW"),
    def: {
      en: "The same weight as wᵢ, taken for every plant j in the sum.",
      ja: "合計の対象となる各発電所 j の重み（wᵢ と同じ定義）。",
    },
  },
  j: {
    tex: "j",
    name: { en: "Plant index", ja: "発電所の添字" },
    def: {
      en: "Runs over every plant in the area that shares this fuel.",
      ja: "エリア内でこの電源を分け合うすべての発電所を表します。",
    },
  },
  W: {
    tex: "W",
    name: { en: "Total weight", ja: "重みの合計" },
    unit: same("MW"),
    def: {
      en: "Sum of the weights of all plants in the area that share this fuel.",
      ja: "エリア内でこの電源を分け合うすべての発電所の重みの合計。",
    },
  },
  A: {
    tex: "A_i",
    name: { en: "Available capacity", ja: "利用可能容量" },
    unit: same("MW"),
    def: {
      en: "Capacity of plant i that is not stopped or derated on HJKS.",
      ja: "発電所 i の容量のうち、HJKS で停止・出力低下となっていない分。",
    },
  },
  K: {
    tex: "K_i",
    name: { en: "Registry capacity", ja: "登録容量" },
    unit: same("MW"),
    def: {
      en: "Operating capacity of plant i in Global Energy Monitor's registry.",
      ja: "Global Energy Monitor の登録データにある発電所 i の運転中容量。",
    },
  },
  C: {
    tex: "C_u",
    name: { en: "Unit capacity", ja: "ユニット容量" },
    unit: same("MW"),
    def: { en: "Capacity of unit u, from HJKS.", ja: "HJKS に掲載されたユニット u の容量。" },
  },
  D: {
    tex: "D_u",
    name: { en: "Capacity out", ja: "停止・低下容量" },
    unit: same("MW"),
    def: {
      en: "Capacity of unit u lost to a stop or derate now in effect. Taken as 0 when a derate is published without an amount.",
      ja: "現在有効な停止・出力低下によるユニット u の減少分。低下量が公表されていない場合は 0 とします。",
    },
  },
  u: {
    tex: "u",
    name: { en: "Unit index", ja: "ユニットの添字" },
    def: { en: "Runs over every HJKS unit of plant i.", ja: "発電所 i のすべての HJKS ユニットを表します。" },
  },
  XT: {
    tex: "X_T",
    name: { en: "Area output now", ja: "エリアの現在出力" },
    unit: same("MW"),
    def: {
      en: "The grid operator's reported output of this fuel for the whole area, at its latest half-hour T. For pumped storage, negative means pumping.",
      ja: "送配電事業者が公表した、最新の30分コマ T におけるエリア全体のこの電源の出力。揚水では負の値が揚水運転を表します。",
    },
  },
  Xt: {
    tex: "X_t",
    name: { en: "Area output in a half-hour", ja: "各30分コマのエリア出力" },
    unit: same("MW"),
    def: {
      en: "The area's reported output of this fuel in half-hour t. For pumped storage and batteries, negative means pumping or charging.",
      ja: "30分コマ t におけるエリアのこの電源の公表出力。揚水・蓄電池では負の値が揚水・充電を表します。",
    },
  },
  T: {
    tex: "T",
    name: { en: "Latest half-hour", ja: "最新の30分コマ" },
    def: {
      en: "The most recent half-hour the area's grid operator has reported.",
      ja: "エリアの送配電事業者が公表した直近の30分コマ。",
    },
  },
  t: {
    tex: "t",
    name: { en: "Half-hour index", ja: "30分コマの添字" },
    def: {
      en: "Runs over the reported half-hours in the window: the 14 days up to T, or fewer if less data is available.",
      ja: "対象期間（T までの14日間、データが少ない場合はその範囲）の各30分コマを表します。",
    },
  },
  F: {
    tex: "F",
    name: { en: "Recent fleet peak", ja: "直近のピーク出力" },
    unit: same("MW"),
    def: {
      en: "The area's highest reported output of this fuel over the last 14 days. Stands in for the size of the whole fleet, including plants the registry lacks.",
      ja: "直近14日間におけるエリアのこの電源の最大公表出力。登録データにない発電所も含めた設備全体の規模の代わりに用います。",
    },
  },
  phi: {
    tex: "\\varphi",
    name: { en: "Fill level", ja: "貯蔵率" },
    unit: { en: "share, 0 to 1", ja: "0〜1 の割合" },
    def: {
      en: "Where stored energy sits between its lowest and highest point in the window. 0 is the lowest, 1 the highest.",
      ja: "対象期間の最低値と最高値の間で、蓄えられたエネルギーがどの位置にあるか。0 が最低、1 が最高です。",
    },
  },
  ET: {
    tex: "E_T",
    name: { en: "Stored energy now", ja: "現在の貯蔵エネルギー" },
    unit: same("MWh"),
    def: {
      en: "Modelled stored energy at the end of the latest half-hour T, relative to the start of the window.",
      ja: "最新の30分コマ T の終わりにおける貯蔵エネルギーのモデル値（期間の開始時点を基準）。",
    },
  },
  Et: {
    tex: "E_t",
    name: { en: "Stored energy", ja: "貯蔵エネルギー" },
    unit: same("MWh"),
    def: {
      en: "Modelled stored energy at the end of half-hour t. It starts from E₀ = 0, because the true starting level is unknown.",
      ja: "30分コマ t の終わりにおける貯蔵エネルギーのモデル値。実際の開始時点の量は不明なため、E₀ = 0 から始めます。",
    },
  },
  Eprev: {
    tex: "E_{t-1}",
    name: { en: "Stored energy one step earlier", ja: "一つ前の貯蔵エネルギー" },
    unit: same("MWh"),
    def: {
      en: "Modelled stored energy at the end of the previous reported half-hour.",
      ja: "一つ前の公表済み30分コマの終わりにおける貯蔵エネルギーのモデル値。",
    },
  },
  dt: {
    tex: "\\Delta",
    name: { en: "Length of a half-hour", ja: "コマの長さ" },
    unit: same("0.5 h"),
    def: { en: "Turns MW into MWh.", ja: "MW を MWh に換算します。" },
  },
  eta: {
    tex: "\\eta",
    name: { en: "Round-trip efficiency", ja: "充放電効率" },
    unit: { en: "0.70 pumped storage, 0.85 batteries", ja: "揚水 0.70、蓄電池 0.85" },
    def: {
      en: "Share of the energy put in that can be taken out again. An assumption, applied when pumping or charging.",
      ja: "投入したエネルギーのうち取り出せる割合。仮定値で、揚水・充電時に適用します。",
    },
  },
  B: {
    tex: "B_a",
    name: { en: "Area LNG burn", ja: "エリアの LNG 消費量" },
    unit: same("t/h"),
    def: { en: "LNG burnt for power in area a.", ja: "エリア a で発電のために消費される LNG。" },
  },
  eps: {
    tex: "\\varepsilon",
    name: { en: "LNG per MWh", ja: "MWh あたりの LNG" },
    unit: same("0.14 t/MWh"),
    def: {
      en: "LNG needed for 1 MWh of electricity. An assumption: about 7.2 GJ of fuel at 50% efficiency, and 52–55 GJ per tonne of LNG.",
      ja: "1 MWh の発電に必要な LNG。仮定値で、発電効率 50% で約 7.2 GJ の燃料、LNG 1 トンあたり 52〜55 GJ に基づきます。",
    },
  },
  XL: {
    tex: "X^{\\mathrm{LNG}}_T",
    name: { en: "LNG-fired output now", ja: "LNG 火力の現在出力" },
    unit: same("MW"),
    def: {
      en: "The grid operator's reported LNG-fired output for area a, at its latest half-hour T.",
      ja: "送配電事業者が公表した、最新の30分コマ T におけるエリア a の LNG 火力の出力。",
    },
  },
  S: {
    tex: "S_k",
    name: { en: "Terminal send-out", ja: "基地の送出量" },
    unit: same("t/h"),
    def: {
      en: "LNG sent out for power generation by terminal k. City gas is not included.",
      ja: "基地 k から発電用に送出される LNG。都市ガス向けは含みません。",
    },
  },
  G: {
    tex: "G_k",
    name: { en: "Terminal capacity", ja: "基地の気化能力" },
    unit: { en: "Mt per year", ja: "百万トン/年" },
    def: { en: "Regasification capacity of terminal k, from the registry.", ja: "登録データにある基地 k の気化能力。" },
  },
  Gm: {
    tex: "G_m",
    name: { en: "Capacity of each terminal", ja: "各基地の気化能力" },
    unit: { en: "Mt per year", ja: "百万トン/年" },
    def: {
      en: "Regasification capacity of every terminal m in the sum.",
      ja: "合計の対象となる各基地 m の気化能力。",
    },
  },
  m: {
    tex: "m",
    name: { en: "Terminal index", ja: "基地の添字" },
    def: {
      en: "Runs over the operating terminals in area a with a known capacity.",
      ja: "エリア a にある、能力が判明している運転中の基地を表します。",
    },
  },
  N: {
    tex: "N",
    name: { en: "National LNG burn", ja: "全国の LNG 消費量" },
    unit: same("t/h"),
    def: { en: "Sum of the burn of every area with data.", ja: "データのある全エリアの消費量の合計。" },
  },
  a: {
    tex: "a",
    name: { en: "Area index", ja: "エリアの添字" },
    def: { en: "Runs over the grid areas with data.", ja: "データのある各エリアを表します。" },
  },
  Q: {
    tex: "Q",
    name: { en: "Implied arrivals", ja: "推定受入量" },
    unit: { en: "t per week", ja: "t/週" },
    def: {
      en: "LNG that must have arrived in a week to explain the change in stock.",
      ja: "在庫の変化を説明するために一週間で受け入れたはずの LNG。",
    },
  },
  Ln: {
    tex: "L_n",
    name: { en: "Latest LNG stock", ja: "最新の LNG 在庫" },
    unit: same("t"),
    def: {
      en: "Stock held by the large power utilities in the latest week n that METI published.",
      ja: "経済産業省が公表した最新の週 n における大手電力会社の在庫。",
    },
  },
  Lprev: {
    tex: "L_{n-1}",
    name: { en: "Previous LNG stock", ja: "前回の LNG 在庫" },
    unit: same("t"),
    def: {
      en: "The same stock in the week published before that.",
      ja: "その一つ前に公表された週の在庫。",
    },
  },
  H: {
    tex: "H",
    name: { en: "Hours in a week", ja: "一週間の時間数" },
    unit: same("168 h"),
    def: {
      en: "Turns the hourly burn into a weekly one, assuming the current rate holds all week.",
      ja: "現在の消費量が一週間続くと仮定し、時間あたりの量を週あたりに換算します。",
    },
  },
} satisfies Record<string, Variable>;

export type VarKey = keyof typeof VARIABLES;

/** A symbol tagged with its key, so its definition can be shown on hover. */
export const v = (key: VarKey) => `\\htmlData{var=${key}}{${VARIABLES[key].tex}}`;

const FLOORED = `\\max(0,\\,${v("XT")})`;

export const FORMULAS = {
  available: `${v("A")} = \\sum_{${v("u")}} \\left(${v("C")} - ${v("D")}\\right)`,
  weightDisclosed: `${v("w")} = ${v("A")}`,
  weightOther: `${v("w")} = ${v("K")}`,
  totalWeight: `${v("W")} = \\sum_{${v("j")}} ${v("wj")}`,
  /** Nuclear, LNG, coal, oil: the registry holds the whole fleet. */
  output: `${v("P")} = ${v("w")} \\cdot \\min\\!\\left(1,\\ \\frac{${FLOORED}}{${v("W")}}\\right)`,
  /** Pumped storage: keeps the sign. */
  outputPumped: `${v("P")} = ${v("w")} \\cdot \\max\\!\\left(-1,\\ \\min\\!\\left(1,\\ \\frac{${v("XT")}}{${v("W")}}\\right)\\right)`,
  /** Solar, wind, hydro, geothermal, biomass: the registry holds part of the fleet. */
  outputPartial: `${v("P")} = ${v("w")} \\cdot \\min\\!\\left(1,\\ \\frac{${FLOORED}}{\\max(${v("W")},\\,${v("F")})}\\right)`,
  fleetPeak: `${v("F")} = \\max\\!\\left(0,\\ \\max_{${v("t")} \\le ${v("T")}} ${v("Xt")}\\right)`,
  storedEnergy: `${v("Et")} = ${v("Eprev")} + ${v("dt")}\\left[\\,${v("eta")}\\max(0,-${v("Xt")}) - \\max(0,${v("Xt")})\\right]`,
  fill: `${v("phi")} = \\frac{${v("ET")} - \\min_{${v("t")}} ${v("Et")}}{\\max_{${v("t")}} ${v("Et")} - \\min_{${v("t")}} ${v("Et")}}`,
  lngBurn: `${v("B")} = ${v("eps")} \\cdot \\max(0,\\,${v("XL")})`,
  sendout: `${v("S")} = ${v("B")} \\cdot \\frac{${v("G")}}{\\sum_{${v("m")}} ${v("Gm")}}`,
  nationalBurn: `${v("N")} = \\sum_{${v("a")}} ${v("B")}`,
  arrivals: `${v("Q")} = \\left(${v("Ln")} - ${v("Lprev")}\\right) + ${v("H")} \\cdot ${v("N")}`,
} as const;

export type FormulaKey = keyof typeof FORMULAS;

const PARTIAL_COVERAGE: ReadonlySet<AssetKind> = new Set<AssetKind>([
  "hydro",
  "geothermal",
  "biomass",
  "solar",
  "wind_onshore",
  "wind_offshore",
]);

/** The output formula the worker applies to this kind of plant. */
export function outputFormula(kind: AssetKind): FormulaKey {
  if (kind === "pumped_hydro") return "outputPumped";
  return PARTIAL_COVERAGE.has(kind) ? "outputPartial" : "output";
}
