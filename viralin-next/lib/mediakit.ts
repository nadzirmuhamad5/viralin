/** Kotak peralatan media bersama: sumber video, whisper, TTS, render klip, LLM & gambar gratis. */
import { promises as fs, statSync, readdirSync } from "fs";
import os from "os";
import path from "path";
import { createHash, randomBytes } from "crypto";
import { run, tailErr } from "./exec";
import { buildAss, type Word } from "./captions";
import {
  PY, DEPS, YTDLP, ENV, WHISPER_MODEL, WHISPER_LANG, UPLOAD_DIR, FONTS_DIR,
} from "./config";
import { resolveLLM, getProviderKeys } from "./llm-store";
import { whisperdTranscribe, isWhisperdUnavailable, type WhisperInfo } from "./whisperd";
import type { CreateImageEditBody } from "z-ai-web-dev-sdk";

export { PY, DEPS, YTDLP, ENV, WHISPER_MODEL, WHISPER_LANG, UPLOAD_DIR, FONTS_DIR };

export type Seg = { start: number; end: number; text: string; words?: Word[] };

/** Resolve cookies user → argumen --cookies yt-dlp.
 *  Dua bentuk: upload id file, ATAU paste mentah isi cookies.txt (mengandung baris baru). */
export async function cookieArgs(
  cookies: string | undefined,
  log: (l: string) => void
): Promise<string[]> {
  if (!cookies) return [];
  let p: string;
  if (cookies.includes("\n")) {
    // paste mentah → simpan sebagai file; nama stabil dari hash isinya (hindari duplikat)
    await fs.mkdir(UPLOAD_DIR, { recursive: true }); // dulu ENOENT bila belum ada upload sama sekali
    const name =
      "paste-" + createHash("sha1").update(cookies).digest("hex").slice(0, 12) + ".txt";
    p = path.join(UPLOAD_DIR, name);
    await fs.writeFile(p, cookies.replace(/\r/g, ""), "utf-8");
    log("[cookies] pakai cookies paste user");
  } else {
    const id = cookies.replace(/[^a-zA-Z0-9._-]/g, "");
    p = path.join(UPLOAD_DIR, id);
    if (!(await fs.stat(p).then(() => true).catch(() => false))) {
      throw new Error("file cookies tidak ditemukan — unggah ulang cookies.txt di form");
    }
    log("[cookies] pakai cookies.txt upload user");
  }
  return ["--cookies", p];
}

const BOT_RE =
  /sign in to confirm|not a bot|age.restrict|members-only|geo-?restrict|unavailable|private video|429|too many requests/i;

/** yt-dlp dengan cookies opsional + fallback client YouTube (anti bot-check).
 *  args: flag khusus pemanggil (mis. ["-q","-o",src]); URL ditambahkan di akhir.
 *  Return label client yang berhasil. */
export async function ytdlpFetch(
  args: string[],
  url: string,
  cookies: string | undefined,
  log: (l: string) => void,
  onLine?: (l: string) => void
): Promise<string> {
  const ck = await cookieArgs(cookies, log);
  // proxy opsional (residential) — YouTube memblokir stream dari IP data center
  const px = process.env.VL_PROXY ? ["--proxy", process.env.VL_PROXY] : [];
  // PYTHONPATH=.deps → yt-dlp menemukan plugin PO-token (bgutil) + pot server di :4416
  const env = { ...process.env, PYTHONPATH: DEPS };
  const tries: string[][] = [
    [...px, ...ck],
    [...px, ...ck, "--extractor-args", "youtube:player_client=tv"],
    [...px, ...ck, "--extractor-args", "youtube:player_client=tv,android"],
    // trik YTSage: client embedded sering lolos untuk video yang bisa di-embed (tanpa cookies)
    [...px, "--extractor-args", "youtube:player_client=web_embedded,default"],
  ];
  let last = "";
  for (let i = 0; i < tries.length; i++) {
    const r = await run([YTDLP, "--no-playlist", ...tries[i], ...args, url], { onLine, env });
    last = r.stderr;
    if (r.code === 0) return i === 0 ? "default" : "youtube:" + tries[i][tries[i].length - 1];
    if (!BOT_RE.test(r.stderr)) break; // error bukan batasan akses — jangan diulang
    if (i < tries.length - 1) {
      log(`[sumber] YouTube menolak akses (bot-check) → coba varian client ${i + 2}/${tries.length}…`);
    }
  }
  throw new Error(
    "unduh gagal (yt-dlp): " + tailErr(last) +
    " — YouTube/TikTok sering minta verifikasi dari IP data center. " +
    "Solusi: pakai URL file .mp4 langsung, ATAU unggah cookies.txt di form (bagian Cookies). " +
    "Kalau tetap tak ada stream (blokir level IP data center): nyalakan server dengan proxy residential — VL_PROXY=http://user:pass@host:port"
  );
}

