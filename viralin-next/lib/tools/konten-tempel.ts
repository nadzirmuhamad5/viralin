/** Tool "konten-tempel" (VIRAL Content Creator) — naskah/TTS/background AI
 *  → video vertikal ber-caption karaoke. */
import { promises as fs } from "fs";
import path from "path";
import * as mk from "../mediakit";
import { fetchBroll, concatBroll, extractBrollKeyword } from "../broll";
import { fetchOpenverseImage, fetchOpenverseAudio } from "../openverse";
import { run as runCmd, tailErr } from "../exec";
import { buildAss, type Word } from "../captions";
import { thumb, num, type ToolCtx } from "./_shared";
import { renderRemotion, invalidateBundleCache } from "../remotion-render";
import { PY, ENV } from "../config";

// Whisper sering salah dengar "sperma" jadi "perma" — perbaiki hanya kalau
// topik/naskah memang tentang sperma ("perma" bisa jadi kata valid di konteks lain).
const aboutSperma = (naskah: string, topik = "") => /sperma/i.test(naskah) || /sperma/i.test(topik);

// potong teks segmen jadi judul pendek buat Remotion (klausa pertama, maks 8 kata)
function shortTitle(text: string, sperma = false): string {
  // Whisper sering salah dengar nama brand ("Remi") — normalisasi ke "Remy".
  text = text.replace(/\bremi\b/gi, "Remy");
  // "sperma" sering jadi "perma" — perbaiki hanya kalau topik/naskah memang tentang sperma.
  if (sperma) text = text.replace(/\bperma\b/gi, "sperma");
  const clauses = text.split(/[.!?,;]+/).map((s) => s.trim()).filter(Boolean);
  let out = clauses[0] || text.trim();
  if (out.split(/\s+/).length < 3 && clauses[1]) out = `${out} ${clauses[1]}`;
  const t = out.split(/\s+/).slice(0, 8).join(" ");
  if (t.length <= 60) return t || "FAKTA";
  const cut = t.slice(0, 60);
  const i = cut.lastIndexOf(" ");
  return (i > 0 ? cut.slice(0, i) : cut) || "FAKTA"; // potong di batas kata, bukan tengah kata
}

/** Sumber gambar buat cutout intro Issei: gambar AI / Openverse langsung, B-Roll
 *  diambil 1 frame-nya, campur pakai gambar AI segmen 3 (mix-2.png). Gradient
 *  tidak ada gambar → null (intro teks saja). */
async function introCutoutSource(bgMode: string, bgFile: string, dir: string): Promise<string | null> {
  if (bgMode === "ai" || bgMode === "openverse") return bgFile;
  if (bgMode === "campur") return path.join(dir, "mix-2.png");
  if (bgMode.startsWith("broll")) {
    const frame = path.join(dir, "intro-frame.jpg");
    const fr = await runCmd(["ffmpeg", "-y", "-v", "error", "-ss", "1", "-i", bgFile, "-frames:v", "1", "-vf", "scale=720:-1", frame]);
    if (fr.code !== 0) return null;
    return frame;
  }
  return null;
}

/** Potong subjek dari gambar (rembg u2net) + outline putih — pola intro klip-ai.
 *  Gagal / tidak ada subjek → null (intro teks saja, job tetap jalan). */
async function makeIntroCutout(src: string, dir: string, log: (l: string) => void): Promise<string | null> {
  const cutout = path.join(dir, "intro-cutout.png");
  const worker = path.join(process.cwd(), "worker", "intro_cutout.py");
  const cr = await runCmd([PY, worker, "--in", src, "--out", cutout, "--tight"], { env: ENV, timeout: 180_000 });
  if (cr.code !== 0) { log("[intro] tidak ada subjek untuk cutout — intro teks saja"); return null; }
  return cutout;
}

/** Mode "campur": narasi dibagi 3 segmen (batas kata) — segmen 1 scene vector
 *  flat (Remotion OceanVector: matahari/ombak/paus/judul serif), segmen 2
 *  B-Roll video, segmen 3 gambar AI (Ken Burns). Segmen 2-3 tetap dilapisi
 *  overlay Remotion (KontenMix) seperti sebelumnya. Gagal di satu segmen →
 *  job gagal (tanpa fallback diam-diam). */
