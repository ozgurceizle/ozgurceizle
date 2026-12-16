import {useEffect, useMemo, useRef, useState} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Center} from '@astryxdesign/core/Center';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {TextInput} from '@astryxdesign/core/TextInput';
import {TabList, Tab} from '@astryxdesign/core/TabList';
import {Banner} from '@astryxdesign/core/Banner';
import {Spinner} from '@astryxdesign/core/Spinner';
import {Card} from '@astryxdesign/core/Card';
import {useMediaQuery} from '@astryxdesign/core/hooks';

import {errorText} from './api';
import {useT} from './i18n';
import {applyPacket, saveBackupFile, transferApi} from './transfer';

type TransferTab = 'receive' | 'send' | 'file';

const TRANSFER_PORT_BASE = 47100;

/** Builds the local LAN transfer URL from the pairing code + device IP. */
function buildTransferUrl(receive: {code: string; address: string}): string {
  const parts = receive.code.split('-');
  if (parts.length === 3) {
    const slot = Number(parts[1]);
    const pin = parts[2];
    if (Number.isInteger(slot) && slot >= 0 && slot < 100 && pin) {
      return `http://${receive.address}:${TRANSFER_PORT_BASE + slot}/t/${pin}`;
    }
  }
  return `ozgurceizle://transfer?code=${encodeURIComponent(receive.code)}&addr=${encodeURIComponent(receive.address)}`;
}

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

export function QrCodeSvg({value, label, size: side = 176}: {value: string; label: string; size?: number}) {
  const {path, size} = useMemo(() => {
    const matrix = generateQrMatrix(value);
    if (!matrix) return {path: '', size: 0};
    const quiet = 4;
    const n = matrix.length;
    const cmds: string[] = [];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (matrix[r][c]) cmds.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
    return {path: cmds.join(''), size: n + quiet * 2};
  }, [value]);

  if (!size) return null;
  return (
    <div
      style={{
        // Beyaz zemin bilerek sabit: karanlık temada da karekod okunabilsin.
        background: '#ffffff',
        padding: 'var(--spacing-2)',
        borderRadius: 'var(--radius-container, 12px)',
        display: 'inline-flex',
        lineHeight: 0,
      }}>
      <svg
        viewBox={`0 0 ${size} ${size}`}
        width={side}
        height={side}
        role="img"
        aria-label={label}
        shapeRendering="crispEdges">
        <rect width={size} height={size} fill="#ffffff" />
        <path d={path} fill="#000000" />
      </svg>
    </div>
  );
}

/**
 * Moves lists, watch history, followed series and favourite channels to
 * another device on the same Wi-Fi: the receiving device shows a code, the
 * sending one types it.
 */
