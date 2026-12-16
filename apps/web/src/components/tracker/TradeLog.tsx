"use client";

import type { Trade } from "@/lib/tracker/schema";
import { slotLabel } from "@/lib/tracker/jst";
import { DASH, fmtJpy, fmtNum } from "@/lib/tracker/strings";

import { Panel, useTrackerStrings } from "./primitives";

const TH = "sticky top-0 z-10 bg-card py-1.5 pr-3 font-medium whitespace-nowrap";
const TD = "py-1.5 pr-3 whitespace-nowrap";

export function TradeLog({ trades }: { trades: Trade[] }) {
  const { s, lang } = useTrackerStrings();
  return (
    <Panel title={s.tradesTitle} description={s.tradesSub}>
      {trades.length === 0 ? (
        <p className="text-sm text-muted-foreground">{s.noTrades}</p>
      ) : (
        <div className="max-h-[420px] overflow-auto overscroll-contain">
          <table className="w-full text-left text-xs">
            <thead className="text-muted-foreground">
              <tr>
                <th className={TH}>{s.colDate}</th>
                <th className={TH}>{s.colSlot}</th>
                <th className={TH}>{s.colSide}</th>
                <th className={`${TH} text-right`}>{s.colMwh}</th>
                <th className={`${TH} text-right`}>{s.colFcst}</th>
                <th className={`${TH} text-right`}>{s.colFill}</th>
                <th className={`${TH} text-right`}>{s.colGross}</th>
                <th className={`${TH} text-right`}>{s.colCosts}</th>
                <th className={`${TH} pr-0 text-right`}>{s.colNet}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-foreground/5">
              {trades.map((t) => {
                const pending = t.settled_at === null;
                const costs =
                  t.fee_jpy !== null && t.impact_jpy !== null && t.degradation_jpy !== null
                    ? t.fee_jpy + t.impact_jpy + t.degradation_jpy
                    : null;
                return (
                  <tr key={t.id} className={pending ? "text-muted-foreground" : undefined}>
                    <td className={`${TD} font-mono`}>{t.delivery_date}</td>
                    <td className={`${TD} font-mono`}>
                      {slotLabel(t.slot_index)}–{t.slot_index === 48 ? "24:00" : slotLabel(t.slot_index + 1)}
                    </td>
                    <td className={TD}>
                      <span className={t.side === "buy" ? "text-emerald-400" : "text-red-400"}>
                        {t.side === "buy" ? s.buy : s.sell}
                      </span>
                    </td>
                    <td className={`${TD} text-right tabular-nums`}>{fmtNum(t.volume_mwh, 2)}</td>
                    <td className={`${TD} text-right tabular-nums`}>{fmtNum(t.forecast_price_jpy_kwh, 2)}</td>
                    {pending ? (
                      <td colSpan={4} className="py-1.5 text-right italic text-amber-500/90">
                        {s.pending}
                      </td>
                    ) : (
                      <>
                        <td className={`${TD} text-right tabular-nums`}>{fmtNum(t.fill_price_jpy_kwh, 2)}</td>
                        <td className={`${TD} text-right tabular-nums`}>{fmtJpy(t.gross_jpy, lang, { signed: true })}</td>
                        <td className={`${TD} text-right tabular-nums text-muted-foreground`}>
                          {costs === null ? DASH : fmtJpy(-costs, lang)}
                        </td>
                        <td
                          className={`${TD} pr-0 text-right font-medium tabular-nums ${
                            t.net_jpy === null ? "" : t.net_jpy >= 0 ? "text-emerald-400" : "text-red-400"
                          }`}
                        >
                          {fmtJpy(t.net_jpy, lang, { signed: true })}
                        </td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