/** Ambil sumber: unduh via yt-dlp, atau salin dari hasil upload (<uploadId>:nama). */
export async function getSource(
  ref: string,
  dir: string,
  log: (l: string) => void,
  cookies?: string
): Promise<{ src: string; dur: number; title: string }> {
  await fs.mkdir(dir, { recursive: true });
  let src: string;
  let title = ref;
  if (ref.startsWith("<uploadId>:")) {
    const upId = ref.slice("<uploadId>:".length).replace(/[^a-zA-Z0-9._-]/g, "");
    const from = path.join(UPLOAD_DIR, upId);
    src = path.join(dir, "source" + path.extname(upId) || ".mp4");
    await fs.copyFile(from, src);
    title = upId;
    log(`[sumber] pakai upload ${upId}`);
  } else {
    if (!/^https?:\/\//i.test(ref)) throw new Error("sumber harus URL http(s) atau upload");
    src = path.join(dir, "source.mp4");
    log("[sumber] mengunduh via yt-dlp…");
    try {
      const client = await ytdlpFetch(["-q", "--max-filesize", "500M", "-o", src], ref, cookies, log);
      log("[sumber] unduhan selesai" + (client === "default" ? "" : ` (client ${client})`));
    } catch (e) {
      // toleransi lama: yt-dlp exit≠0 tapi file utuh sudah ada → lanjut
      if (!(await fs.stat(src).then(() => true).catch(() => false))) throw e;
      log("[sumber] warning yt-dlp diabaikan — file sudah tersimpan");
    }
  }
  const dur = await probeDur(src);
  return { src, dur, title };
}

export async function probeDur(src: string): Promise<number> {
  const r = await run([
    "ffprobe", "-v", "error", "-show_entries", "format=duration",
    "-of", "default=noprint_wrappers=1:nokey=1", src,
  ]);
  return parseFloat(r.stdout) || 0;
}

export async function extractAudio(src: string, dir: string, seconds?: number): Promise<string> {
  const wav = path.join(dir, "audio.wav");
  const args = ["-y", "-i", src, "-vn", "-ac", "1", "-ar", "16000"];
  if (seconds) args.push("-t", String(seconds));
  args.push(wav);
  const r = await run(["ffmpeg", ...args]);
  if (r.code !== 0) throw new Error("ekstrak audio gagal: " + tailErr(r.stderr));
  return wav;
}

/** Ringkas hasil transkripsi ke log. */
function logTranscribeInfo(log: (l: string) => void, info: WhisperInfo): void {
  const nWords = info.segments.reduce((a, s) => a + (s.words?.length ?? 0), 0);
  log(`[whisper] bahasa=${info.language} · ${info.segments.length} segmen · ${nWords} kata`);
}

/** Transkripsi whisper → segmen + kata ber-timestamp.
 *  Jalur cepat: resident worker (model dimuat sekali per proses, hemat 3–6s per panggilan).
 *  Bila worker tak tersedia → fallback ke spawn per-proses (worker/transcribe.py). */
export async function transcribe(
  wav: string,
  dir: string,
  log: (l: string) => void
): Promise<{ language: string; duration: number; segments: Seg[] }> {
  log(`[whisper] transkripsi dimulai (model ${WHISPER_MODEL})…`);
  try {
    const info = await whisperdTranscribe(wav, (l) => l.startsWith("[whisper]") && log(l));
    logTranscribeInfo(log, info);
    return info;
  } catch (e) {
    if (!isWhisperdUnavailable(e)) throw e; // error transkripsi murni — jangan diulang
    log("[whisper] resident worker tak tersedia → fallback spawn per-proses");
  }
  const worker = path.join(process.cwd(), "worker", "transcribe.py");
  log(`[whisper] memuat model ${WHISPER_MODEL} & transkripsi…`);
  const r = await run([
    PY, worker, wav, "--model", WHISPER_MODEL, "--language", WHISPER_LANG, "--threads", "2",
  ], { env: ENV, timeout: 3_600_000 }); // 1 jam — podcast panjang butuh >15 mnt
  if (r.code !== 0) throw new Error("whisper gagal: " + tailErr(r.stderr));
  const info = JSON.parse(r.stdout) as WhisperInfo;
  logTranscribeInfo(log, info);
  return info;
}

/** Parse file subtitle VTT → Seg[] (start/end/teks, tanpa word timestamp).
 *  Cue: baris `HH:MM:SS.mmm --> HH:MM:SS.mmm` lalu 1+ baris teks; tag `<...>` dibuang. */
/** Buang kalimat berulang ala subtitle auto YouTube (rolling caption): tiap cue
 *  mengulang ekor cue sebelumnya, bahkan 2x dalam satu cue. Bandingkan prefix
 *  tiap segmen dengan akhir riwayat kata (lintas segmen, maks 40 kata); buang
 *  semua salinan awal yang sudah muncul. shortcut: overlap 1 kata tidak dibuang
 *  (bisa kebetulan), dan pengulangan kata yang memang diucapkan 2x ikut terbuang. */
function dedupeSegs(input: Seg[]): Seg[] {
  const out: Seg[] = [];
  let history: string[] = [];
  for (const s of input) {
    const curWords = s.text.split(/\s+/).filter(Boolean);
    let rest = curWords;
    for (;;) {
      const max = Math.min(history.length, rest.length);
      let overlap = 0;
      for (let k = max; k >= 2; k--) {
        if (history.slice(history.length - k).join(" ") === rest.slice(0, k).join(" ")) { overlap = k; break; }
      }
      if (overlap === 0) break;
      rest = rest.slice(overlap);
      if (rest.length === 0) break;
    }
    if (rest.length > 0) out.push({ start: s.start, end: s.end, text: rest.join(" ") });
    history = [...history, ...curWords].slice(-40);
  }
  return out;
}

export function parseVtt(text: string): Seg[] {
  const toSec = (s: string): number => {
    const p = s.trim().split(":");
    const sec = parseFloat(p[p.length - 1]);
    const min = parseInt(p[p.length - 2] || "0", 10);
    const hr = p.length > 2 ? parseInt(p[0], 10) : 0;
    return hr * 3600 + min * 60 + sec;
  };
  const segs: Seg[] = [];
  let cur: { start: number; end: number; text: string[] } | null = null;
  const flush = () => {
    if (cur && cur.text.length) {
      const t = cur.text.join(" ")
        .replace(/<[^>]*>/g, "")
        .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
        .trim();
      if (t) segs.push({ start: cur.start, end: cur.end, text: t });
    }
    cur = null;
  };
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) { flush(); continue; }
    const m = t.match(/^([\d:.]+)\s*-->\s*([\d:.]+)/);
    if (m) {
      flush();
      cur = { start: toSec(m[1]), end: toSec(m[2]), text: [] };
      continue;
    }
    if (t === "WEBVTT" || t.startsWith("WEBVTT") || t.startsWith("NOTE") || t.startsWith("STYLE") || t.startsWith("REGION")) continue;
    if (cur) cur.text.push(t); // baris id cue (sebelum timestamp) diabaikan — cur masih null
  }
  flush();
  return dedupeSegs(segs);
}

