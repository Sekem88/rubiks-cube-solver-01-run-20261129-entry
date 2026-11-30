// G13D — entry min2phase + rantai next() berbatas (Chen Shuang, cs0x7f/min2phase.js, GPL-3.0).
// Warisan G10H (varian F) dengan SATU perubahan terukur: rantai next() 20.000 -> 50.000.
// Alasan (diukur G13D, 5 set G10H: practice + rand-a/b/c/d, skor checker kit):
//   chain 20k: rerata 791.594 | chain 50k: rerata 799.816 (+8.222; menang rand-b +12.173,
//   rand-c +10.821, rand-d +18.117; practice & rand-a identik). Wall set sebanding
//   (panggilan gagal terminal tetap 1/kubus; yang bertambah hanya panggilan yang BERHASIL).
//   chain 50k memperbaiki ekor 19->18 (rand-b i001/i002, rand-d i003 19->17, rand-c i009 19->17).
//
// Mekanisme per kubus (aturan umum berbasis panjang/biaya/riwayat — tanpa hardcode
// solusi practice, tanpa id kubus, tanpa baca jam, tanpa env):
//   Pass 1: initFull sekali + 1x solution(facelets, 21, 1e9, probeMin=0) per kubus
//     (first-hit; fallback berjenjang probeMin 1000 bila "Error *").
//   Pass 2 (rantai): ulangi next(50000, 0, 0) selama tiap panggilan MEMPERPENDEK
//     solusi, maks 4 perbaikan; berhenti pada panggilan pertama yang Error /
//     tidak memperbaiki. Rantai ini yang menjelajahi view berikutnya (konjugat /
//     orientasi lanjutan di dalam min2phase).
//   Pass 3 (besar selektif): SATU next(50000, 0, 0) hanya bila panjang akhir == 18
//     DAN rantai memperbaiki >= 1 kali; pakai hasilnya hanya bila lebih pendek.
//
// PERBAIKAN G13F (review code-reviewer G13E, H1+H2) — diterapkan di SALINAN ini:
//   H2 (tulis-inkremental): solution.txt tiap kubus ditulis SEGERA setelah kubus itu
//     selesai dipecahkan (dulu: semua kubus dipecahkan dulu, baru ditulis di akhir).
//     Isi file IDENTIK, hanya waktu tulisnya berubah — timeout/crash di kubus ke-9
//     tidak lagi menghilangkan 8 solusi yang sudah ditemukan.
//   H1 (guard anggaran — BUKAN jam): RULES.txt L34 MELARANG baca wall-clock sebagai
//     sumber variasi ("budget the wall by work, not by the clock... The program must
//     not read the wall clock..."; 2 eksekusi harus byte-identik, potong-berdasar-jam
//     = nondeterministik = unranked). Jadi "potong pass-3 saat lambat" diterjemahkan
//     ke anggaran KERJA deterministik: hitung kumulatif panggilan next() per set
//     (rantai + besar); pass-3 hanya diizinkan bila nextCalls <= 11 PADA SAAT cek
//     (sudah termasuk rantai kubus itu sendiri). Ambang 11 dipilih dari data G13D
//     (results-F-chain50k.json): kedua kemenangan pass-3 yang teramati ada di
//     nextCalls@cek 9 (practice i003, 18->16) dan 11 (rand-d i003, 18->17);
//     12 dari 18 panggilan besar adalah pecundang (len -1, 3,4-6,2 dtk/panggilan)
//     dan terpotong oleh ambang ini (hemat 49,3 dari 72,9 dtk wall panggilan besar
//     di 5 set, kondisi load G13D); TIDAK ADA fitur pra-pass-3 lain (pass1/improves)
//     yang memisahkan pemenang dari pecundang.
//     Solver, rantai 50k, maxImp 4, dan ambang len-18 TIDAK berubah.
const WORK_BUDGET_NEXT_CALLS = 11;
//
// Yang DIUKUR dan DITOLAK di G13D (jangan dihidupkan lagi tanpa data baru):
//   - max perbaikan 4 -> 6: skor IDENTIK di 5/5 set (791.594) — tidak ada kubus
//     yang memperbaiki ke-5/ke-6 kalinya.
//   - big call 50k -> 100k / 200k: skor IDENTIK di 5/5 set (791.594) — 0 perbaikan
//     dari 14 panggilan besar di tiap eskalasi; 500k dibunuh tanpa dijalankan
//     (tren 50k=100k=200k nol + ekor practice sudah gagal di next(1M) G12D).
//   - chain 5k (varian hemat-wall): rerata 769.949 (-21.645 vs chain 20k) — wall
//     memang 4-6x lebih murah (7-14 dtk/set), tapi skor turun di 5/5 set.
//   - pure sandwich R5 BERBATAS + fallback stock (G12A): cap 50k/100k — hybrid =
//     stock persis (0 perbaikan); pure sendiri 415.723 / 588.871 dan 5/10 lalu
//     4/10 kubus practice TIDAK menemukan solusi apa pun dalam cap (endpoint
//     dalam B5 terlalu langka: hit-rate ~2e-6) — plus wall +24/+66 dtk/set.
//   - NISS-lite (pecahkan kubus invers sebagai view ke-7, hanya untuk ekor
//     len>=18): 1/25 ekor membaik di atas chain 20k (rand-b i002 19->18,
//     replay checker kit terverifikasi) — TAPI kemenangan itu SUDAH dicapai
//     chain 50k sendiri, dan NISS di atas basis chain 50k memberi 0 perbaikan
//     tambahan (23 ekor diuji, 0 menang; results-niss50k.json) dengan biaya
//     +~19 dtk/set. Jadi NISS TIDAK dipakai di entry ini.
//   - firstAxisFilter: mati di G10H H3 (0/25 kubus mentok, 150 solve).
//   - probeMin 1000 di pass-1: tidak menambah apa-apa bila rantai mengikuti (G10H H2).
//
// Anggaran KERJA (bukan jam) — deterministik, tanpa baca jam:
//   per kubus: 1 solve first-hit + <=5 next(50000) + <=1 next(50000) selektif.
// Repo: min2phase.js upstream verbatim (sha256 f350fb2c...) + LICENSE GPL-3.0 + main.ts ini.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const min2phase = require('./min2phase.js');

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Semua parameter perilaku HARDCODE (env var tidak terbawa ke grading).
const CHAIN_PROBE_MAX = 50000;
const CHAIN_MAX_IMPROVES = 4;
const BIG_LENGTH = 18;
const BIG_PROBE_MAX = 50000;

