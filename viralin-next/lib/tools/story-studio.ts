/** Tool "story-studio" (Story Studio — cerita animasi berdialog).
 *  Alur (referensi: reel Coretan Fery + screenshot Ands Studio):
 *  Character Builder (tap opsi) → Character Bible → ide cerita →
 *  LLM tulis naskah + pecah jadi adegan ±10 detik (dialog kata-per-kata) →
 *  tiap adegan dirender via komposisi MotionStudio (ilustrasi AI + narasi
 *  TTS per suara karakter + caption karaoke) → klip per adegan + gabungan
 *  MP4 9:16. Mode Adegan: naskah diisi sendiri, 1 adegan per blok kosong.
 *  Bukan video-gen Muse (region-blocked) — rakitan dari potongan yang ada.
 */
import { promises as fs } from "fs";
import path from "path";
import * as mk from "../mediakit";
import { run as runCmd, tailErr } from "../exec";
import { PALETTES, type MotionStudioProps, type WarnaId } from "../motion";
import { clamp, num, type ToolCtx } from "./_shared";

/** Bundle Remotion di-cache lintas job — pola yang sama dengan motion-studio. */
let bundleCache: string | null = null;

export type Tokoh = {
  nama: string; gender: string; umur: string; bentuk: string;
  rambut: string; deskripsi: string; suara: string;
};
export type Dialog = { pembicara: string; teks: string };
export type Adegan = {
  judul: string; visual: string; narasi: string;
  dialog: Dialog[]; penutup: string;
};

/** Cocokkan nama pembicara dengan nama karakter — sama persis atau awalan
 *  nama ("Nenek" untuk "Nenek Sari"). */
function matchTokoh(key: string, names: string[]): string | null {
  const k = key.trim().toLowerCase();
  for (const n of names) {
    const nl = n.toLowerCase();
    if (nl === k || nl.startsWith(k + " ")) return n;
  }
  return null;
}

/** Parser Mode Adegan — 1 adegan per blok kosong. Per blok:
 *  "Judul:" / "Visual:" / "Penutup:" = field adegan, "NAMA: dialog" = dialog
 *  (NAMA harus cocok dengan nama karakter), baris lain = narasi (baris
 *  pertama) lalu visual. */
export function parseAdegan(naskah: string, names: string[]): Adegan[] {
  const blocks = naskah.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  return blocks.map((b) => {
    const lines = b.split("\n").map((l) => l.trim()).filter(Boolean);
    let judul = ""; let narasi = ""; let penutup = "";
    const dialog: Dialog[] = []; const visualParts: string[] = [];
    for (const line of lines) {
      const m = line.match(/^([^:]{1,30})\s*:\s*(.+)$/);
      if (m) {
        const key = m[1].trim();
        if (/^judul$/i.test(key)) { judul = m[2].trim(); continue; }
        if (/^narasi$/i.test(key)) { narasi = m[2].trim(); continue; }
        if (/^penutup$/i.test(key)) { penutup = m[2].trim(); continue; }
        if (/^visual$/i.test(key)) { visualParts.push(m[2].trim()); continue; }
        const who = matchTokoh(key, names);
        if (who) { dialog.push({ pembicara: who, teks: m[2].trim() }); continue; }
      }
      if (!narasi) narasi = line; else visualParts.push(line);
    }
    return { judul, visual: visualParts.join(" "), narasi, dialog, penutup };
  });
}

/** Satu baris Character Bible — dipakai prompt LLM + prompt gambar. */
function bibleLine(t: Tokoh): string {
  const d = t.deskripsi ? ` ${t.deskripsi}` : "";
  return `${t.nama} — ${t.gender}, ${t.umur}, badan ${t.bentuk}, rambut ${t.rambut}.${d}`;
}

function bacaTokoh(inputs: Record<string, string>, n: string): Tokoh {
  return {
    nama: (inputs[`nama${n}`] || "").trim(),
    gender: inputs[`gender${n}`] || "Perempuan",
    umur: inputs[`umur${n}`] || "Dewasa",
    bentuk: inputs[`bentuk${n}`] || "Sedang",
    rambut: inputs[`rambut${n}`] || "Pendek",
    deskripsi: (inputs[`deskripsi${n}`] || "").trim(),
    suara: inputs[`suara${n}`] || "id-ID-ArdiNeural",
  };
}