export function TransferDialog({onClose, defaultTab = 'receive'}: {onClose: () => void; defaultTab?: TransferTab}) {
  const t = useT();
  // Alçak ekran (TV, yatay telefon): pencere sığmaz ve kumandayla kaydırılamaz. Kod kesilmesin
  // diye karekod ile kod yan yana dizilir, açıklama yazıları gizlenir.
  // Genişlik koşulu: dar dikey telefon (320×568) da alçaktır ama yan yana dizilim oraya sığmaz.
  const isShort = useMediaQuery('(max-height: 640px) and (min-width: 600px)', false);
  const [tab, setTab] = useState<TransferTab>(defaultTab);
  const [receive, setReceive] = useState<{code: string; address: string} | null>(null);
  const [received, setReceived] = useState<{titles: number; lists: number} | null>(null);
  const [code, setCode] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  // Receiving: open the endpoint, show the code, wait for the packet.
  useEffect(() => {
    if (tab !== 'receive' || received) return undefined;
    let alive = true;
    let poll: number | undefined;
    setError(null);
    setReceive(null);
    transferApi
      .receiveStart()
      .then(info => {
        if (!alive) return;
        setReceive(info);
        // Yavaş bir yoklama sürerken yenisi başlamasın (istekler üst üste binip paket iki kez işlenmesin).
        let inFlight = false;
        poll = window.setInterval(() => {
          if (inFlight) return;
          inFlight = true;
          void transferApi
            .receivePoll()
            .finally(() => {
              inFlight = false;
            })
            .then(raw => {
              if (!alive || !raw) return;
              alive = false;
              window.clearInterval(poll);
              try {
                setReceived(applyPacket(raw));
              } catch (err) {
                setError(errorText(err));
              }
            })
            // Tek bir yoklama hatası (ağ kopması) aktarımı bozmasın: sonraki turda yeniden denenir.
            .catch(() => undefined);
        }, 1500);
      })
      .catch(err => {
        if (alive) setError(errorText(err));
      });
    return () => {
      alive = false;
      window.clearInterval(poll);
      void transferApi.receiveStop().catch(() => {});
    };
  }, [tab, received]);

  const send = async () => {
    const trimmed = code.trim();
    if (!trimmed || isBusy) return;
    setIsBusy(true);
    setError(null);
    try {
      await transferApi.send(trimmed);
      setSent(true);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setIsBusy(false);
    }
  };

  const saveFile = async () => {
    setIsBusy(true);
    setError(null);
    try {
      setSavedPath(await saveBackupFile());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setIsBusy(false);
    }
  };

  const loadFile = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    file
      .text()
      .then(raw => setReceived(applyPacket(raw)))
      .catch(err => setError(errorText(err)));
  };

  let body;
  if (tab === 'file') {
    body = received ? (
      <Banner
        status="success"
        title="Yedek yüklendi"
        description={`${received.titles} izleme kaydı ve ${received.lists} liste geldi. Görmek için uygulama yenilenecek.`}
        collapsible={false}
      />
    ) : (
      <VStack gap={4}>
        <Card padding={4}>
          <VStack gap={2}>
            <Text weight="semibold">Yedeği dosyaya kaydet</Text>
            <Text type="supporting" color="secondary">
              İndirilenler klasörüne bir .json dosyası yazılır. Başka bir cihaza kopyalayıp oradan yükleyebilirsin.
            </Text>
            <HStack>
              <Button label="Kaydet" variant="secondary" isLoading={isBusy} onClick={() => void saveFile()} />
            </HStack>
            {savedPath && (
              <Text type="supporting" color="secondary">
                {`Kaydedildi: ${savedPath}`}
              </Text>
            )}
          </VStack>
        </Card>
        <Card padding={4}>
          <VStack gap={2}>
            <Text weight="semibold">Yedekten yükle</Text>
            <Text type="supporting" color="secondary">
              Daha önce kaydedilen dosyayı seç. Buradaki veriler silinmez, birleştirilir.
            </Text>
            <HStack>
              <Button label="Dosya seç" variant="secondary" onClick={() => fileInput.current?.click()} />
            </HStack>
          </VStack>
        </Card>
      </VStack>
    );
  } else if (tab === 'receive') {
    if (received) {
      body = (
        <Banner
          status="success"
          title="Aktarım tamam"
          description={`${received.titles} izleme kaydı ve ${received.lists} liste geldi. Görmek için uygulama yenilenecek.`}
          collapsible={false}
        />
      );
    } else if (receive) {
      const url = buildTransferUrl(receive);
      body = isShort ? (
        <Card padding={4}>
          <HStack gap={5} vAlign="center">
            <QrCodeSvg value={url} size={148} label={`${t('transfer.qrLabel')}: ${receive.code}`} />
            <VStack gap={2}>
              <Text type="supporting" color="secondary">
                {t('transfer.scanQr')}
              </Text>
              <Heading level={1} type="display-3">
                {receive.code}
              </Heading>
              <Text type="supporting" color="secondary">
                {url}
              </Text>
              <HStack gap={2} vAlign="center">
                <Spinner size="sm" />
                <Text type="supporting" color="secondary">
                  {`Bekleniyor… (bu cihaz: ${receive.address}, kod 10 dakika geçerli)`}
                </Text>
              </HStack>
            </VStack>
          </HStack>
        </Card>
      ) : (
        <Card padding={5}>
          <VStack gap={3} hAlign="center">
            <Text type="supporting" color="secondary">
              {t('transfer.scanQr')}
            </Text>
            <QrCodeSvg value={url} label={`${t('transfer.qrLabel')}: ${receive.code}`} />
            <Heading level={1} type="display-3">
              {receive.code}
            </Heading>
            <Text type="supporting" color="secondary">
              {url}
            </Text>
            <HStack gap={2} vAlign="center">
              <Spinner size="sm" />
              <Text type="supporting" color="secondary">
                {`Bekleniyor… (bu cihaz: ${receive.address}, kod 10 dakika geçerli)`}
              </Text>
            </HStack>
          </VStack>
        </Card>
      );
    } else if (!error) {
      body = (
        <Center padding={6}>
          <Spinner size="lg" label="Kod hazırlanıyor" />
        </Center>
      );
    }
  } else {
    body = sent ? (
      <Banner status="success" title="Gönderildi" description="Diğer cihazda aktarımın tamamlandığı yazmalı." collapsible={false} />
    ) : (
      <TextInput
        label="Diğer cihazda görünen kod"
        placeholder="Örn. 23-07-4821"
        value={code}
        onChange={setCode}
        onEnter={() => void send()}
      />
    );
  }

  return (
    <Dialog isOpen onOpenChange={open => !open && onClose()} width={isShort ? 640 : 520}>
      <Layout
        header={<DialogHeader title="Cihazlar arası taşı" onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent>
            <VStack gap={isShort ? 3 : 5}>
              {!isShort && (
                <Text color="secondary">
                  Listeler, izleme geçmişi, takip edilen diziler ve favori kanallar başka bir cihaza (telefon, TV,
                  bilgisayar) taşınır: aynı Wi-Fi ağında kodla ya da bir yedek dosyasıyla. Alan cihazdaki veriler silinmez, birleştirilir.
                </Text>
              )}
              <TabList value={tab} onChange={v => setTab(v as TransferTab)} hasDivider>
                <Tab value="receive" label="Bu cihaza al" />
                <Tab value="send" label="Başka cihaza gönder" />
                <Tab value="file" label="Dosya" />
              </TabList>
              {body}
              <input
                ref={fileInput}
                type="file"
                accept=".json,application/json"
                hidden
                onChange={e => {
                  loadFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              {error && <Banner status="error" title="Olmadı" description={error} collapsible={false} />}
              {tab === 'receive' && !received && !isShort && (
                <Text type="supporting" color="secondary">
                  Bilgisayarda Windows güvenlik duvarı izin sorabilir; “Özel ağlar” için izin vermen yeterli.
                </Text>
              )}
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              {received ? (
                <Button label="Yenile ve göster" variant="primary" onClick={() => window.location.reload()} />
              ) : tab === 'send' && !sent ? (
                <>
                  <Button label="Vazgeç" variant="secondary" onClick={onClose} />
                  <Button
                    label="Gönder"
                    variant="primary"
                    isLoading={isBusy}
                    isDisabled={!code.trim()}
                    onClick={() => void send()}
                  />
                </>
              ) : (
                <Button label="Kapat" variant="secondary" onClick={onClose} />
              )}
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
