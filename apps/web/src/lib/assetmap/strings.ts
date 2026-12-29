/**
 * Asset-map UI strings, keyed by language. Kept local to the asset map so the
 * shared dictionary stays untouched.
 */

import type { AreaCode, AssetKind, Basis, LiveState } from "./types";
import type { PlantState } from "./model";

export type Lang = "en" | "ja";

type Strings = {
  title: string;
  subtitle: string;
  introLine1: string;
  introLine2: string;
  skipIntro: string;
  info: string;
  fullscreen: string;
  exitFullscreen: string;
  resetView: string;
  allAssets: string;
  layers: string;
  close: string;
  search: string;
  searchPlaceholder: string;
  noMatches: string;
  rows: (n: number) => string;
  colName: string;
  colKind: string;
  colArea: string;
  colCapacity: string;
  colOutput: string;
  loading: string;
  noSnapshot: string;
  noSnapshotDetail: string;
  retry: string;
  webglUnavailable: string;
  webglUnavailableDetail: string;
  openList: string;
  est: string;
  estimateNote: string;
  basis: Record<Basis, string>;
  basisLong: Record<Basis, string>;
  kinds: Record<AssetKind, string>;
  states: Record<PlantState, string>;
  unitStates: Record<LiveState, string>;
  areas: Record<AreaCode, string>;
  fuels: Record<string, string>;
  capacity: string;
  output: string;
  available: string;
  fill: string;
  state: string;
  lastUpdate: string;
  owner: string;
  prefecture: string;
  startYear: string;
  coordinates: string;
  approxLocation: string;
  exactLocation: string;
  units: string;
  unit: string;
  unavailable: string;
  reason: string;
  since: string;
  expectedReturn: string;
  noUnits: string;
  notDisclosedNote: string;
  sources: string;
  sourcesAndAttribution: string;
  licence: string;
  processing: string;
  asOf: string;
  coverage: string;
  demand: string;
  stackByFuel: string;
  curtailment: string;
  solarCurtailed: string;
  windCurtailed: string;
  storageNet: string;
  pumped: string;
  battery: string;
  modelledFill: string;
  storedEnergy: string;
  fillWindow: (d: number) => string;
  lngBurn: string;
  lngBurnArea: string;
  attributedShare: string;
  latestSlot: string;
  minAgo: (m: number) => string;
  noAreaData: string;
  freshness: (grid: string | null, gridAge: number | null, outage: string | null) => string;
  jst: string;
  /** BCP 47 locale for dates and times shown beside these strings. */
  dateLocale: string;
  servedFromLocal: string;
  lngTerminal: string;
  lngTerminals: string;
  regasCapacity: string;
  sendout: string;
  mtpa: string;
  tPerH: string;
  offscreen: (n: number) => string;
  largeAssets: string;
  legendGhost: string;
  legendCore: string;
  legendEst: string;
  legendFill: string;
  legendStopped: string;
  pumpingNote: string;
  clickArea: string;
  totalMw: string;
  hiddenLayer: string;
  notKnown: string;
  lngNational: string;
  lngStock: string;
  lngStockWeeks: (n: number) => string;
  impliedArrivals: string;
  noLiveData: string;
  registry: string;
  geoProcessing: string;
  coverageLine: (n: number, placed: number, total: number) => string;
  unplaced: string;
};

