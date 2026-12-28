import { useMemo } from 'react'

/**
 * Minimal ISO/IEC 18004 QR Code SVG renderer (Byte mode, ECC Level L, Versions 1–10).
 * Supports up to 271 UTF-8 bytes with optimal mask selection and zero external dependencies.
 */

interface QrVersionSpec {
  version: number
  dataCodewords: number
  ecCodewordsPerBlock: number
  blocks: readonly { count: number; dataCount: number }[]
  alignment: readonly number[]
}

const QR_VERSIONS_L: readonly QrVersionSpec[] = [
  { version: 1, dataCodewords: 19, ecCodewordsPerBlock: 7, blocks: [{ count: 1, dataCount: 19 }], alignment: [] },
  { version: 2, dataCodewords: 34, ecCodewordsPerBlock: 10, blocks: [{ count: 1, dataCount: 34 }], alignment: [6, 18] },
  { version: 3, dataCodewords: 55, ecCodewordsPerBlock: 15, blocks: [{ count: 1, dataCount: 55 }], alignment: [6, 22] },
  { version: 4, dataCodewords: 80, ecCodewordsPerBlock: 20, blocks: [{ count: 1, dataCount: 80 }], alignment: [6, 26] },
  { version: 5, dataCodewords: 108, ecCodewordsPerBlock: 26, blocks: [{ count: 1, dataCount: 108 }], alignment: [6, 30] },
  { version: 6, dataCodewords: 136, ecCodewordsPerBlock: 18, blocks: [{ count: 2, dataCount: 68 }], alignment: [6, 34] },
  { version: 7, dataCodewords: 156, ecCodewordsPerBlock: 20, blocks: [{ count: 2, dataCount: 78 }], alignment: [6, 22, 38] },
  { version: 8, dataCodewords: 194, ecCodewordsPerBlock: 24, blocks: [{ count: 2, dataCount: 97 }], alignment: [6, 24, 42] },
  { version: 9, dataCodewords: 232, ecCodewordsPerBlock: 30, blocks: [{ count: 2, dataCount: 116 }], alignment: [6, 26, 46] },
  { version: 10, dataCodewords: 274, ecCodewordsPerBlock: 18, blocks: [{ count: 2, dataCount: 68 }, { count: 2, dataCount: 69 }], alignment: [6, 28, 50] },
]

// GF(256) with primitive polynomial 0x11D
const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let value = 1
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = value
    GF_LOG[value] = i
    value <<= 1
    if (value & 0x100) value ^= 0x11d
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255]
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i]
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], root)
    }
    poly = next
  }
  return poly
}

function rsComputeEcc(data: Uint8Array, ecLength: number): Uint8Array {
  const generator = rsGeneratorPoly(ecLength)
  const remainder = new Uint8Array(ecLength)
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ remainder[0]
    remainder.copyWithin(0, 1)
    remainder[ecLength - 1] = 0
    if (factor !== 0) {
      for (let j = 0; j < ecLength; j += 1) {
        remainder[j] ^= gfMul(generator[j + 1], factor)
      }
    }
  }
  return remainder
}

function encodeBchFormatBits(mask: number): number {
  // Error correction level L = 01
  const data = (0b01 << 3) | mask
  let remainder = data << 10
  for (let i = 14; i >= 10; i -= 1) {
    if ((remainder & (1 << i)) !== 0) {
      remainder ^= 0x537 << (i - 10)
    }
  }
  return ((data << 10) | remainder) ^ 0x5412
}

function encodeBchVersionBits(version: number): number {
  let remainder = version << 12
  for (let i = 17; i >= 12; i -= 1) {
    if ((remainder & (1 << i)) !== 0) {
      remainder ^= 0x1f25 << (i - 12)
    }
  }
  return (version << 12) | remainder
}

function selectVersion(byteLength: number): QrVersionSpec {
  for (const spec of QR_VERSIONS_L) {
    const countBits = spec.version <= 9 ? 8 : 16
    const maxDataBytes = Math.floor((spec.dataCodewords * 8 - 4 - countBits) / 8)
    if (byteLength <= maxDataBytes) {
      return spec
    }
  }
  throw new Error('QR 内容过长，超出当前支持范围。')
}