/** Ambil subtitle YouTube (VTT, id lalu en) via yt-dlp — fast-path sebelum Whisper.
 *  Return Seg[] atau null kalau tidak ada/gagal. Tidak throw (gagal = fallback Whisper). */
export async function fetchVttSubs(
  url: string,
  dir: string,
  cookies: string | undefined,
  log: (l: string) => void
): Promise<Seg[] | null> {
  const base = path.join(dir, "subs");
  try {
    await ytdlpFetch(
      ["--skip-download", "--write-subs", "--write-auto-subs", "--sub-lang", "id,en", "--sub-format", "vtt", "-o", base + ".%(ext)s"],
      url, cookies, log
    );
  } catch {
    // yt-dlp gagal (mis. bot-check di semua varian client) — tapi file subtitle
    // kadang sudah terunduh oleh percobaan sebelumnya; jangan langsung menyerah,
    // lanjut cek file di bawah. Kalau tidak ada file, pemanggil lanjut ke Whisper.
    log("[sub] yt-dlp gagal — cek file subtitle yang mungkin sudah terunduh…");
  }
  // yt-dlp menulis subs.<lang>.vtt (atau subs.<lang>.auto.vtt); utamakan id
  const files = await fs.readdir(dir).catch(() => [] as string[]);
  const pick = (lang: string) => files.find((f) => f.startsWith("subs.") && f.includes(`.${lang}.`) && f.endsWith(".vtt"));
  const name = pick("id") || pick("en");
  if (!name) return null;
  const text = await fs.readFile(path.join(dir, name), "utf-8").catch(() => "");
  if (!text) return null;
  const segs = parseVtt(text);
  return segs.length ? segs : null;
}