async function buildCampurBg(
  dir: string, naskah: string, topik: string, words: Word[], dur: number,
  cookies: string | undefined, log: (l: string) => void, hasIntro = false, showHook = false,
  brollCount = 3
): Promise<string> {
  // batas segmen di kata terdekat dur/3 dan 2dur/3, min 1 detik antar segmen
  const idxAt = (t: number) => {
    const i = words.findIndex((w) => w.start >= t);
    return i < 0 ? words.length : i;
  };
  const i1 = idxAt(dur / 3);
  const i2 = idxAt((2 * dur) / 3);
  const t1 = Math.min(Math.max(words[i1]?.start ?? dur / 3, 1), dur - 2);
  const t2 = Math.min(Math.max(words[i2]?.start ?? (2 * dur) / 3, t1 + 1), dur - 1);
  const d1 = t1, d2 = t2 - t1, d3 = dur - t2;
  const textOf = (from: number, to: number) =>
    words.filter((w) => w.start >= from && w.start < to).map((w) => w.word).join(" ").trim();
  const seg1Text = textOf(0, t1) || naskah.slice(0, 80);
  const seg2Text = textOf(t1, t2) || naskah.slice(0, 80);
  const seg3Text = textOf(t2, dur) || naskah.slice(-80);
  const sperma = aboutSperma(naskah, topik);
  log(`[campur] segmen ${d1.toFixed(1)}s vector + ${d2.toFixed(1)}s broll + ${d3.toFixed(1)}s gambar`);

  // segmen 2 — B-Roll (YouTube/Pexels, pakai cookies; 0 klip = gagal)
  const keyword = await extractBrollKeyword(naskah, topik, log);
  log(`[broll] keyword: ${keyword}`);
  const brolls = await fetchBroll(keyword, dir, log, "auto", brollCount, cookies);
  if (!brolls.length) throw new Error("B-Roll tidak ketemu (YouTube + Pexels gagal) — paste cookies YouTube di form, atau isi PEXELS_API_KEY");
  // jahit klip-klip (masing-masing 10 dtk) jadi satu latar — jangan loop 1 klip
  // 10 dtk 2,5x buat segmen 25 dtk (kelihatan berulang). Cuma 1 klip → loop seperti dulu.
  const seg1 = path.join(dir, "mix-1.mp4");
  const brollSrc = brolls.length > 1
    ? (await concatBroll(brolls, path.join(dir, "mix-1-joined.mp4"), log)) || brolls[0]
    : brolls[0];
  const loopArgs = brolls.length > 1 ? [] : ["-stream_loop", "-1"];
  const r1 = await runCmd(["ffmpeg", "-y", "-hide_banner", ...loopArgs, "-i", brollSrc,
    "-t", String(d2), "-vf", "fps=30,scale=540:960:force_original_aspect_ratio=increase,crop=540:960,setsar=1,setpts=PTS-STARTPTS",
    "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", seg1]);
  if (r1.code !== 0) throw new Error("segmen B-Roll gagal: " + tailErr(r1.stderr));

  // segmen 3 — gambar AI + Ken Burns (zoom pelan).
  // Prompt pakai keyword visual (bukan teks segmen mentah — kata seperti
  // "bus" bisa dibaca harfiah dan menghasilkan gambar salah topik).
  const img = path.join(dir, "mix-2.png");
  await mk.zaiImage(
    `Background sinematik vertikal 9:16 untuk video narasi ber-captions besar di tengah-bawah: ${keyword}. Tanpa teks, tanpa wajah closeup, gelap di area bawah tengah agar caption terbaca.`,
    img, log);
  const seg2 = path.join(dir, "mix-2.mp4");
  const r2 = await runCmd(["ffmpeg", "-y", "-hide_banner", "-loop", "1", "-i", img,
    "-vf", "scale=1080:1920,zoompan=z='min(1+0.0009*on,1.18)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=540x960:fps=30,setpts=PTS-STARTPTS",
    "-t", String(d3), "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", seg2]);
  if (r2.code !== 0) throw new Error("segmen gambar gagal: " + tailErr(r2.stderr));

  // overlay Remotion: segmen 1 scene vector murni, segmen 2-3 KontenMix di
  // atas footage. Footage disalin dulu ke public/ dengan nama unik per job
  // (Remotion hanya bisa membaca file lokal via staticFile), dihapus lagi
  // setelah dijahit.
  const jobId = path.basename(dir);
  const pub = path.join(process.cwd(), "public");
  const pub1 = path.join(pub, `campur-${jobId}-1.mp4`);
  const pub2 = path.join(pub, `campur-${jobId}-2.mp4`);
  const pubImg = path.join(pub, `campur-${jobId}-img.png`);
  await fs.copyFile(seg1, pub1);
  await fs.copyFile(seg2, pub2);
  await fs.copyFile(img, pubImg);
  invalidateBundleCache(); // bundle lama tidak berisi file per-job yang baru disalin
  try {
    const seg0 = path.join(dir, "mix-0.mp4");
    if (showHook) {
      // intro kinetik: hook per kata di atas gambar AI subjek (bukan scene
      // vector) — timing kata dijepit ke 0–2,7 dtk supaya semua kata sempat
      // muncul sebelum hook hilang di frame 90.
      const hookWords = hookWordsTimed(words);
      const lastStart = hookWords.length ? hookWords[hookWords.length - 1].start : 0;
      const fit = lastStart > 2.7 ? 2.7 / lastStart : 1;
      await renderRemotion("KineticHook", {
        hookWords: hookWords.map((w) => ({ ...w, start: w.start * fit, end: w.end * fit })),
        bg: `campur-${jobId}-img.png`,
        text: shortTitle(seg1Text, sperma),
        frames: Math.max(Math.round(d1 * 30), 30),
        titleFrom: 90, titleUntil: 210,
      }, seg0, log);
    } else {
      await renderRemotion("OceanVector", {
        text: shortTitle(seg1Text, sperma), hook: [],
        frames: Math.max(Math.round(d1 * 30), 30),
        titleFrom: hasIntro ? 90 : undefined, titleUntil: hasIntro ? 210 : 120,
      }, seg0, log);
    }
    const seg1r = path.join(dir, "mix-1r.mp4");
    await renderRemotion("KontenMix", { text: shortTitle(seg2Text, sperma), frames: Math.max(Math.round(d2 * 30), 30), bg: `campur-${jobId}-1.mp4`, titleUntil: 120 }, seg1r, log);
    const seg2r = path.join(dir, "mix-2r.mp4");
    await renderRemotion("KontenMix", { text: shortTitle(seg3Text, sperma), frames: Math.max(Math.round(d3 * 30), 30), bg: `campur-${jobId}-2.mp4`, titleUntil: 120 }, seg2r, log);

    // jahit ketiga segmen (normalisasi + concat filter, pola concatBroll)
    const joined = await concatBroll([seg0, seg1r, seg2r], path.join(dir, "mix-bg.mp4"), log);
    if (!joined || joined === seg0) throw new Error("jahit segmen campur gagal");
    return joined;
  } finally {
    await fs.rm(pub1, { force: true }).catch(() => undefined);
    await fs.rm(pub2, { force: true }).catch(() => undefined);
    await fs.rm(pubImg, { force: true }).catch(() => undefined);
  }
}