/** Render 1 adegan via komposisi MotionStudio — pola yang sama dengan
 *  motion-studio.ts (narasi per bagian → adelay+amix → whisper → renderMedia
 *  → mux narasi). Mengembalikan path mp4 adegan. */
async function renderAdegan(
  ctx: ToolCtx, a: Adegan, idx: number, total: number,
  tokoh: Tokoh[], warna: WarnaId, sfxOn: boolean,
  narratorVoice: string, engine: "edge" | "piper" | "f5", ilustrasi: boolean,
): Promise<string> {
  const { dir, log } = ctx;
  const last = idx === total - 1;
  log(`[story] adegan ${idx + 1}/${total}: ${a.judul || "(tanpa judul)"}`);

  // Ilustrasi AI latar adegan (best-effort — gagal → gradien saja).
  let imgRel = "";
  if (ilustrasi && a.visual) {
    const tag = path.basename(dir);
    const rel = `motion/story-${tag}-${idx + 1}.png`;
    const prompt =
      `flat 2D cartoon illustration, ${a.visual}, ` +
      `characters: ${tokoh.map((t) => bibleLine(t)).join("; ")}, ` +
      `warm colors, cozy Indonesian home, no text, no words, no letters`;
    try {
      await fs.mkdir(path.join(process.cwd(), "public", "motion"), { recursive: true });
      await mk.zaiImage(prompt, path.join(process.cwd(), "public", rel), log, "540x960");
      imgRel = rel;
    } catch (e) {
      log(`[ilustrasi] adegan ${idx + 1} gagal — lanjut tanpa gambar (${String((e as Error)?.message || e).slice(0, 60)})`);
    }
  }

  // Bagian narasi berurutan: hook (narasi) → tiap dialog (bullet) → CTA (penutup).
  const voiceFor = (pembicara: string): string => {
    const t = tokoh.find((x) => x.nama.toLowerCase() === pembicara.toLowerCase());
    return t ? t.suara : narratorVoice;
  };
  const ctaText = a.penutup || (last ? (ctx.inputs.cta || "FOLLOW UNTUK CERITA BERIKUTNYA") : " ");
  const ctaNar = a.penutup || (last ? (ctx.inputs.cta || "") : "");
  const sections: Array<{ text: string; voice: string }> = [];
  if (a.narasi) sections.push({ text: a.narasi, voice: narratorVoice });
  for (const d of a.dialog.slice(0, 8)) sections.push({ text: d.teks, voice: voiceFor(d.pembicara) });
  if (ctaNar) sections.push({ text: ctaNar, voice: narratorVoice });
  // posisi tiap bagian dalam sections: 0=hook, 1..n=bullet, terakhir=CTA (bila ada)
  const hookHasNar = Boolean(a.narasi);
  const nBullets = a.dialog.slice(0, 8).length;
  const ctaIdx = hookHasNar ? 1 + nBullets : nBullets; // indeks sections utk CTA
  const hasCtaNar = Boolean(ctaNar);

  const bullets = a.dialog.slice(0, 8).map((d) => `${d.pembicara}: ${d.teks}`);
  // narasi per bagian selaras posisi video: hook, tiap dialog, CTA
  // (baris kosong = bagian tanpa narasi).
  const narasiLines = [
    a.narasi || "",
    ...a.dialog.slice(0, 8).map((d) => d.teks),
    ctaNar || "",
  ];
  const props: MotionStudioProps = {
    judul: (a.judul || `Adegan ${idx + 1}`).toUpperCase().slice(0, 40),
    bullets: bullets.join("\n"),
    cta: ctaText,
    warna,
    sfx: sfxOn,
    hookdur: "2.5", bulletdur: "2", ctadur: "1",
    imgs: bullets.map(() => imgRel).join("\n"),
    narasi: narasiLines.join("\n"),
  };

  // TTS per bagian + ukur durasi — pola motion-studio (LEAD/TAIL napas).
  const formDurs = [2.5, ...bullets.map(() => 2), 1];
  const LEAD = 0.35, TAIL = 0.55;
  const durs: number[] = []; const mp3s: string[] = []; const delays: number[] = [];
  let acc = 0;
  const nSec = 1 + nBullets + 1;
  for (let i = 0; i < nSec; i++) {
    const isHook = i === 0;
    const isCta = i === nSec - 1;
    const segIdx = isHook ? (hookHasNar ? 0 : -1)
      : isCta ? (hasCtaNar ? ctaIdx : -1)
      : (hookHasNar ? i : i - 1);
    if (segIdx < 0 || !sections[segIdx]) { durs.push(formDurs[i]); }
    else {
      const mp3 = path.join(dir, `s${idx + 1}-nar-${i}.mp3`);
      try {
        await mk.ttsSynth(sections[segIdx].text, sections[segIdx].voice, mp3, "+0%", log, "+0Hz", engine);
        const d = await mk.probeDur(mp3);
        mp3s.push(mp3);
        delays.push(Math.round((acc + LEAD) * 1000));
        durs.push(Math.max(formDurs[i], Math.round((d + LEAD + TAIL) * 20) / 20));
      } catch (e) {
        durs.push(formDurs[i]);
        log(`[narasi] adegan ${idx + 1} bagian ${i + 1} gagal — lanjut tanpa suara (${String((e as Error)?.message || e).slice(0, 60)})`);
      }
    }
    acc += durs[i];
  }
  // CTA tanpa narasi (adegan tengah tanpa penutup) = jeda 0,4 dtk, bukan CTA "FOLLOW".
  if (!hasCtaNar) durs[durs.length - 1] = 0.4;
  props.durs = durs.join(",");

  let narrMp3 = "";
  if (mp3s.length) {
    narrMp3 = path.join(dir, `s${idx + 1}-narasi.mp3`);
    const fc = mp3s.map((_, k) => `[${k}:a]adelay=${delays[k]}:all=1[d${k}]`).join(";") +
      `;${mp3s.map((_, k) => `[d${k}]`).join("")}amix=inputs=${mp3s.length}:normalize=0:duration=longest[a]`;
    const r = await runCmd(["ffmpeg", "-y", "-hide_banner",
      ...mp3s.flatMap((f) => ["-i", f]), "-filter_complex", fc, "-map", "[a]",
      "-c:a", "libmp3lame", "-q:a", "4", narrMp3]);
    if (r.code !== 0) throw new Error("track narasi adegan gagal: " + tailErr(r.stderr));
    const wav = await mk.extractAudio(narrMp3, dir);
    const info = await mk.transcribe(wav, dir, log);
    const words = info.segments.flatMap((s) => s.words || []);
    props.words = JSON.stringify(words.map((w) => ({ w: w.word, s: w.start, e: w.end })));
    log(`[narasi] adegan ${idx + 1}: ${mp3s.length}/${nSec} bagian bersuara · ${words.length} kata caption`);
  }

  // Render — gambar per-job ditulis SETELAH bundle dibuat → renderer diarahkan
  // ke URL live /api/asset (baca disk saat request). Port dari env.
  const assetPort = process.env.PORT || "3000";
  let renderProps = props;
  if (props.imgs) {
    renderProps = {
      ...props,
      imgs: (props.imgs || "").split("\n").map((p) => (p ? `http://127.0.0.1:${assetPort}/api/asset/${p}` : "")).join("\n"),
    };
  }
  const { ensureBrowser } = await import("@remotion/renderer");
  await ensureBrowser();
  if (!bundleCache) {
    const { bundle } = await import("@remotion/bundler");
    bundleCache = await bundle({
      entryPoint: path.join(process.cwd(), "remotion", "index.ts"),
      publicDir: path.join(process.cwd(), "public"),
    });
    log("[remotion] bundle siap (di-cache untuk job berikutnya)");
  }
  const { selectComposition, renderMedia } = await import("@remotion/renderer");
  const comp = await selectComposition({ serveUrl: bundleCache, id: "MotionStudio", inputProps: renderProps });
  const out = path.join(dir, `adegan-${idx + 1}.mp4`);
  log(`[remotion] render adegan ${idx + 1}: ${Math.round((comp.durationInFrames / comp.fps) * 10) / 10}s @${comp.fps}fps…`);
  let lastPct = 0;
  await renderMedia({
    composition: comp, serveUrl: bundleCache, codec: "h264", outputLocation: out,
    inputProps: renderProps,
    onProgress: ({ progress }) => {
      const pct = Math.floor(progress * 100);
      if (pct >= lastPct + 25) { lastPct = Math.min(pct - (pct % 25), 75); log(`[remotion] adegan ${idx + 1} render ${lastPct + 25}%`); }
    },
  });
  if (narrMp3) {
    const final = path.join(dir, `adegan-${idx + 1}-final.mp4`);
    const fc = "[0:a]volume=0.75[sfx];[1:a]volume=1[vo];[sfx][vo]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[a]";
    const m = await runCmd(["ffmpeg", "-y", "-hide_banner", "-i", out, "-i", narrMp3,
      ...(sfxOn ? ["-filter_complex", fc, "-map", "0:v", "-map", "[a]"] : ["-map", "0:v", "-map", "1:a"]),
      "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", final]);
    if (m.code === 0) await fs.rename(final, out);
    else log(`[mux] narasi adegan ${idx + 1} gagal di-gabung — video tetap tanpa suara (${tailErr(m.stderr).slice(0, 80)})`);
  }
  return out;
}

