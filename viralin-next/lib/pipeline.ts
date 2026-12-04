import { promises as fs } from "fs";
import path from "path";
import { randomUUID } from "crypto";
import { DATA, jobs, persist, type Clip, type Job, type Stage } from "./store";
import { buildAss, DEFAULT_PRESET, type Word } from "./captions";
import { runTool } from "./toolrun";
import { ytdlpFetch, transcribe, fetchVttSubs, zaiChat, extractJson, ttsSynth, ttsEngine, type Seg } from "./mediakit";
import { run, tailErr } from "./exec";
import { FONTS_DIR, PY, ENV } from "./config";
import { queueStats } from "./queue";

const STAGES: Array<[string, string]> = [
  ["download", "⬇️ yt-dlp — unduh audio"],
  ["probe", "🔎 ffprobe — durasi & metadata"],
  ["transcribe", "🎙️ faster-whisper — transkrip + timestamp"],
  ["analyze", "🧠 pilih momen — LLM + kepadatan ujaran"],
  ["render", "🎬 ffmpeg — render klip 9:16 + caption"],
];

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

const TOOL_STAGES: Array<[string, string]> = [
  ["sumber", "📥 siapkan sumber (unduh/upload)"],
  ["proses", "⚙️ proses tool"],
  ["hasil", "📦 susun hasil"],
];

export function createJob(
  url: string,
  preset?: string,
  tool = "klip-ai",
  inputs?: Record<string, string>
): Job {
  const id = randomUUID().slice(0, 8);
  const stages = tool === "klip-ai"
    ? STAGES
    : TOOL_STAGES;
  const job: Job = {
    id,
    url,
    title: url,
    status: "queued",
    createdAt: Date.now(),
    captionPreset: preset || DEFAULT_PRESET,
    tool,
    inputs,
    files: tool === "klip-ai" ? undefined : [],
    texts: tool === "klip-ai" ? undefined : [],
    stages: stages.map(([name, label]) => ({ name, label, status: "pending" })),
    logs: [],
    clips: [],
  };
  jobs.set(id, job);
  // log pipeline pertama: job lahir + kondisi antrean saat itu
  const q = queueStats();
  pushLog(job, `[job] dibuat · tool ${tool}${preset ? ` · preset ${preset}` : ""} · antrean ${q.active} jalan / ${q.waiting} menunggu`);
  return job;
}

function setStage(job: Job, name: string, status: Stage["status"]) {
  const s = job.stages.find((x) => x.name === name);
  if (!s) return;
  if (status === "run") {
    // penanda mulai tahap + simpan waktu mulai utk durasi
    s.status = "run";
    s.ms = undefined;
    s.since = Date.now();
    pushLog(job, `▶️ ${s.label}`);
  } else if (status === "done" || status === "fail") {
    s.status = status;
    s.ms = Date.now();
    const dur = s.since ? ` — ${((s.ms - s.since) / 1000).toFixed(1)}s` : "";
    pushLog(job, (status === "done" ? "✅ " : "❌ ") + s.label + (status === "done" ? dur : ""));
  }
}

function pushLog(job: Job, line: string, persistToo = false) {
  // setiap baris beri timestamp agar urutan pipeline terbaca jelas di UI
  const t = new Date();
  const hh = String(t.getHours()).padStart(2, "0");
  const mm = String(t.getMinutes()).padStart(2, "0");
  const ss = String(t.getSeconds()).padStart(2, "0");
  const text = `[${hh}:${mm}:${ss}] ${line.slice(0, 240)}`;
  job.logs.push(text);
  if (job.logs.length > 160) job.logs.splice(0, job.logs.length - 140);
  // mirror ke console server — jejak pipeline tiap job ikut tercatat di log proses
  console.log(`[pipeline ${job.id}] ${line.slice(0, 240)}`);
  if (persistToo) void persist(job);
}

/** Ringkasan tahap utk log akhir pipeline: nama:status(durasi). */
function stageSummary(job: Job): string {
  return job.stages
    .map((s) => {
      const dur = s.since && s.ms ? `(${((s.ms - s.since) / 1000).toFixed(1)}s)` : "";
      return `${s.name}:${s.status}${dur}`;
    })
    .join(" · ");
}

type Proposal = { start: number; end: number; score: number };

/** Anti-cluster/spread (ala ClipFlow _spread_clustered_timestamps):
 *  kalau momen terpilih numpuk di <30% durasi video, pilih ulang dari pool
 *  (urut skor desc) dengan jarak antar-start minimal dur/maxClips, lalu isi
 *  sisa slot dengan skor tertinggi yang tidak tumpang tindih. Variasi
 *  didahulukan atas skor tertinggi yang numpuk — momen skor tinggi bisa
 *  kegeser momen skor lebih rendah yang jauh. Kalau tidak ada kandidat yang
 *  nyebar, hasil lama dipakai. */
export function spreadMoments(pool: Proposal[], picked: Proposal[], dur: number, maxClips: number): Proposal[] {
  if (picked.length < 2 || dur <= 0 || !pool.length) return picked;
  const spanOf = (ps: Proposal[]) => Math.max(...ps.map((p) => p.start)) - Math.min(...ps.map((p) => p.start));
  if (spanOf(picked) >= dur * 0.3) return picked; // sudah nyebar
  const minGap = dur / Math.max(1, maxClips);
  const byScore = [...pool].sort((a, b) => b.score - a.score);
  const repicked: Proposal[] = [];
  for (const c of byScore) {
    if (repicked.length >= picked.length) break;
    if (repicked.every((p) => c.end <= p.start || c.start >= p.end)
      && repicked.every((p) => Math.abs(c.start - p.start) >= minGap)) {
      repicked.push(c);
    }
  }
  if (repicked.length < 2 || spanOf(repicked) <= spanOf(picked)) return picked;
  // isi sisa slot dengan skor tertinggi yang tidak tumpang tindih (jumlah klip tetap)
  for (const c of byScore) {
    if (repicked.length >= picked.length) break;
    if (!repicked.includes(c) && repicked.every((p) => c.end <= p.start || c.start >= p.end)) {
      repicked.push(c);
    }
  }
  return repicked.sort((a, b) => a.start - b.start);
}