// batas segmen di kata terdekat waktu t (kata pertama yang mulai >= t).
function wordIdxAt(words: Word[], t: number): number {
  const i = words.findIndex((w) => w.start >= t);
  return i < 0 ? words.length : i;
}

// jepit batas ke akhir kalimat terdekat setelah indeks i — judul segmen
// jadi awal kalimat, bukan potongan tengah kalimat.
function snapToSentence(words: Word[], i: number): number {
  for (let j = i; j < Math.min(i + 40, words.length - 1); j++) {
    if (/[.!?]$/.test(words[j].word)) return j + 1;
  }
  return i;
}

function textOf(words: Word[], from: number, to: number): string {
  return words.filter((w) => w.start >= from && w.start < to).map((w) => w.word).join(" ").trim();
}

const clipWords = (c: string, n: number) => c.split(/\s+/).slice(0, n).join(" ");

/** Mode "stickman": narasi dibagi 3 langkah (batas kata, pola yang sama
 *  dengan buildCampurBg) — tiap langkah jadi satu scene vector flat gaya
 *  referensi how-to stickman (Remotion StickmanHowTo: judul + titik
 *  progress + pil label + stickman + garis air), ditutup scene recap.
 *  Tanpa B-Roll / gambar AI; gagal render → job gagal. */
async function buildStickmanBg(
  dir: string, naskah: string, words: Word[], dur: number,
  log: (l: string) => void, showHook = false
): Promise<string> {
  // batas langkah dijepit ke akhir kalimat terdekat setelah dur/3 — judul
  // langkah (shortTitle) jadi awal kalimat, bukan potongan tengah kalimat.
  const i1 = snapToSentence(words, wordIdxAt(words, dur / 3));
  const i2 = snapToSentence(words, wordIdxAt(words, (2 * dur) / 3));
  const t1 = Math.min(Math.max(words[i1]?.start ?? dur / 3, 1), dur - 2);
  const t2 = Math.min(Math.max(words[i2]?.start ?? (2 * dur) / 3, t1 + 1), dur - 1);
  const segs = [textOf(words, 0, t1) || naskah.slice(0, 80), textOf(words, t1, t2) || naskah.slice(0, 80), textOf(words, t2, dur) || naskah.slice(-80)];
  const sperma = aboutSperma(naskah);
  const poses = ["panik", "mengapung", "tenang"] as const;
  const steps = segs.map((s, i) => {
    const cls = s.split(/[.!?,;]+/).map((c) => c.trim()).filter(Boolean);
    return {
      title: shortTitle(s, sperma),
      sub: cls[1] ? clipWords(cls[1], 8) : "",
      labels: cls.slice(2, 4).map((c) => clipWords(c, 5)).filter(Boolean),
      pose: poses[i],
    };
  });
  log(`[stickman] 3 langkah + recap, ${dur.toFixed(1)}s`);
  const out = path.join(dir, "stickman-bg.mp4");
  await renderRemotion("StickmanHowTo", {
    title: showHook ? hookLines(naskah).join(" ") || shortTitle(segs[0], sperma) : shortTitle(segs[0], sperma),
    sub: segs[0].split(/[.!?,;]+/).map((c) => c.trim()).filter(Boolean)[1] || "",
    steps,
    frames: Math.max(Math.round(dur * 30), 30),
  }, out, log);
  return out;
}

// shortcut: pose beat ditebak dari kata kunci — heuristik kasar, upgrade ke
// pemilih pose LLM kalau beat sering salah pose.
function poseForBeat(text: string): "panik" | "mengapung" | "tenang" {
  if (/panik|takut|bahaya|jatuh|tenggelam|menyelam|gelap|punah|mati|menyerang/i.test(text)) return "panik";
  if (/mengapung|terapung|air|laut|renang|ombak|berenang|selam/i.test(text)) return "mengapung";
  return "tenang";
}

/** Mode "stickman-story": narasi dibagi 4 beat cerita (batas kalimat) —
 *  campur: beat 1 & 4 ilustrasi kartun 2D gaya Jagat Bertanya (gambar AI
 *  + Ken Burns), beat 2 B-Roll, beat 3 gambar AI sinematik. Tanpa
 *  stickman di beat manapun. Gagal media → beat itu jatuh ke animasi
 *  navy (job tetap jalan), dicatat di log. */
