/** Karekod üreteci (paketsiz); React ve TV arayüzü ortak kullanır. */

// ── Minimal zero-dependency QR Code generator (ISO/IEC 18004, Byte mode, EC Level M, V1–V6) ──

interface QrVersionSpec {
  version: number;
  size: number;
  dataCodewords: number;
  ecPerBlock: number;
  blocks: number;
  align: number[];
  maxBytes: number;
}

const QR_VERSIONS_M: QrVersionSpec[] = [
  {version: 1, size: 21, dataCodewords: 16, ecPerBlock: 10, blocks: 1, align: [], maxBytes: 14},
  {version: 2, size: 25, dataCodewords: 28, ecPerBlock: 16, blocks: 1, align: [6, 18], maxBytes: 26},
  {version: 3, size: 29, dataCodewords: 44, ecPerBlock: 26, blocks: 1, align: [6, 22], maxBytes: 42},
  {version: 4, size: 33, dataCodewords: 64, ecPerBlock: 18, blocks: 2, align: [6, 26], maxBytes: 62},
  {version: 5, size: 37, dataCodewords: 86, ecPerBlock: 24, blocks: 2, align: [6, 30], maxBytes: 84},
  {version: 6, size: 41, dataCodewords: 108, ecPerBlock: 16, blocks: 4, align: [6, 34], maxBytes: 106},
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) rem[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return rem;
}

function formatBitsM(mask: number): number {
  // EC Level M = 00
  const data = mask & 7;
  let rem = data << 10;
  for (let i = 4; i >= 0; i--) {
    if (rem & (1 << (i + 10))) rem ^= 0x537 << i;
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function maskCondition(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function qrPenalty(grid: boolean[][]): number {
  const n = grid.length;
  let score = 0;
  let dark = 0;
  for (let r = 0; r < n; r++) {
    let runR = 1;
    let runC = 1;
    for (let c = 0; c < n; c++) {
      if (grid[r][c]) dark++;
      if (c > 0) {
        if (grid[r][c] === grid[r][c - 1]) runR++;
        else {
          if (runR >= 5) score += 3 + (runR - 5);
          runR = 1;
        }
        if (grid[c][r] === grid[c - 1][r]) runC++;
        else {
          if (runC >= 5) score += 3 + (runC - 5);
          runC = 1;
        }
      }
      if (r > 0 && c > 0 && grid[r][c] === grid[r - 1][c] && grid[r][c] === grid[r][c - 1] && grid[r][c] === grid[r - 1][c - 1]) {
        score += 3;
      }
    }
    if (runR >= 5) score += 3 + (runR - 5);
    if (runC >= 5) score += 3 + (runC - 5);
  }
  const percent = (dark * 100) / (n * n);
  score += Math.floor(Math.abs(percent - 50) / 5) * 10;
  return score;
}

function generateQrMatrix(text: string): boolean[][] | null {
  const bytes = new TextEncoder().encode(text);
  const spec = QR_VERSIONS_M.find(v => bytes.length <= v.maxBytes);
  if (!spec) return null;

  // Build data bit stream: 4-bit mode (0100 = Byte), 8-bit length, payload, terminator, pad bytes
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = spec.dataCodewords * 8;
  pushBits(0, Math.min(4, maxBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(spec.dataCodewords);
  for (let i = 0; i < bits.length / 8; i++) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i * 8 + j];
    data[i] = v;
  }
  const padBytes = [0xec, 0x11];
  for (let i = bits.length / 8, p = 0; i < spec.dataCodewords; i++, p ^= 1) {
    data[i] = padBytes[p];
  }

  // Split into blocks & compute Reed-Solomon EC codewords
  const blockLen = spec.dataCodewords / spec.blocks;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let b = 0; b < spec.blocks; b++) {
    const slice = data.subarray(b * blockLen, (b + 1) * blockLen);
    dataBlocks.push(slice);
    ecBlocks.push(rsEncode(slice, spec.ecPerBlock));
  }
  const codewords: number[] = [];
  for (let i = 0; i < blockLen; i++) {
    for (let b = 0; b < spec.blocks; b++) codewords.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) codewords.push(ecBlocks[b][i]);
  }

  const n = spec.size;
  const base: boolean[][] = Array.from({length: n}, () => Array<boolean>(n).fill(false));
  const isFunc: boolean[][] = Array.from({length: n}, () => Array<boolean>(n).fill(false));
  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return;
    base[r][c] = dark;
    isFunc[r][c] = true;
  };

  // Finder patterns + separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        const inPattern = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        setFunc(top + dr, left + dc, inPattern && (inBorder || inCenter));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Alignment patterns
  for (const ar of spec.align) {
    for (const ac of spec.align) {
      if (isFunc[ar][ac]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(ar + dr, ac + dc, dist === 0 || dist === 2);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 0; i < n; i++) {
    if (!isFunc[6][i]) setFunc(6, i, i % 2 === 0);
    if (!isFunc[i][6]) setFunc(i, 6, i % 2 === 0);
  }

  // Reserve format info & dark module
  for (let i = 0; i <= 8; i++) {
    if (!isFunc[8][i]) setFunc(8, i, false);
    if (!isFunc[i][8]) setFunc(i, 8, false);
  }
  for (let i = n - 8; i < n; i++) {
    if (!isFunc[8][i]) setFunc(8, i, false);
    if (!isFunc[i][8]) setFunc(i, 8, false);
  }
  setFunc(n - 8, 8, true);

  // Place data bits in 2-column zigzag
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((n - 1 - right) >> 1) % 2 === 0;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (isFunc[r][c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          dark = ((codewords[bitIdx >> 3] >>> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx++;
        }
        base[r][c] = dark;
      }
    }
  }

  // Pick optimal mask 0..7 and write format info
  const applyFormat = (grid: boolean[][], mask: number) => {
    const fmt = formatBitsM(mask);
    for (let i = 0; i <= 5; i++) grid[8][i] = ((fmt >>> (14 - i)) & 1) === 1;
    grid[8][7] = ((fmt >>> 8) & 1) === 1;
    grid[8][8] = ((fmt >>> 7) & 1) === 1;
    grid[7][8] = ((fmt >>> 6) & 1) === 1;
    for (let i = 0; i <= 5; i++) grid[5 - i][8] = ((fmt >>> (5 - i)) & 1) === 1;
    for (let i = 0; i < 7; i++) grid[n - 1 - i][8] = ((fmt >>> (14 - i)) & 1) === 1;
    for (let i = 0; i < 8; i++) grid[8][n - 8 + i] = ((fmt >>> (7 - i)) & 1) === 1;
  };

  let bestGrid = base;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.map((row, r) => row.map((cell, c) => (isFunc[r][c] ? cell : cell !== maskCondition(mask, r, c))));
    applyFormat(candidate, mask);
    const score = qrPenalty(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestGrid = candidate;
    }
  }
  return bestGrid;
}

/** 1×1 karelerden oluşan SVG yolu ve kenar boyu (sessiz kenar dahil). Sığmayan metinde boyut 0'dır. */
export function qrPath(text: string): {path: string; size: number} {
  const matrix = generateQrMatrix(text);
  if (!matrix) return {path: '', size: 0};
  const quiet = 4;
  const cells = matrix.flatMap((row, r) => row.map((dark, c) => (dark ? `M${c + quiet},${r + quiet}h1v1h-1z` : '')));
  return {path: cells.join(''), size: matrix.length + quiet * 2};
}