export function pickProposals(segs: Seg[], cuts: number[], dur: number, maxClips = 6): Proposal[] {
  const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
  const cands: Array<Proposal & { words: number }> = [];
  for (let i = 0; i < segs.length; i++) {
    const start = segs[i].start;
    let bestEnd = 0, bestJ = -1, bestPen = 1e9;
    for (let j = i; j < segs.length; j++) {
      const d = segs[j].end - start;
      if (d > 45) break;
      if (d < 15) continue;
      const pen = Math.abs(d - 30) / 30;
      if (pen < bestPen) { bestPen = pen; bestEnd = segs[j].end; bestJ = j; }
    }
    if (bestEnd <= 0) continue;
    const d = bestEnd - start;
    const w = segs.slice(i, bestJ + 1).reduce((a, s) => a + words(s.text), 0);
    const cutsIn = cuts.filter((t) => t > start + 0.2 && t < bestEnd - 0.2).length;
    const score = r2((w / d) * 3 + (cutsIn / d) * 8);
    cands.push({ start: r2(start), end: r2(bestEnd), score, words: w });
  }
  cands.sort((a, b) => b.score - a.score);
  const picked: Proposal[] = [];
  for (const c of cands) {
    if (picked.length >= maxClips) break;
    if (picked.every((p) => c.end <= p.start || c.start >= p.end)) {
      picked.push({ start: c.start, end: c.end, score: c.score });
    }
  }
  if (!picked.length) {
    // fallback: window tunggal awal video / berbasis scene
    if (cuts.length >= 3) {
      for (let i = 0; i < cuts.length - 1 && picked.length < maxClips; i++) {
        const start = cuts[i];
        const end = cuts.find((t) => t > start + 15 && t <= start + 45);
        if (end && picked.every((p) => end <= p.start || start >= p.end)) {
          picked.push({ start: r2(start), end: r2(end), score: 0 });
        }
      }
    }
    if (!picked.length && dur > 15) {
      picked.push({ start: 0, end: r2(Math.min(30, dur)), score: 0 });
    }
  }
  return spreadMoments(cands, picked, dur, maxClips);
}

/** Setting AI clipper (ala ClipFlow: min score, maks klip, durasi min/maks).
 *  Dibaca dari form tool (job.inputs); nilai tidak valid → default. */
export type ClipSettings = { minScore: number; maxClips: number; minDur: number; maxDur: number };

/** Potong senyap ON kalau form klip-ai memilih silence=ya (default OFF — perilaku lama). */
export function silenceEnabled(inputs?: Record<string, string>): boolean {
  return inputs?.silence === "ya";
}

const AUTO_EDITOR = process.env.VL_AUTO_EDITOR || "auto-editor";

/** Potong bagian senyap dari klip jadi pakai auto-editor (mode audio default,
 *  margin 0.3s). Return true kalau file hasil valid — pemanggil yang ganti file asli.
 *  Gagal / binary tidak ada → false, klip asli tetap dipakai (tidak pernah gagalkan job). */
export async function trimSilence(src: string, out: string, log: (l: string) => void): Promise<boolean> {
  const r = await run([AUTO_EDITOR, src, "--edit", "audio", "--margin", "0.3s", "--no-open", "-o", out], { timeout: 600_000 });
  if (r.code !== 0) {
    log(`[silence] auto-editor gagal — pakai klip asli (${tailErr(r.stderr).slice(0, 100)})`);
    return false;
  }
  const st = await fs.stat(out).catch(() => null);
  if (!st || st.size < 10_000) return false;
  return true;
}
/** Tempel intro di depan klip (Issei-style, 5 dtk). Intro 720x1280 30fps —
 *  diskalakan ke 540x960 + fps disamakan 30, lalu concat + re-encode.
 *  Gagal → false, klip asli tetap dipakai (job tidak gagal). */
async function prependIntro(clipPath: string, introPath: string, tmpPath: string, log: (l: string) => void): Promise<boolean> {
  const r = await run([
    "ffmpeg", "-y",
    "-i", introPath, "-i", clipPath,
    "-filter_complex",
    "[0:v]scale=540:960,setsar=1,fps=30[introv];[0:a]anull[introa];[1:v]fps=30[clipv];[introv][introa][clipv][1:a]concat=n=2:v=1:a=1[v][a]",
    "-map", "[v]", "-map", "[a]",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
    "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k",
    "-movflags", "+faststart", tmpPath,
  ], { timeout: 300_000 });
  if (r.code !== 0) {
    log(`[intro] gagal ditempel — pakai klip asli (${tailErr(r.stderr).slice(0, 100)})`);
    await fs.rm(tmpPath, { force: true });
    return false;
  }
  const st = await fs.stat(tmpPath).catch(() => null);
  if (!st || st.size < 10_000) {
    await fs.rm(tmpPath, { force: true });
    return false;
  }
  await fs.rename(tmpPath, clipPath);
  return true;
}

/** Ambil hook dari transkrip klip: kalimat pertama dalam [start, end],
 *  dipotong ~12 kata, dibelah 2 baris (huruf besar) + kalimat asli buat TTS.
 *  Tidak ada teks → null. */
function hookForClip(segs: Seg[], start: number, end: number): { lines: [string, string]; sentence: string } | null {
  const text = segs.filter((s) => s.end > start && s.start < end).map((s) => s.text).join(" ").replace(/\s+/g, " ").trim();
  if (!text) return null;
  const m = text.match(/^[^.!?]+[.!?]?/);
  let sent = (m ? m[0] : text).trim();
  // kalimat pertama terlalu pendek (mis. "Iya.") -> ambil kalimat berikutnya
  if (sent.length < 15) {
    const rest = text.slice(sent.length).trim();
    const m2 = rest.match(/^[^.!?]+[.!?]?/);
    if (m2 && m2[0].trim().length > sent.length) sent = m2[0].trim();
  }
  if (sent.length > 70) sent = sent.slice(0, 70).replace(/\s+\S*$/, "").trim();
  if (!sent) return null;
  const words = sent.replace(/[.!?,]+$/g, "").split(/\s+/).filter(Boolean).slice(0, 12);
  if (!words.length) return null;
  const half = Math.ceil(words.length / 2);
  const line1 = words.slice(0, half).join(" ").toUpperCase();
  const line2 = words.slice(half).join(" ").toUpperCase();
  if (!/[.!?]$/.test(sent)) sent += ".";
  return { lines: [line1, line2], sentence: sent };
}

/** ASS 2 baris hook buat intro (Archivo Black, putih + outline hitam, atas). */
function introAss(lines: [string, string]): string {
  const esc = (s: string) => s.replace(/[{}\\]/g, "");
  const ev = [
    `Dialogue: 0,0:00:00.30,0:00:05.00,Hook,,0,0,0,,${esc(lines[0])}`,
    lines[1] ? `Dialogue: 0,0:00:01.00,0:00:05.00,Hook,,0,0,0,,${esc(lines[1])}` : "",
  ].filter(Boolean).join("\n");
  return `[Script Info]
ScriptType: v4.00+
PlayResX: 540
PlayResY: 960
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Hook,Archivo Black,36,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,1,0,0,0,100,100,0,0,1,4,0,8,20,20,60,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${ev}
`;
}

/** Generate intro Issei per-klip: frame tengah segmen → cutout orang (rembg)
 *  + hook dari transkrip klip itu + TTS → video 5s 540x960.
 *  Gagal di langkah mana pun → null (klip tanpa intro, job tetap jalan).
 *  Tanpa orang → intro teks saja; TTS gagal → intro tanpa suara. */
