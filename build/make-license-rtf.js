'use strict';

// Generates the RTF licence pages that the NSIS installer shows.
//
// Why RTF: `nsis.license` with a `.txt` file is embedded as raw bytes and drawn with the ANSI
// code page, so a UTF-8 Chinese licence page comes out as mojibake (verified by screenshotting
// the built installer). RTF with `\uNNNN?` escapes is rendered correctly by NSIS in every
// language, and the generated file is pure ASCII, so there is no encoding to get wrong.
//
// Usage: npm run licenses   (the .rtf files are committed; re-run after editing the .txt files)

const fs = require('fs');
const path = require('path');

const PAIRS = [
  ['license-en.txt', 'license-en.rtf'],
  ['license-zh.txt', 'license-zh.rtf']
];

function escapeRtf(text) {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (ch === '\\') out += '\\\\';
    else if (ch === '{') out += '\\{';
    else if (ch === '}') out += '\\}';
    else if (ch === '\r') continue;
    else if (ch === '\n') out += '\\par\n';
    else if (code >= 32 && code < 127) out += ch;
    else if (code === 9) out += '\\tab ';
    else if (code <= 0xffff) out += '\\u' + (code > 32767 ? code - 65536 : code) + '?';
    else {
      const value = code - 0x10000;
      const high = 0xd800 + (value >> 10);
      const low = 0xdc00 + (value & 0x3ff);
      out += '\\u' + (high - 65536) + '?\\u' + (low - 65536) + '?';
    }
  }
  return out;
}

function toRtf(text) {
  const header =
    '{\\rtf1\\ansi\\ansicpg1252\\deff0\\uc1' +
    '{\\fonttbl{\\f0\\fswiss\\fcharset0 Segoe UI;}}' +
    '\\viewkind4\\pard\\f0\\fs20 ';
  return header + escapeRtf(text) + '\\par}\n';
}

const dir = __dirname;
let generated = 0;

PAIRS.forEach(([source, target]) => {
  const input = path.join(dir, source);
  const output = path.join(dir, target);
  if (!fs.existsSync(input)) {
    console.error('missing licence source: ' + input);
    process.exitCode = 1;
    return;
  }
  const rtf = toRtf(fs.readFileSync(input, 'utf8'));
  fs.writeFileSync(output, rtf, 'ascii');
  generated += 1;
  console.log(target + ' <- ' + source + ' (' + rtf.length + ' bytes)');
});

if (generated !== PAIRS.length) process.exitCode = 1;
