import test from 'node:test';
import assert from 'node:assert/strict';
import { bilingualText } from '../extension/subtitle-export.js';
import { DEFAULTS } from '../extension/translators.js';

test('TXT defaults to original text only without a header', () => {
  assert.equal(DEFAULTS.exportTimestamps, false);
  assert.equal(DEFAULTS.exportTranslation, false);
  const result = bilingualText({ title: 'Episode', target: 'zh-CN', cues: [
    { start: 2, end: 3, text: 'Two.', translation: '二。' },
    { start: 0, end: 1, text: 'One.', translation: '一。' },
  ] });
  assert.equal(result.filename, 'Episode - en.txt');
  assert.equal(result.text, 'One. Two.\r\n');
});

test('original export joins wrapped captions without rewriting or dropping unfinished text', () => {
  const fragments = ["doesn't happen because people want it", 'to.', "It happens because they don't have a", 'choice. And I know this from experience',
    'because when my parents came to the US,', "we did not know anyone. I didn't even", 'speak English, but nobody around us',
    'really spoke Russian. So, I had to learn', 'the language because I had no other way', 'to make friends. It was the only way for',
    'me to understand my teachers and', 'actually function.', "Right, that's what happened in a lot of"];
  const result = bilingualText({ cues: fragments.map((text, i) => ({ start: i, end: i + 1, text })) });
  assert.equal(result.text, fragments.join(' ') + '\r\n');
  assert.doesNotMatch(result.text, /\r\n\r\n/);
});

test('paragraphs break at the first sentence ending after 100 words, even inside a cue', () => {
  const first = Array(95).fill('word').join(' ') + '.';
  const crossing = 'This sentence crosses one hundred words and must stay intact!';
  const tail = 'A new paragraph. Final unfinished words';
  const result = bilingualText({ cues: [{ start: 0, end: 10, text: first + '\n' + crossing + ' ' + tail }] });
  assert.equal(result.text, first + ' ' + crossing + '\r\n\r\n' + tail + '\r\n');
});

test('exactly 100 words, question marks and quoted endings are paragraph boundaries', () => {
  const first = Array(100).fill('word').join(' ') + '?';
  const second = '“' + Array(101).fill('next').join(' ') + '!”';
  const result = bilingualText({ cues: [{ start: 0, end: 10, text: first + ' ' + second + ' Tail.' }] });
  assert.equal(result.text, first + '\r\n\r\n' + second + '\r\n\r\nTail.\r\n');
});

test('long unpunctuated captions remain intact instead of inventing sentence endings', () => {
  const source = Array(450).fill('word').join(' ');
  assert.equal(bilingualText({ cues: [{ start: 0, end: 10, text: source }] }).text, source + '\r\n');
});

test('abbreviations and decimal points do not cause a paragraph break', () => {
  const first = Array(99).fill('word').join(' ') + ' Dr. Smith measured 3.14 units.';
  assert.equal(bilingualText({ cues: [{ start: 0, end: 10, text: first + ' Tail.' }] }).text,
    first + '\r\n\r\nTail.\r\n');
});

for (const includeTimestamps of [false, true]) for (const includeTranslation of [false, true]) {
  test(`TXT options timestamps=${includeTimestamps}, translation=${includeTranslation}`, () => {
    const result = bilingualText({ title: 'Episode', target: 'zh-CN', cues: [
      { start: 3601.2345, end: 3603, text: 'Hello.', translation: '你好。' },
    ] }, { includeTimestamps, includeTranslation });
    assert.equal(result.text.includes('[01:00:01.235 --> 01:00:03.000]'), includeTimestamps);
    assert.equal(result.text.includes('你好。'), includeTranslation);
    assert.doesNotMatch(result.text, /lines translated|Episode|English →|(?<!\r)\n/);
  });
}

test('TXT export pairs chronological original and translation, preserving Unicode and multiline dialogue', () => {
  const result = bilingualText({ title: 'Episode: "A/B"', target: 'zh-CN', cues: [
    { start: 3601.2345, end: 3603, text: 'Last line.', translation: '最后一句。' },
    { start: 0, end: 2.5, text: '- Hello.\n- Hi.', translation: '- 你好。\n- 嗨。' },
  ] }, { includeTranslation: true });
  assert.equal(result.filename, 'Episode A B - en-zh-CN.txt');
  assert.equal(result.translated, 2); assert.equal(result.total, 2);
  assert.match(result.text, /- Hello\.\r\n- Hi\.\r\n- 你好。\r\n- 嗨。/);
  assert.match(result.text, /Last line\.\r\n最后一句。/);
  assert.doesNotMatch(result.text, /-->|\d{2}:\d{2}:\d{2}/);
  assert.ok(result.text.indexOf('Hello.') < result.text.indexOf('Last line.'));
  assert.doesNotMatch(result.text, /(?<!\r)\n/);
});

test('partial TXT keeps every original and marks missing translations; an empty track cannot export', () => {
  const result = bilingualText({ title: '  ', target: 'fr', cues: [
    { start: 0, end: 1, text: 'One.', translation: 'Un.' },
    { start: 2, end: 3, text: 'Two.' },
  ] }, { includeTranslation: true });
  assert.equal(result.filename, 'Smart Subtitles - en-fr.txt');
  assert.equal(result.translated, 1); assert.equal(result.total, 2);
  assert.match(result.text, /Two\.\r\n\[Not translated yet\]/);
  assert.throws(() => bilingualText({ cues: [] }), /No subtitles to export yet/);
});
test('lines translated as one sentence export as one block with the translation once', async () => {
  const { bilingualText } = await import('../extension/subtitle-export.js');
  const sentence = '联邦监管机构刚刚查封并关闭了联合忠诚银行。';
  const { text } = bilingualText({ title: 'T', target: 'zh-CN', cues: [
    { start: 0, end: 2, text: 'Federal regulators just seized and shut', translation: sentence },
    { start: 2, end: 4, text: 'down United Fidelity Bank.', translation: sentence },
    { start: 4, end: 6, text: 'Next.', translation: '下一个。' },
  ] }, { includeTimestamps: true, includeTranslation: true });
  assert.equal(text.split(sentence).length - 1, 1);
  assert.match(text, /\[00:00:00\.000 --> 00:00:04\.000\]\r\nFederal regulators just seized and shut\r\ndown United Fidelity Bank\.\r\n联邦/);
});
