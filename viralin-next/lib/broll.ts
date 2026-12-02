/** B-Roll video untuk konten-tempel (faceless) — pola ClipFlow faceless_engine.py.
 *  Sumber: YouTube (yt-dlp search + download segmen HLS, pakai cookies user
 *  supaya lolos bot-check) dan Pexels API (butuh PEXELS_API_KEY). Cache file
 *  sederhana di data/broll/, TTL 7 hari, keyed by hash(keyword|sumber).
 *  Semua fungsi tahan gagal: gagal → [] (pemanggil yang memutuskan — mode
 *  B-Roll tidak fallback ke gambar AI). */
import { promises as fs } from "fs";
import path from "path";
import { createHash } from "crypto";
import { run } from "./exec";
import { YTDLP, DEPS } from "./config";
import { ytdlpFetch, zaiChat, downloadTo, cookieArgs } from "./mediakit";

export type BrollSource = "yt" | "pexels" | "auto";
type Log = (l: string) => void;

const TTL_MS = 7 * 24 * 3600 * 1000; // 7 hari, ala BrollCache ClipFlow
const MIN_BYTES = 100_000; // file < 100 KB dianggap gagal
const SEG_SECONDS = 10; // segmen B-Roll yang diambil dari video
const SEG_SKIP = 5; // lewati 5 detik awal — biasanya title card / fade-in hitam

/** Key cache deterministik dari keyword + sumber. */
export function brollCacheKey(keyword: string, source: BrollSource): string {
  return createHash("sha256").update(`${keyword.toLowerCase().trim()}|${source}`).digest("hex").slice(0, 16);
}

export function brollCacheFile(keyword: string, source: BrollSource): string {
  return path.join(process.cwd(), "data", "broll", `broll_${brollCacheKey(keyword, source)}.mp4`);
}

/** Video YouTube yang diketahui animasi/kartun (bukan footage asli) — jangan dipakai buat B-Roll. */
const BROLL_BLOCKED_IDS = new Set([
  "CzVCh4nkMpw", // "Why Sperm Whales Get Deadlier..." — animasi (kaki katak oranye), bukan footage asli
  "W3znyBo8df4", // "Nothing About the Sperm Whale's 230dB Click..." — teks Inggris terbakar "A VAST EXPANSE THAT IS LARGELY UNCHARTED AND MISUNDERSTOOD" (v2 broll-0, job f2670dcb)
  "Gg3UcmFSpME", // "why sperm whales get deadlier the deeper you go | Squidium" — adegan artik + teks "WINTER 1924", bukan paus
  "PsEZl1iV1h8", // "Nothing About Sperm Whales Is Normal... | Mr. Science" — gelap/kosong 5-15 dtk
]);

/** Ambil URL video dari hasil yt-dlp --dump-single-json (ytsearch). */
export function pickSearchVideoUrls(data: { entries?: Array<{ id?: string }> }, max = 3): string[] {
  const out: string[] = [];
  for (const e of data?.entries || []) {
    const id = String(e?.id || "");
    if (/^[A-Za-z0-9_-]{11}$/.test(id)) {
      if (BROLL_BLOCKED_IDS.has(id)) continue; // animasi/kartun, bukan footage asli
      out.push(`https://www.youtube.com/watch?v=${id}`);
    }
    if (out.length >= max) break;
  }
  return out;
}

/** Pilih file video Pexels: mp4 portrait (height>=720) dengan area terkecil — cukup buat background. */
export function pickPexelsFile(files: Array<{ link?: string; width?: number; height?: number }>): string {
  const mp4 = (files || [])
    .map((f) => ({ link: String(f?.link || ""), w: Number(f?.width) || 0, h: Number(f?.height) || 0 }))
    .filter((f) => /\.mp4(\?|$)/i.test(f.link) && f.h > 0);
  if (!mp4.length) return "";
  const hd = mp4.filter((f) => f.h >= 720).sort((a, b) => a.w * a.h - b.w * b.h);
  return (hd[0] || mp4[0]).link;
}

async function findBrollFile(dir: string, base: string): Promise<string | null> {
  for (const f of await fs.readdir(dir).catch(() => [] as string[])) {
    if (!f.startsWith(base + ".")) continue;
    const p = path.join(dir, f);
    const st = await fs.stat(p).catch(() => null);
    if (st && st.size > MIN_BYTES) return p;
  }
  return null;
}

/** YouTube: cari video, unduh segmen awal (HLS, pola yang sama dengan pipeline.ts) dari tiap video — maks `count`.
 *  Cookies user diteruskan supaya pencarian tidak kena bot-check (tanpa cookies, ytsearch gagal dari IP datacenter). */
