/** Stok gambar + musik Openverse (tanpa API key) untuk konten-tempel.
 *  Lisensi komersial saja (license_type=commercial, tanpa -nc/-nd).
 *  Cache file di data/openverse/, TTL 7 hari (pola yang sama dengan broll.ts).
 *  Gagal → null, pemanggil fallback ke gambar AI / tanpa musik.
 *  Atribusi disimpan berdampingan dengan cache (*.txt) supaya tetap ada
 *  saat cache hit. */
import { promises as fs } from "fs";
import path from "path";
import { createHash } from "crypto";
import { downloadTo } from "./mediakit";

export type OvKind = "image" | "audio";
type Log = (l: string) => void;

const TTL_MS = 7 * 24 * 3600 * 1000; // 7 hari, ala BrollCache ClipFlow
const MIN_BYTES = 20_000; // file < 20 KB dianggap gagal

export function openverseCacheKey(kind: OvKind, keyword: string): string {
  return createHash("sha256").update(`ov|${kind}|${keyword.toLowerCase().trim()}`).digest("hex").slice(0, 16);
}

export function openverseCacheFile(kind: OvKind, keyword: string): string {
  const ext = kind === "image" ? ".jpg" : ".mp3";
  return path.join(process.cwd(), "data", "openverse", `ov_${openverseCacheKey(kind, keyword)}${ext}`);
}

export type OvResult = { url?: string; width?: number; height?: number; duration?: number; attribution?: string; filetype?: string };

/** Pilih gambar latar: utamakan portrait (cocok 9:16), lalu area terbesar. */
export function pickOpenverseImage(results: OvResult[]): { url: string; attribution: string } | null {
  const ok = (results || [])
    .map((r) => ({ url: String(r?.url || ""), w: Number(r?.width) || 0, h: Number(r?.height) || 0, attribution: String(r?.attribution || "") }))
    .filter((r) => /^https?:\/\//.test(r.url) && r.w > 0 && r.h > 0);
  if (!ok.length) return null;
  const portrait = ok.filter((r) => r.h >= r.w).sort((a, b) => b.w * b.h - a.w * a.h);
  const pick = portrait[0] || ok.sort((a, b) => b.w * b.h - a.w * a.h)[0];
  return { url: pick.url, attribution: pick.attribution };
}

/** Pilih musik: utamakan mp3, durasi 30–300 detik kalau diketahui.
 *  Catatan: field duration API Openverse dalam MILIDETIK. */
export function pickOpenverseAudio(results: OvResult[]): { url: string; attribution: string } | null {
  const ok = (results || [])
    .map((r) => ({ url: String(r?.url || ""), d: (Number(r?.duration) || 0) / 1000, ft: String(r?.filetype || "").toLowerCase(), attribution: String(r?.attribution || "") }))
    .filter((r) => /^https?:\/\//.test(r.url));
  if (!ok.length) return null;
  const mp3 = ok.filter((r) => r.ft === "mp3" || /\.mp3(\?|$)/i.test(r.url));
  const pool = mp3.length ? mp3 : ok;
  const good = pool.filter((r) => r.d >= 30 && r.d <= 300);
  const pick = good[0] || pool[0];
  return { url: pick.url, attribution: pick.attribution };
}

async function searchOpenverse(kind: OvKind, q: string, log: Log): Promise<OvResult[]> {
  const base = kind === "image" ? "https://api.openverse.org/v1/images/" : "https://api.openverse.org/v1/audio/";
  const params = new URLSearchParams({ q, license_type: "commercial", license: "by,by-sa,cc0,pdm", page_size: "5" });
  const r = await fetch(`${base}?${params}`, { signal: AbortSignal.timeout(30_000) });
  if (!r.ok) {
    log(`[openverse] API ${kind} HTTP ${r.status}`);
    return [];
  }
  const j = (await r.json()) as { results?: OvResult[] };
  return j.results || [];
}

async function fetchOne(
  kind: OvKind, keyword: string, dir: string, log: Log, outName: string
): Promise<{ file: string; attribution: string } | null> {
  const kw = keyword.trim();
  if (!kw) return null;
  const cacheFile = openverseCacheFile(kind, kw);
  try {
    const st = await fs.stat(cacheFile);
    if (st.size > MIN_BYTES && Date.now() - st.mtimeMs < TTL_MS) {
      log(`[openverse] pakai cache (${kind})`);
      const attr = await fs.readFile(cacheFile + ".txt", "utf-8").catch(() => "");
      return { file: cacheFile, attribution: attr };
    }
  } catch { /* miss → fetch */ }
  const queries = kind === "audio" ? [kw, "background music"] : [kw];
  for (const q of queries) {
    const results = await searchOpenverse(kind, q, log).catch(() => [] as OvResult[]);
    const pick = kind === "image" ? pickOpenverseImage(results) : pickOpenverseAudio(results);
    if (!pick) continue;
    const out = path.join(dir, outName);
    try {
      await downloadTo(pick.url, out);
      const st = await fs.stat(out).catch(() => null);
      if (!st || st.size < MIN_BYTES) continue;
      try {
        await fs.mkdir(path.dirname(cacheFile), { recursive: true });
        await fs.copyFile(out, cacheFile);
        if (pick.attribution) await fs.writeFile(cacheFile + ".txt", pick.attribution, "utf-8");
      } catch { /* abaikan */ }
      return { file: out, attribution: pick.attribution };
    } catch (e) {
      log(`[openverse] unduh gagal (${String((e as Error)?.message || e).slice(0, 100)})`);
    }
  }
  return null;
}

/** Gambar latar stok (foto CC komersial). */
export function fetchOpenverseImage(keyword: string, dir: string, log: Log) {
  return fetchOne("image", keyword, dir, log, "ov-bg.jpg");
}

/** Musik latar stok (audio CC komersial). */
export function fetchOpenverseAudio(keyword: string, dir: string, log: Log) {
  return fetchOne("audio", keyword, dir, log, "ov-bgm.mp3");
}
