// jsfxr (sfxr) の設定から効果音を書き出す。ブラウザなしで聴くための確認用。
//   node sfx/render.mjs  → sfx/samples/ に
//     <名前>.wav         聴くための音 (16 bit, 44.1 kHz, モノラル)
//     <名前>.jsfxr.json  jsfxr の Import に貼る設定 (そこで微調整して書き出すのが正)
// 合成は sfxr の処理 (8 倍のオーバーサンプリング・包絡線・フィルター・フェイザー・繰り返し) を移植したもの。
// jsfxr と細部が違うことがあるので、最終的な音は jsfxr で確かめる。
// 未対応: p_change_* (音程の途中変更)。presets.json では使っていない。

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const RATE = 44100;
const TAU = Math.PI * 2;

// jsfxr の初期値 (設定に書かれていない項目はこれ)
const DEFAULTS = {
    oldParams: true,
    wave_type: 0, // 0: 矩形 1: のこぎり 2: サイン 3: ノイズ
    p_base_freq: 0.3, p_freq_limit: 0, p_freq_ramp: 0, p_freq_dramp: 0,
    p_duty: 0, p_duty_ramp: 0,
    p_vib_strength: 0, p_vib_speed: 0,
    p_env_attack: 0, p_env_sustain: 0.3, p_env_punch: 0, p_env_decay: 0.4,
    p_lpf_freq: 1, p_lpf_ramp: 0, p_lpf_resonance: 0,
    p_hpf_freq: 0, p_hpf_ramp: 0,
    p_pha_offset: 0, p_pha_ramp: 0,
    p_repeat_speed: 0,
    p_arp_speed: 0, p_arp_mod: 0,
    p_change_speed: 0, p_change_amount: 0,
    sound_vol: 0.5,
    sample_rate: RATE,
    sample_size: 16,
};

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// 決まった種 (同じ設定なら毎回同じ音になる)
function mulberry32(seed) {
    return () => {
        seed |= 0;
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// 設定 p から、音の波形 (-1〜1 の配列) を作る
function synth(p, maxSeconds = 3) {
    const rand = mulberry32(12345);
    const wave = p.wave_type;
    const noise = new Float64Array(32);
    const refillNoise = () => { for (let i = 0; i < 32; i++) noise[i] = rand() * 2 - 1; };
    refillNoise();

    const fltwD = 1 + p.p_lpf_ramp * 0.0001;
    const flthpD = 1 + p.p_hpf_ramp * 0.0003;
    const s = {};

    // 音の最初・繰り返しのたびに呼ぶ (restart のときはフィルター・フェイザー・ビブラートの状態は残す)
    function reset(restart) {
        if (!restart) s.phase = 0;
        s.fperiod = 100 / (p.p_base_freq ** 2 + 0.001);
        s.period = Math.trunc(s.fperiod);
        s.fmaxperiod = 100 / (p.p_freq_limit ** 2 + 0.001);
        s.fslide = 1 - p.p_freq_ramp ** 3 * 0.01;
        s.fdslide = -(p.p_freq_dramp ** 3) * 0.000001;
        s.squareDuty = 0.5 - p.p_duty * 0.5;
        s.squareSlide = -p.p_duty_ramp * 0.00005;
        s.arpMod = p.p_arp_mod >= 0 ? 1 - p.p_arp_mod ** 2 * 0.9 : 1 + p.p_arp_mod ** 2 * 10;
        s.arpTime = 0;
        s.arpLimit = p.p_arp_speed === 1 ? 0 : Math.trunc((1 - p.p_arp_speed) ** 2 * 20000 + 32);
        if (!restart) {
            s.fltp = 0;
            s.fltdp = 0;
            s.fltw = p.p_lpf_freq ** 3 * 0.1;
            s.fltdmp = Math.min(0.8, (5 / (1 + p.p_lpf_resonance ** 2 * 20)) * (0.01 + s.fltw));
            s.fltphp = 0;
            s.flthp = p.p_hpf_freq ** 2 * 0.1;
            s.vibPhase = 0;
            s.vibSpeed = p.p_vib_speed ** 2 * 0.01;
            s.vibAmp = p.p_vib_strength * 0.5;
            s.fphase = p.p_pha_offset ** 2 * 1020 * (p.p_pha_offset < 0 ? -1 : 1);
            s.fdphase = p.p_pha_ramp ** 2 * (p.p_pha_ramp < 0 ? -1 : 1);
            s.iphase = Math.abs(Math.trunc(s.fphase));
            s.ipp = 0;
            s.phaserBuf = new Float64Array(1024);
        }
        if (!restart) {
            // 包絡線は繰り返しでは作り直さない (作り直すと、繰り返しが続く限り音が終わらない)
            s.envVol = 0;
            s.envStage = 0;
            s.envTime = 0;
            s.envLen = [p.p_env_attack ** 2 * 100000, p.p_env_sustain ** 2 * 100000, p.p_env_decay ** 2 * 100000];
        }
        s.repTime = 0;
        s.repLimit = p.p_repeat_speed === 0 ? 0 : Math.trunc((1 - p.p_repeat_speed) ** 2 * 20000 + 32);
    }
    reset(false);

    const out = [];
    const maxN = Math.floor(RATE * maxSeconds);
    let playing = true;
    while (playing && out.length < maxN) {
        // 繰り返し (p_repeat_speed): 一定の間隔で音を頭から鳴らし直す
        s.repTime++;
        if (s.repLimit && s.repTime >= s.repLimit) { s.repTime = 0; reset(true); }

        // アルペジオ: 途中で音程を変える
        if (s.arpLimit && ++s.arpTime >= s.arpLimit) { s.arpLimit = 0; s.fperiod *= s.arpMod; }

        // 音程のすべり
        s.fslide += s.fdslide;
        s.fperiod *= s.fslide;
        if (s.fperiod > s.fmaxperiod) {
            s.fperiod = s.fmaxperiod;
            if (p.p_freq_limit > 0) playing = false;
        }
        let rfperiod = s.fperiod;
        if (s.vibAmp > 0) {
            s.vibPhase += s.vibSpeed;
            rfperiod = s.fperiod * (1 + Math.sin(s.vibPhase) * s.vibAmp);
        }
        s.period = Math.max(8, Math.trunc(rfperiod));
        s.squareDuty = clamp(s.squareDuty + s.squareSlide, 0, 0.5);

        // 音量の包絡線: 立ち上がり → 持続 (パンチ付きの減衰) → 減衰
        s.envTime++;
        if (s.envTime > s.envLen[s.envStage]) {
            s.envTime = 0;
            s.envStage++;
            if (s.envStage === 3) playing = false;
        }
        const frac = (k) => (s.envLen[k] > 0 ? s.envTime / s.envLen[k] : 1);
        if (s.envStage === 0) s.envVol = frac(0);
        else if (s.envStage === 1) s.envVol = 1 + (1 - frac(1)) * 2 * p.p_env_punch;
        else if (s.envStage === 2) s.envVol = 1 - frac(2);

        // フェイザー
        s.fphase += s.fdphase;
        s.iphase = clamp(Math.abs(Math.trunc(s.fphase)), 0, 1023);

        // ハイパスの幅
        s.flthp = clamp(s.flthp * flthpD, 0.00001, 0.1);

        // 1 出力あたり 8 回計算して平均する (オーバーサンプリング)
        let ss = 0;
        for (let k = 0; k < 8; k++) {
            let sample = 0;
            s.phase++;
            if (s.phase >= s.period) {
                s.phase %= s.period;
                if (wave === 3) refillNoise();
            }
            const fp = s.phase / s.period;
            if (wave === 0) sample = fp < s.squareDuty ? 0.5 : -0.5;
            else if (wave === 1) sample = 1 - fp * 2;
            else if (wave === 2) sample = Math.sin(fp * TAU);
            else sample = noise[Math.trunc((s.phase * 32) / s.period)];

            // ローパス
            const pp = s.fltp;
            s.fltw = clamp(s.fltw * fltwD, 0, 0.1);
            if (p.p_lpf_freq !== 1) {
                s.fltdp += (sample - s.fltp) * s.fltw;
                s.fltdp -= s.fltdp * s.fltdmp;
            } else {
                s.fltp = sample;
                s.fltdp = 0;
            }
            s.fltp += s.fltdp;

            // ハイパス
            s.fltphp += s.fltp - pp;
            s.fltphp -= s.fltphp * s.flthp;
            sample = s.fltphp;

            // フェイザー
            s.phaserBuf[s.ipp & 1023] = sample;
            sample += s.phaserBuf[(s.ipp - s.iphase + 1024) & 1023];
            s.ipp = (s.ipp + 1) & 1023;

            ss += sample * s.envVol;
        }
        out.push(clamp((ss / 8) * p.sound_vol, -1, 1));
    }
    return Float64Array.from(out);
}

// 16 bit のモノラル WAV
function wav(samples) {
    const n = samples.length;
    const buf = Buffer.alloc(44 + n * 2);
    buf.write('RIFF', 0);
    buf.writeUInt32LE(36 + n * 2, 4);
    buf.write('WAVE', 8);
    buf.write('fmt ', 12);
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20); // PCM
    buf.writeUInt16LE(1, 22); // モノラル
    buf.writeUInt32LE(RATE, 24);
    buf.writeUInt32LE(RATE * 2, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36);
    buf.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(samples[i] * 32767), 44 + i * 2);
    return buf;
}

const presets = JSON.parse(readFileSync(join(here, 'presets.json'), 'utf8'));
const outDir = join(here, 'samples');
mkdirSync(outDir, { recursive: true });

for (const [name, preset] of Object.entries(presets)) {
    const { label, ...overrides } = preset;
    const p = { ...DEFAULTS, ...overrides };
    const samples = synth(p);
    let peak = 0;
    let nan = false;
    for (const v of samples) {
        if (Number.isNaN(v)) nan = true;
        peak = Math.max(peak, Math.abs(v));
    }
    if (nan) throw new Error(`${name}: NaN が出た`);
    // 聴くための WAV はピークを 0.8 に揃える (頭打ちしないように)。音量の差は後で調整する
    const gain = peak > 0 ? 0.8 / peak : 1;
    writeFileSync(join(outDir, `${name}.wav`), wav(samples.map(v => v * gain)));
    writeFileSync(join(outDir, `${name}.jsfxr.json`), `${JSON.stringify(p, null, 2)}\n`);
    console.log(`${name.padEnd(10)} ${(samples.length / RATE).toFixed(2).padStart(5)} s  元のピーク ${peak.toFixed(2)}  ${label}`);
}