function buildCodewords(bytes: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const bits: number[] = []
  const pushBits = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i -= 1) {
      bits.push((value >>> i) & 1)
    }
  }

  // Byte mode indicator: 0100
  pushBits(0b0100, 4)
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16)
  for (let i = 0; i < bytes.length; i += 1) {
    pushBits(bytes[i], 8)
  }

  const totalDataBits = spec.dataCodewords * 8
  const terminatorLen = Math.min(4, totalDataBits - bits.length)
  for (let i = 0; i < terminatorLen; i += 1) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)

  const data = new Uint8Array(spec.dataCodewords)
  const writtenBytes = bits.length / 8
  for (let i = 0; i < writtenBytes; i += 1) {
    let byte = 0
    for (let b = 0; b < 8; b += 1) {
      byte = (byte << 1) | bits[i * 8 + b]
    }
    data[i] = byte
  }
  let padToggle = 0
  for (let i = writtenBytes; i < data.length; i += 1) {
    data[i] = padToggle === 0 ? 0xec : 0x11
    padToggle ^= 1
  }

  // Split into blocks and compute ECC
  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let offset = 0
  let maxDataBlockLen = 0
  for (const group of spec.blocks) {
    for (let i = 0; i < group.count; i += 1) {
      const slice = data.slice(offset, offset + group.dataCount)
      offset += group.dataCount
      dataBlocks.push(slice)
      ecBlocks.push(rsComputeEcc(slice, spec.ecCodewordsPerBlock))
      if (slice.length > maxDataBlockLen) maxDataBlockLen = slice.length
    }
  }

  const result: number[] = []
  for (let i = 0; i < maxDataBlockLen; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) result.push(block[i])
    }
  }
  for (let i = 0; i < spec.ecCodewordsPerBlock; i += 1) {
    for (const block of ecBlocks) {
      result.push(block[i])
    }
  }
  return new Uint8Array(result)
}

function shouldFlipMask(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0: return (row + col) % 2 === 0
    case 1: return row % 2 === 0
    case 2: return col % 3 === 0
    case 3: return (row + col) % 3 === 0
    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0
    case 5: return ((row * col) % 2) + ((row * col) % 3) === 0
    case 6: return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0
    case 7: return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0
    default: return false
  }
}

function evaluatePenalty(grid: Uint8Array, size: number): number {
  let penalty = 0
  const get = (r: number, c: number) => grid[r * size + c]

  // Rule 1: runs of >= 5 same-color modules
  for (let r = 0; r < size; r += 1) {
    let runColor = get(r, 0)
    let runLen = 1
    for (let c = 1; c < size; c += 1) {
      const val = get(r, c)
      if (val === runColor) {
        runLen += 1
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5)
        runColor = val
        runLen = 1
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5)
  }
  for (let c = 0; c < size; c += 1) {
    let runColor = get(0, c)
    let runLen = 1
    for (let r = 1; r < size; r += 1) {
      const val = get(r, c)
      if (val === runColor) {
        runLen += 1
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5)
        runColor = val
        runLen = 1
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5)
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = get(r, c)
      if (v === get(r, c + 1) && v === get(r + 1, c) && v === get(r + 1, c + 1)) {
        penalty += 3
      }
    }
  }

  // Rule 4: dark module ratio balance
  let dark = 0
  for (let i = 0; i < grid.length; i += 1) dark += grid[i]
  const percent = (dark * 100) / grid.length
  const prev5 = Math.floor(Math.abs(percent - 50) / 5)
  penalty += prev5 * 10

  return penalty
}

function drawFormatInfo(grid: Uint8Array, size: number, mask: number): void {
  const format = encodeBchFormatBits(mask)
  const bit = (i: number) => (format >>> i) & 1

  for (let i = 0; i <= 5; i += 1) grid[i * size + 8] = bit(i)
  grid[7 * size + 8] = bit(6)
  grid[8 * size + 8] = bit(7)
  grid[8 * size + 7] = bit(8)
  for (let i = 9; i < 15; i += 1) grid[8 * size + (14 - i)] = bit(i)

  for (let i = 0; i < 8; i += 1) grid[8 * size + (size - 1 - i)] = bit(i)
  for (let i = 8; i < 15; i += 1) grid[(size - 15 + i) * size + 8] = bit(i)
  // Dark module
  grid[(size - 8) * size + 8] = 1
}

export interface QrMatrix {
  version: number
  size: number
  modules: Uint8Array
}