/** Cari voice Piper lokal: env PIPER_VOICE (file .onnx) atau folder
 *  PIPER_VOICES_DIR / ~/piper-voices — ambil file .onnx pertama.
 *  Tidak ada → null (pemanggil fallback ke edge-tts). */
export function resolvePiperVoice(): string | null {
  const explicit = process.env.PIPER_VOICE || "";
  if (explicit) {
    try {
      if (statSync(explicit).isFile()) return explicit;
    } catch { /* lanjut cari folder */ }
  }
  const dir = process.env.PIPER_VOICES_DIR || path.join(os.homedir(), "piper-voices");
  try {
    const files = readdirSync(dir).filter((f) => f.endsWith(".onnx")).sort();
    if (files.length) return path.join(dir, files[0]);
  } catch { /* tidak ada */ }
  return null;
}

/** Normalisasi pilihan mesin suara dari form: nilai tidak valid → "edge". */
export function ttsEngine(inputs?: Record<string, string>): "edge" | "piper" | "f5" {
  const v = inputs?.tts;
  return v === "piper" || v === "f5" ? v : "edge";
}

/** Sintesis TTS → file audio. Default edge-tts (online); engine "piper" pakai
 *  voice lokal offline — kalau tidak ada voice, fallback ke edge-tts.
 *  Engine "f5" POST ke server F5-TTS (env F5_TTS_URL, OpenAI-compatible);
 *  belum dikonfigurasi / gagal → fallback ke edge-tts.
 *  Edge-tts gagal → coba Piper sekali (kalau ada voice lokal), baru throw.
 *  Piper dan F5 mengabaikan rate/pitch (prosody edge-tts). */
export async function ttsSynth(
  text: string,
  voice: string,
  out: string,
  rate = "+0%",
  log: (l: string) => void,
  pitch = "+0Hz",
  engine: "edge" | "piper" | "f5" = "edge"
): Promise<void> {
  const txtFile = out + ".txt";
  await fs.writeFile(txtFile, text, "utf8");
  if (engine === "piper") {
    const model = resolvePiperVoice();
    if (!model) {
      log("[tts] Piper: tidak ada voice lokal (PIPER_VOICE / ~/piper-voices) — fallback ke edge-tts");
    } else {
      log(`[tts] Piper offline · ${path.basename(model)} · ${text.length} karakter… (rate/pitch tidak dipakai Piper)`);
      const worker = path.join(process.cwd(), "worker", "piper_tts.py");
      const r = await run([PY, worker, "--model", model, "--text-file", txtFile, "--out", out], {
        env: ENV, timeout: 300_000,
      });
      await fs.rm(txtFile, { force: true });
      if (r.code !== 0) throw new Error("piper gagal: " + tailErr(r.stderr));
      return;
    }
  }
  if (engine === "f5") {
    const url = process.env.F5_TTS_URL || "";
    if (url) {
      log(`[tts] F5-TTS · ${url} · ${text.length} karakter… (rate/pitch tidak dipakai F5)`);
      try {
        const res = await fetch(`${url.replace(/\/$/, "")}/audio/speech`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: "f5-tts", input: text, voice, response_format: "mp3" }),
          signal: AbortSignal.timeout(300_000),
        });
        if (res.ok) {
          await fs.writeFile(out, Buffer.from(await res.arrayBuffer()));
          await fs.rm(txtFile, { force: true });
          return;
        }
        log(`[tts] F5-TTS gagal (HTTP ${res.status}) — fallback ke edge-tts`);
      } catch (e) {
        log(`[tts] F5-TTS gagal (${String((e as Error)?.message || e).slice(0, 80)}) — fallback ke edge-tts`);
      }
    } else {
      log("[tts] F5-TTS belum dikonfigurasi (env F5_TTS_URL kosong) — fallback ke edge-tts");
    }
  }
  const worker = path.join(process.cwd(), "worker", "tts.py");
  log(`[tts] ${voice} · ${text.length} karakter…`);
  try {
    const r = await run([PY, worker, "--voice", voice, "--text-file", txtFile, "--out", out, `--rate=${rate}`, `--pitch=${pitch}`], {
      env: ENV, timeout: 300_000,
    });
    if (r.code === 0) return;
    // edge-tts gagal — coba Piper offline sekali sebelum menyerah
    const model = resolvePiperVoice();
    if (!model) throw new Error("edge-tts gagal: " + tailErr(r.stderr));
    log(`[tts] edge-tts gagal — fallback Piper offline · ${path.basename(model)}… (rate/pitch tidak dipakai Piper)`);
    const pw = path.join(process.cwd(), "worker", "piper_tts.py");
    const pr = await run([PY, pw, "--model", model, "--text-file", txtFile, "--out", out], { env: ENV, timeout: 300_000 });
    if (pr.code !== 0) throw new Error("edge-tts gagal: " + tailErr(r.stderr) + " | piper gagal: " + tailErr(pr.stderr));
  } finally {
    await fs.rm(txtFile, { force: true });
  }
}

