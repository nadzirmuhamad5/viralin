/** Render satu komposisi Remotion ke file mp4 (dipakai konten-tempel mode campur).
 *  Bundle di-cache lintas job (pola yang sama dengan motion-studio). */
import path from "path";

type Log = (l: string) => void;

let bundleCache: string | null = null;

// bundle menyalin public/ saat dibuat — file per-job yang disalin sesudahnya
// tidak kelihatan di bundle lama, jadi cache harus dibuang sebelum render campur.
export function invalidateBundleCache(): void { bundleCache = null; }

export async function renderRemotion(
  id: string,
  inputProps: Record<string, unknown>,
  out: string,
  log: Log
): Promise<void> {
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
  const comp = await selectComposition({ serveUrl: bundleCache, id, inputProps });
  log(`[remotion] render ${id} ${Math.round((comp.durationInFrames / comp.fps) * 10) / 10}s @${comp.fps}fps…`);
  await renderMedia({
    composition: comp, serveUrl: bundleCache, codec: "h264", outputLocation: out,
    inputProps,
    onProgress: ({ progress }) => {
      const pct = Math.floor(progress * 100);
      if (pct === 50 || pct === 100) log(`[remotion] ${id} ${pct}%`);
    },
  });
}