export async function run(ctx: ToolCtx): Promise<void> {
  const { job, dir, inputs, log } = ctx;
  const mode = inputs.mode || "prompt-full";
  const hanya = num(inputs.hanya_adegan, 0, 0, 10);
  const durasiTarget = clamp(num(inputs.durasi, 70, 10, 120), 10, 120);
  const nScenesTarget = clamp(Math.round(durasiTarget / 10), 1, 10);
  const sfxOn = (inputs.sfx || "ya") === "ya";
  const ilustrasi = (inputs.ilustrasi || "ya") === "ya";
  const warna = (PALETTES[inputs.warna as WarnaId] ? inputs.warna : "green") as WarnaId;
  const narratorVoice = inputs.voice || "id-ID-ArdiNeural";
  const engine = mk.ttsEngine(inputs);

  // 1. Character Bible (tap opsi + deskripsi verbatim + Voice Bible).
  const tokoh = [bacaTokoh(inputs, "1"), bacaTokoh(inputs, "2")].filter((t) => t.nama);
  if (!tokoh.length) throw new Error("Isi nama minimal 1 karakter (Karakter 1).");
  const names = tokoh.map((t) => t.nama);
  log(`[story] karakter: ${tokoh.map((t) => bibleLine(t)).join(" | ")}`);

  // 2. Naskah → adegan.
  let judulEpisode = "";
  let adegan: Adegan[] = [];
  if (mode === "adegan") {
    adegan = parseAdegan(inputs.naskah || "", names)
      .filter((a) => a.judul || a.narasi || a.dialog.length || a.visual);
    if (!adegan.length) throw new Error("Mode Adegan: naskah kosong / tidak terbaca — 1 adegan per blok kosong, baris \"NAMA: dialog\" untuk dialog.");
    judulEpisode = (inputs.ide || "").trim() || adegan[0].judul || "Cerita";
  } else {
    const ide = (inputs.ide || "").trim();
    if (!ide) throw new Error("Mode Prompt Full: isi ide cerita dulu.");
    log("[ai] LLM menulis naskah + memecah jadi adegan…");
    const raw = await mk.zaiChat(
      "Kamu penulis naskah cerita pendek animasi 2D gaya kartun flat (ala Coretan Fery). " +
      "Balas HANYA JSON valid tanpa penjelasan: " +
      "{\"judul\":\"judul episode maks 60 karakter\", " +
      "\"adegan\":[{\"judul\":\"judul adegan maks 40 karakter\",\"visual\":\"1 kalimat deskripsi latar + aksi (tanpa teks)\"," +
      "\"narasi\":\"1-2 kalimat narasi pembuka adegan\",\"dialog\":[{\"pembicara\":\"nama karakter\",\"teks\":\"dialog kata-per-kata\"}]," +
      "\"penutup\":\"1 kalimat penutup adegan (boleh kosong)\"}]}. " +
      "Aturan: dialog bahasa Indonesia sehari-hari, kata-per-kata, maks 6 baris dialog per adegan; " +
      "pembicara HARUS salah satu nama karakter; tiap adegan ±10 detik (±25-35 kata yang diucapkan); " +
      "visual harus menyebut latar + apa yang dilakukan karakter; jangan ada teks/angka di dalam visual.",
      `Karakter:\n${tokoh.map((t, i) => `${i + 1}. ${bibleLine(t)}`).join("\n")}\n` +
      `Ide cerita: ${ide}\nJumlah adegan: ${nScenesTarget}`,
      log);
    let j: { judul?: string; adegan?: Adegan[] };
    try { j = mk.extractJson<{ judul?: string; adegan?: Adegan[] }>(raw); }
    catch { throw new Error("LLM tidak membalas JSON naskah — jalankan ulang"); }
    adegan = (j.adegan || []).slice(0, nScenesTarget);
    if (!adegan.length) throw new Error("LLM tidak mengembalikan adegan — coba lagi.");
    judulEpisode = j.judul || ide.slice(0, 60);
  }
  log(`[story] "${judulEpisode}" — ${adegan.length} adegan`);

  // 3. Pilih adegan (hanya_adegan > 0 = generate ulang 1 adegan saja).
  let idxs = adegan.map((_, i) => i);
  if (hanya > 0) {
    if (hanya > adegan.length) throw new Error(`hanya_adegan ${hanya} melebihi jumlah adegan (${adegan.length})`);
    idxs = [hanya - 1];
  }

  // 4. Render per adegan → klip + gabungan.
  const clips: string[] = [];
  for (const i of idxs) {
    const out = await renderAdegan(ctx, adegan[i], i, adegan.length, tokoh, warna, sfxOn, narratorVoice, engine, ilustrasi);
    clips.push(out);
    job.files!.push({ file: path.basename(out), label: `Adegan ${i + 1} — ${adegan[i].judul || "tanpa judul"}`, kind: "video" });
    log(`[story] adegan ${i + 1} selesai → ${path.basename(out)}`);
  }
  if (clips.length > 1) {
    const list = path.join(dir, "concat.txt");
    await fs.writeFile(list, clips.map((c) => `file '${c}'`).join("\n"));
    const full = path.join(dir, "story-studio.mp4");
    const r = await runCmd(["ffmpeg", "-y", "-hide_banner", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", full]);
    if (r.code === 0) {
      job.files!.push({ file: "story-studio.mp4", label: `Story Studio — ${judulEpisode} (gabungan ${clips.length} adegan)`, kind: "video" });
      log(`[story] gabungan ${clips.length} adegan → story-studio.mp4`);
    } else log(`[story] gabung adegan gagal — klip per adegan tetap bisa diunduh (${tailErr(r.stderr).slice(0, 80)})`);
  }

  // 5. Naskah + Character Bible sebagai teks hasil (bisa di-copy / dipakai ulang).
  const naskahBody = adegan.map((a, i) =>
    `ADEGAN ${i + 1}: ${a.judul}\nVisual: ${a.visual}\nNarasi: ${a.narasi}\n` +
    a.dialog.map((d) => `${d.pembicara}: ${d.teks}`).join("\n") +
    (a.penutup ? `\nPenutup: ${a.penutup}` : "")).join("\n\n");
  job.texts!.push({ label: "Naskah Story Studio", body: `JUDUL: ${judulEpisode}\n\n${naskahBody}` });
  job.texts!.push({ label: "Character Bible", body: tokoh.map((t) => bibleLine(t) + `\nSuara: ${t.suara}`).join("\n\n") });
  job.title = `Story Studio — ${judulEpisode}`;
  log(`[story] selesai: ${clips.length} klip adegan${clips.length > 1 ? " + gabungan" : ""}`);
}