/** Render klip 9:16 + caption karaoke ala klipers (dipakai klip-ai & atur-manual).
 *  File .ass ditulis SEBELUM render dan DIHAPUS sesudahnya — dulu ada race:
 *  setTimeout hapus 60 detik bisa menyambar saat render masih >60s (caption hilang). */
export async function renderKlip(opts: {
  src: string; out: string; start: number; end: number;
  words?: Word[]; presetId: string; vertical?: boolean; positionY?: number;
}): Promise<void> {
  let assPath: string | null = null;
  if (opts.words?.length) {
    assPath = path.join(path.dirname(opts.out), `cap-${randomBytes(3).toString("hex")}.ass`);
    await fs.writeFile(
      assPath,
      buildAss(opts.words, {
        presetId: opts.presetId,
        clipStart: opts.start,
        clipEnd: opts.end,
        positionY: opts.positionY,
      })
    );
  }
  try {
    const vf =
      (opts.vertical !== false ? "crop=w='trunc(min(iw,ih*9/16)/2)*2':h=ih," : "") +
      "scale=540:960" +
      (assPath ? `,subtitles=filename='${assPath}':fontsdir='${FONTS_DIR}'` : "");
    const r = await run([
      "ffmpeg", "-y", "-hide_banner", "-ss", String(opts.start), "-i", opts.src,
      "-t", String(Math.max(opts.end - opts.start, 1)),
      "-vf", vf, "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
      "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", opts.out,
    ]);
    if (r.code !== 0) throw new Error("render gagal: " + tailErr(r.stderr));
  } finally {
    if (assPath) await fs.rm(assPath, { force: true });
  }
}

/* ── AI gratis via CLI z-ai (chat GLM, image gen) ─────────────────────── */