function norm(sol) {
  if (typeof sol !== 'string' || sol.startsWith('Error')) return null;
  const moves = sol.trim().split(/\s+/).filter(Boolean);
  return moves.length > 0 ? moves.join(' ') : null;
}
function lenOf(sol) {
  return sol === null ? -1 : sol.split(' ').length;
}

min2phase.initFull();
const ids = readdirSync(I, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
// Anggaran kerja kumulatif per set (deterministik — BUKAN jam; lihat header).
let nextCalls = 0;
for (const id of ids) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const s = new min2phase.Search();
  // Pass 1: first-hit.
  let sol = null;
  for (const pm of [0, 1000]) {
    sol = norm(s.solution(facelets, 21, 1e9, pm, 0));
    if (sol !== null) break;
  }
  if (sol === null) {
    // H2: tulis segera (kosong) agar kubus gagal tidak menahan kubus lain.
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), '\n');
    continue;
  }
  // Pass 2: rantai next() berbatas — lanjut hanya selama memperbaiki.
  let improves = 0;
  while (improves < CHAIN_MAX_IMPROVES) {
    const shorter = norm(s.next(CHAIN_PROBE_MAX, 0, 0));
    nextCalls++;
    if (shorter === null || lenOf(shorter) >= lenOf(sol)) break;
    sol = shorter;
    improves++;
  }
  // Pass 3: satu next() besar, hanya untuk len-18 yang rantainya pernah memperbaiki
  // DAN anggaran kerja set masih tersisa (nextCalls <= 11). Tanpa jam — deterministik.
  if (lenOf(sol) === BIG_LENGTH && improves >= 1 && nextCalls <= WORK_BUDGET_NEXT_CALLS) {
    const shorter = norm(s.next(BIG_PROBE_MAX, 0, 0));
    nextCalls++;
    if (shorter !== null && lenOf(shorter) < BIG_LENGTH) sol = shorter;
  }
  // H2: tulis-inkremental — solution.txt ditulis segera setelah kubus selesai.
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), sol + '\n');
}