async function fetchBrollYouTube(keyword: string, outBase: string, dir: string, log: Log, count = 1, cookies?: string): Promise<string[]> {
  const found: string[] = [];
  try {
    const n = Math.max(count + 2, 3);
    const ck = await cookieArgs(cookies, log);
    const s = await run(
      [YTDLP, "--no-playlist", "--dump-single-json", "--no-download", "--no-warnings",
        "--playlist-end", String(n), ...ck, `ytsearch${n}:${keyword}`],
      { env: { ...process.env, PYTHONPATH: DEPS }, timeout: 60_000 }
    );
    if (s.code !== 0) { log("[broll] YouTube: pencarian gagal"); return found; }
    const urls = pickSearchVideoUrls(JSON.parse(s.stdout), n);
    if (!urls.length) { log("[broll] YouTube: tidak ada hasil"); return found; }
    for (let i = 0; i < urls.length && found.length < count; i++) {
      try {
        const base = `${outBase}-${i}`;
        await ytdlpFetch(
          ["--no-cache-dir", "--no-warnings", "--newline",
            "-f", "best[protocol=m3u8]/best",
            // unduh dari detik 0 — potongan section yt-dlp nempel ke keyframe
            // (job 0158eab7: minta *5-15 tetap dapat 0-10 + title card), jadi
            // 5 detik awal dipotong akurat di bawah pakai ffmpeg (re-encode)
            "--download-sections", `*0-${SEG_SKIP + SEG_SECONDS}`,
            "--force-keyframes-at-cuts", "--no-hls-use-mpegts", "--concurrent-fragments", "8",
            "-o", base + ".%(ext)s"],
          urls[i], cookies, log
        );
        const f = await findBrollFile(dir, path.basename(base));
        if (f) {
          const tmp = `${f}.trim.mp4`;
          const tr = await run(["ffmpeg", "-y", "-v", "error", "-ss", String(SEG_SKIP), "-i", f,
            "-t", String(SEG_SECONDS), "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
            "-c:a", "copy", tmp], { timeout: 120_000 });
          const tst = await fs.stat(tmp).catch(() => null);
          if (tr.code === 0 && tst && tst.size > MIN_BYTES) {
            await fs.rename(tmp, f);
            found.push(f);
          } else {
            await fs.rm(tmp, { force: true });
            log("[broll] YouTube: trim awal gagal, lewati klip");
          }
        }
      } catch (e) {
        log(`[broll] YouTube: unduh gagal (${String((e as Error)?.message || e).slice(0, 100)})`);
      }
    }
    return found;
  } catch (e) {
    log(`[broll] YouTube: ${String((e as Error)?.message || e).slice(0, 120)}`);
    return found;
  }
}

/** Pexels: cari video stock portrait, unduh semuanya — maks `count`. Tanpa PEXELS_API_KEY → skip. */
async function fetchBrollPexels(keyword: string, outBase: string, log: Log, count = 1): Promise<string[]> {
  const out: string[] = [];
  const key = process.env.PEXELS_API_KEY || "";
  if (!key) { log("[broll] Pexels: tidak ada PEXELS_API_KEY, dilewati"); return out; }
  try {
    const u = `https://api.pexels.com/videos/search?query=${encodeURIComponent(keyword)}&orientation=portrait&size=medium&per_page=${Math.max(count, 3)}`;
    const r = await fetch(u, { headers: { Authorization: key }, signal: AbortSignal.timeout(30_000) });
    if (!r.ok) { log(`[broll] Pexels: API HTTP ${r.status}`); return out; }
    const j = await r.json() as { videos?: Array<{ video_files?: Array<{ link?: string; width?: number; height?: number }> }> };
    for (const v of (j.videos || []).slice(0, count)) {
      const link = pickPexelsFile(v?.video_files || []);
      if (!link) continue;
      const dest = `${outBase}-${out.length}.mp4`;
      try {
        await downloadTo(link, dest);
        const st = await fs.stat(dest).catch(() => null);
        if (st && st.size >= MIN_BYTES) out.push(dest);
      } catch (e) {
        log(`[broll] Pexels: unduh gagal (${String((e as Error)?.message || e).slice(0, 100)})`);
      }
    }
    if (!out.length) log("[broll] Pexels: tidak ada video");
    return out;
  } catch (e) {
    log(`[broll] Pexels: ${String((e as Error)?.message || e).slice(0, 120)}`);
    return out;
  }
}

/** Kata Indonesia yang menandakan LLM mengembalikan balasan percakapan, bukan keyword Inggris. */
const ID_STOPWORDS = new Set(["ini", "itu", "yang", "sama", "kayak", "tadi", "naskah", "adalah", "dan", "untuk", "dengan", "saya", "kamu", "apa", "jika", "kalau", "sudah", "tidak", "bukan", "juga", "di", "ke", "dari"]);

/** Keyword B-Roll yang sah: 3-8 kata Inggris (huruf a-z saja), tanpa kata percakapan Indonesia. */
function isValidBrollKeyword(kw: string): boolean {
  if (!/^[a-z]+( [a-z]+){2,7}$/.test(kw)) return false;
  return !kw.split(" ").some((w) => ID_STOPWORDS.has(w));
}