export async function zaiChat(system: string, prompt: string, log?: (l: string) => void): Promise<string> {
  // Provider dari Pengaturan (data/llm.json) kalau ada, kalau tidak dari env.
  // Semua provider OpenAI-compatible: POST {baseUrl}/chat/completions, Bearer key.
  // Key dicoba berurutan; kalau satu key habis / tidak valid (401/402/403/429),
  // otomatis pindah ke key berikutnya. 400/5xx bukan masalah key — langsung gagal.
  const { provider, baseUrl, model, keyEnv, apiKeys } = await resolveLLM();
  if (!apiKeys.length) throw new Error(`LLM ${provider} belum punya API key (isi di Pengaturan atau ${keyEnv})`);
  log?.(`[ai] memanggil LLM (${provider}/${model}, ${apiKeys.length} key)…`);
  const body = JSON.stringify({
    model,
    messages: [
      ...(system ? [{ role: "system" as const, content: system }] : []),
      { role: "user" as const, content: prompt },
    ],
  });
  let lastErr = "";
  for (let i = 0; i < apiKeys.length; i++) {
    let res: Response | null = null;
    try {
      res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKeys[i]}` },
        body,
        // tanpa timeout, request ke musang yang hang bisa menggantung ber menit-menit
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e) {
      lastErr = `fetch gagal: ${String(e).slice(0, 200)}`;
      if (i < apiKeys.length - 1) { log?.(`[ai] key ${i + 1}/${apiKeys.length} gagal, coba key berikutnya…`); continue; }
      break;
    }
    if (res.ok) {
      const j = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      return (j.choices?.[0]?.message?.content || "").trim();
    }
    lastErr = `(${res.status}) ${(await res.text()).slice(0, 300)}`;
    if (![401, 402, 403, 429].includes(res.status)) break; // bukan masalah key
    if (i < apiKeys.length - 1) log?.(`[ai] key ${i + 1}/${apiKeys.length} gagal ${lastErr.slice(0, 80)}, coba key berikutnya…`);
  }
  throw new Error(`LLM ${provider} gagal: semua ${apiKeys.length} key dicoba. Terakhir: ${lastErr}`);
}

/** Ambil objek JSON dari balasan LLM (tahan markdown fence). */
export function extractJson<T>(s: string): T {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(s);
  const body = (fenced ? fenced[1] : s).trim();
  const start = body.search(/[[{]/);
  const cand = start >= 0 ? body.slice(start) : body;
  try {
    return JSON.parse(cand) as T;
  } catch {
    // potong di bracket penutup terakhir
    const lastBrace = Math.max(cand.lastIndexOf("}"), cand.lastIndexOf("]"));
    return JSON.parse(cand.slice(0, lastBrace + 1)) as T;
  }
}

/** Gambar dari teks via 1min.ai (IMAGE_GENERATOR).
 *  Key 1min.ai dari Pengaturan/env (provider onemin). Model bisa ditimpa via
 *  env ONEMIN_IMAGE_MODEL (mis. flux-schnell — promptObject-nya ikut menyesuaikan).
 *  Default ideogram-3: Flux Schnell DITOLAK 1min.ai sejak 29 Nov 2026
 *  (400 UNSUPPORTED_MODEL untuk IMAGE_GENERATOR); ideogram-3 adalah model
 *  yang dipakai sebelum Flux dan format promptObject-nya sudah didukung.
 *  Biaya ideogram-3 ~90.000 kredit/gambar (Flux dulu 9.000).
 *  `size` "WxH" dipetakan ke aspect ratio Flux terdekat; tanpa size → 9:16. */

/** Minta LLM (provider aktif) menulis ulang prompt gambar jadi detail
 *  berbahasa Inggris (subjek, setting, cahaya, gaya, komposisi) — model
 *  gambar hasilnya jauh lebih bagus daripada prompt pendek Indonesia.
 *  Best-effort: gagal/lambat → pakai prompt asli, job tidak boleh gagal
 *  gara-gara ini. */
async function enhanceImagePrompt(prompt: string, log?: (l: string) => void): Promise<string> {
  try {
    const rich = await zaiChat(
      "You write image prompts for a text-to-image model. Reply with ONLY the rewritten prompt, one paragraph, in English, no quotes, no explanation.",
      `Rewrite this image prompt into a rich, detailed English prompt for a vertical 9:16 cinematic background for a narration video. Describe the subject, environment, lighting, mood, and composition in detail. Preserve the art style named in the prompt (for example flat 2D cartoon illustration) — do not turn it into a photorealistic photo. Keep the lower-center area dark and empty so big captions stay readable. Absolutely no text, no words, no letters, no watermark in the image.\n\nPrompt: ${prompt}`,
      log
    );
    const clean = rich.replace(/^["']|["']$/g, "").trim();
    if (clean.length < 40) return prompt;
    log?.("[ai] prompt gambar diperkaya via LLM");
    return clean;
  } catch {
    return prompt;
  }
}

export async function zaiImage(
  prompt: string,
  out: string,
  log?: (l: string) => void,
  size?: string
): Promise<void> {
  // Provider aktif musang → gambar via MusangAPI (gratis, kuota akun Muse).
  // 502 transient di-retry 1x; kalau tetap gagal → jatuh ke 1min.ai di bawah.
  const llm = await resolveLLM().catch(() => null);
  if (llm?.provider === "musang" && llm.apiKeys.length) {
    const ratios: Array<[number, string]> = [[1, "1:1"], [16 / 9, "16:9"], [9 / 16, "9:16"], [3 / 2, "3:2"], [2 / 3, "2:3"], [4 / 5, "4:5"], [5 / 4, "5:4"]];
    const sm = size?.match(/^(\d+)x(\d+)$/);
    const sr = sm ? +sm[1] / +sm[2] : 9 / 16;
    const ratio = ratios.reduce((a, b) => (Math.abs(b[0] - sr) < Math.abs(a[0] - sr) ? b : a))[1];
    const richPrompt = await enhanceImagePrompt(prompt, log);
    let lastErr = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(`${llm.baseUrl}/images/generations`, {
          method: "POST",
          headers: { Authorization: `Bearer ${llm.apiKeys[0]}`, "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: richPrompt, aspect_ratio: ratio, response_format: "url" }),
          signal: AbortSignal.timeout(300_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
        const j = (await res.json()) as { data?: Array<{ url?: string }> };
        const rel = j.data?.[0]?.url;
        if (!rel) throw new Error("musang tidak mengembalikan URL gambar");
        const url = rel.startsWith("http") ? rel : new URL(rel, llm.baseUrl).toString();
        const img = await fetch(url, { signal: AbortSignal.timeout(120_000) });
        if (!img.ok) throw new Error(`unduh gambar musang gagal: HTTP ${img.status}`);
        await fs.mkdir(path.dirname(out), { recursive: true });
        await fs.writeFile(out, Buffer.from(await img.arrayBuffer()));
        log?.("[ai] gambar dibuat via musang");
        return;
      } catch (e) {
        lastErr = (e as Error).message;
        log?.(`[ai] gambar musang gagal (percobaan ${attempt + 1}): ${lastErr}`);
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
    log?.(`[ai] musang gagal 2x (${lastErr}) — fallback ke 1min.ai`);
  }
  log?.("[ai] membuat gambar (1min.ai image)…");
  const apiKeys = await getProviderKeys("onemin");
  if (!apiKeys.length) throw new Error("key 1min.ai belum dipasang — isi di Pengaturan → Provider LLM → onemin");
  const model = process.env.ONEMIN_IMAGE_MODEL || "ideogram-3";
  const isFlux = model.includes("flux");
  // aspect ratio Flux terdekat dari "WxH" (hanya 768x1344 = 9:16 yang dipakai sekarang)
  const ratios: Array<[number, string]> = [[1, "1:1"], [16 / 9, "16:9"], [9 / 16, "9:16"], [3 / 2, "3:2"], [2 / 3, "2:3"], [4 / 5, "4:5"], [5 / 4, "5:4"]];
  const ratio = (() => {
    const m = size?.match(/^(\d+)x(\d+)$/);
    const r = m ? +m[1] / +m[2] : 9 / 16;
    return ratios.reduce((a, b) => (Math.abs(b[0] - r) < Math.abs(a[0] - r) ? b : a))[1];
  })();
  const body = JSON.stringify({
    type: "IMAGE_GENERATOR",
    model,
    promptObject: isFlux
      ? { prompt, num_images: 1, aspect_ratio: ratio, num_inference_steps: 4, go_fast: true, megapixels: "1", output_quality: 80 }
      : { prompt, num_images: 1, rendering_speed: "FLASH", ...(size ? { resolution: size } : { aspect_ratio: "9x16" }) },
  });
  let lastErr = "";
  for (let i = 0; i < apiKeys.length; i++) {
    const res = await fetch("https://api.1min.ai/api/features", {
      method: "POST",
      headers: { "API-KEY": apiKeys[i], "Content-Type": "application/json" },
      body,
      signal: AbortSignal.timeout(240_000),
    });
    if (!res.ok) {
      lastErr = `(${res.status}) ${(await res.text()).slice(0, 300)}`;
      if (![401, 402, 403, 429].includes(res.status)) break; // bukan masalah key
      continue;
    }
    const j = (await res.json()) as {
      aiRecord?: { temporaryUrl?: string; aiRecordDetail?: { responseObject?: { data?: Array<{ url?: string }> }; resultObject?: string[] } };
    };
    const url =
      j.aiRecord?.aiRecordDetail?.responseObject?.data?.[0]?.url ||
      j.aiRecord?.temporaryUrl || // Flux: responseObject kosong, URL ada di temporaryUrl
      j.aiRecord?.aiRecordDetail?.resultObject?.find((u) => u.startsWith("http"));
    if (!url) throw new Error("1min.ai image tidak mengembalikan URL gambar");
    const img = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!img.ok) throw new Error(`unduh gambar gagal: HTTP ${img.status}`);
    await fs.mkdir(path.dirname(out), { recursive: true });
    await fs.writeFile(out, Buffer.from(await img.arrayBuffer()));
    return;
  }
  throw new Error(`1min.ai image gagal: semua ${apiKeys.length} key dicoba. Terakhir: ${lastErr}`);
}

/** Edit gambar dengan REFERENSI (z-ai image-edit) — dipakai agar avatar/wajah
 *  konsisten antar frame storyboard: foto referensi di-ubah scene-nya, identitas dipertahankan.
 *  CLI image-edit tidak mengirim array `images` (bug) → panggil SDK langsung di sini;
 *  modul ini hanya dipakai server-side (tools/API) sesuai aturan SDK backend-only. */
export async function zaiImageEdit(
  prompt: string,
  refImage: string,
  out: string,
  log?: (l: string) => void,
  size?: CreateImageEditBody["size"]
): Promise<void> {
  log?.("[ai] mengedit gambar dari referensi (z-ai edit)…");
  const buf = await fs.readFile(refImage);
  const mime = /\.(jpe?g)$/i.test(refImage) ? "image/jpeg" : "image/png";
  const dataUrl = `data:${mime};base64,${buf.toString("base64")}`;
  const mod = await import("z-ai-web-dev-sdk");
  const zai = await (mod.default ?? mod).create();
  const resp = await zai.images.generations.edit({
    prompt,
    image: dataUrl,
    size: size || "768x1344",
  });
  const b64 = resp?.data?.[0]?.base64;
  if (!b64) throw new Error("z-ai edit tidak mengembalikan gambar");
  await fs.writeFile(out, Buffer.from(b64, "base64"));
}

/* ── Video generatif gratis (z-ai image-to-video) ────────────────────── */

type VideoTask = { id?: string; task_status?: string };

/** Mulai task image-to-video z-ai → task id. Frame lokal dibaca → data URL
 *  (base64) — SDK memPOST body apa adanya ke /video/generation. Gratis tapi
 *  berkuota: saat 429 caller memutuskan fallback engine lain. */
export async function zaiVideoStart(
  imagePath: string,
  prompt: string,
  log?: (l: string) => void,
  opts?: { duration?: number; fps?: number; quality?: "speed" | "quality" }
): Promise<string> {
  const buf = await fs.readFile(imagePath);
  const mime = /\.(jpe?g)$/i.test(imagePath) ? "image/jpeg" : "image/png";
  const dataUrl = `data:${mime};base64,${buf.toString("base64")}`;
  log?.("[aivideo] kirim task image-to-video…");
  const mod = await import("z-ai-web-dev-sdk");
  const zai = await (mod.default ?? mod).create();
  const t = (await zai.video.generations.create({
    prompt,
    image_url: dataUrl,
    quality: opts?.quality || "speed",
    with_audio: false,
    fps: opts?.fps || 30,
    duration: opts?.duration || 5,
  })) as VideoTask;
  if (!t?.id) throw new Error("z-ai video tidak mengembalikan task id");
  return t.id;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Poll hasil task video z-ai → URL mp4. 429/5xx ditunggu dgn backoff (kuota
 *  sandbox bisa pulih beberapa menit kemudian) — total menunggu dibatasi maxWaitMs. */
export async function zaiVideoWait(
  taskId: string,
  log?: (l: string) => void,
  maxWaitMs = 8 * 60_000
): Promise<string> {
  const mod = await import("z-ai-web-dev-sdk");
  const zai = await (mod.default ?? mod).create();
  const t0 = Date.now();
  let nextRetryDelay = 20_000;
  while (Date.now() - t0 < maxWaitMs) {
    await sleep(5000);
    let st;
    try {
      st = (await zai.async.result.query(taskId)) as VideoTask & {
        video_url?: string; url?: string; video?: string;
        video_result?: Array<{ url: string }>;
      };
    } catch (e) {
      const msg = String((e as Error).message || e);
      if (/429|too many requests/i.test(msg)) {
        log?.(`[aivideo] kuota 429 — tunggu ${nextRetryDelay / 1000}s…`);
        await sleep(nextRetryDelay);
        nextRetryDelay = Math.min(nextRetryDelay * 2, 60_000);
        continue;
      }
      if (/^timeout|500|502|503/i.test(msg)) continue; // jitter jaringan — coba lagi
      throw new Error("z-ai video poll: " + msg.slice(0, 120));
    }
    if (st?.task_status === "SUCCESS") {
      const url = st.video_url || st.url || st.video || st.video_result?.[0]?.url;
      if (!url) throw new Error("z-ai video sukses tanpa url");
      return url;
    }
    if (st?.task_status === "FAIL") throw new Error("z-ai video gagal di server");
  }
  throw new Error("z-ai video timeout menunggu hasil");
}

/** Unduh file dari URL (hasil video gen) → path lokal. */
export async function downloadTo(url: string, out: string): Promise<void> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`unduh gagal HTTP ${r.status}`);
  const ab = Buffer.from(await r.arrayBuffer());
  if (ab.length < 10_000) throw new Error("unduhan terlalu kecil — kemungkinan error page");
  await fs.writeFile(out, ab);
}
