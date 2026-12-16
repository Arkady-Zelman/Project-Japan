"use client";

/**
 * Mount point for the WebGL asset map: `<AssetMap />` fills its parent.
 * three.js is loaded client-side only.
 */

import dynamic from "next/dynamic";

const AssetMapClient = dynamic(() => import("./AssetMapClient"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full min-h-[420px] w-full items-center justify-center bg-[#1e252d]">
      <div className="h-2 w-40 animate-pulse rounded bg-white/10" />
    </div>
  ),
});

export function AssetMap() {
  return <AssetMapClient />;
}

export default AssetMap;