// Teks beat dari naskah (bukan Whisper) — salah dengar Whisper tampil di judul besar.
// Batas slice di-snap ke batas kalimat supaya judul tidak mulai dari ekor kalimat sebelumnya.
function naskahTextsForBeats(naskah: string, words: Word[], idx: number[]): string[] {
  const nw = naskah.split(/\s+/).filter(Boolean);
  const totalW = Math.max(words.length, 1);
  const raw = (a: number, b: number) => {
    const s = Math.min(Math.round((a / totalW) * nw.length), Math.max(nw.length - 1, 0));
    const e = Math.max(Math.round((b / totalW) * nw.length), s + 1);
    return [s, e] as const;
  };
  const bounds = [raw(0, idx[0]), raw(idx[0], idx[1]), raw(idx[1], idx[2]), raw(idx[2], words.length)];
  const endSent = (w: string) => /[.!?]$/.test(w);
  return bounds.map(([s, e], k) => {
    let a = s, b = e;
    if (k > 0) { while (a < b && !endSent(nw[a - 1] || "")) a++; if (a >= b) a = s; }
    if (k < 3) { while (b > a && !endSent(nw[b - 1] || "")) b--; if (b <= a) b = e; }
    const t = nw.slice(a, b).join(" ");
    return t || (k < 3 ? naskah.slice(0, 80) : naskah.slice(-80));
  });
}

async function buildStoryBg(
  dir: string, naskah: string, topik: string, words: Word[], dur: number,
  log: (l: string) => void, showHook = false, cookies?: string
): Promise<string> {
  const i1 = snapToSentence(words, wordIdxAt(words, dur / 4));
  const i2 = snapToSentence(words, wordIdxAt(words, dur / 2));
  const i3 = snapToSentence(words, wordIdxAt(words, (3 * dur) / 4));
  const t1 = Math.min(Math.max(words[i1]?.start ?? dur / 4, 1), dur - 3);
  const t2 = Math.min(Math.max(words[i2]?.start ?? dur / 2, t1 + 1), dur - 2);
  const t3 = Math.min(Math.max(words[i3]?.start ?? (3 * dur) / 4, t2 + 1), dur - 1);
  const texts = naskahTextsForBeats(naskah, words, [i1, i2, i3]);
  const sperma = aboutSperma(naskah, topik);
  let prevPose = "";
  const beats = texts.map((s) => {
    const cls = s.split(/[.!?,;]+/).map((c) => c.trim()).filter(Boolean);
    let pose = poseForBeat(s);
    // Pose sama 4 beat membosankan — ganti pose netral biar bervariasi (panik dibiarkan).
    if (pose === prevPose && pose !== "panik") pose = pose === "mengapung" ? "tenang" : "mengapung";
    prevPose = pose;
    return {
      title: shortTitle(s, sperma),
      sub: cls[1] ? clipWords(cls[1], 8) : "",
      pose,
    };
  });
  const durs = [t1, t2 - t1, t3 - t2, dur - t3];
  log(`[story] 4 beat narasi, ${dur.toFixed(1)}s — campur: ilustrasi Jagat + B-Roll + gambar + ilustrasi Jagat`);

  // Media campur: beat 1 & 4 = ilustrasi kartun Jagat, beat 2 = B-Roll,
  // beat 3 = gambar AI (Ken Burns). Gagal → beat itu jatuh ke animasi
  // (jangan gagalkan job), tapi dicatat.
  const keyword = await extractBrollKeyword(naskah, topik, log).catch(() => "");
  log(`[story] keyword: ${keyword || "(kosong)"}`);
  const jobId = path.basename(dir);
  const pub = path.join(process.cwd(), "public");
  // Gambar AI → video Ken Burns (pola beat 3) — gagal → "" (beat pakai animasi).
  const storyImageSeg = async (prompt: string, base: string, secs: number): Promise<string> => {
    const img = path.join(dir, `${base}.png`);
    try { await mk.zaiImage(prompt, img, log); }
    catch { log(`[story] gambar AI ${base} gagal — beat pakai animasi`); return ""; }
    const seg = path.join(dir, `${base}.mp4`);
    const r = await runCmd(["ffmpeg", "-y", "-hide_banner", "-loop", "1", "-i", img,
      "-vf", "scale=1080:1920,zoompan=z='min(1+0.0009*on,1.18)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=540x960:fps=30,setpts=PTS-STARTPTS",
      "-t", String(secs), "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", seg]);
    if (r.code !== 0) { log(`[story] Ken Burns ${base} gagal — beat pakai animasi`); return ""; }
    const pubName = `story-${jobId}-${base}.mp4`;
    await fs.copyFile(seg, path.join(pub, pubName));
    return pubName;
  };
  // Prompt ilustrasi kartun 2D gaya Jagat Bertanya buat beat animasi (1 & 4).
  const jagatPrompt = (subject: string) =>
    `Ilustrasi kartun 2D flat vertikal 9:16 gaya channel fakta Indonesia: ${subject}. Laut biru-hijau, matahari oranye, bentuk sederhana, warna flat. Tanpa teks, tanpa stickman, tanpa karakter, tanpa wajah. Area bawah tengah gelap agar caption terbaca.`;
  let brollPub = "";
  let imgPub = "";
  let jagatPub0 = "";
  let jagatPub3 = "";
  try {
    if (keyword) {
      const clips = await fetchBroll(keyword, dir, log, "auto", 1, cookies).catch(() => []);
      if (clips.length) {
        const seg = path.join(dir, "story-broll.mp4");
        const r = await runCmd(["ffmpeg", "-y", "-hide_banner", "-stream_loop", "-1", "-i", clips[0],
          "-t", String(durs[1]), "-vf", "fps=30,scale=540:960:force_original_aspect_ratio=increase,crop=540:960,setsar=1,setpts=PTS-STARTPTS",
          "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", seg]);
        if (r.code === 0) {
          brollPub = `story-${jobId}-broll.mp4`;
          await fs.copyFile(seg, path.join(pub, brollPub));
        } else log(`[story] trim B-Roll gagal — beat 2 pakai animasi`);
      } else log(`[story] B-Roll tidak ketemu — beat 2 pakai animasi`);
    }
    if (keyword) {
      imgPub = await storyImageSeg(
        `Background sinematik vertikal 9:16 untuk video narasi ber-captions besar di tengah-bawah: ${keyword}. Tanpa teks, tanpa wajah closeup, gelap di area bawah tengah agar caption terbaca.`,
        "story-img", durs[2]);
    }
    // Beat 1 & 4: ilustrasi kartun Jagat dari judul beat (bukan navy kosong).
    // Tidak butuh keyword — subjek dari judul beat, jadi tetap jalan walau
    // keyword LLM gagal.
    jagatPub0 = await storyImageSeg(jagatPrompt(beats[0].title), "story-jagat0", durs[0]);
    jagatPub3 = await storyImageSeg(jagatPrompt(beats[3].title), "story-jagat3", durs[3]);
    invalidateBundleCache(); // bundle lama tidak berisi file per-job yang baru disalin
    const segs: string[] = [];
    for (let k = 0; k < 4; k++) {
      const seg = path.join(dir, `story-seg${k}.mp4`);
      await renderRemotion("StickmanStory", {
        title: k === 0 && showHook ? hookLines(naskah).join(" ") || beats[0].title : beats[k].title,
        sub: beats[k].sub,
        beats: [beats[k]],
        frames: Math.max(Math.round(durs[k] * 30), 30),
        bg: k === 0 ? (jagatPub0 || undefined) : k === 1 ? (brollPub || undefined) : k === 2 ? (imgPub || undefined) : (jagatPub3 || undefined),
        titleFrom: k === 0 && showHook ? 90 : 0,
        dotCount: 4,
        dotActive: k,
        showStickman: false,
      }, seg, log);
      segs.push(seg);
    }
    const out = path.join(dir, "story-bg.mp4");
    const joined = await concatBroll(segs, out, log);
    if (!joined || joined === segs[0]) throw new Error("jahit segmen cerita gagal");
    return joined;
  } finally {
    for (const f of [brollPub, imgPub, jagatPub0, jagatPub3]) {
      if (f) await fs.rm(path.join(pub, f), { force: true }).catch(() => undefined);
    }
  }
}