export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text)
  const spec = selectVersion(bytes.length)
  const size = spec.version * 4 + 17
  const base = new Uint8Array(size * size)
  const reserved = new Uint8Array(size * size)

  const setFunction = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return
    base[r * size + c] = dark ? 1 : 0
    reserved[r * size + c] = 1
  }

  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6
        const inInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
        setFunction(top + dr, left + dc, inOuter && (onBorder || inInner))
      }
    }
  }

  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    setFunction(6, i, i % 2 === 0)
    setFunction(i, 6, i % 2 === 0)
  }

  // Alignment patterns
  const centers = spec.alignment
  for (let i = 0; i < centers.length; i += 1) {
    for (let j = 0; j < centers.length; j += 1) {
      if ((i === 0 && j === 0) || (i === 0 && j === centers.length - 1) || (i === centers.length - 1 && j === 0)) {
        continue
      }
      const cr = centers[i]
      const cc = centers[j]
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
          setFunction(cr + dr, cc + dc, dark)
        }
      }
    }
  }

  // Reserve format info + dark module
  for (let i = 0; i <= 8; i += 1) {
    reserved[8 * size + i] = 1
    reserved[i * size + 8] = 1
  }
  for (let i = 0; i < 8; i += 1) {
    reserved[8 * size + (size - 1 - i)] = 1
    reserved[(size - 1 - i) * size + 8] = 1
  }
  setFunction(size - 8, 8, true)

  // Version info (versions >= 7)
  if (spec.version >= 7) {
    const versionBits = encodeBchVersionBits(spec.version)
    for (let i = 0; i < 18; i += 1) {
      const dark = ((versionBits >>> i) & 1) === 1
      const a = Math.floor(i / 3)
      const b = (i % 3) + size - 11
      setFunction(a, b, dark)
      setFunction(b, a, dark)
    }
  }

  // Place data & ECC bits in zig-zag order
  const codewords = buildCodewords(bytes, spec)
  let bitIndex = 0
  const totalBits = codewords.length * 8
  let upward = true

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step
      for (let dx = 0; dx < 2; dx += 1) {
        const col = right - dx
        const idx = row * size + col
        if (reserved[idx]) continue
        if (bitIndex < totalBits) {
          base[idx] = (codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1
          bitIndex += 1
        }
      }
    }
    upward = !upward
  }

  // Pick the mask with the lowest penalty score
  let bestMask = 0
  let bestPenalty = Number.POSITIVE_INFINITY
  let bestGrid = base

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = base.slice()
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        const idx = r * size + c
        if (!reserved[idx] && shouldFlipMask(mask, r, c)) {
          candidate[idx] ^= 1
        }
      }
    }
    drawFormatInfo(candidate, size, mask)
    const penalty = evaluatePenalty(candidate, size)
    if (penalty < bestPenalty) {
      bestPenalty = penalty
      bestMask = mask
      bestGrid = candidate
    }
  }

  // Re-ensure format info matches best mask
  drawFormatInfo(bestGrid, size, bestMask)

  return { version: spec.version, size, modules: bestGrid }
}

export interface QrCodeSvgProps {
  value: string
  size?: number
  className?: string
  label?: string
}

export function QrCodeSvg({ value, size = 160, className, label = '群聊邀请二维码' }: QrCodeSvgProps) {
  const rendered = useMemo(() => {
    try {
      const matrix = encodeQrMatrix(value)
      const quietZone = 4
      const viewSize = matrix.size + quietZone * 2
      const parts: string[] = []
      for (let r = 0; r < matrix.size; r += 1) {
        for (let c = 0; c < matrix.size; c += 1) {
          if (matrix.modules[r * matrix.size + c]) {
            parts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`)
          }
        }
      }
      return { viewSize, pathData: parts.join('') }
    } catch {
      return null
    }
  }, [value])

  if (!rendered) {
    return (
      <div
        role="img"
        aria-label={label}
        style={{ width: size, height: size }}
        className={`flex items-center justify-center rounded-lg border border-border bg-white p-3 text-center text-[11px] text-muted-foreground ${className ?? ''}`}
      >
        链接过长，请直接复制使用
      </div>
    )
  }

  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`0 0 ${rendered.viewSize} ${rendered.viewSize}`}
      shapeRendering="crispEdges"
      className={`rounded-lg border border-border/60 bg-white ${className ?? ''}`}
    >
      <rect width={rendered.viewSize} height={rendered.viewSize} fill="#ffffff" />
      <path d={rendered.pathData} fill="#111111" />
    </svg>
  )
}
