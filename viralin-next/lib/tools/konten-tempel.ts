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
  // background: gambar AI, gradient, atau video B-Roll (YouTube/Pexels)
  const bgPrompt = `Background sinematik vertikal 9:16 untuk video narasi ber-captions besar di tengah-bawah: ${(inputs.topik || naskah.slice(0, 80))}. Tanpa teks, tanpa wajah closeup, gelap di area bawah tengah agar caption terbaca.`;
  let bgFile: string;
  let bgIsVideo = false;
  const bgMode = inputs.bg || "ai";
  if (bgMode === "ai") {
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
  // BGM Openverse (opsional): musik bebas lisensi di bawah narasi, volume pelan.
  // Tidak ketemu / gagal → lanjut tanpa musik (job tidak gagal).
  let bgmFile = "";
  if ((inputs.bgm || "tidak") === "openverse") {
    const ovBgm = await fetchOpenverseAudio(inputs.topik || naskah.slice(0, 60), dir, log);
    if (ovBgm) {
      bgmFile = ovBgm.file;
      if (ovBgm.attribution) job.texts!.push({ label: "Atribusi musik Openverse", body: ovBgm.attribution });
    } else {
      log("[openverse] BGM tidak ketemu — lanjut tanpa musik");
    }
  }
  // ass pakai whisper word times relatif audio → langsung
  const ass = buildAss(words, { presetId, clipStart: 0, clipEnd: dur });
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
  // dengan BGM: musik di-loop, volume 0.15, di-mix dengan narasi lalu fade-out bareng.
  // (input BGM ditambahkan di command di bawah sebagai input ke-2; filter memakai [2:a])
  const audioArgs = bgmFile
    ? ["-filter_complex",
       `[2:a]volume=0.15[bgm];[1:a][bgm]amix=inputs=2:duration=first:dropout_transition=0,afade=t=out:st=${Math.max(dur - 0.8, 0)}:d=0.8[aout]`,
       "-map", "0:v", "-map", "[aout]"]
    : ["-map", "0:v", "-map", "1:a", "-af", "afade=t=out:st=" + Math.max(dur - 0.8, 0) + ":d=0.8"];
  const r = await runCmd(["ffmpeg", "-y", "-hide_banner", ...bgArgs, "-i", speech,
    ...(bgmFile ? ["-stream_loop", "-1", "-i", bgmFile] : []),
    "-t", String(dur),
    "-vf", vf, ...audioArgs,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-c:a", "aac", "-b:a", "160k",
    "-pix_fmt", "yuv420p", "-shortest", "-movflags", "+faststart", out]);
  if (r.code !== 0) throw new Error("render konten gagal: " + tailErr(r.stderr));
  const st = await fs.stat(out);
  await thumb(dir, out, "th-konten.jpg");
  job.clips.push({ file: "konten-viral.mp4", thumb: "th-konten.jpg", start: 0,
    end: Math.round(dur * 10) / 10, seconds: Math.round(dur * 10) / 10, bytes: st.size,
    title: (naskah.slice(0, 50) || "Konten Viral"), lines: words.length, preset: presetId });
  job.title = "VIRAL Content Creator";
  log(`[konten] jadi ${Math.round(dur)}s (${(st.size / 1e6).toFixed(2)} MB)`);
}
