// G16 — G13D chain-50k + klasifikasi murah G15C + jendela gigih G15A v2 (2 Des 2026).
// Gabungan leg C + G14B atas perintah Tigor 2 Des 2026 09:01 WIB ("leg terakhir C+G14B").
// Basis: G13D (chain 50k, H1 guard anggaran kerja expCalls<=11, H2 tulis-inkremental).
//   + G15C: scan murah pass1 + rantai next(5000) <=4 improves -> lenA; lenA<=17 MUDAH
//     (selesai, tanpa rantai 50k — 0 false-easy di 18 kubus, 5 set); lenA>=18 EKOR.
//   + G15A v2: Pass 4 "rantai gigih" HANYA bila final len==19 — TETAP 2x next(20000)
//     tanpa berhenti di gagal pertama (hit rand-b i005 19->16 di w#2 probe 15.213;
//     1x jendela DITOLAK karena melewatkan hit — minimal 2x).
//   - NISS-lite TIDAK dipakai (0/32 vs baseline di G15C; 0/23 @50k di G13D).
//
// Mekanisme per kubus (aturan umum berbasis panjang/biaya/riwayat — tanpa hardcode
// solusi practice, tanpa id kubus, tanpa baca jam, tanpa env):
//   Tahap 1 (scan murah): Search segar, pass1 (pm 0, fallback 1000) + rantai
//     next(5000) selama memperbaiki, maks 4 improves -> lenA.
//   MUDAH (lenA <= 17): selesai, final = hasil scan murah.
//   EKOR (lenA >= 18): Search SEGAR, pass1 + rantai next(50000) <=4 improves
//     + Pass-3 big next(50000) selektif persis G13D (len==18 & improves>=1 &
//     expCalls kumulatif per set <= 11) -> len50k. Final = min(lenA, len50k).
//   Pass 4: HANYA bila final len == 19, 2x next(20000) pada Search ekor yang sama,
//     tanpa berhenti di gagal pertama; pakai hasil hanya bila lebih pendek.
//
// H1 (guard anggaran — BUKAN jam, RULES L34): expCalls menghitung HANYA panggilan
// next(50000) kumulatif per set (rantai penuh + big), ambang 11 = kalibrasi G13D /
// validasi G15C (kedua kemenangan big yang diketahui lolos; panggilan besar
// pecundang terpotong). Panggilan murah 5k dan jendela 20k tidak dihitung
// (konvensi G15C: 10x / 2,5x lebih murah per panggilan).
// H2 (tulis-inkremental): solution.txt tiap kubus ditulis SEGERA setelah kubus itu
// selesai (bukan di akhir) + try/catch per kubus — kubus gagal menulis solusi
// terbaik-sejauh-itu (atau kosong) dan TIDAK mematikan entry.
// Akuntansi kerja di stderr akhir (deterministik, bukan jam): jumlah panggilan
// next() per ukuran + total probe aktual (srch.probe per panggilan).
// Repo: min2phase.js upstream verbatim (sha256 d2290b47...) + LICENSE GPL-3.0 + main.ts ini.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const min2phase = require('./min2phase.js');

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Semua parameter perilaku HARDCODE (env var tidak terbawa ke grading).
const CHAIN_CHEAP = 5000;
const CHAIN_FULL = 50000;
const MAX_IMP = 4;
const BIG_LENGTH = 18;
const BIG_PROBE_MAX = 50000;
const WORK_BUDGET_EXP_CALLS = 11;
const PERSIST_TAIL_LENGTH = 19;
const PERSIST_CALLS = 2;
const PERSIST_PROBE_MAX = 20000;

function norm(sol) {
  if (typeof sol !== 'string' || sol.startsWith('Error')) return null;
  const moves = sol.trim().split(/\s+/).filter(Boolean);
  return moves.length > 0 ? moves.join(' ') : null;
}
function lenOf(sol) {
  return sol === null ? -1 : sol.split(' ').length;
}

