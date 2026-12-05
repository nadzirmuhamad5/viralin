import { allJobs, persist, publicJob } from "@/lib/store";
import { createJob, runJob } from "@/lib/pipeline";
import { PRESETS, DEFAULT_PRESET } from "@/lib/captions";
import { TOOL_BY_ID } from "@/lib/tools";
import { enqueue, queueStats } from "@/lib/queue";
import { getAccountCookies } from "@/lib/cookie-store";

export async function GET() {
  return Response.json({ jobs: (await allJobs()).map(publicJob) });
}

export async function POST(req: Request) {
  // antrean penuh → tolak lebih awal (job tidak sempat dibuat/persist)
  const stats = queueStats();
  if (stats.waiting >= stats.maxWaiting) {
    return Response.json(
      { error: "antrian penuh — coba lagi beberapa saat lagi" },
      { status: 429, headers: { "Retry-After": "30" } }
    );
  }
  const body = await req.json().catch(() => ({}));
  // mode baru: {tool, inputs:{...}, preset?} — mode lama: {url, preset?} tetap jalan
  const tool = typeof body?.tool === "string" && TOOL_BY_ID[body.tool] ? body.tool : "klip-ai";
  const def = TOOL_BY_ID[tool];
  if (!def?.live) {
    return Response.json(
      { error: `Tool "${tool}" belum bisa jalan di demo gratis ini` },
      { status: 400 }
    );
  }

  const rawInputs: Record<string, unknown> =
    body?.inputs && typeof body.inputs === "object" ? body.inputs : {};
  const inputs: Record<string, string> = {};
  for (const f of def.fields) {
    const v = rawInputs[f.key];
    if (typeof v === "string" || typeof v === "number") {
      inputs[f.key] = String(v).slice(0, 4000);
    }
  }
  // cookies opsional (anti bot-check YouTube/TikTok) — dua cara:
  // (a) cookies_account: id akun tersimpan di Pengaturan → isi mentah di-resolve server-side
  const accId = typeof rawInputs.cookies_account === "string" ? rawInputs.cookies_account.trim() : "";
  if (accId) {
    const raw = await getAccountCookies(accId);
    if (raw) inputs.cookies = raw;
  }
  // (b) paste mentah langsung (kompatibel API lama): upload id ATAU isi cookies.txt
  const ckRaw = rawInputs.cookies;
  if (typeof ckRaw === "string" && ckRaw.trim()) inputs.cookies = ckRaw.trim().slice(0, 20000);
  // intro ala Issei (flag internal dari runner, bukan field form) — teruskan apa adanya
  if (typeof rawInputs.intro === "string" && rawInputs.intro.trim())
    inputs.intro = rawInputs.intro.trim().slice(0, 50);
  // mode legacy {url} → samakan ke inputs.source SEBELUM validasi wajib,
  // kalau tidak form hero landing page selalu kena "Field Video sumber wajib diisi"
  if (!inputs.source && typeof body?.url === "string" && body.url.trim()) {
    inputs.source = body.url.trim().slice(0, 4000);
  }
  // validasi field wajib
  for (const f of def.fields) {
    if (f.required && !inputs[f.key]?.trim()) {
      return Response.json({ error: `Field "${f.label}" wajib diisi` }, { status: 400 });
    }
  }
  // url legacy + sumber utama disamakan ke job.url
  const url =
    inputs.source ||
    inputs.sources?.split(/\n+/)[0] ||
    (typeof body?.url === "string" ? body.url.trim() : "");

  // preset caption: top-level (hero landing page) ATAU inputs.preset (ToolRunner).
  // Sebelumnya ToolRunner kirim preset di inputs tapi API cuma baca body.preset,
  // jadi dropdown gaya caption di halaman tool tidak pernah kepakai.
  const presetRaw = typeof body?.preset === "string" ? body.preset : inputs.preset;
  const preset =
    typeof presetRaw === "string" && PRESETS[presetRaw] ? presetRaw : DEFAULT_PRESET;
  if (tool === "klip-ai" && !/^https?:\/\/\S+$/i.test(url)) {
    return Response.json({ error: "URL http(s) wajib diisi" }, { status: 400 });
  }

  // Validasi rentang angka klip-ai — samakan batas pipeline (lib/pipeline.ts clipSettings).
  // Tanpa ini nilai ngawur lolos (200) lalu diam-diam di-clamp (skor 99 → 10, min 60/maks 10 → 60/60).
  // max_clips sengaja TANPA batas atas (desain pipeline) — hanya ditegakkan >= 1.
  if (tool === "klip-ai") {
    const num = (key: string) => {
      const v = inputs[key];
      if (v === undefined || v.trim() === "") return undefined;
      const n = Number(v);
      return Number.isFinite(n) ? n : NaN;
    };
    const bad = (msg: string) => Response.json({ error: msg }, { status: 400 });
    const score = num("min_score");
    if (score !== undefined && (Number.isNaN(score) || score < 1 || score > 10))
      return bad("Skor viral min harus 1–10");
    const minDur = num("min_dur");
    if (minDur !== undefined && (Number.isNaN(minDur) || minDur < 5 || minDur > 120))
      return bad("Durasi klip min harus 5–120 detik");
    const maxDur = num("max_dur");
    if (maxDur !== undefined && (Number.isNaN(maxDur) || maxDur < 15 || maxDur > 300))
      return bad("Durasi klip maks harus 15–300 detik");
    if (
      minDur !== undefined && maxDur !== undefined &&
      !Number.isNaN(minDur) && !Number.isNaN(maxDur) && minDur > maxDur
    )
      return bad("Durasi klip min tidak boleh lebih dari maks");
    const maxClips = num("max_clips");
    if (maxClips !== undefined && (Number.isNaN(maxClips) || maxClips < 1))
      return bad("Maks klip harus >= 1");
  }

  const job = createJob(url, preset, tool, inputs);
  await persist(job); // job harus sudah persist sebelum masuk antrian
  // Jalankan pipeline di background lewat antrian konkurensi — client polling via GET /api/jobs/<id>
  void enqueue(() => runJob(job)).catch(async (e: unknown) => {
    job.status = "fail";
    job.error = String((e as Error)?.message || e);
    await persist(job);
  });
  // balasan tidak boleh membawa cookies
  return Response.json(publicJob(job));
}