// kalimat pertama naskah (hook) → 1-3 baris pendek buat judul besar intro; baris terakhir dikuningin
function hookLines(naskah: string): string[] {
  // kalimat pembuka pendek ("Stop!", "Wow!") dilewati — pakai kalimat
  // substansial pertama, kalau tidak hook hilang total (job 1340e5ab).
  const parts = naskah.split(/[.!?]+/).map((s) => s.trim()).filter(Boolean);
  const first = (parts.find((p) => p.length >= 8) || "").replace(/\s+/g, " ").toUpperCase();
  if (first.length < 8) return [];
  const lines: string[] = [];
  let cur = "";
  for (const w of first.split(" ")) {
    if (lines.length >= 3) break;
    if (cur && (cur + " " + w).length > 16) { lines.push(cur); cur = w; }
    else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur && lines.length < 3) lines.push(cur);
  return lines;
}

/** Kata hook (kalimat substansial pertama, aturan sama seperti hookLines)
 *  beserta timing TTS-nya — buat intro kinetik per kata. Dibatasi 12 kata. */
function hookWordsTimed(words: Word[]): { word: string; start: number; end: number }[] {
  const sentences: Word[][] = [];
  let cur: Word[] = [];
  for (const w of words) {
    cur.push(w);
    if (/[.!?]$/.test(w.word)) { sentences.push(cur); cur = []; }
  }
  if (cur.length) sentences.push(cur);
  const first = sentences.find((s) => s.map((w) => w.word).join(" ").trim().length >= 8)
    || sentences[0] || [];
  return first.slice(0, 12).map((w) => ({
    word: w.word.replace(/[.!?,;:]+$/g, "").toUpperCase(),
    start: w.start, end: w.end,
  })).filter((w) => w.word.length > 0);
}

