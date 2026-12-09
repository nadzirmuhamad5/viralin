/** Registry SEMUA fitur — meniru grid tool dashboard klipers.pro.
 *  Nilai `pro: true` = butuh infra berbayar/credential platform (jujur di UI),
 *  sisanya diimplementasikan nyata di server ini dengan stack gratis:
 *  ffmpeg · faster-whisper · edge-tts · z-ai LLM (GLM) · z-ai image gen. */

export type ToolField = {
  key: string;
  label: string;
  type: "url" | "text" | "textarea" | "number" | "select" | "upload";
  placeholder?: string;
  options?: Array<{ value: string; label: string }>;
  required?: boolean;
  default?: string;
  min?: number;
  max?: number;
  hint?: string;
};

export type ToolDef = {
  id: string;
  name: string;
  icon: string;
  group: "Kliping AI" | "Editor & Komposisi" | "AI Generatif" | "SEO & Analitik" | "Distribusi";
  badge?: "NEW" | "VIRAL" | "PRO" | "GRATIS";
  desc: string;
  /** false = tampil di UI tapi belum bisa jalan (butuh infra berbayar) */
  live: boolean;
  fields: ToolField[];
};

const SOURCE_FIELD: ToolField = {
  key: "source", label: "Video sumber", type: "url",
  placeholder: "https://contoh.com/video.mp4 atau URL YouTube/TikTok",
  required: true,
  hint: "YouTube kena bot-check? Paste isi cookies.txt di bagian Cookies di bawah (lihat panduannya).",
};

const TTS_FIELD: ToolField = {
  key: "tts", label: "Mesin suara", type: "select", default: "edge",
  options: [
    { value: "edge", label: "Edge TTS (online, suara Indonesia)" },
    { value: "piper", label: "Piper offline (butuh voice di server)" },
    { value: "f5", label: "F5-TTS (butuh server F5_TTS_URL)" },
  ],
  hint: "Piper jalan lokal tanpa internet; kalau tidak ada voice di server, otomatis fallback ke Edge TTS. F5-TTS butuh server F5-TTS (env F5_TTS_URL) — kalau belum ada, otomatis fallback ke Edge TTS.",
};

