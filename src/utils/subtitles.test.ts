import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeSubtitleBuffer,
  findActiveSubtitleText,
  parseSubtitles,
  parseTimestampToSeconds,
} from './subtitles';

test('parseTimestampToSeconds parses SRT and VTT timestamps accurately', () => {
  assert.equal(parseTimestampToSeconds('00:01:02,500'), 62.5);
  assert.equal(parseTimestampToSeconds('01:14:22.250'), 4462.25);
  assert.equal(parseTimestampToSeconds('04:05.1'), 245.1);
  assert.equal(parseTimestampToSeconds('invalid'), null);
});

test('parseSubtitles parses SRT with Arabic lines and strips HTML/ASS tags', () => {
  const srt = `1
00:00:01,000 --> 00:00:04,500
<i>أهلاً بك في بثّ الدار</i>
السطر الثاني

2
00:00:05,000 --> 00:00:08,000
{\\an8}العرض السينمائي جاهز`;

  const cues = parseSubtitles(srt);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].startSec, 1);
  assert.equal(cues[0].endSec, 4.5);
  assert.equal(cues[0].text, 'أهلاً بك في بثّ الدار\nالسطر الثاني');
  assert.equal(cues[1].text, 'العرض السينمائي جاهز');
});

test('parseSubtitles parses WebVTT with headers and cue settings', () => {
  const vtt = `WEBVTT

NOTE comment block

00:10.000 --> 00:14.500 align:center position:50%
مرحباً بكم`;

  const cues = parseSubtitles(vtt);
  assert.equal(cues.length, 1);
  assert.equal(cues[0].startSec, 10);
  assert.equal(cues[0].endSec, 14.5);
  assert.equal(cues[0].text, 'مرحباً بكم');
});

test('decodeSubtitleBuffer decodes UTF-8 and automatically falls back to Windows-1256 Arabic', () => {
  // UTF-8 Arabic
  const utf8Bytes = new TextEncoder().encode('مرحبا بالعالم');
  const utf8Res = decodeSubtitleBuffer(utf8Bytes.buffer);
  assert.equal(utf8Res.encoding, 'utf-8');
  assert.equal(utf8Res.text, 'مرحبا بالعالم');

  // Classic Windows-1256 bytes for "مرحبا":
  // م (0xE3), ر (0xD1), ح (0xCD), ب (0xC8), ا (0xC7)
  const win1256Bytes = new Uint8Array([0xe3, 0xd1, 0xcd, 0xc8, 0xc7]);
  const winRes = decodeSubtitleBuffer(win1256Bytes.buffer);
  assert.equal(winRes.encoding, 'windows-1256');
  assert.equal(winRes.text, 'مرحبا');
});

test('findActiveSubtitleText respects positive and negative sync offsets', () => {
  const cues = parseSubtitles(`1
00:00:10,000 --> 00:00:15,000
السطر الأول

2
00:00:20,000 --> 00:00:25,000
السطر الثاني`);

  assert.equal(findActiveSubtitleText(cues, 9.5, 0), null);
  assert.equal(findActiveSubtitleText(cues, 12, 0), 'السطر الأول');
  // Delayed by +2.0s: at video t=11s, targetTime = 9s (not shown yet); at t=16s, targetTime = 14s (still shown)
  assert.equal(findActiveSubtitleText(cues, 11, 2), null);
  assert.equal(findActiveSubtitleText(cues, 16, 2), 'السطر الأول');
  // Advanced by -2.0s: at video t=8.5s, targetTime = 10.5s (already shown)
  assert.equal(findActiveSubtitleText(cues, 8.5, -2), 'السطر الأول');
});