// Akuntansi kerja deterministik (laporan saja; bukan jam, bukan kontrol alur).
const stat = { pass1Calls: 0, cheapNext: 0, fullNext: 0, bigNext: 0, windowNext: 0, probes: 0 };

// Satu rantai: pass1 (pm 0, fallback 1000) + next(probe) selama memperbaiki, <=MAX_IMP.
// Mengembalikan { sol, improves, nextCalls, srch } (srch untuk big/window lanjutan).
function chain(facelets, probe) {
  const srch = new min2phase.Search();
  let sol = null;
  for (const pm of [0, 1000]) {
    sol = norm(srch.solution(facelets, 21, 1e9, pm, 0));
    stat.pass1Calls++;
    stat.probes += srch.probe;
    if (sol !== null) break;
  }
  let improves = 0;
  let nextCalls = 0;
  if (sol !== null) {
    while (improves < MAX_IMP) {
      const shorter = norm(srch.next(probe, 0, 0));
      nextCalls++;
      stat.probes += srch.probe;
      if (shorter === null || lenOf(shorter) >= lenOf(sol)) break;
      sol = shorter;
      improves++;
    }
  }
  return { sol, improves, nextCalls, srch };
}

min2phase.initFull();
const ids = readdirSync(I, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
// Anggaran kerja kumulatif per set: HANYA panggilan next(50000) — deterministik, bukan jam.
let expCalls = 0;
for (const id of ids) {
  let best = null;
  try {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    // Tahap 1: scan murah -> lenA + klasifikasi.
    const cheap = chain(facelets, CHAIN_CHEAP);
    stat.cheapNext += cheap.nextCalls;
    best = cheap.sol;
    if (cheap.sol === null || lenOf(cheap.sol) >= BIG_LENGTH) {
      // EKOR (atau scan murah gagal): rantai penuh segar, identik G13D.
      const full = chain(facelets, CHAIN_FULL);
      stat.fullNext += full.nextCalls;
      expCalls += full.nextCalls;
      let sol50 = full.sol;
      // Pass 3: satu next() besar, hanya untuk len-18 yang rantainya pernah
      // memperbaiki DAN anggaran kerja set masih tersisa (expCalls <= 11).
      if (sol50 !== null && lenOf(sol50) === BIG_LENGTH && full.improves >= 1 && expCalls <= WORK_BUDGET_EXP_CALLS) {
        const shorter = norm(full.srch.next(BIG_PROBE_MAX, 0, 0));
        expCalls++;
        stat.bigNext++;
        stat.probes += full.srch.probe;
        if (shorter !== null && lenOf(shorter) < BIG_LENGTH) sol50 = shorter;
      }
      if (sol50 !== null && (best === null || lenOf(sol50) < lenOf(best))) best = sol50;
      // Pass 4 (G15A v2): HANYA bila final len == 19 — TETAP 2x next(20000)
      // tanpa berhenti di gagal pertama, pada Search ekor yang sama.
      if (best !== null && lenOf(best) === PERSIST_TAIL_LENGTH) {
        for (let w = 0; w < PERSIST_CALLS; w++) {
          const shorter = norm(full.srch.next(PERSIST_PROBE_MAX, 0, 0));
          stat.windowNext++;
          stat.probes += full.srch.probe;
          if (shorter !== null && lenOf(shorter) < lenOf(best)) best = shorter;
        }
      }
    }
    // MUDAH (lenA <= 17): best sudah = hasil scan murah, tanpa rantai 50k.
  } catch (e) {
    // H2: kubus gagal tidak mematikan entry — tulis best-sejauh-itu (atau kosong).
    console.error(`[g16 ${id}] ERROR ${e && e.message ? e.message : e} — tulis best-sejauh-itu`);
  }
  // H2: tulis-inkremental — solution.txt ditulis segera setelah kubus selesai.
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (best === null ? '' : best) + '\n');
}
console.error(JSON.stringify({ g16stats: { ...stat, expCalls } }));