export const TOOLS: ToolDef[] = [
  {
    id: "klip-ai", name: "Analisis AI", icon: "🤖", group: "Kliping AI", badge: "GRATIS", live: true,
    desc: "URL video → AI pilih momen viral → klip 9:16 + caption karaoke 30 preset klipers.",
    fields: [
      SOURCE_FIELD,
      { key: "preset", label: "Gaya caption", type: "select", default: "bold-impact",
        options: [], hint: "Diisi otomatis dari picker preset." },
      { key: "content_type", label: "Jenis konten", type: "select", default: "auto",
        options: [
          { value: "auto", label: "Otomatis — deteksi dari transkrip" },
          { value: "gaming", label: "Gaming" },
          { value: "podcast", label: "Podcast / obrolan" },
          { value: "music", label: "Musik" },
          { value: "tutorial", label: "Tutorial" },
          { value: "split", label: "Split-screen (facecam + gameplay)" },
          { value: "general", label: "Umum" },
        ],
        hint: "Jenis konten dipakai LLM untuk memilih momen. Otomatis menebak dari kata-kata di transkrip." },
      { key: "min_score", label: "Skor viral min (1–10)", type: "number", default: "7",
        min: 1, max: 10,
        hint: "Momen di bawah skor ini tidak diambil. Kalau tidak ada yang mencapai, ambil 3 skor tertinggi." },
      { key: "max_clips", label: "Maks klip", type: "number", default: "6", min: 1,
        hint: "Maksimal klip yang dibuat per video." },
      { key: "min_dur", label: "Durasi klip min (detik)", type: "number", default: "15", min: 5, max: 120 },
      { key: "max_dur", label: "Durasi klip maks (detik)", type: "number", default: "45", min: 15, max: 300 },
      { key: "silence", label: "Potong bagian senyap", type: "select", default: "tidak",
        options: [
          { value: "tidak", label: "Tidak — klip apa adanya" },
          { value: "ya", label: "Ya — hapus jeda senyap (auto-editor)" },
        ],
        hint: "Butuh auto-editor di server. Klip di-render ulang tanpa bagian senyap; kalau gagal, klip asli tetap dipakai." },
      TTS_FIELD,
    ],
  },
  {
    id: "split-cam", name: "Split Cam", icon: "🪟", group: "Kliping AI", badge: "PRO", live: false,
    desc: "Pisah facecam & gameplay/podcast otomatis. Butuh model CV ber-GPU — belum di demo gratis ini.",
    fields: [SOURCE_FIELD],
  },
  {
    id: "seamless-loop", name: "Loop Video", icon: "🔁", group: "Editor & Komposisi", live: true,
    desc: "Boomerang mulus (maju-mundur) untuk konten looping.",
    fields: [
      SOURCE_FIELD,
      { key: "start", label: "Mulai (detik)", type: "number", default: "0" },
      { key: "dur", label: "Durasi loop (detik)", type: "number", default: "6" },
    ],
  },
  {
    id: "konten-tempel", name: "VIRAL Content Creator", icon: "🚀", group: "AI Generatif", badge: "VIRAL", live: true,
    desc: "Satu ide → naskah LLM → suara TTS → background AI / B-Roll video → video vertikal ber-caption. Faceless, gratis.",
    fields: [
      { key: "topik", label: "Ide / topik (kalau kosong, pakai naskah)", type: "text",
        placeholder: "3 fakta kopi susu gula aren bikin nagih" },
      { key: "naskah", label: "Atau naskah sendiri", type: "textarea",
        placeholder: "Tulis naskah lengkap di sini… (kalau diisi, topik diabaikan)" },
      { key: "voice", label: "Suara", type: "select", default: "id-ID-ArdiNeural",
        options: [
          { value: "id-ID-ArdiNeural", label: "Ardi — Pria 🇮🇩" },
          { value: "id-ID-GadisNeural", label: "Gadis — Wanita 🇮🇩" },
          { value: "en-US-AndrewMultilingualNeural", label: "Andrew — multibahasa" },
          { value: "en-US-AvaMultilingualNeural", label: "Ava — multibahasa" },
        ] },
      TTS_FIELD,
      { key: "bg", label: "Background", type: "select", default: "ai",
        options: [
          { value: "campur", label: "Campur: B-Roll + Gambar AI + Remotion" }, { value: "stickman", label: "Stickman How-To (vector + langkah)" }, { value: "stickman-story", label: "Stickman Story (cerita narasi)" }, { value: "ai", label: "Gambar AI (ikut provider aktif)" }, { value: "gradient", label: "Gradient polos" },
          { value: "openverse", label: "Stok Openverse (foto gratis, CC)" },
          { value: "broll-auto", label: "B-Roll video (otomatis: YouTube → Pexels)" },
          { value: "broll-yt", label: "B-Roll YouTube" },
          { value: "broll-pexels", label: "B-Roll Pexels (butuh PEXELS_API_KEY)" },
        ] },
      { key: "broll_count", label: "Jumlah klip B-Roll", type: "select", default: "5",
        options: [
          { value: "3", label: "3 klip" },
          { value: "5", label: "5 klip" },
          { value: "10", label: "10 klip" },
          { value: "15", label: "15 klip" },
          { value: "20", label: "20 klip" },
        ],
        hint: "Hanya kalau Background = B-Roll. Klip-klip berbeda dijahit jadi satu latar supaya tidak monoton." },
      { key: "bgm", label: "Musik latar (BGM)", type: "select", default: "tidak",
        options: [
          { value: "tidak", label: "Tidak ada musik" },
          { value: "sinematik", label: "Sinematik (bundel, CC0)" },
          { value: "openverse", label: "Musik Openverse (gratis, CC)" },
        ],
        hint: "Sinematik: track bundel CC0, gantian tiap job. Openverse: dicari dari topik, diputar pelan di bawah narasi. Atribusi dicatat di hasil job." },
      { key: "intro", label: "Intro", type: "select", default: "tidak",
        options: [
          { value: "tidak", label: "Tanpa intro" },
          { value: "issei", label: "Intro Issei (hook besar + logo)" },
          { value: "kata", label: "Intro kata-kata (kata muncul satu-satu)" },
        ],
        hint: "Issei: teks hook besar 3 detik pertama + logo. Kata-kata: kata hook muncul satu-satu di tengah." },
      { key: "preset", label: "Gaya caption", type: "select", default: "bold-impact",
        options: [], hint: "Diisi otomatis dari picker preset." },
    ],
  },
  {
    id: "ugc-affiliate", name: "UGC Tiru Konten", icon: "🧬", group: "AI Generatif", badge: "NEW", live: true,
    desc: "Upload avatar + foto produk + link video viral → AI bedah beat-nya → naskah UGC BARU + STORYBOARD visual (frame terhubung garis) + avatar AI dari prompt + voiceover + SRT. Meniru struktur, bukan kata-kata.",
    fields: [
      SOURCE_FIELD,
      { key: "produk", label: "Nama produk affiliate", type: "text", required: true,
        placeholder: "mis. Serum Vitamin C Glowing 20ml",
        hint: "Produk yang kamu daftarkan di TikTok Shop affiliate." },
      { key: "produk_upload", label: "Foto produk (opsional)", type: "upload",
        hint: "Tampil di storyboard sebagai referensi visual produk." },
      { key: "avatar_upload", label: "Foto avatar / wajah creator (opsional)", type: "upload",
        hint: "Kalau diisi, dipakai sebagai wajah di storyboard. Kalau kosong, AI buat dari prompt di bawah." },
      { key: "avatar_prompt", label: "Prompt avatar AI (kalau foto kosong)", type: "textarea",
        default: "Creator UGC wanita Indonesia usia 24, ramah dan energik, selfie di kamar rapi dengan lampu hangat, gaya realistis seperti diambil HP depan",
        hint: "Avatar digenerate AI gambar gratis — tanpa perlu foto asli." },
      { key: "storyboard", label: "Mode storyboard", type: "select", default: "ai",
        options: [
          { value: "ai", label: "Gambar AI per frame (visual penuh, lebih lama)" },
          { value: "teks", label: "Teks saja (cepat, tanpa gambar)" },
        ],
        hint: "Storyboard = rangkaian frame bernomor yang terhubung garis waktu, gaya resep storyboard HyperFrames." },
      { key: "video_engine", label: "Mesin video jadi", type: "select", default: "auto",
        options: [
          { value: "auto", label: "Otomatis — coba AI video dulu, kuota habis → remix footage referensi" },
          { value: "remix", label: "Remix footage referensi (footage asli bergerak, selalu jalan)" },
          { value: "zai", label: "AI video per frame (image-to-video, gratis berkuota)" },
          { value: "kenburns", label: "Gambar storyboard bergerak (Ken Burns, tercepat)" },
        ],
        hint: "Semua gratis. Remix = potongan asli video referensi di-mirror+grade+crop 9:16 lalu dikasih voiceover & caption baru — hasilnya footage BERGERAK, bukan foto. AI video menghidupkan frame storyboard jadi video bergerak (bisa kena kuota)." },
      { key: "cta", label: "CTA affiliate (opsional)", type: "text",
        default: "Cek keranjang kuning sekarang sebelum promo habis!" },
      { key: "niche", label: "Niche / gaya akun (opsional)", type: "text",
        placeholder: "mis. skincare, gadget murah, mom & baby" },
      { key: "durasi", label: "Target durasi naskah (detik)", type: "number", default: "30" },
      { key: "voice", label: "Suara voiceover", type: "select", default: "id-ID-ArdiNeural",
        options: [
          { value: "id-ID-ArdiNeural", label: "Ardi — Pria 🇮🇩" },
          { value: "id-ID-GadisNeural", label: "Gadis — Wanita 🇮🇩" },
          { value: "en-US-AndrewMultilingualNeural", label: "Andrew — multibahasa" },
          { value: "en-US-AvaMultilingualNeural", label: "Ava — multibahasa" },
        ] },
      TTS_FIELD,
    ],
  },
  {
    id: "ragebait", name: "Rage Bait Studio", icon: "🔥", group: "AI Generatif", badge: "NEW", live: true,
    desc: "Short rage bait ala kreator YouTube ID: hook provokatif + 3 momen nyebelin bernomor, ilustrasi komik AI, narasi gue/lu, karaoke merah, TTS pace cepat. Preset rage terkunci — tinggal isi topik.",
    fields: [
      { key: "topik", label: "Topik yang bikin darah naik (kalau kosong, pakai naskah)", type: "text",
        placeholder: "penumpang angkot paling nyebelin" },
      { key: "naskah", label: "Atau naskah sendiri (1 baris = 1 blok: hook, momen…, cta)", type: "textarea",
        placeholder: "INI YANG BIKIN DARAH NAIK\nMomen pertama nyebelin…\nMomen kedua makin parah…\nFOLLOW SEKARANG" },
      { key: "voice", label: "Suara", type: "select", default: "id-ID-ArdiNeural",
        options: [
          { value: "id-ID-ArdiNeural", label: "Ardi — Pria 🇮🇩" },
          { value: "id-ID-GadisNeural", label: "Gadis — Wanita 🇮🇩" },
          { value: "en-US-AndrewMultilingualNeural", label: "Andrew — multibahasa" },
          { value: "en-US-AvaMultilingualNeural", label: "Ava — multibahasa" },
        ], hint: "dibacakan cepat +12% — pace khas shorts rage bait" },
      TTS_FIELD,
    ],
  },
  {
    id: "motion-studio", name: "Motion Studio", icon: "🎬", group: "Editor & Komposisi", badge: "NEW", live: true,
    desc: "Motion grafik engine Remotion: hook animasi → bullet reveal → CTA pulse, ilustrasi AI per poin, narasi TTS + caption karaoke, SFX sinkron, render MP4 30fps.",
    fields: [
      { key: "mode", label: "Mode", type: "select", default: "manual",
        options: [
          { value: "manual", label: "Manual — aku isi sendiri" },
          { value: "ai", label: "Otomatis AI — LLM susun hook/bullet/CTA dari topik" },
          { value: "berita", label: "Berita Otomatis — Google News → video (dijadwalkan harian)" },
        ], hint: "Mode AI & Berita pakai LLM z-ai — gratis" },
      { key: "topik", label: "Topik / rubrik (mode AI & Berita)", type: "text",
        placeholder: "mis. tips hemat belanja mahasiswa, atau rubrik: teknologi, olahraga…" },
      { key: "judul", label: "Judul / hook", type: "text",
        placeholder: "RAHASIA KONTEN VIRAL", hint: "mode Manual — di mode AI dibuatkan z-ai" },
      { key: "bullets", label: "Poin (1 per baris — bebas jumlah, makin banyak makin panjang)", type: "textarea",
        placeholder: "Hook 3 detik pertama\nGaya bicara santai\nCTA jelas di akhir" },
      { key: "cta", label: "CTA penutup", type: "text", placeholder: "FOLLOW SEKARANG" },
      { key: "hookdur", label: "Durasi hook (detik)", type: "number", default: "2.5", placeholder: "2.5" },
      { key: "bulletdur", label: "Durasi per poin (detik)", type: "number", default: "2", placeholder: "2",
        hint: "banyak poin × durasi ini = panjang tengah video" },
      { key: "ctadur", label: "Durasi CTA (detik)", type: "number", default: "3", placeholder: "3" },
      { key: "ilustrasi", label: "Ilustrasi AI per poin", type: "select", default: "ya",
        options: [
          { value: "ya", label: "Ya — latar tiap poin digambar AI sesuai topik" },
          { value: "tidak", label: "Tidak — gradien + ikon saja (lebih cepat)" },
        ], hint: "mode AI/Berita — +±15 detik per gambar saat render" },
      { key: "warna", label: "Warna tema", type: "select", default: "green",
        options: [
          { value: "green", label: "Hijau Neon" }, { value: "blue", label: "Biru Tech" },
          { value: "orange", label: "Oranye Panas" }, { value: "pink", label: "Pink Viral" },
        ] },
      { key: "sfx", label: "Audio SFX", type: "select", default: "ya",
        options: [
          { value: "ya", label: "Dengan SFX (whoosh + pop + ding)" },
          { value: "tidak", label: "Tanpa audio" },
        ] },
      { key: "narmode", label: "Narasi voice-over (Edge TTS)", type: "select", default: "tidak",
        options: [
          { value: "tidak", label: "Tanpa suara (hanya SFX)" },
          { value: "ya", label: "Dengan narasi — teks per bagian dari form/LLM" },
        ] },
      { key: "narasi", label: "Teks narasi (1 per baris: hook, tiap poin, CTA — kosongkan biar LLM isi)", type: "textarea",
        placeholder: "Tiga rahasia konten yang bikin orang berhenti scroll\nKonsisten posting di jam yang sama\n…" },
      { key: "voice", label: "Suara narasi", type: "select", default: "id-ID-ArdiNeural",
        options: [
          { value: "id-ID-ArdiNeural", label: "Ardi — Pria 🇮🇩" },
          { value: "id-ID-GadisNeural", label: "Gadis — Wanita 🇮🇩" },
        ] },
      TTS_FIELD,
      { key: "vostyle", label: "Gaya voice-over", type: "select", default: "netral",
        options: [
          { value: "netral", label: "Netral — jelas & santai" },
          { value: "hype", label: "Hype — cepat & bersemangat" },
          { value: "mengejek", label: "Mengejek — sarkastik, nyebelin" },
        ] },
      { key: "simpanDrive", label: "Storage hasil", type: "select", default: "tidak",
        options: [
          { value: "tidak", label: "Simpan di server (download dari sini)" },
          { value: "ya", label: "Upload ke Google Drive juga (butuh VL_GDRIVE_* di deploy/env)" },
        ], hint: "Link share Drive muncul di panel hasil job" },
    ],
  },
  {
    id: "title-optimizer", name: "Optimasi Judul", icon: "📈", group: "SEO & Analitik", live: true,
    desc: "LLM menilai & memperbaiki judul video → skor CTR + alasan.",
    fields: [
      { key: "judul", label: "Judul sekarang", type: "text", required: true,
        placeholder: "vlog jalan2 ke pasar" },
      { key: "platform", label: "Platform", type: "select", default: "youtube",
        options: [
          { value: "youtube", label: "YouTube" }, { value: "tiktok", label: "TikTok" },
          { value: "reels", label: "IG Reels" },
        ] },
    ],
  },
  {
    id: "viral-tips", name: "Saran Viral AI", icon: "🔥", group: "SEO & Analitik", live: true,
    desc: "LLM memberi 5 ide konten + hook 3 detik pertama + CTA, khusus pasar Indonesia.",
    fields: [
      { key: "niche", label: "Niche akun", type: "text", required: true,
        placeholder: "kuliner street food Jakarta" },
    ],
  },
  {
    id: "auto-upload", name: "Auto Upload", icon: "📡", group: "Distribusi", badge: "PRO", live: false,
    desc: "Publish otomatis ke YouTube/TikTok/IG butuh OAuth akun platform masing-masing — belum di demo.",
    fields: [],
  },
  {
    id: "story-studio", name: "Story Studio", icon: "📖", group: "AI Generatif", badge: "NEW", live: true,
    desc: "Cerita animasi berdialog ala Coretan Fery: rakit karakter (tap opsi) → ide cerita → LLM tulis naskah per adegan ±10 detik → ilustrasi AI + voice-over tiap karakter + klip MP4 9:16 per adegan.",
    fields: [
      { key: "mode", label: "Mode", type: "select", default: "prompt-full",
        options: [
          { value: "prompt-full", label: "Mode Prompt Full — LLM pecah ide jadi adegan otomatis" },
          { value: "adegan", label: "Mode Adegan — aku isi adegan sendiri (1 blok kosong per adegan)" },
        ] },
      { key: "ide", label: "Ide cerita (Mode Prompt Full)", type: "textarea",
        placeholder: "Nenek yang masih menakar beras untuk enam orang, padahal di rumah tinggal berdua." },
      { key: "naskah", label: "Naskah adegan (Mode Adegan — 1 adegan per blok kosong; baris 'NAMA: dialog' = dialog, 'Judul:' / 'Visual:' / 'Penutup:' = field adegan)", type: "textarea",
        placeholder: "Judul: Beras untuk Enam Orang\nVisual: dapur tua, nenek menakar beras di takaran bambu\nNarasi: Pagi itu dapur masih gelap.\nNenek Sari: Budi, sarapan dulu nak.\nPenutup: Takarannya tak pernah berubah." },
      { key: "nama1", label: "Karakter 1 — nama", type: "text", default: "Gugu", placeholder: "Gugu" },
      { key: "gender1", label: "Karakter 1 — gender", type: "select", default: "Perempuan",
        options: [
          { value: "Perempuan", label: "Perempuan" },
          { value: "Laki-laki", label: "Laki-laki" },
        ] },
      { key: "umur1", label: "Karakter 1 — umur", type: "select", default: "Dewasa",
        options: [
          { value: "Anak", label: "Anak" },
          { value: "Remaja", label: "Remaja" },
          { value: "Dewasa", label: "Dewasa" },
          { value: "Lansia", label: "Lansia" },
        ] },
      { key: "bentuk1", label: "Karakter 1 — bentuk badan", type: "select", default: "Sedang",
        options: [
          { value: "Kurus", label: "Kurus" },
          { value: "Sedang", label: "Sedang" },
          { value: "Gemuk", label: "Gemuk" },
        ] },
      { key: "rambut1", label: "Karakter 1 — gaya / rambut", type: "select", default: "Pendek",
        options: [
          { value: "Pendek", label: "Pendek" },
          { value: "Panjang", label: "Panjang" },
          { value: "Ikal", label: "Ikal" },
          { value: "Disanggul", label: "Disanggul" },
          { value: "Topi", label: "Topi" },
          { value: "Botak", label: "Botak" },
        ] },
      { key: "deskripsi1", label: "Karakter 1 — deskripsi verbatim (Character Bible, dipakai apa adanya di prompt)", type: "textarea",
        placeholder: "kucing oranye gemuk berkacamata, memakai daster bunga" },
      { key: "suara1", label: "Karakter 1 — suara (Voice Bible)", type: "select", default: "id-ID-GadisNeural",
        options: [
          { value: "id-ID-GadisNeural", label: "Gadis — Wanita 🇮🇩" },
          { value: "id-ID-ArdiNeural", label: "Ardi — Pria 🇮🇩" },
        ] },
      { key: "nama2", label: "Karakter 2 — nama (kosongkan bila cerita 1 karakter)", type: "text", default: "Gaga", placeholder: "Gaga" },
      { key: "gender2", label: "Karakter 2 — gender", type: "select", default: "Laki-laki",
        options: [
          { value: "Perempuan", label: "Perempuan" },
          { value: "Laki-laki", label: "Laki-laki" },
        ] },
      { key: "umur2", label: "Karakter 2 — umur", type: "select", default: "Anak",
        options: [
          { value: "Anak", label: "Anak" },
          { value: "Remaja", label: "Remaja" },
          { value: "Dewasa", label: "Dewasa" },
          { value: "Lansia", label: "Lansia" },
        ] },
      { key: "bentuk2", label: "Karakter 2 — bentuk badan", type: "select", default: "Kurus",
        options: [
          { value: "Kurus", label: "Kurus" },
          { value: "Sedang", label: "Sedang" },
          { value: "Gemuk", label: "Gemuk" },
        ] },
      { key: "rambut2", label: "Karakter 2 — gaya / rambut", type: "select", default: "Pendek",
        options: [
          { value: "Pendek", label: "Pendek" },
          { value: "Panjang", label: "Panjang" },
          { value: "Ikal", label: "Ikal" },
          { value: "Disanggul", label: "Disanggul" },
          { value: "Topi", label: "Topi" },
          { value: "Botak", label: "Botak" },
        ] },
      { key: "deskripsi2", label: "Karakter 2 — deskripsi verbatim (Character Bible)", type: "textarea",
        placeholder: "kucing putih kecil, memakai topi jerami" },
      { key: "suara2", label: "Karakter 2 — suara (Voice Bible)", type: "select", default: "id-ID-ArdiNeural",
        options: [
          { value: "id-ID-GadisNeural", label: "Gadis — Wanita 🇮🇩" },
          { value: "id-ID-ArdiNeural", label: "Ardi — Pria 🇮🇩" },
        ] },
      { key: "durasi", label: "Target durasi episode (detik — 10 detik per adegan)", type: "number", default: "70", placeholder: "70",
        hint: "1 adegan ±10 detik; 70 detik ≈ 7 adegan" },
      { key: "hanya_adegan", label: "Generate ulang adegan ke- (0 = semua adegan; isi nomor + tempel naskah yang sama di Mode Adegan untuk regen 1 adegan)", type: "number", default: "0", placeholder: "0" },
      { key: "ilustrasi", label: "Ilustrasi AI latar per adegan", type: "select", default: "ya",
        options: [
          { value: "ya", label: "Ya — latar tiap adegan digambar AI" },
          { value: "tidak", label: "Tidak — gradien saja (lebih cepat)" },
        ] },
      { key: "warna", label: "Warna tema", type: "select", default: "green",
        options: [
          { value: "green", label: "Hijau Neon" }, { value: "blue", label: "Biru Tech" },
          { value: "orange", label: "Oranye Panas" }, { value: "pink", label: "Pink Viral" },
        ] },
      { key: "sfx", label: "Audio SFX", type: "select", default: "ya",
        options: [
          { value: "ya", label: "Dengan SFX (whoosh + pop + ding)" },
          { value: "tidak", label: "Tanpa audio" },
        ] },
      { key: "voice", label: "Suara narator", type: "select", default: "id-ID-ArdiNeural",
        options: [
          { value: "id-ID-ArdiNeural", label: "Ardi — Pria 🇮🇩" },
          { value: "id-ID-GadisNeural", label: "Gadis — Wanita 🇮🇩" },
        ] },
      TTS_FIELD,
      { key: "cta", label: "CTA penutup episode", type: "text", default: "FOLLOW UNTUK CERITA BERIKUTNYA", placeholder: "FOLLOW UNTUK CERITA BERIKUTNYA" },
    ],
  },
];

export const TOOL_BY_ID = Object.fromEntries(TOOLS.map((t) => [t.id, t]));