export async function run(ctx: ToolCtx): Promise<void> {
  const { job, dir, inputs, log } = ctx;
  const presetId = inputs.preset || job.captionPreset || "bold-impact";
  let naskah = (inputs.naskah || "").trim();
  if (!naskah) {
    const topik = (inputs.topik || "").trim();
    if (!topik) throw new Error("isi topik ATAU naskah");
    naskah = await mk.zaiChat(
      "Kamu penulis naskah video viral Indonesia (TikTok/Reels). Gaya: hook 3 detik pertama, 3 poin padat, CTA di akhir. Maks 130 kata. Keluarkan HANYA teks naskah tanpa label.",
      `Topik: ${topik}`, log);
    log(`[naskah] LLM menulis ${naskah.length} karakter`);
  }
  job.texts!.push({ label: "Naskah voiceover", body: naskah });
  const speech = path.join(dir, "speech.mp3");
  await mk.ttsSynth(naskah, inputs.voice || "id-ID-ArdiNeural", speech, "+0%", log, "+0Hz", inputs.tts === "piper" ? "piper" : "edge");
  const wav = await mk.extractAudio(speech, dir);
  const info = await mk.transcribe(wav, dir, log);
  const words: Word[] = info.segments.flatMap((s) => s.words || []);
  const dur = info.duration + 0.8;
  // mode intro: "issei" (alias lama "catatan-remy") = hook BESAR + logo + cutout
  // foto outline putih; "kata" = kata hook muncul satu-satu, tanpa logo/cutout.
  const introMode = inputs.intro || "tidak";
  const introIssei = introMode === "issei" || introMode === "catatan-remy";
  const introKata = introMode === "kata";
  // background: gambar AI, gradient, atau video B-Roll (YouTube/Pexels)
  const bgPrompt = `Background sinematik vertikal 9:16 untuk video narasi ber-captions besar di tengah-bawah: ${(inputs.topik || naskah.slice(0, 80))}. Tanpa teks, tanpa wajah closeup, gelap di area bawah tengah agar caption terbaca.`;
  let bgFile: string;
  let bgIsVideo = false;
  const bgMode = inputs.bg || "ai";
  if (bgMode === "campur") {
    bgFile = await buildCampurBg(dir, naskah, inputs.topik || "", words, dur, inputs.cookies, log, introMode !== "tidak", introIssei, Math.round(num(inputs.broll_count, 3, 1, 20)));
    bgIsVideo = true;
  } else if (bgMode === "stickman") {
    bgFile = await buildStickmanBg(dir, naskah, words, dur, log, introIssei);
    bgIsVideo = true;
  } else if (bgMode === "stickman-story") {
    bgFile = await buildStoryBg(dir, naskah, inputs.topik || "", words, dur, log, introIssei, inputs.cookies);
    bgIsVideo = true;
  } else if (bgMode === "ai") {
    bgFile = path.join(dir, "bg.png");
    await mk.zaiImage(bgPrompt, bgFile, log);
  } else if (bgMode === "openverse") {
    const keyword = await extractBrollKeyword(naskah, inputs.topik || "", log);
    log(`[openverse] keyword: ${keyword}`);
    const ov = await fetchOpenverseImage(keyword, dir, log);
    if (ov) {
      bgFile = ov.file;
      if (ov.attribution) job.texts!.push({ label: "Atribusi gambar Openverse", body: ov.attribution });
    } else {
      // stok gagal → jangan gagalkan job, fallback ke gambar AI
      log("[openverse] gagal, fallback ke gambar AI");
      bgFile = path.join(dir, "bg.png");
      await mk.zaiImage(bgPrompt, bgFile, log);
    }
  } else if (bgMode.startsWith("broll")) {
    const keyword = await extractBrollKeyword(naskah, inputs.topik || "", log);
    log(`[broll] keyword: ${keyword}`);
    const source = bgMode === "broll-yt" ? "yt" : bgMode === "broll-pexels" ? "pexels" : "auto";
    const count = Math.round(num(inputs.broll_count, 5, 1, 20));
    const brolls = await fetchBroll(keyword, dir, log, source, count, inputs.cookies);
    if (brolls.length > 1) {
      log(`[broll] ${brolls.length} klip, dijahit jadi satu latar`);
      const joined = await concatBroll(brolls, path.join(dir, "broll-bg.mp4"), log);
      bgFile = joined || brolls[0];
      bgIsVideo = true;
    } else if (brolls.length === 1) {
      bgFile = brolls[0];
      bgIsVideo = true;
    } else {
      // B-Roll saja — tidak ada fallback gambar AI (perintah user).
      // Penyebab umum: YouTube bot-check (paste cookies di form) atau Pexels tanpa API key.
      throw new Error("B-Roll tidak ketemu (YouTube + Pexels gagal) — paste cookies YouTube di form, atau isi PEXELS_API_KEY");
    }
  } else {
    bgFile = path.join(dir, "bg.png");
    const g = await runCmd(["ffmpeg", "-y", "-hide_banner", "-f", "lavfi",
      "-i", `gradients=s=720x1440:c0=0x050505:c1=0x123524:duration=1`, "-frames:v", "1", bgFile]);
    if (g.code !== 0) throw new Error("gradient gagal: " + tailErr(g.stderr));
  }
  // intro Issei: cutout subjek (outline putih) ditempel di latar 0–3 detik.
  // Dijahit ke latar DULU (sebelum render utama) supaya teks hook (ASS) tetap
  // di atas cutout, bukan ketutup. Gagal → intro teks saja.
  if (introIssei) {
    const src = await introCutoutSource(bgMode, bgFile, dir);
    const cutout = src ? await makeIntroCutout(src, dir, log) : null;
    if (cutout) {
      const introBg = path.join(dir, "bg-intro.mp4");
      const bgIn = bgIsVideo ? ["-stream_loop", "-1", "-i", bgFile] : ["-loop", "1", "-i", bgFile];
      const baseVf = bgIsVideo
        ? "fps=30,scale=540:960:force_original_aspect_ratio=increase,crop=540:960,setsar=1,setpts=PTS-STARTPTS"
        : "scale=540:960,setsar=1,setpts=PTS-STARTPTS";
      const r = await runCmd(["ffmpeg", "-y", "-hide_banner", ...bgIn, "-i", cutout,
        "-t", String(dur),
        // cutout 400x400 (~74% lebar) di tengah bawah, di atas ombak — judul hook
        // 0–3 dtk (tengah frame, y≈450–616) tidak ketutup; --tight bikin H-h menempelkan
        // subjeknya, bukan canvas transparan. Tinggi dibatasi 400px: pose vertikal
        // (mis. paus menyelam, 281×536) kalau cuma dibatasi lebar jadi ~763px
        // dan menutupi hook — itu yang luput dari fix e982fc6.
        "-filter_complex", `[1:v]scale=400:400:force_original_aspect_ratio=decrease:force_divisible_by=2[cut];[0:v]${baseVf}[base];[base][cut]overlay=(W-w)/2:H-h:enable='between(t,0,3)'[v]`,
        "-map", "[v]", "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p", introBg]);
      if (r.code === 0) { bgFile = introBg; bgIsVideo = true; log("[intro] cutout ditempel di latar 0–3 detik"); }
      else log("[intro] cutout gagal ditempel — lanjut tanpa cutout");
    }
  }
  // BGM Openverse (opsional): musik bebas lisensi di bawah narasi, volume pelan.
  // Tidak ketemu / gagal → lanjut tanpa musik (job tidak gagal).
  // BGM "sinematik": track CC0 bundel di repo (Openverse 403 terus di VPS).
  // 2 track, gantian tiap job; piano jauh lebih pelan jadi gain-nya lebih besar.
  const BGM_TRACKS = [
    { file: "bgm-cinematic-hurricane.mp3", vol: 0.15 },
    { file: "bgm-piano-melancholic.mp3", vol: 0.9 },
  ];
  let bgmFile = "";
  let bgmVol = 0.15;
  if ((inputs.bgm || "tidak") === "openverse") {
    const ovBgm = await fetchOpenverseAudio(inputs.topik || naskah.slice(0, 60), dir, log);
    if (ovBgm) {
      bgmFile = ovBgm.file;
      if (ovBgm.attribution) job.texts!.push({ label: "Atribusi musik Openverse", body: ovBgm.attribution });
    } else {
      log("[openverse] BGM tidak ketemu — lanjut tanpa musik");
    }
  } else if ((inputs.bgm || "tidak") === "sinematik") {
    const pick = BGM_TRACKS[[...path.basename(dir)].reduce((a, c) => a + c.charCodeAt(0), 0) % BGM_TRACKS.length];
    const f = path.join(process.cwd(), "assets", "bgm", pick.file);
    if (await fs.stat(f).catch(() => null)) { bgmFile = f; bgmVol = pick.vol; log(`[bgm] bundel: ${pick.file}`); }
    else log("[bgm] file bundel tidak ketemu — lanjut tanpa musik");
  }
  // SFX bundel (CC0, aset repo): whoosh di hook awal, pop di pindah segmen
  // (campur saja), chime di CTA akhir. File hilang → SFX itu dilewati.
  // pop di pindah segmen/beat (campur + stickman 3, story 4)
  const beatCount = bgMode === "stickman-story" ? 4 : 3;
  const sfxDefs: { file: string; at: number; vol: number }[] = [
    { file: "sfx-whoosh.mp3", at: 0.1, vol: 0.5 },
    ...((bgMode === "campur" || bgMode === "stickman" || bgMode === "stickman-story") ? Array.from({ length: beatCount - 1 }, (_, k) => ({ file: "sfx-pop.mp3", at: (dur * (k + 1)) / beatCount, vol: 0.5 })) : []),
    { file: "sfx-chime.mp3", at: Math.max(dur - 4, 0.5), vol: 0.5 },
  ];
  const sfxFiles: { file: string; at: number; vol: number }[] = [];
  for (const s of sfxDefs) {
    const f = path.join(process.cwd(), "assets", "sfx", s.file);
    if (await fs.stat(f).catch(() => null)) sfxFiles.push({ ...s, file: f });
    else log(`[sfx] ${s.file} tidak ketemu — dilewati`);
  }
  // ass pakai whisper word times relatif audio → langsung
  let ass = buildAss(words, { presetId, clipStart: 0, clipEnd: dur, fixSperma: aboutSperma(naskah, inputs.topik || "") });
  // intro: "issei" (alias lama "catatan-remy") = hook BESAR 3 detik pertama di
  // tengah + logo; "kata" = kata hook muncul satu-satu di tengah, tanpa logo.
  // campur + Issei: hook sudah tampil di scene vector segmen 1 (OceanVector),
  // ASS hook di sini akan dobel — lewati. stickman sama: hook jadi judul
  // scene pertama di StickmanHowTo. stickman-story TIDAK dilewati: judul
  // komposisinya ditunda ke frame 90 (titleFrom) supaya logo tidak menutupi,
  // jadi ASS hook-lah yang menampilkan hook di 0–3 dtk (kalau dilewati juga,
  // 3 detik pertama tidak ada hook sama sekali — regresi v2).
  if (introIssei && bgMode !== "campur" && bgMode !== "stickman") {
    const hook = hookLines(naskah);
    if (hook.length) {
      const body = hook.map((l, i) => (i === hook.length - 1 && hook.length > 1 ? `{\\c&H00D4FF&}${l}` : l)).join("\\N");
      ass += `Dialogue: 0,0:00:00.00,0:00:03.00,Cap,,0,0,0,,{\\an5\\fs64\\fad(150,200)}${body}\n`;
    }
  } else if (introKata) {
    const hookWords = hookLines(naskah).join(" ").split(/\s+/).filter(Boolean).slice(0, 8);
    if (hookWords.length) {
      const n = hookWords.length;
      const step = 3 / n;
      const assTime = (s: number) => {
        const cs = Math.round(s * 100);
        return `${Math.floor(cs / 360000)}:${String(Math.floor((cs % 360000) / 6000)).padStart(2, "0")}:${String(Math.floor((cs % 6000) / 100)).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`;
      };
      hookWords.forEach((w, i) => {
        const color = i === n - 1 ? "{\\c&H00D4FF&}" : "";
        ass += `Dialogue: 0,${assTime(i * step)},${assTime((i + 1) * step)},Cap,,0,0,0,,{\\an5\\fs64\\fad(100,100)}${color}${w}\n`;
      });
    }
  }
  const assPath = path.join(dir, "content.ass");
  await fs.writeFile(assPath, ass);
  const out = path.join(dir, "konten-viral.mp4");
  log("[render] menggabungkan background + suara + caption…");
  // video B-Roll di-loop sampai durasi narasi + crop 9:16; gambar cukup -loop 1.
  // -map eksplisit: video dari background, audio dari narasi (bukan audio bawaan B-Roll).
  const bgArgs = bgIsVideo ? ["-stream_loop", "-1", "-i", bgFile] : ["-loop", "1", "-i", bgFile];
  const vf = bgIsVideo
    ? `crop=w='trunc(min(iw,ih*9/16)/2)*2':h=ih,scale=540:960,subtitles=filename='${assPath}':fontsdir='${mk.FONTS_DIR}'`
    : `scale=540:960,subtitles=filename='${assPath}':fontsdir='${mk.FONTS_DIR}'`;
  // dengan BGM: musik di-loop, volume per track, di-mix dengan narasi + SFX
  // lalu fade-out bareng. Input: 0=bg, 1=narasi, 2=BGM (kalau ada), lalu SFX.
  const sfxBase = bgmFile ? 3 : 2;
  const sfxChain = sfxFiles.map((s, i) =>
    `[${sfxBase + i}:a]adelay=${Math.round(s.at * 1000)},volume=${s.vol}[s${i}]`).join(";");
  const mixInputs = ["[1:a]", ...(bgmFile ? ["[bgm]"] : []), ...sfxFiles.map((_, i) => `[s${i}]`)].join("");
  const mixCount = 1 + (bgmFile ? 1 : 0) + sfxFiles.length;
  // amix normalize=0: default-nya (normalize=1) membagi tiap input dengan
  // jumlah input — dengan 5 input, BGM 0.15 jadi ~-56dB alias tidak kedengeran
  // (job d0ff597c). alimiter menjaga puncak tidak clipping setelah dijumlah.
  const audioArgs = (bgmFile || sfxFiles.length)
    ? ["-filter_complex",
       `${bgmFile ? `[2:a]volume=${bgmVol}[bgm];` : ""}${sfxChain ? sfxChain + ";" : ""}${mixInputs}amix=inputs=${mixCount}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95:level=false,afade=t=out:st=${Math.max(dur - 0.8, 0)}:d=0.8[aout]`,
       "-map", "0:v", "-map", "[aout]"]
    : ["-map", "0:v", "-map", "1:a", "-af", "afade=t=out:st=" + Math.max(dur - 0.8, 0) + ":d=0.8"];
  const r = await runCmd(["ffmpeg", "-y", "-hide_banner", ...bgArgs, "-i", speech,
    ...(bgmFile ? ["-stream_loop", "-1", "-i", bgmFile] : []),
    ...sfxFiles.flatMap((s) => ["-i", s.file]),
    "-t", String(dur),
    "-vf", vf, ...audioArgs,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-c:a", "aac", "-b:a", "160k",
    "-pix_fmt", "yuv420p", "-shortest", "-movflags", "+faststart", out]);
  if (r.code !== 0) throw new Error("render konten gagal: " + tailErr(r.stderr));
  // logo Catatan Remy pojok kiri atas selama 3 detik pertama (intro Issei saja)
  if (introIssei) {
    const logo = path.join(process.cwd(), "assets", "catatan-remy-logo.png");
    if (await fs.stat(logo).catch(() => null)) {
      const tmp = path.join(dir, "konten-intro.mp4");
      const lr = await runCmd(["ffmpeg", "-y", "-hide_banner", "-i", out, "-i", logo,
        "-filter_complex", "[1:v]scale=96:-1[logo];[0:v][logo]overlay=18:18:enable='between(t,0,3)'[v]",
        "-map", "[v]", "-map", "0:a", "-c:v", "libx264", "-preset", "veryfast", "-crf", "22",
        "-c:a", "copy", "-pix_fmt", "yuv420p", "-movflags", "+faststart", tmp]);
      if (lr.code === 0) await fs.rename(tmp, out);
      else log("[intro] logo gagal ditempel — lanjut tanpa logo");
    } else log("[intro] logo tidak ketemu — lanjut tanpa logo");
  }
  const st = await fs.stat(out);
  await thumb(dir, out, "th-konten.jpg");
  job.clips.push({ file: "konten-viral.mp4", thumb: "th-konten.jpg", start: 0,
    end: Math.round(dur * 10) / 10, seconds: Math.round(dur * 10) / 10, bytes: st.size,
    title: (naskah.slice(0, 50) || "Konten Viral"), lines: words.length, preset: presetId });
  job.title = "VIRAL Content Creator";
  log(`[konten] jadi ${Math.round(dur)}s (${(st.size / 1e6).toFixed(2)} MB)`);
}
