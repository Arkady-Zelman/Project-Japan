"use client";

/**
 * How the asset map's values are produced, shown under the map on the Assets
 * tab. The text follows the worker code: `apps/worker/assetmap/estimate.py`
 * (allocation, storage fill, LNG) and `snapshot.py` (sources, HJKS state,
 * areas). Keep the two in step: a changed constant there is a changed sentence
 * here. The formulas and their symbols live in `lib/assetmap/formulas.ts`.
 */

import type { ReactNode } from "react";

import { useLanguage } from "@/lib/i18n/LanguageProvider";
import type { FormulaKey } from "@/lib/assetmap/formulas";
import type { Language } from "@/lib/i18n/dictionary";

import { Equation, Sym } from "./Equation";

type Block = {
  title: string;
  body: ReactNode;
  formulas?: { f: FormulaKey; caption?: string }[];
  /** Text after the formulas. */
  notes?: ReactNode;
};
type Copy = { heading: string; intro: ReactNode; hint: string; blocks: Block[] };

const COPY: Record<Language, Copy> = {
  en: {
    heading: "How the values are estimated",
    intro: (
      <>
        Each figure on the map carries one of three labels. <b>Reported</b>: published for that
        asset by its operator or the exchange. <b>Est., area output shared pro rata</b>: an
        area total split across plants. <b>Est., modelled</b>: computed from stated
        assumptions. No public source gives live output for each plant in Japan, so most plant
        outputs are estimates. A value that cannot be worked out is left blank, never filled
        with zero or a guess.
      </>
    ),
    hint: "Hover over any orange symbol in a formula to see what it stands for. On a touch screen, tap it.",
    blocks: [
      {
        title: "Sources",
        body: (
          <>
            Plant locations and capacities come from Global Energy Monitor&rsquo;s Global
            Integrated Power Tracker (CC BY 4.0), grouped into one asset per site and kind.
            Unit states come from JEPX&rsquo;s power plant disclosure system (HJKS). Output by
            fuel for each area comes from the grid operators&rsquo; half-hourly supply-demand
            files (エリア需給実績). LNG stock comes from METI&rsquo;s weekly report. The map
            refreshes every 30 minutes, and each area shows the time of its latest half-hour.
          </>
        ),
      },
      {
        title: "Plant state and available capacity (reported)",
        body: (
          <>
            A stop or derate on HJKS counts as in effect when it has started and its expected
            return date is empty or later than today. Only the latest revision of each record
            is used. Available capacity is each unit&rsquo;s capacity minus its stops and
            derates, added up over the plant.
          </>
        ),
        formulas: [{ f: "available" }],
        notes: (
          <>
            A derate published without an amount counts the unit in full, so that figure is an
            upper bound.
          </>
        ),
      },
      {
        title: "Plant output (est., area output shared pro rata)",
        body: (
          <>
            An area&rsquo;s reported output for a fuel at its latest half-hour is shared across
            that area&rsquo;s plants of the matching kind, in proportion to their weight.
          </>
        ),
        formulas: [
          { f: "weightDisclosed", caption: "Weight, plants on HJKS" },
          { f: "weightOther", caption: "Weight, other operating plants" },
          { f: "totalWeight", caption: "Total weight" },
          { f: "output", caption: "Output: nuclear, LNG, coal and oil" },
          { f: "outputPumped", caption: "Output: pumped storage, negative when pumping" },
        ],
        notes: (
          <>
            No plant goes above its own weight, and anything left over stays unattributed.
            Only pumped storage can go below zero, so night-time station load on solar shows
            as 0. 火力(その他) (by-product gas and similar) and batteries get no output
            estimate.
          </>
        ),
      },
      {
        title: "Fleets the registry only partly covers",
        body: (
          <>
            Plants under 100 MW do not have to publish on HJKS, and the registry lists
            utility-scale plants only, so small plants and rooftop solar are missing. For
            solar, wind, hydro, geothermal and biomass, the area&rsquo;s recent peak output{" "}
            <Sym k="F" lang="en" /> therefore sets a minimum size for the fleet.
          </>
        ),
        formulas: [
          { f: "fleetPeak", caption: "Recent peak" },
          { f: "outputPartial", caption: "Output: solar, wind, hydro, geothermal and biomass" },
        ],
        notes: (
          <>
            Each listed plant is then shown running at the fleet&rsquo;s current output as a
            share of its recent peak, instead of at full capacity, and the output of unlisted
            plants stays unattributed. At the moment of the peak this still overstates a plant,
            because a fleet&rsquo;s peak is below its capacity.
          </>
        ),
      },
      {
        title: "Storage fill (est., modelled)",
        body: (
          <>
            Stored energy is built up from the area&rsquo;s signed pumped-storage series (揚水)
            over the last 14 days at most. It rises when the area pumps and falls when it
            generates. Fill is where it now sits within its range over that window. Batteries
            (蓄電池) are worked out the same way with a different efficiency.
          </>
        ),
        formulas: [
          { f: "storedEnergy", caption: "Stored energy" },
          { f: "fill", caption: "Fill" },
        ],
        notes: (
          <>
            Every pumped-hydro plant in an area shows the area&rsquo;s fill. This is the
            position within the recent cycle, not a reservoir level: the window starts from an
            unknown level, real losses differ by plant, and river inflow and spill are ignored.
          </>
        ),
      },
      {
        title: "LNG (est., modelled and shared pro rata)",
        body: (
          <>
            LNG burn follows from the area&rsquo;s reported LNG-fired output. Each area&rsquo;s
            burn is shared over its operating terminals in proportion to regasification
            capacity.
          </>
        ),
        formulas: [
          { f: "lngBurn", caption: "Burn in an area" },
          { f: "sendout", caption: "Send-out from a terminal in that area" },
          { f: "nationalBurn", caption: "National burn" },
          { f: "arrivals", caption: "Implied arrivals" },
        ],
        notes: (
          <>
            Burn is a rate at the latest half-hour, not a weekly average, and send-out leaves
            out city gas. METI&rsquo;s stock covers the large power utilities only, so arrivals
            are a rough indication.
          </>
        ),
      },
      {
        title: "Which area a plant belongs to",
        body: (
          <>
            HJKS plants are matched to registry sites by normalised Japanese name, compatible
            kind and, where possible, area, and take the area HJKS gives them. Other plants
            take the area of their prefecture, which is approximate at the borders: Shizuoka
            is split between Tokyo and Chubu but is mapped to Tokyo. HJKS units that match
            no site have no coordinates, so they are not drawn; the map&rsquo;s information
            panel lists them under coverage. When an area&rsquo;s file cannot be read, its plants show no output and
            no fill.
          </>
        ),
      },
    ],
  },
  ja: {
    heading: "推定値の算出方法",
    intro: (
      <>
        地図上の数値には三つの区分があります。<b>公表値</b>
        ：事業者または取引所がそのアセットについて公表した値。<b>推定（エリア実績を按分）</b>
        ：エリア合計を発電所に配分した値。<b>推定（モデル）</b>
        ：前提条件を明示したモデルによる計算値。日本では発電所ごとの出力をリアルタイムで公表する公開データがないため、発電所の出力の多くは推定値です。算出できない値は空欄とし、ゼロや仮の値で埋めることはしません。
      </>
    ),
    hint: "数式中のオレンジ色の記号にカーソルを合わせると、その意味が表示されます。タッチ画面ではタップしてください。",
    blocks: [
      {
        title: "データソース",
        body: (
          <>
            発電所の位置と容量は Global Energy Monitor の Global Integrated Power
            Tracker（CC BY 4.0）を用い、地点と種別ごとに一つのアセットにまとめています。ユニットの状態は
            JEPX の発電情報公開システム（HJKS）、エリアの電源別出力は各送配電事業者の30分ごとのエリア需給実績、LNG
            在庫は経済産業省の週次公表から取得しています。地図は30分ごとに更新され、各エリアには最新の30分コマの時刻を表示します。
          </>
        ),
      },
      {
        title: "発電所の状態と利用可能容量（公表値）",
        body: (
          <>
            HJKS
            の停止・出力低下は、開始済みで、復旧予定日が空欄または本日より後の場合に有効とみなします。各レコードは最新の改訂のみを使います。利用可能容量は、各ユニットの容量から停止・出力低下分を差し引き、発電所全体で合計した値です。
          </>
        ),
        formulas: [{ f: "available" }],
        notes: (
          <>低下量が公表されていない出力低下はユニットの全容量を算入するため、その値は上限値です。</>
        ),
      },
      {
        title: "発電所の出力（推定・エリア実績を按分）",
        body: <>エリアの最新30分コマの電源別実績を、同じエリア・同じ種別の発電所に重みに応じて配分します。</>,
        formulas: [
          { f: "weightDisclosed", caption: "重み：HJKS 掲載の発電所" },
          { f: "weightOther", caption: "重み：その他の運転中の発電所" },
          { f: "totalWeight", caption: "重みの合計" },
          { f: "output", caption: "出力：原子力・LNG・石炭・石油" },
          { f: "outputPumped", caption: "出力：揚水（揚水運転時は負の値）" },
        ],
        notes: (
          <>
            どの発電所も自らの重みを超えず、残りは未配分のままとします。ゼロを下回るのは揚水のみのため、夜間の太陽光の所内消費は
            0 と表示されます。火力(その他)（副生ガス等）と蓄電池には出力の推定値はありません。
          </>
        ),
      },
      {
        title: "登録データが一部しか含まない電源",
        body: (
          <>
            100 MW 未満の発電所には HJKS
            での公表義務がなく、登録データも事業用規模の発電所のみを収録しているため、小規模な発電所や屋根置きの太陽光は含まれません。そこで太陽光・風力・水力・地熱・バイオマスでは、エリアの直近のピーク出力{" "}
            <Sym k="F" lang="ja" /> を設備全体の規模の下限とします。
          </>
        ),
        formulas: [
          { f: "fleetPeak", caption: "直近のピーク出力" },
          { f: "outputPartial", caption: "出力：太陽光・風力・水力・地熱・バイオマス" },
        ],
        notes: (
          <>
            これにより、掲載された各発電所は全容量ではなく、エリア全体の現在出力が直近ピークに占める割合で運転しているものとして表示され、未掲載の発電所の出力は未配分のままとなります。ただし、エリア全体のピークは容量を下回るため、ピーク時には各発電所を過大に表示します。
          </>
        ),
      },
      {
        title: "貯蔵率（推定・モデル）",
        body: (
          <>
            エリアの符号付き揚水実績（最大で直近14日間）から、蓄えられたエネルギーを積み上げて求めます。揚水すると増え、発電すると減ります。貯蔵率は、その期間の変動幅の中での現在の位置です。蓄電池も、効率の値を変えて同じ方法で求めます。
          </>
        ),
        formulas: [
          { f: "storedEnergy", caption: "貯蔵エネルギー" },
          { f: "fill", caption: "貯蔵率" },
        ],
        notes: (
          <>
            エリア内のすべての揚水発電所にエリアの貯蔵率を表示します。これは直近の運転サイクル内の位置であり、貯水池の水位ではありません。期間の開始時点の水位は不明で、実際の損失は発電所ごとに異なり、河川流入と放流は考慮していません。
          </>
        ),
      },
      {
        title: "LNG（推定・モデルおよび按分）",
        body: (
          <>
            LNG 消費量は、エリアの LNG
            火力の公表出力から求めます。各エリアの消費量を、運転中の基地に気化能力に応じて按分します。
          </>
        ),
        formulas: [
          { f: "lngBurn", caption: "エリアの消費量" },
          { f: "sendout", caption: "エリア内の基地の送出量" },
          { f: "nationalBurn", caption: "全国の消費量" },
          { f: "arrivals", caption: "推定受入量" },
        ],
        notes: (
          <>
            消費量は最新30分コマの時点の値で、週平均ではありません。送出量には都市ガス向けを含みません。経済産業省の在庫は大手電力会社分のみのため、受入量はおおよその目安です。
          </>
        ),
      },
      {
        title: "発電所の所属エリア",
        body: (
          <>
            HJKS
            の発電所は、正規化した日本語名称・対応する種別・可能な場合はエリアによって登録データの地点と照合し、HJKS
            のエリアを用います。その他の発電所は所在都道府県のエリアとしますが、境界付近では近似です。静岡県は東京と中部にまたがりますが、東京に割り当てています。どの地点とも照合できなかった
            HJKS ユニットは座標がないため地図には表示せず、地図の情報パネルのカバレッジ欄に一覧で示します。エリアのデータを取得できない場合、そのエリアの発電所は出力・貯蔵率とも空欄になります。
          </>
        ),
      },
    ],
  },
};

export function AssetMethodology() {
  const { lang } = useLanguage();
  const c = COPY[lang];
  return (
    <section aria-labelledby="asset-methodology" className="mt-8">
      <h2 id="asset-methodology" className="text-lg font-semibold tracking-tight">
        {c.heading}
      </h2>
      <p className="mt-2 max-w-4xl text-sm leading-relaxed text-muted-foreground">{c.intro}</p>
      <p className="mt-2 max-w-4xl text-sm text-foreground">{c.hint}</p>
      <div className="mt-5 grid gap-x-10 gap-y-6 md:grid-cols-2">
        {c.blocks.map((b) => (
          <div key={b.title} className="min-w-0">
            <h3 className="text-sm font-medium">{b.title}</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{b.body}</p>
            {b.formulas && (
              <div className="my-3 space-y-2 border-l-2 border-foreground/10 pl-3 text-sm text-muted-foreground">
                {b.formulas.map((e) => (
                  <Equation key={e.f} f={e.f} caption={e.caption} lang={lang} />
                ))}
              </div>
            )}
            {b.notes && <p className="text-sm leading-relaxed text-muted-foreground">{b.notes}</p>}
          </div>
        ))}
      </div>
    </section>
  );
}
