const SINGLE_BYTE = ['windows-1251', 'koi8-r', 'iso-8859-5', 'ibm866'];

const LABELS = {
  'utf-8': 'UTF-8',
  'utf-16le': 'UTF-16LE',
  'utf-16be': 'UTF-16BE',
  'windows-1251': 'CP1251',
  'koi8-r': 'KOI8-R',
  'iso-8859-5': 'ISO-8859-5',
  'ibm866': 'CP866',
  'windows-1252': 'CP1252',
  ascii: 'ASCII',
};

// Bulgarian alphabet: а-я without ы, э.
const isBgLower = (c) => c >= 0x430 && c <= 0x44f && c !== 0x44b && c !== 0x44d;
const isBgUpper = (c) => c >= 0x410 && c <= 0x42f && c !== 0x42b && c !== 0x42d;

function scoreCyrillic(text) {
  let score = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (c < 0x80) continue;
    if (isBgLower(c)) score += 2;
    else if (isBgUpper(c)) score += 1;
    else if (c === 0x2116 || c === 0x2013 || c === 0x2014 || c === 0x2026 || c === 0x201e || c === 0x201c || c === 0x201d || c === 0xab || c === 0xbb || c === 0xa0) score += 0;
    else score -= 2;
  }
  return score;
}

// Latin text with scattered accents has short runs of high bytes; Cyrillic words have long ones.
function meanHighByteRun(bytes) {
  let runs = 0, total = 0, inRun = false;
  for (const b of bytes) {
    if (b >= 0x80) {
      total++;
      if (!inRun) { runs++; inRun = true; }
    } else inRun = false;
  }
  return runs ? total / runs : 0;
}

function lineEndings(text) {
  let crlf = 0, cr = 0, lf = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 13) {
      if (text.charCodeAt(i + 1) === 10) { crlf++; i++; } else cr++;
    } else if (ch === 10) lf++;
  }
  const kinds = [crlf && 'CRLF', lf && 'LF', cr && 'CR'].filter(Boolean);
  return kinds.length === 0 ? '' : kinds.length === 1 ? kinds[0] : 'Mixed';
}

function looksUtf16(bytes) {
  const n = Math.min(bytes.length, 4000);
  if (n < 8) return null;
  let evenZero = 0, oddZero = 0;
  for (let i = 0; i + 1 < n; i += 2) {
    if (bytes[i] === 0) evenZero++;
    if (bytes[i + 1] === 0) oddZero++;
  }
  const pairs = n / 2;
  if (oddZero / pairs > 0.3 && evenZero / pairs < 0.05) return 'utf-16le';
  if (evenZero / pairs > 0.3 && oddZero / pairs < 0.05) return 'utf-16be';
  return null;
}

export function isProbablyBinary(bytes) {
  const n = Math.min(bytes.length, 4000);
  let ctrl = 0;
  for (let i = 0; i < n; i++) {
    const b = bytes[i];
    if (b === 0 || (b < 9) || (b > 13 && b < 32 && b !== 27)) ctrl++;
  }
  return n > 0 && ctrl / n > 0.1;
}

/** Decode subtitle bytes, guessing the encoding the way enca -L bulgarian would. */
export function decode(bytes) {
  let encoding, bom = false, confidence = 'high', text;

  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    encoding = 'utf-8'; bom = true;
  } else if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    encoding = 'utf-16le'; bom = true;
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    encoding = 'utf-16be'; bom = true;
  } else {
    encoding = looksUtf16(bytes);
  }

  if (encoding) {
    text = new TextDecoder(encoding).decode(bytes);
  } else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      encoding = bytes.some((b) => b >= 0x80) ? 'utf-8' : 'ascii';
    } catch {
      const scored = SINGLE_BYTE.map((enc) => {
        const t = new TextDecoder(enc).decode(bytes);
        return { enc, t, score: scoreCyrillic(t) };
      }).sort((a, b) => b.score - a.score);
      const [best, second] = scored;
      if (best.score <= 0 || meanHighByteRun(bytes) < 1.5) {
        encoding = 'windows-1252';
        text = new TextDecoder(encoding).decode(bytes);
        confidence = 'low';
      } else {
        encoding = best.enc;
        text = best.t;
        if (second.score > best.score * 0.8) confidence = 'low';
      }
    }
  }

  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  return {
    text,
    encoding,
    label: LABELS[encoding] + (bom ? ' BOM' : ''),
    confidence,
    lineEndings: lineEndings(text),
  };
}