/** Ekstrak 1 keyword visual (Inggris) dari naskah via LLM; gagal → topik, lalu keyword laut generik.
 *  Fallback JANGAN pakai potongan naskah: kalimat Indonesia bikin YouTube mengembalikan video
 *  talking-head/infografik (ada teks bakar + latar gelap), bukan footage. Musang kadang 502/hang,
 *  jadi LLM dicoba 2x sebelum menyerah. */
export async function extractBrollKeyword(naskah: string, topik: string, log: Log): Promise<string> {
  const prompt = "Kamu spesialis keyword B-Roll untuk video faceless. Balas HANYA 1 keyword pencarian YouTube (bahasa Inggris, 3-8 kata, maks 60 karakter) yang paling cocok sebagai footage latar untuk naskah ini. Fokus ke objek/tempat/fenomena visual yang konkret, bukan orang/wajah. Tanpa penjelasan, tanpa tanda kutip.";
  for (let attempt = 0; attempt < 2; attempt++) {
    let kw = "";
    try {
      const raw = await zaiChat(prompt, `Naskah: ${naskah.slice(0, 600)}`, log);
      kw = raw.replace(/["'`\n\r]/g, " ").trim().replace(/\s+/g, " ").toLowerCase().slice(0, 60);
    } catch { /* gagal → coba lagi di bawah */ }
    // tolak balasan percakapan / bukan keyword Inggris 3-8 kata (v3: LLM Musang ngembalikan kalimat Indonesia)
    if (isValidBrollKeyword(kw)) return kw;
    log(`[broll] keyword LLM tidak valid (${kw.slice(0, 40) || "kosong"}) — coba sekali lagi…`);
  }
  const fb = (topik || "").replace(/[^\p{L}\p{N} ]/gu, " ").trim().split(/\s+/).slice(0, 6).join(" ");
  return fb || "underwater ocean wildlife footage";
}

/** Titik masuk utama: coba sumber sesuai mode, kembalikan semua klip yang berhasil (maks `count`). Cache hanya untuk 1 klip.
 *  Cookies diteruskan ke YouTube (pencarian + unduhan) supaya tidak kena bot-check. */
export async function fetchBroll(
  keyword: string, dir: string, log: Log, source: BrollSource = "auto", count = 1, cookies?: string
): Promise<string[]> {
  const kw = keyword.trim();
  if (!kw) return [];
  const n = Math.max(1, Math.min(20, Math.round(count) || 1));
  if (n === 1) {
    const cacheFile = brollCacheFile(kw, source);
    try {
      const st = await fs.stat(cacheFile);
      if (st.size > MIN_BYTES && Date.now() - st.mtimeMs < TTL_MS) {
        log("[broll] pakai cache");
        return [cacheFile];
      }
    } catch { /* miss → fetch */ }
  }
  const outBase = path.join(dir, "broll");
  let got: string[] = [];
  if (source === "yt" || source === "auto") {
    got = await fetchBrollYouTube(kw, outBase, dir, log, n, cookies);
  }
  if (got.length < n && (source === "pexels" || source === "auto")) {
    // basis nama beda (-px) supaya tidak menimpa file YouTube
    const more = await fetchBrollPexels(kw, outBase + "-px", log, n - got.length);
    got = got.concat(more);
  }
  if (got.length === 1) {
    // simpan ke cache buat lain kali (best-effort, gagal diabaikan)
    try {
      await fs.mkdir(path.dirname(brollCacheFile(kw, source)), { recursive: true });
      await fs.copyFile(got[0], brollCacheFile(kw, source));
    } catch { /* abaikan */ }
  }
  return got;
}

/** Jahit beberapa klip B-Roll jadi satu video latar (re-encode 720x1280, tanpa audio — audio B-Roll tidak dipakai). Gagal → klip pertama. */
export async function concatBroll(files: string[], out: string, log: Log): Promise<string | null> {
  if (files.length < 2) return files[0] || null;
  try {
    // tiap klip dinormalisasi dulu (fps 30 + timestamp dari 0) baru dijahit —
    // concat demuxer bikin lobang kalau timebase/start antar-klip beda
    const n = files.length;
    const inputs: string[] = [];
    for (const f of files) inputs.push("-i", f);
    const chains = files.map((_, i) =>
      `[${i}:v]fps=30,scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,setsar=1,setpts=PTS-STARTPTS[v${i}]`).join(";");
    const labels = files.map((_, i) => `[v${i}]`).join("");
    const fc = `${chains};${labels}concat=n=${n}:v=1:a=0[v]`;
    const r = await run(
      ["ffmpeg", "-y", "-hide_banner", ...inputs,
        "-filter_complex", fc, "-map", "[v]",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-an", out],
      { timeout: 300_000 }
    );
    if (r.code !== 0) { log("[broll] jahit klip gagal — pakai klip pertama"); return files[0]; }
    const st = await fs.stat(out).catch(() => null);
    if (!st || st.size < MIN_BYTES) return files[0];
    return out;
  } catch {
    log("[broll] jahit klip gagal — pakai klip pertama");
    return files[0];
  }
}