const en: Strings = {
  title: "JAPAN POWER ASSETS",
  subtitle: "Generation, storage and LNG, live",
  introLine1: "EVERY POWER STATION",
  introLine2: "IN JAPAN, LIVE",
  skipIntro: "Skip intro",
  info: "Sources and notes",
  fullscreen: "Fullscreen",
  exitFullscreen: "Exit fullscreen",
  resetView: "Centre the map",
  allAssets: "All assets",
  layers: "Layers",
  close: "Close",
  search: "Search assets",
  searchPlaceholder: "Name, owner, prefecture…",
  noMatches: "No assets match.",
  rows: (n) => `${n.toLocaleString("en-US")} assets`,
  colName: "Name",
  colKind: "Type",
  colArea: "Area",
  colCapacity: "Capacity",
  colOutput: "Output",
  loading: "Loading the asset map…",
  noSnapshot: "No snapshot yet",
  noSnapshotDetail: "The asset-map snapshot has not been published.",
  retry: "Retry",
  webglUnavailable: "3D map unavailable",
  webglUnavailableDetail: "This browser could not start WebGL. Every asset is in the list view.",
  openList: "Open the list",
  est: "est.",
  estimateNote: "Estimate: not reported for this asset.",
  basis: {
    reported: "reported",
    allocated: "est., area output shared pro rata",
    modelled: "est., modelled",
  },
  basisLong: {
    reported: "Published for this asset by its operator or the exchange.",
    allocated: "The area's reported output for this fuel, shared across its plants in proportion to available capacity.",
    modelled: "Computed from a model with stated assumptions.",
  },
  kinds: {
    nuclear: "Nuclear",
    coal: "Coal",
    gas: "Gas (LNG)",
    oil: "Oil",
    hydro: "Hydro",
    pumped_hydro: "Pumped hydro",
    solar: "Solar",
    wind_onshore: "Onshore wind",
    wind_offshore: "Offshore wind",
    geothermal: "Geothermal",
    biomass: "Biomass",
    battery: "Battery",
    other: "Other",
  },
  states: {
    running: "Running",
    pumping: "Pumping / charging",
    derated: "Derated",
    planned_outage: "Planned outage",
    forced_outage: "Forced outage",
    not_disclosed: "No live disclosure",
    construction: "Under construction",
    mothballed: "Mothballed",
  },
  unitStates: {
    available: "Available",
    derated: "Derated",
    planned_outage: "Planned outage",
    forced_outage: "Forced outage",
  },
  areas: {
    HK: "Hokkaido",
    TH: "Tohoku",
    TK: "Tokyo",
    CB: "Chubu",
    HR: "Hokuriku",
    KS: "Kansai",
    CG: "Chugoku",
    SK: "Shikoku",
    KY: "Kyushu",
    OK: "Okinawa",
  },
  fuels: {
    nuclear: "Nuclear",
    lng: "Gas (LNG)",
    coal: "Coal",
    oil: "Oil",
    other_thermal: "Other thermal",
    hydro: "Hydro",
    geothermal: "Geothermal",
    biomass: "Biomass",
    solar: "Solar",
    wind: "Wind",
    pumped: "Pumped hydro",
    battery: "Battery",
    interconnector: "Interconnectors",
    other: "Other",
  },
  capacity: "Capacity",
  output: "Output",
  available: "Available",
  fill: "Fill",
  state: "State",
  lastUpdate: "Last update",
  owner: "Owner",
  prefecture: "Prefecture",
  startYear: "First unit",
  coordinates: "Coordinates",
  approxLocation: "approximate location",
  exactLocation: "exact location",
  units: "Units",
  unit: "Unit",
  unavailable: "Unavailable",
  reason: "Reason (as published)",
  since: "Since",
  expectedReturn: "Expected return",
  noUnits: "No unit-level disclosure for this plant.",
  notDisclosedNote:
    "Not matched to the exchange's outage disclosure (HJKS), so its live state is unknown.",
  sources: "Sources",
  sourcesAndAttribution: "Sources and attribution",
  licence: "Licence",
  processing: "Processing",
  asOf: "As of",
  coverage: "Coverage",
  demand: "Demand",
  stackByFuel: "Reported output by fuel",
  curtailment: "Curtailment",
  solarCurtailed: "Solar",
  windCurtailed: "Wind",
  storageNet: "Storage net flow",
  pumped: "Pumped hydro",
  battery: "Battery",
  modelledFill: "Modelled fill",
  storedEnergy: "Stored energy",
  fillWindow: (d) => `position in trailing ${d}-day range`,
  lngBurn: "LNG burn for power",
  lngBurnArea: "LNG burn, one area",
  attributedShare: "Output attributed to disclosed units",
  latestSlot: "Latest slot",
  minAgo: (m) => (m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`),
  noAreaData: "No live data for this area in the snapshot.",
  freshness: (grid, gridAge, outage) => {
    const g =
      grid === null
        ? "Latest grid data: none"
        : `Latest grid data ${grid} JST${gridAge !== null ? `, ${en.minAgo(gridAge)}` : ""}`;
    const o = outage === null ? "outage data: none" : `outage data ${outage} JST`;
    return `${g}; ${o}`;
  },
  jst: "JST",
  dateLocale: "en-GB",
  servedFromLocal: "local snapshot",
  lngTerminal: "LNG import terminal",
  lngTerminals: "LNG terminals",
  regasCapacity: "Regasification capacity",
  sendout: "Send-out for power",
  mtpa: "Mt/yr",
  tPerH: "t/h",
  offscreen: (n) => `${n} large asset${n === 1 ? "" : "s"} off-screen`,
  largeAssets: "≥ 500 MW",
  legendGhost: "capacity",
  legendCore: "output",
  legendEst: "estimate",
  legendFill: "fill",
  legendStopped: "stopped",
  pumpingNote: "Negative output: pumping or charging.",
  clickArea: "Open area panel",
  totalMw: "total",
  hiddenLayer: "hidden",
  notKnown: "not known",
  lngNational: "National LNG",
  lngStock: "Utility LNG stock",
  lngStockWeeks: (n) => `Reported weekly stock, last ${n} weeks (Mt)`,
  impliedArrivals: "Implied arrivals",
  noLiveData: "No live data in this snapshot (registry only).",
  registry: "Registry",
  geoProcessing: "prefectures merged into grid areas and simplified for the map outline.",
  coverageLine: (n, placed, total) =>
    `${n.toLocaleString("en-US")} assets; ${placed} of ${total} disclosed units placed on the map`,
  unplaced: "Disclosed units not placed",
};

const ja: Strings = {
  title: "日本の電源アセット",
  subtitle: "発電・蓄電・LNG のライブ状況",
  introLine1: "日本のすべての発電所を",
  introLine2: "ライブで",
  skipIntro: "イントロをスキップ",
  info: "出典と注記",
  fullscreen: "全画面表示",
  exitFullscreen: "全画面を終了",
  resetView: "地図を中央に戻す",
  allAssets: "全アセット",
  layers: "レイヤー",
  close: "閉じる",
  search: "アセットを検索",
  searchPlaceholder: "名称・事業者・都道府県…",
  noMatches: "該当するアセットはありません。",
  rows: (n) => `${n.toLocaleString("ja-JP")} 件`,
  colName: "名称",
  colKind: "種別",
  colArea: "エリア",
  colCapacity: "設備容量",
  colOutput: "出力",
  loading: "アセットマップを読み込み中…",
  noSnapshot: "スナップショットがまだありません",
  noSnapshotDetail: "アセットマップのスナップショットが公開されていません。",
  retry: "再試行",
  webglUnavailable: "3D 地図を表示できません",
  webglUnavailableDetail: "このブラウザでは WebGL を起動できませんでした。全アセットは一覧で確認できます。",
  openList: "一覧を開く",
  est: "推定",
  estimateNote: "推定値：このアセットについては公表されていません。",
  basis: {
    reported: "公表値",
    allocated: "推定（エリア実績を按分）",
    modelled: "推定（モデル）",
  },
  basisLong: {
    reported: "事業者または取引所がこのアセットについて公表した値です。",
    allocated: "エリアの電源別実績を、利用可能容量に応じて各発電所に按分した値です。",
    modelled: "前提条件を明示したモデルによる計算値です。",
  },
  kinds: {
    nuclear: "原子力",
    coal: "石炭火力",
    gas: "LNG 火力",
    oil: "石油火力",
    hydro: "水力",
    pumped_hydro: "揚水",
    solar: "太陽光",
    wind_onshore: "陸上風力",
    wind_offshore: "洋上風力",
    geothermal: "地熱",
    biomass: "バイオマス",
    battery: "蓄電池",
    other: "その他",
  },
  states: {
    running: "運転中",
    pumping: "揚水・充電中",
    derated: "出力低下",
    planned_outage: "計画停止",
    forced_outage: "計画外停止",
    not_disclosed: "稼働情報の公表なし",
    construction: "建設中",
    mothballed: "長期停止",
  },
  unitStates: {
    available: "運転可能",
    derated: "出力低下",
    planned_outage: "計画停止",
    forced_outage: "計画外停止",
  },
  areas: {
    HK: "北海道",
    TH: "東北",
    TK: "東京",
    CB: "中部",
    HR: "北陸",
    KS: "関西",
    CG: "中国",
    SK: "四国",
    KY: "九州",
    OK: "沖縄",
  },
  fuels: {
    nuclear: "原子力",
    lng: "LNG",
    coal: "石炭",
    oil: "石油",
    other_thermal: "その他火力",
    hydro: "水力",
    geothermal: "地熱",
    biomass: "バイオマス",
    solar: "太陽光",
    wind: "風力",
    pumped: "揚水",
    battery: "蓄電池",
    interconnector: "連系線",
    other: "その他",
  },
  capacity: "設備容量",
  output: "出力",
  available: "利用可能容量",
  fill: "貯蔵率",
  state: "状態",
  lastUpdate: "最終更新",
  owner: "事業者",
  prefecture: "都道府県",
  startYear: "運転開始",
  coordinates: "座標",
  approxLocation: "おおよその位置",
  exactLocation: "正確な位置",
  units: "ユニット",
  unit: "ユニット",
  unavailable: "停止・低下量",
  reason: "理由（公表原文）",
  since: "開始",
  expectedReturn: "復帰見込み",
  noUnits: "この発電所にはユニット単位の公表がありません。",
  notDisclosedNote: "発電情報公開システム（HJKS）と照合できていないため、稼働状況は不明です。",
  sources: "出典",
  sourcesAndAttribution: "出典と帰属表示",
  licence: "ライセンス",
  processing: "加工内容",
  asOf: "時点",
  coverage: "カバー範囲",
  demand: "需要",
  stackByFuel: "電源別発電実績（公表値）",
  curtailment: "出力制御",
  solarCurtailed: "太陽光",
  windCurtailed: "風力",
  storageNet: "蓄電・揚水の正味",
  pumped: "揚水",
  battery: "蓄電池",
  modelledFill: "推定貯蔵率",
  storedEnergy: "貯蔵エネルギー",
  fillWindow: (d) => `過去 ${d} 日間の範囲内での位置`,
  lngBurn: "発電用 LNG 消費",
  lngBurnArea: "エリアの LNG 消費量",
  attributedShare: "公表ユニットに帰属できた出力の割合",
  latestSlot: "最新コマ",
  minAgo: (m) => (m < 60 ? `${m} 分前` : `${Math.floor(m / 60)} 時間 ${m % 60} 分前`),
  noAreaData: "このエリアのライブデータはスナップショットにありません。",
  freshness: (grid, gridAge, outage) => {
    const g =
      grid === null
        ? "最新の需給実績：なし"
        : `最新の需給実績 ${grid}（日本時間）${gridAge !== null ? `、${ja.minAgo(gridAge)}` : ""}`;
    const o = outage === null ? "停止情報：なし" : `停止情報 ${outage}（日本時間）`;
    return `${g}／${o}`;
  },
  jst: "日本時間",
  dateLocale: "ja-JP",
  servedFromLocal: "ローカルスナップショット",
  lngTerminal: "LNG 受入基地",
  lngTerminals: "LNG 基地",
  regasCapacity: "気化能力",
  sendout: "発電向け送出量",
  mtpa: "百万t/年",
  tPerH: "t/時",
  offscreen: (n) => `画面外の大規模アセット ${n} 件`,
  largeAssets: "500 MW 以上",
  legendGhost: "設備容量",
  legendCore: "出力",
  legendEst: "推定",
  legendFill: "貯蔵率",
  legendStopped: "停止",
  pumpingNote: "負の出力は揚水・充電を示します。",
  clickArea: "エリアパネルを開く",
  totalMw: "合計",
  hiddenLayer: "非表示",
  notKnown: "不明",
  lngNational: "全国の LNG",
  lngStock: "電力会社の LNG 在庫",
  lngStockWeeks: (n) => `週次の在庫実績（直近 ${n} 週、百万トン）`,
  impliedArrivals: "推定受入量",
  noLiveData: "このスナップショットにはライブデータがありません（登録情報のみ）。",
  registry: "登録情報",
  geoProcessing: "都道府県をエリア単位に統合し、地図用に簡略化。",
  coverageLine: (n, placed, total) =>
    `アセット ${n.toLocaleString("ja-JP")} 件／公表ユニット ${total} 件中 ${placed} 件を地図上に配置`,
  unplaced: "配置できなかった公表ユニット",
};

export const STRINGS: Record<Lang, Strings> = { en, ja };
export type AssetMapStrings = Strings;