async function makeClipIntro(opts: {
  segSrc: string; segDur: number; segs: Seg[]; start: number; end: number;
  dir: string; cid: string; log: (l: string) => void;
  engine: "edge" | "piper" | "f5";
}): Promise<{ path: string; dur: number } | null> {
  const { segSrc, segDur, segs, start, end, dir, cid, log, engine } = opts;
  const hook = hookForClip(segs, start, end);
  if (!hook) { log("[intro] tidak ada teks hook — lewati intro"); return null; }
  const frame = path.join(dir, `intro-frame-${cid}.jpg`);
  const cutout = path.join(dir, `intro-cutout-${cid}.png`);
  const ttsMp3 = path.join(dir, `intro-tts-${cid}.mp3`);
  const assPath = path.join(dir, `intro-${cid}.ass`);
  const outPath = path.join(dir, `intro-${cid}.mp4`);
  try {
    const mid = Math.max(0.5, segDur / 2);
    const fr = await run(["ffmpeg", "-y", "-v", "error", "-ss", String(mid), "-i", segSrc, "-frames:v", "1", "-vf", "scale=720:-1", frame], { timeout: 60_000 });
    if (fr.code !== 0) return null;
    const worker = path.join(process.cwd(), "worker", "intro_cutout.py");
    const cr = await run([PY, worker, "--in", frame, "--out", cutout, "--tight"], { env: ENV, timeout: 180_000 });
    const hasPerson = cr.code === 0;
    if (!hasPerson) log("[intro] tidak ada orang di frame — intro teks saja");
    let hasAudio = false;
    try {
      await ttsSynth(hook.sentence, "id-ID-ArdiNeural", ttsMp3, "+0%", log, "+0Hz", engine);
      hasAudio = true;
    } catch (e) {
      log(`[intro] TTS gagal, coba lagi sekali (${String((e as Error)?.message || e).slice(0, 80)})`);
      try {
        await ttsSynth(hook.sentence, "id-ID-ArdiNeural", ttsMp3, "+0%", log, "+0Hz", engine);
        hasAudio = true;
      } catch (e2) {
        log(`[intro] TTS gagal — intro tanpa suara (${String((e2 as Error)?.message || e2).slice(0, 80)})`);
      }
    }
    await fs.writeFile(assPath, introAss(hook.lines));
    const filt = hasPerson
      ? `[0:v]scale=540:960:force_original_aspect_ratio=increase,crop=540:960,gblur=sigma=40,eq=brightness=-0.2:saturation=1.15[bg];[1:v]scale=540:-1[person];[bg][person]overlay=0:H-h[bg2];[bg2]subtitles=filename='${assPath}':fontsdir='${FONTS_DIR}'[v]`
      : `[0:v]scale=540:960:force_original_aspect_ratio=increase,crop=540:960,gblur=sigma=40,eq=brightness=-0.2:saturation=1.15,subtitles=filename='${assPath}':fontsdir='${FONTS_DIR}'[v]`;
    const args: string[] = ["ffmpeg", "-y", "-v", "error", "-framerate", "30", "-loop", "1", "-i", frame];
    if (hasPerson) args.push("-i", cutout);
    // intro HARUS punya trek audio — kalau TTS gagal, pakai senyap. Kalau tidak,
    // prependIntro pecah di [0:a] dan klip jadi tanpa intro (job 038b19de).
    if (hasAudio) args.push("-i", ttsMp3);
    else args.push("-f", "lavfi", "-t", "5", "-i", "anullsrc=r=44100:cl=stereo");
    args.push("-filter_complex", filt, "-map", "[v]");
    args.push("-map", `${hasPerson ? 2 : 1}:a`);
    args.push("-t", "5", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p");
    args.push("-c:a", "aac", "-b:a", "128k");
    args.push("-movflags", "+faststart", outPath);
    const rr = await run(args, { timeout: 120_000 });
    await fs.rm(frame, { force: true });
    await fs.rm(cutout, { force: true });
    await fs.rm(ttsMp3, { force: true });
    await fs.rm(assPath, { force: true });
    if (rr.code !== 0) { log(`[intro] render gagal (${tailErr(rr.stderr).slice(0, 80)})`); return null; }
    const st = await fs.stat(outPath).catch(() => null);
    if (!st || st.size < 10_000) return null;
    return { path: outPath, dur: 5 };
  } catch (e) {
    log(`[intro] gagal: ${String((e as Error)?.message || e).slice(0, 80)}`);
    await fs.rm(outPath, { force: true }).catch(() => {});
    return null;
  }
}

export function clipSettings(inputs?: Record<string, string>): ClipSettings {
  const num = (v: string | undefined, def: number, lo: number, hi: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
  };
  const minDur = num(inputs?.min_dur, 15, 5, 120);
  const maxDur = Math.max(minDur, num(inputs?.max_dur, 45, 15, 300));
  return {
    minScore: num(inputs?.min_score, 7, 1, 10),
    // tanpa batas atas: semua momen skor >= minScore diambil (dulu di-cap 10)
    maxClips: Math.max(1, Math.round(Number(inputs?.max_clips) || 6)),
    minDur,
    maxDur,
  };
}

/** Validasi momen dari LLM: clamp ke durasi, minDur-maxDur dtk, tidak tumpang tindih, maks `max`, urut. */
export function sanitizeMoments(
  momen: Array<{ mulai?: number; selesai?: number; skor?: number }>,
  dur: number,
  max = 3,
  minDur = 15,
  maxDur = 45
): Proposal[] {
  const out: Proposal[] = [];
  for (const m of momen || []) {
    const start = r2(Math.max(0, Number(m.mulai) || 0));
    const end = r2(Math.min(dur, Number(m.selesai) || 0));
    if (end - start < minDur || end - start > maxDur) continue;
    if (out.some((p) => start < p.end && end > p.start)) continue; // tumpang tindih
    out.push({ start, end, score: r2(Number(m.skor) || 0) });
    if (out.length >= max) break;
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Deteksi tipe konten dari transkrip via skor keyword (ala ClipFlow ai.py).
 *  Gaming: kata berat ×3 (×2 kalau <3), kata ringan ×1 (hanya kalau kata berat >=3),
 *  penalti ×0.6 kalau banyak kata non-gameplay. Tipe dipakai kalau skornya
 *  mencapai ambang (gaming >=5, lainnya >=3), kalau tidak → "general". */
export type ContentType = "gaming" | "podcast" | "music" | "tutorial" | "split" | "general";
export function detectContentType(segs: Seg[]): { type: ContentType; scores: Record<string, number> } {
  const text = segs.map((s) => s.text).join(" ").toLowerCase();
  const has = (kws: string[]) => kws.filter((k) => text.includes(k)).length;
  const gamingHeavy = ["teamfight", "team fight", "clutch", "savage", "maniac", "legendary", "pentakill", "mvp", "turnamen", "tournament", "mlbb", "mobile legends", "pubg", "valorant", "free fire", "mpl", "ranked", "baron", "lord", "turtle", "jungle", "gank", "kill streak", "double kill", "triple kill", "first blood", "gold lane", "mid lane"];
  const gamingLight = ["kill", "tower", "hero", "skill", "ultimate", "respawn", "dragon", "creep", "minion", "farm", "gg", "rank", "mythic", "damage", "heal", "carry", "support", "tank", "assassin", "mage", "marksman", "fighter", "match", "round"];
  const nonGameplay = ["subscribe", "like video", "follow", "share", "notification", "comment", "instagram", "tiktok", "youtube channel", "discord", "donasi", "lobby", "hero selection", "draft pick", "menu", "settings", "review", "unboxing", "selamat datang", "halo semuanya", "terima kasih", "jangan lupa", "sampai jumpa"];
  const podcastKw = ["cerita", "ngobrol", "bahas", "podcast", "menurut saya", "saya rasa", "opini", "pendapat", "topik", "episode", "pendengar", "tamu", "wawancara", "interview", "sharing", "pengalaman", "curhat", "story time", "jadi gini", "beneran", "serius", "cinta", "pacar", "mantan", "hubungan", "bucin", "trending", "viral", "fyp"];
  const musicKw = ["lirik", "lyrics", "lagu", "music", "nyanyi", "chorus", "verse", "bridge", "reff", "melody", "album", "music video", "cover", "remix", "dj", "beat", "instrumental", "chord", "kunci gitar"];
  const tutorialKw = ["tutorial", "cara", "how to", "langkah", "mudah", "pertama", "kedua", "selanjutnya", "setting", "pengaturan", "install", "download", "ikuti", "caranya", "langkahnya"];
  const heavy = has(gamingHeavy);
  const light = has(gamingLight);
  let gaming = heavy >= 3 ? heavy * 3 + light : heavy * 2;
  if (has(nonGameplay) > 8) gaming = Math.floor(gaming * 0.6);
  const scores: Record<string, number> = {
    gaming,
    podcast: has(podcastKw),
    music: has(musicKw),
    tutorial: has(tutorialKw),
  };
  const best = (Object.entries(scores).sort((a, b) => b[1] - a[1])[0] || ["general", 0]) as [string, number];
  const minScore: Record<string, number> = { gaming: 5, podcast: 3, music: 3, tutorial: 3 };
  const type = best[1] >= (minScore[best[0]] ?? 99) ? (best[0] as ContentType) : "general";
  return { type, scores };
}

/** Instruksi tambahan per tipe konten untuk system prompt LLM (1 baris tiap tipe). */
const TYPE_PROMPT: Record<ContentType, string> = {
  gaming: "Konten gaming: cari momen aksi (teamfight, kill beruntun, clutch, comeback, curi objective) — abaikan intro, lobby, draft pick, dan ajakan subscribe.",
  podcast: "Konten podcast/obrolan: cari opini tajam, cerita lucu, momen emosional, perdebatan, atau pengakuan mengejutkan — yang bisa berdiri sendiri sebagai klip.",
  music: "Konten musik: cari bagian chorus/hook yang paling catchy, drop, atau momen energi tinggi.",
  tutorial: "Konten tutorial: cari langkah penting, tips kunci, demo, dan hasil akhir (before/after).",
  split: "Konten split-screen (facecam + gameplay): cari momen reaksi facecam yang sinkron dengan aksi gameplay — momen kocak, kaget, atau clutch.",
  general: "",
};

/** Potong transkrip ke budget karakter dengan sampling merata (awal/tengah/akhir tetap terwakili). */
function capTranscript(lines: string[], maxChars: number): string {
  const full = lines.join("\n");
  if (full.length <= maxChars) return full;
  const step = Math.ceil(full.length / maxChars);
  return lines.filter((_, i) => i % step === 0).join("\n").slice(0, maxChars);
}

/** Satu jendela 25 menit → maks 2 momen via LLM. Gagal → null (jendela lain tetap jalan). */
async function pickWindowLLM(winSegs: Seg[], winStart: number, winEnd: number, dur: number, job: Job, cs: ClipSettings, ctype: ContentType = "general"): Promise<Proposal[] | null> {
  const transkrip = capTranscript(
    winSegs.map((s) => `[${s.start.toFixed(1)}–${s.end.toFixed(1)}s] ${s.text}`),
    25000
  );
  if (!transkrip) return null;
  try {
    const raw = await zaiChat(
      'Kamu analis konten viral TikTok/Reels Indonesia. Pilih momen terbaik dari transkrip untuk dijadikan klip pendek. Balas HANYA JSON: {"momen":[{"mulai":0,"selesai":30,"skor":8.5,"alasan":"..."}]}. ' +
        `Maks 2 momen, tiap momen ${cs.minDur}-${cs.maxDur} detik (ideal ±30 detik), tidak tumpang tindih, dalam durasi video. Skor 1-10 seberapa viral momen itu (hook, emosi, layak dishare). Prioritaskan hook kuat di awal, momen emosional/energi tinggi, dan kalimat yang utuh (jangan potong di tengah kalimat).` +
        (TYPE_PROMPT[ctype] ? ` ${TYPE_PROMPT[ctype]}` : ""),
      `Durasi video: ${Math.round(dur)}s. Jendela analisis ini: ${winStart}–${winEnd}s — pilih momen HANYA dalam jendela ini.\nTranskrip ber-timestamp:\n${transkrip}`,
      (l) => pushLog(job, l)
    );
    const j = extractJson<{ momen?: Array<{ mulai?: number; selesai?: number; skor?: number; alasan?: string }> }>(raw);
    const out = sanitizeMoments(j.momen || [], dur, 2, cs.minDur, cs.maxDur);
    if (!out.length) return null;
    return out;
  } catch (e) {
    pushLog(job, `[ai] jendela ${winStart}–${winEnd}s gagal, dilewati — ${String((e as Error)?.message || e).slice(0, 120)}`);
    return null;
  }
}

/** Ambil skor motion per detik untuk video gaming (ala ClipFlow gaming.py).
 *  Download video low-res (<=360p) lalu jalankan worker/motion.py (OpenCV,
 *  CPU saja). Return Map detik->skor, atau null kalau gagal / OpenCV tidak ada
 *  — pemanggil lanjut tanpa sinyal motion (fallback aman). */
async function fetchMotion(
  url: string,
  dir: string,
  cookies: string | undefined,
  log: (l: string) => void
): Promise<Map<number, number> | null> {
  const low = path.join(dir, "motion.%(ext)s");
  try {
    await ytdlpFetch(
      ["--no-cache-dir", "--no-warnings", "--newline",
       "-f", "worstvideo[height<=360]/worstvideo/worst",
       "-o", low],
      url, cookies, log
    );
    let vid = "";
    for (const f of await fs.readdir(dir)) {
      if (f.startsWith("motion.")) vid = path.join(dir, f);
    }
    if (!vid) return null;
    const outJson = path.join(dir, "motion.json");
    const worker = path.join(process.cwd(), "worker", "motion.py");
    const r = await run([PY, worker, vid, "--out", outJson], { timeout: 600_000 });
    if (r.code !== 0) {
      log(`[motion] gagal (OpenCV belum terpasang?) — lanjut tanpa sinyal motion`);
      return null;
    }
    const data = JSON.parse(await fs.readFile(outJson, "utf-8")) as { points?: Array<{ time: number; score: number }> };
    const map = new Map<number, number>();
    for (const p of data.points || []) map.set(Math.floor(p.time), p.score);
    if (!map.size) return null;
    log(`[motion] ${map.size} titik motion siap`);
    return map;
  } catch (e) {
    log(`[motion] gagal — lanjut tanpa sinyal motion (${String((e as Error)?.message || e).slice(0, 100)})`);
    return null;
  }
}

/** Rata-rata skor motion dalam [start, end) dari Map detik->skor. */
export function avgMotion(motion: Map<number, number> | null, start: number, end: number): number {
  if (!motion || !motion.size) return 0;
  let sum = 0, n = 0;
  for (let t = Math.floor(start); t < end; t++) {
    const v = motion.get(t);
    if (v !== undefined) { sum += v; n++; }
  }
  return n ? sum / n : 0;
}

/** Boost skor momen berdasar motion relatif (gaming): momen dengan motion
 *  tertinggi di video dapat +1.0, sisanya proporsional. Tanpa motion → tidak berubah. */
export function applyMotionBoost(
  ranked: Array<{ mulai: number; selesai: number; skor: number }>,
  motion: Map<number, number> | null
): Array<{ mulai: number; selesai: number; skor: number }> {
  if (!motion || !motion.size) return ranked;
  const maxMotion = Math.max(0, ...motion.values());
  if (maxMotion <= 0) return ranked;
  return ranked.map((m) => ({
    ...m,
    skor: r2(m.skor + (avgMotion(motion, m.mulai, m.selesai) / maxMotion) * 1.0),
  }));
}

/** Kepadatan dialog dalam [start, end): kata per detik (ala ClipFlow podcast.py).
 *  Dialog padat = percakapan intens = kandidat highlight podcast. */
export function dialogueDensity(segs: Seg[], start: number, end: number): number {
  const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
  let w = 0;
  for (const s of segs) {
    if (s.start >= start && s.start < end) w += words(s.text);
  }
  const d = end - start;
  return d > 0 ? w / d : 0;
}

/** Bonus skor dari kepadatan dialog: di atas rata-rata bicara normal (~2.5 kata/dtk)
 *  dapat bonus sampai +0.5. Sinyal ranking tambahan (tie-breaker yang lembut). */
export function applyDensityBoost(
  ranked: Array<{ mulai: number; selesai: number; skor: number }>,
  segs: Seg[]
): Array<{ mulai: number; selesai: number; skor: number }> {
  return ranked.map((m) => {
    const d = dialogueDensity(segs, m.mulai, m.selesai);
    const bonus = Math.min(0.5, Math.max(0, (d - 2.5) * 0.2));
    return { ...m, skor: r2(m.skor + bonus) };
  });
}

/** Skor pacing 0-10 untuk [start, end) dari transkrip (ala ClipFlow ai_enhanced #8).
 *  Bicara cepat + kalimat pendek bervariasi + banyak tanda seru/tanya = pacing tinggi. */
export function pacingScore(segs: Seg[], start: number, end: number): number {
  const text = segs.filter((s) => s.start >= start && s.start < end).map((s) => s.text).join(" ");
  const words = text.split(/\s+/).filter(Boolean);
  const d = end - start;
  if (d <= 0 || !words.length) return 0;
  const wps = words.length / d;
  const sentences = text.split(/[.!?]+/).map((s) => s.trim()).filter((s) => s.length > 3);
  const sentLens = sentences.map((s) => s.split(/\s+/).filter(Boolean).length);
  const avgSentLen = sentLens.length ? sentLens.reduce((a, b) => a + b, 0) / sentLens.length : 0;
  const sentVar = sentLens.length ? sentLens.reduce((a, l) => a + (l - avgSentLen) ** 2, 0) / sentLens.length : 0;
  const sentStd = Math.sqrt(sentVar);
  const punctEnergy = ((text.split("!").length - 1) + (text.split("?").length - 1)) / words.length;
  let pace = 3.0;
  if (wps > 3.0) pace += Math.min(3.0, (wps - 2.5) * 2.0);
  else if (wps < 1.5) pace -= 1.0;
  if (sentLens.length >= 2) pace += Math.min(1.5, sentStd / 5.0);
  pace += Math.min(1.5, punctEnergy * 3.0);
  if (avgSentLen < 8 && sentLens.length >= 3) pace += 0.5;
  return Math.max(0, Math.min(10, Math.round(pace * 10) / 10));
}

/** Bonus skor dari pacing: di atas pacing sedang (5/10) dapat bonus sampai +0.5. */
export function applyPaceBoost(
  ranked: Array<{ mulai: number; selesai: number; skor: number }>,
  segs: Seg[]
): Array<{ mulai: number; selesai: number; skor: number }> {
  return ranked.map((m) => {
    const p = pacingScore(segs, m.mulai, m.selesai);
    const bonus = Math.min(0.5, Math.max(0, (p - 5) * 0.1));
    return { ...m, skor: r2(m.skor + bonus) };
  });
}

/** Pilih momen pakai LLM (provider dari Pengaturan — Gemini kalau provider=gemini).
 *  Video panjang dianalisis per jendela 25 menit agar tiap call LLM hemat token,
 *  lalu kandidat dari semua jendela digabung dan dipilih BERDASAR SKOR VIRAL:
 *  semua momen dengan skor >= minScore diambil (maks maxClips klip); kalau tidak
 *  ada yang mencapai minScore, ambil 3 skor tertinggi agar job tetap menghasilkan klip.
 *  Gagal / tidak valid → null, pemanggil pakai pickProposals rule-based. */
async function pickMomentsLLM(segs: Seg[], dur: number, job: Job, cs: ClipSettings, ctype: ContentType = "general", motion: Map<number, number> | null = null): Promise<Proposal[] | null> {
  const WIN = 1500; // 25 menit per jendela
  const windows = new Map<number, Seg[]>();
  for (const s of segs) {
    const w = Math.floor(s.start / WIN);
    const arr = windows.get(w) ?? [];
    arr.push(s);
    windows.set(w, arr);
  }
  const all: Proposal[] = [];
  for (const [w, winSegs] of [...windows.entries()].sort((a, b) => a[0] - b[0])) {
    const winStart = w * WIN;
    const winEnd = Math.min((w + 1) * WIN, dur);
    const got = await pickWindowLLM(winSegs, winStart, winEnd, dur, job, cs, ctype);
    if (got) all.push(...got);
  }
  if (!all.length) return null;
  // sinyal ranking tambahan: motion (gaming, maks +1.0) + kepadatan dialog (maks +0.5) + pacing (maks +0.5)
  const ranked = applyPaceBoost(
    applyDensityBoost(
      applyMotionBoost(
        all.map((p) => ({ mulai: p.start, selesai: p.end, skor: p.score })),
        motion
      ),
      segs
    ),
    segs
  ).sort((a, b) => (b.skor ?? 0) - (a.skor ?? 0));
  // pilih berdasar nilai keviralan, bukan jumlah tetap
  const viral = ranked.filter((m) => (m.skor ?? 0) >= cs.minScore);
  const picked = viral.length ? viral.slice(0, cs.maxClips) : ranked.slice(0, 3);
  const out = sanitizeMoments(picked, dur, cs.maxClips, cs.minDur, cs.maxDur);
  if (!out.length) return null;
  // spread: kalau momen LLM numpuk, pilih ulang dari semua kandidat valid
  const pool = sanitizeMoments(viral.length ? viral : ranked, dur, 100, cs.minDur, cs.maxDur);
  const spread = spreadMoments(pool, out, dur, cs.maxClips);
  if (spread !== out) pushLog(job, `[ai] spread: momen numpuk, disebar ulang`, true);
  pushLog(job, `[ai] momen dipilih LLM: ${spread.map((p) => `${p.start}–${p.end}s`).join(" · ")}`, true);
  return spread;
}

/** Kumpulkan semua kata ber-timestamp dari segmen whisper (untuk caption karaoke). */
function allWords(segs: Seg[]): Word[] {
  const out: Word[] = [];
  for (const s of segs) {
    if (Array.isArray(s.words) && s.words.length) out.push(...s.words);
  }
  return out;
}

/** Sintesis word timestamp dari segmen (VTT tanpa word timestamp): bagi rata
 *  tiap kata di dalam [start, end] segmen — timing perkiraan, tapi caption tetap ada. */
function wordsFromSegs(segs: Seg[]): Word[] {
  const out: Word[] = [];
  for (const s of segs) {
    const ws = s.text.split(/\s+/).filter(Boolean);
    if (!ws.length || s.end <= s.start) continue;
    const step = (s.end - s.start) / ws.length;
    ws.forEach((w, i) => out.push({ word: w, start: s.start + i * step, end: s.start + (i + 1) * step }));
  }
  return out;
}

/** Hybrid VTT: Whisper hanya di klip terpilih (bukan full video) untuk
 *  word timestamp asli. Audio diunduh sekali, dipotong per klip, lalu
 *  ditranskrip — total audio cuma ~2-3 menit, jauh lebih cepat dari
 *  transkrip full 48 menit. Gagal → kembalikan [] (fallback sintesis). */
async function whisperWordsForClips(
  url: string, dir: string, proposals: Proposal[],
  cookies: string | undefined, log: (l: string) => void
): Promise<Word[]> {
  try {
    const client = await ytdlpFetch(
      [
        "--no-cache-dir", "--no-warnings", "--newline",
        "-f", "bestaudio[ext=m4a]/bestaudio/best",
        "-o", path.join(dir, "audio.%(ext)s"),
      ],
      url, cookies, log
    );
    void client;
    let src = "";
    for (const f of await fs.readdir(dir)) {
      if (f.startsWith("audio.")) src = path.join(dir, f);
    }
    if (!src) return [];
    const wav = path.join(dir, "audio.wav");
    const ax = await run(["ffmpeg", "-y", "-i", src, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav]);
    if (ax.code !== 0) return [];
    const out: Word[] = [];
    for (let i = 0; i < proposals.length; i++) {
      const p = proposals[i];
      const clipWav = path.join(dir, `clip-${i}.wav`);
      const tr = await run(["ffmpeg", "-y", "-ss", String(p.start), "-t", String(p.end - p.start), "-i", wav, "-c:a", "pcm_s16le", clipWav]);
      if (tr.code !== 0) continue;
      try {
        const info = await transcribe(clipWav, dir, log);
        for (const w of allWords(info.segments)) {
          out.push({ word: w.word, start: p.start + w.start, end: p.start + w.end });
        }
      } catch {
        // klip ini gagal — lanjut ke klip berikut (fallback sintesis)
      } finally {
        await fs.rm(clipWav, { force: true });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** Face-track ala ClipFlow (worker YuNet + TrackerMIL -> trajektori JSON):
 *  {trajFile, x0} atau null kalau gagal / tidak ada wajah (pemanggil pakai
 *  center crop). Trajektori dipakai MoviePy buat crop per-frame (smooth). */
async function faceTrackCmd(segSrc: string, dir: string, cid: string): Promise<{ trajFile: string; x0: number } | null> {
  try {
    const worker = path.join(process.cwd(), "worker", "face_track.py");
    const cmdFile = path.join(dir, `face-${cid}.cmd`);
    const trajFile = path.join(dir, `face-${cid}.json`);
    const r = await run([PY, worker, segSrc, "--out", cmdFile, "--traj", trajFile], { env: ENV, timeout: 120_000 });
    if (r.code !== 0) return null;
    const last = r.stdout.trim().split("\n").pop() || "{}";
    const info = JSON.parse(last) as { samples?: number; faces?: number; x0?: number };
    if (!info.faces || info.x0 == null) return null;
    const st = await fs.stat(trajFile).catch(() => null);
    if (!st || !st.size) return null;
    await fs.rm(cmdFile, { force: true });
    return { trajFile, x0: info.x0 };
  } catch {
    return null;
  }
}

/** Crop MoviePy: segmen + trajektori -> video 9:16 (540x960) smooth per-frame.
 *  Gagal -> null (pemanggil fallback ke ffmpeg center-crop). */
async function moviepyCrop(segSrc: string, trajFile: string, out: string): Promise<boolean> {
  try {
    const worker = path.join(process.cwd(), "worker", "moviepy_crop.py");
    const r = await run([PY, worker, segSrc, "--traj", trajFile, "--out", out], { env: ENV, timeout: 180_000 });
    if (r.code !== 0) return false;
    const st = await fs.stat(out).catch(() => null);
    return !!st && st.size > 0;
  } catch {
    return false;
  }
}

export async function runJob(job: Job): Promise<void> {
  job.status = "run";
  await persist(job);
  const t0 = Date.now();
  const dir = path.join(DATA, job.id);
  await fs.mkdir(dir, { recursive: true });
  let curStage = "";
  let logTick = 0;
  pushLog(job, `[job] mulai diproses · antre ${((t0 - job.createdAt) / 1000).toFixed(0)}s`, true);

  // ── jalur tool generik (semua fitur selain klip-ai) ────────────────
  if (job.tool && job.tool !== "klip-ai") {
    try {
      pushLog(job, `[job] tool ${job.tool} · id ${job.id}`, true);
      setStage(job, "sumber", "run");
      setStage(job, "proses", "run");
      await runTool(job, dir, (l: string) => pushLog(job, l));
      setStage(job, "sumber", "done");
      setStage(job, "proses", "done");
      curStage = "hasil";
      setStage(job, "hasil", "run");
      job.status = "done";
      setStage(job, "hasil", "done");
      pushLog(job, `✅ selesai · ${stageSummary(job)} · total ${((Date.now() - t0) / 1000).toFixed(1)}s`, true);
      return;
    } catch (e) {
      job.status = "fail";
      job.error = String((e as Error)?.message || e);
      for (const s of job.stages) if (s.status === "run") s.status = "fail";
      pushLog(job, `❌ gagal${curStage ? ` di tahap ${curStage}` : ""} · ${stageSummary(job)} · total ${((Date.now() - t0) / 1000).toFixed(1)}s`, true);
      pushLog(job, "❌ " + job.error, true);
      await persist(job);
      return;
    }
  }

  try {
    pushLog(job, `[job] klip-ai · id ${job.id} · preset ${job.captionPreset}`, true);
    // ── 1. unduh AUDIO saja (clipper tidak butuh full video) ───────
    // Coba subtitle VTT dulu (fast-path) — kalau ada dan cukup, skip audio + Whisper.
    curStage = "download";
    setStage(job, "download", "run");
    logTick = 0;
    let segs: Seg[] = [];
    let dur = 0;
    let useVtt = false;
    let src = "";
    const vttSegs = await fetchVttSubs(job.url, dir, job.inputs?.cookies, (l) => pushLog(job, l));
    const vttChars = vttSegs ? vttSegs.reduce((a, s) => a + s.text.length, 0) : 0;
    const vttDur = vttSegs ? Math.max(0, ...vttSegs.map((s) => s.end)) : 0;
    if (vttSegs && vttChars >= 500 && vttDur > 0) {
      segs = vttSegs;
      dur = vttDur;
      useVtt = true;
      pushLog(job, `[sub] pakai subtitle VTT (${segs.length} segmen, ${vttChars} karakter) — audio + Whisper dilewati`, true);
    } else {
      pushLog(job, "[sub] tidak ada subtitle VTT yang cukup — pakai Whisper", true);
      const client = await ytdlpFetch(
        [
          "--no-cache-dir", "--no-warnings", "--newline",
          "-f", "bestaudio[ext=m4a]/bestaudio/best",
          "-o", path.join(dir, "audio.%(ext)s"),
        ],
        job.url,
        job.inputs?.cookies,
        (l) => pushLog(job, l),
        (l) => {
          if (l.startsWith("[download]") && ++logTick % 6 !== 0) return;
          pushLog(job, l);
        }
      );
      pushLog(job, "[sumber] audio selesai" + (client === "default" ? "" : ` (client ${client})`));
      for (const f of await fs.readdir(dir)) {
        if (f.startsWith("audio.")) src = path.join(dir, f);
      }
      if (!src) throw new Error("file audio tidak ditemukan setelah unduh");
    }
    setStage(job, "download", "done");

    // ── 2. probe ──────────────────────────────────────────────────────
    curStage = "probe";
    setStage(job, "probe", "run");
    if (!useVtt) {
      const pr = await run([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "json", src,
      ]);
      dur = parseFloat(JSON.parse(pr.stdout).format?.duration || "0");
      if (!dur) throw new Error("ffprobe gagal membaca durasi");
    }
    job.sourceSeconds = r1(dur);
    pushLog(job, `[probe] durasi ${r1(dur)}s${useVtt ? " (dari subtitle)" : ""}`, true);
    setStage(job, "probe", "done");

    // ── 3. transkrip (faster-whisper, resident worker + fallback) ─────
    curStage = "transcribe";
    setStage(job, "transcribe", "run");
    if (!useVtt) {
      const wav = path.join(dir, "audio.wav");
      const ax = await run(["ffmpeg", "-y", "-i", src, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav]);
      if (ax.code !== 0) throw new Error("ekstrak audio gagal: " + tailErr(ax.stderr));
      const info = await transcribe(wav, dir, (l) => pushLog(job, l));
      segs = info.segments;
      job.lang = info.language;
      const nWords = allWords(segs).length;
      if (!segs.length) pushLog(job, "⚠️ tidak ada ucapan terdeteksi — momen dipilih dari scene", true);
      if (!nWords) pushLog(job, "[caption] tanpa word timestamp — nanti disintesis dari segmen", true);
    } else {
      pushLog(job, "[whisper] dilewati — pakai subtitle VTT (caption disintesis dari segmen)", true);
    }
    setStage(job, "transcribe", "done");

    // ── 4. analisis & pilih momen ─────────────────────────────────────
    curStage = "analyze";
    setStage(job, "analyze", "run");
    // tanpa full video, scene-detect dilewati — LLM + kepadatan ujaran saja
    const cuts: number[] = [];
    pushLog(job, "[scene] dilewati (mode audio-only)", true);
    // LLM dulu (provider dari Pengaturan — Gemini kalau provider=gemini);
    // gagal / tidak valid → fallback ke skor rule-based (kata + scene cut).
    // Setting clipper (skor min, maks klip, durasi) dibaca dari form tool.
    const cs = clipSettings(job.inputs);
    pushLog(job, `[ai] setting: skor min ${cs.minScore} · maks ${cs.maxClips} klip · durasi ${cs.minDur}–${cs.maxDur} dtk`, true);
    // deteksi tipe konten sekali dari seluruh transkrip → prompt LLM disesuaikan;
    // kalau user memilih manual di form, pakai itu (otomatis = deteksi).
    const manual = (job.inputs?.content_type || "auto") as ContentType | "auto";
    const ctype = manual !== "auto" && manual in TYPE_PROMPT ? manual : detectContentType(segs).type;
    pushLog(job, `[ai] tipe konten: ${ctype}${manual !== "auto" && manual in TYPE_PROMPT ? " (manual)" : " (otomatis)"}`, true);
    // gaming + split saja: ambil sinyal motion (download video low-res + OpenCV);
    // gagal / OpenCV tidak ada → lanjut tanpa sinyal motion
    const motion = ctype === "gaming" || ctype === "split"
      ? await fetchMotion(job.url, dir, job.inputs?.cookies, (l) => pushLog(job, l))
      : null;
    const proposals = (await pickMomentsLLM(segs, dur, job, cs, ctype, motion)) ?? pickProposals(segs, cuts, dur, cs.maxClips);
    if (!proposals.length) throw new Error("tidak ada kandidat klip yang bisa dibuat");
    const first = segs.find((s) => s.text);
    job.title = (first?.text || `Klip dari ${job.url}`).slice(0, 60);
    pushLog(job,
      `[momen] ${proposals.map((p, i) => `#${i + 1} ${p.start}–${p.end}s (skor ${p.score})`).join(" · ")}`,
      true);
    setStage(job, "analyze", "done");

    // ── 5. render klip 9:16 + caption ────────────────────────────────
    curStage = "render";
    setStage(job, "render", "run");
    const presetId = job.captionPreset || DEFAULT_PRESET;
    pushLog(job, `[render] preset caption: ${presetId}`, true);
    // silence removal (auto-editor) — cek binary sekali; tidak ada → setting diabaikan
    let silenceOn = silenceEnabled(job.inputs);
    if (silenceOn) {
      const v = await run([AUTO_EDITOR, "--version"], { timeout: 30_000 });
      if (v.code !== 0) {
        pushLog(job, "[silence] auto-editor tidak ditemukan di server — dilewati", true);
        silenceOn = false;
      } else {
        pushLog(job, "[silence] potong senyap aktif (auto-editor)", true);
      }
    }
    let words = allWords(segs);
    if (!words.length) {
      // VTT: Whisper hanya di klip terpilih (hybrid) — word timestamp asli.
      // Gagal → sintesis dari segmen (perilaku lama).
      if (useVtt) {
        words = await whisperWordsForClips(job.url, dir, proposals, job.inputs?.cookies, (l) => pushLog(job, l));
        if (words.length) pushLog(job, "[caption] word timestamp Whisper asli dari klip terpilih (hybrid VTT)", true);
      }
      if (!words.length) {
        words = wordsFromSegs(segs);
        if (words.length) pushLog(job, "[caption] tanpa word timestamp — sintesis dari segmen (timing per kata perkiraan)", true);
      }
    }
    const clips: Clip[] = [];
    for (let i = 0; i < proposals.length; i++) {
      const p = proposals[i];
      const cid = randomUUID().slice(0, 8);
      const file = `klip-${i + 1}-${cid}.mp4`;
      const thumb = `th-${cid}.jpg`;
      // caption karaoke ala klipers.pro: ASS word-level + font asli, dibakar ffmpeg
      let capAss = "";
      if (words.length) {
        capAss = path.join(dir, `cap-${cid}.ass`);
        await fs.writeFile(
          capAss,
          buildAss(words, { presetId, clipStart: p.start, clipEnd: p.end })
        );
      }
      const tClip = Date.now();
      // unduh segmen video saja (HLS, ala ClipFlow) — bukan full video
      const segBase = path.join(dir, `seg-${i}`);
      await ytdlpFetch(
        [
          "--no-cache-dir", "--no-warnings", "--newline",
          "-f", "best[protocol=m3u8]/best",
          "--download-sections", `*${p.start}-${p.end}`,
          "--force-keyframes-at-cuts",
          "--no-hls-use-mpegts",
          "--concurrent-fragments", "8",
          "-o", segBase + ".%(ext)s",
        ],
        job.url,
        job.inputs?.cookies,
        (l) => pushLog(job, l)
      );
      let segSrc = "";
      for (const f of await fs.readdir(dir)) {
        if (f.startsWith(`seg-${i}.`)) segSrc = path.join(dir, f);
      }
      if (!segSrc) throw new Error(`segmen ${i + 1} tidak terunduh`);
      // face-track (YuNet + TrackerMIL -> MoviePy): crop x per-frame, smooth.
      // Gagal/tanpa wajah -> ffmpeg center crop (jalur lama).
      const face = await faceTrackCmd(segSrc, dir, cid);
      if (face) pushLog(job, `[facetrack] klip ${i + 1}: wajah terlacak (x awal ${face.x0})`, true);
      let renderSrc = segSrc;
      let cropped = "";
      if (face) {
        cropped = path.join(dir, `crop-${cid}.mp4`);
        if (await moviepyCrop(segSrc, face.trajFile, cropped)) {
          renderSrc = cropped;
        } else {
          pushLog(job, `[facetrack] klip ${i + 1}: MoviePy gagal, fallback ffmpeg`, true);
          await fs.rm(cropped, { force: true });
          cropped = "";
        }
      }
      const vf =
        (cropped
          ? ""
          : "crop=w='trunc(min(iw,ih*9/16)/2)*2':h=ih,scale=540:960") +
        (capAss
          ? `${cropped ? "" : ","}subtitles=filename='${capAss}':fontsdir='${FONTS_DIR}'`
          : "");
      // segmen sudah sepanjang klip — render langsung tanpa -ss/-t
      const rr = await run([
        "ffmpeg", "-y", "-i", renderSrc,
        ...(vf ? ["-vf", vf] : []),
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
        "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k",
        "-movflags", "+faststart", path.join(dir, file),
      ]);
      if (capAss && process.env.VL_KEEP_ASS !== "1") await fs.rm(capAss, { force: true });
      if (face) await fs.rm(face.trajFile, { force: true });
      if (cropped) await fs.rm(cropped, { force: true });
      if (rr.code !== 0) throw new Error("render klip gagal: " + tailErr(rr.stderr));
      // potong senyap (opsional) — sebelum thumbnail supaya thumb dari klip final
      if (silenceOn) {
        const trimmed = path.join(dir, `trim-${cid}.mp4`);
        const clipPath = path.join(dir, file);
        if (await trimSilence(clipPath, trimmed, (l) => pushLog(job, l))) {
          const before = (await fs.stat(clipPath)).size;
          const after = (await fs.stat(trimmed)).size;
          await fs.rename(trimmed, clipPath);
          pushLog(job, `[silence] klip ${i + 1}: senyap dipotong ${(before / 1e6).toFixed(2)} → ${(after / 1e6).toFixed(2)} MB`, true);
        } else {
          await fs.rm(trimmed, { force: true });
        }
      }
      await run([
        "ffmpeg", "-y", "-ss", "1", "-i", path.join(dir, file),
        "-frames:v", "1", "-vf", "scale=180:320", path.join(dir, thumb),
      ]);
      // intro Issei per-klip (dari frame + hook klip ini) — setelah thumbnail
      // supaya thumb tetap dari konten; gagal → klip tanpa intro
      let introDur = 0;
      const intro = await makeClipIntro({
        segSrc, segDur: p.end - p.start, segs, start: p.start, end: p.end,
        dir, cid, log: (l) => pushLog(job, l), engine: ttsEngine(job.inputs),
      });
      if (intro) {
        const clipPath = path.join(dir, file);
        const tmpIntro = path.join(dir, `concat-${cid}.mp4`);
        if (await prependIntro(clipPath, intro.path, tmpIntro, (l) => pushLog(job, l))) {
          introDur = intro.dur;
          pushLog(job, `[intro] klip ${i + 1}: intro ditempel`, true);
        }
        await fs.rm(intro.path, { force: true });
      }
      const st = await fs.stat(path.join(dir, file));
      clips.push({
        file, thumb,
        start: p.start, end: p.end,
        seconds: r1(p.end - p.start) + r1(introDur),
        bytes: st.size,
        title: job.title.slice(0, 60) || `Klip ${i + 1}`,
        lines: words.length,
        preset: presetId,
      });
      job.clips = [...clips];
      pushLog(job, `[render] klip ${i + 1}/${proposals.length} jadi dalam ${((Date.now() - tClip) / 1000).toFixed(1)}s · ${(st.size / 1e6).toFixed(2)} MB`, true);
    }
    setStage(job, "render", "done");

    job.status = "done";
    pushLog(job, `✅ selesai · ${stageSummary(job)} · total ${((Date.now() - t0) / 1000).toFixed(1)}s`, true);
    await persist(job);
  } catch (e) {
    const msg = String((e as Error)?.message || e);
    job.error = msg;
    job.status = "fail";
    if (curStage) setStage(job, curStage, "fail");
    pushLog(job, `❌ gagal di tahap ${curStage || "?"} · ${stageSummary(job)} · total ${((Date.now() - t0) / 1000).toFixed(1)}s`, true);
    pushLog(job, "❌ " + msg, true);
    await persist(job);
  }
}
