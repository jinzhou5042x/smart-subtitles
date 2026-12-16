import test from 'node:test';
import assert from 'node:assert/strict';
import '../extension/core.js';
const C = globalThis.SubtitleCore;
test('subtitle bounds exclude player letterboxing and explicitly calibrated embedded bars', () => {
  const r = C.pictureRect({ left: 0, top: 0, width: 1600, height: 1200 }, 1920, 1080);
  assert.deepEqual(r, { left: 0, top: 150, width: 1600, height: 900 });
  const movie = C.pictureRect({ left: 0, top: 0, width: 1920, height: 1080 }, 1280, 720, 'contain', 2.39);
  assert.ok(Math.abs(movie.height - 1920 / 2.39) < 0.001);
  assert.ok(movie.top > 130);
});
test('Hulu infinite media duration falls back to the actual Timeline maximum', () => {
  assert.equal(C.mediaDuration(Infinity, '5948'), 5948);
  assert.equal(C.mediaDuration(6000, '5948'), 6000);
  assert.equal(C.mediaDuration(NaN, null), 0);
  assert.equal(C.mediaDuration(Infinity, 'Infinity'), 0);
});
test('TTML frame, subframe and offset timestamps preserve media time', () => {
  assert.equal(C.ttmlTime('00:01:02:15', 30), 62.5);
  assert.equal(C.ttmlTime('00:01:02.500'), 62.5);
  assert.equal(C.ttmlTime('1500ms'), 1.5);
  assert.equal(C.ttmlTime('60f', 30), 2);
  assert.equal(C.ttmlTime('200t', 30, 1, 100), 2);
  assert.ok(Number.isNaN(C.ttmlTime('not a time')));
});
test('SRT and VTT parsing preserves timing and strips markup', () => {
  const srt = '1\n00:00:01,200 --> 00:00:03,400\n<i>Hello</i> &amp; goodbye.\n\n2\n00:00:04,000 --> 00:00:06,000\nSee you.';
  const cues = C.parseSubtitles(srt);
  assert.equal(cues[0].text, 'Hello & goodbye.'); assert.equal(cues[0].start, 1.2); assert.equal(cues[1].end, 6);
  assert.equal(C.parseSubtitles('WEBVTT\n\nx\n00:01.200 --> 00:03.400 align:start\nHello')[0].start, 1.2);
  assert.throws(() => C.parseSubtitles('WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:900000'));
});
test('playhead respects half-open intervals after forward/backward seeks', () => {
  const cues = [C.cue(0, 2, 'a'), C.cue(2, 4, 'b')];
  assert.equal(C.onScreen(cues, 2)[0].text, 'b'); assert.equal(C.onScreen(cues, 0)[0].text, 'a'); assert.deepEqual(C.onScreen(cues, 4), []);
  // Subtitles written one frame apart do not blink off between them; real pauses stay empty.
  const timed = [{ id: 'a', start: 5.007, end: 6.34 }, { id: 'b', start: 6.373, end: 8.273 }, { id: 'c', start: 9, end: 10 }];
  const at = time => C.onScreen(timed, time).map(c => c.id).join();
  assert.equal(at(5.006), '', 'not before its time'); assert.equal(at(5.007), 'a'); assert.equal(at(6.339), 'a');
  assert.equal(at(6.34), 'a', 'held through the one-frame gap'); assert.equal(at(6.372), 'a'); assert.equal(at(6.373), 'b', 'the next one starts on time');
  assert.equal(at(8.273), '', 'followed by a pause: it ends when it ends'); assert.equal(at(8.9), ''); assert.equal(at(10), ''); assert.equal(at(0), '');
  // A player whose own captions stay 1.1 s after a line when nothing follows: ours stay as long.
  const linger = time => C.onScreen(timed, time, { linger: 1.1 }).map(c => c.id).join();
  assert.equal(linger(8.273), 'b'); assert.equal(linger(8.9), 'b', 'nothing follows for 0.727 s: held'); assert.equal(linger(9), 'c', 'the next line still starts on time');
  assert.equal(linger(10.9), 'c'); assert.equal(linger(11.1), 'c'); assert.equal(linger(11.11), '', 'gone 1.1 s after its end'); assert.equal(linger(4), '', 'never before the first line');
  const overlapping = [{ id: 'x', start: 1, end: 3 }, { id: 'y', start: 2, end: 3 }, { id: 'z', start: 3.05, end: 4 }];
  assert.deepEqual(C.onScreen(overlapping, 3.02).map(c => c.id), ['x', 'y'], 'everything that ended together is held together');
});
test('the source subtitle language is decided by its text: English passes, Spanish does not', () => {
  const cues = lines => lines.map((text, i) => C.cue(i * 2, i * 2 + 1, text));
  const english = cues(["So you leave your couch for Ben and not for me, huh?", "I don't think I've ever introduced myself to you.", '[man coughing]', "What are you guys up to today?", "It's called a murder."]);
  const spanish = cues(['¿Así que dejas tu sofá por Ben y no por mí?', 'No creo que me haya presentado.', '[hombre tose]', '¿Qué van a hacer hoy?', 'Se llama un asesinato.']);
  assert.equal(C.sourceLanguage(english), 'en');
  assert.equal(C.sourceLanguage(spanish), 'other');
  assert.notEqual(C.sourceLanguage(cues(['♪ ♪', '[music]'])), 'en');
});
test('only subtitles clearly in another language are rejected; undecided text falls back to English', () => {
  const cues = lines => lines.map((text, i) => C.cue(i * 2, i * 2 + 1, text));
  assert.equal(C.sourceLanguage(cues(["So you leave your couch for Ben and not for me, huh?", "What are you guys up to today?"])), 'en');
  assert.equal(C.sourceLanguage(cues(['¿Así que dejas tu sofá por Ben y no por mí?', '¿Qué van a hacer hoy? Eso es muy raro.'])), 'other');
  assert.equal(C.sourceLanguage(cues(['Je ne sais pas ce que tu veux dire.', 'Il est très fatigué, mais nous sommes là.'])), 'other');
  assert.equal(C.sourceLanguage(cues(['我不知道你在说什么。', '他很累，但是我们在这里。'])), 'zh');
  assert.equal(C.sourceLanguage(cues(['今夜はどこに行くの？', 'ありがとうございます。'])), 'other', 'Japanese has kana besides Han');
  assert.equal(C.sourceLanguage(cues(['♪ Oh, oh, oh ♪', '[upbeat music]', 'Markie!', 'Pumpkin!'])), 'unknown');
});
test('a bare carriage return inside a cue is a line break (Apple TV)', () => {
  const cues = C.parseSubtitles('WEBVTT\r\n\r\n2\r\n00:00:06.882 --> 00:00:09.968 align:middle\r\n<c.styledotitalic>You will know the difference\rWhen I touch you</c>\r\n');
  assert.equal(cues.length, 1);
  assert.equal(cues[0].text.replace(/\s+/g, ' '), 'You will know the difference When I touch you');
});

// Owner, 2026-12-12: YouTube's automatic captions put "[music]", "[screaming]" in the middle of sentences.
test('sound labels in any common form are removed; speech, lyrics and the bleeped word stay', () => {
  const text = value => C.cue(0, 1, value).text;
  assert.equal(text('a very important [music] part of their bodies'), 'a very important part of their bodies');
  assert.equal(text('completely different. [screaming]'), 'completely different.');
  for (const sound of ['[Music]', '[MUSIC PLAYING]', '♪♪', '(UPBEAT MUSIC PLAYING)', 'MAN: [laughs]', '*sighs*']) assert.equal(text(sound), '', sound);
  assert.equal(text('(laughs) Okay, fine.'), 'Okay, fine.');
  assert.equal(text('Fine. (sighs)'), 'Fine.');
  assert.equal(text('- [door slams]\n- Who\'s there?'), 'Who\'s there?', 'one speaker left: no dialogue dash');
  assert.equal(text('- (gasps) No!'), 'No!');
  assert.equal(text('Okay [laughter], so.'), 'Okay, so.');
  // Measured on a Hulu episode's English track (2026-12-12): 98 of 746 lines carry labels.
  assert.equal(text('Don\'t you worry.\n- [laughs] Oh, and this is from Bunny.'), 'Don\'t you worry.\n- Oh, and this is from Bunny.');
  assert.equal(text('Big mistake.\nBUNNY [singing]: Pay your bills!'), 'Big mistake.\nBUNNY: Pay your bills!');
  assert.equal(text('MERMEN [singing]:\nMake a splash! Make a splash...'), 'Make a splash! Make a splash...');
  assert.equal(text('So-so Teddy, um... [clears throat]'), 'So-so Teddy, um...');
  // Netflix writes dashes without a space; Peacock writes ALL CAPS and ">>" for a new speaker.
  assert.equal(text('-No tips.\n-[fencers] Ooh.'), '-No tips.\n-Ooh.');
  assert.equal(text('[Wednesday] Refresh my memory.'), 'Refresh my memory.');
  assert.equal(text('SO--\n&gt;&gt; [sighs]'), 'SO--');
  assert.equal(text('[drumroll]\nAND THE WINNER IS:'), 'AND THE WINNER IS:', 'an all-caps line is not taken for a speaker');
  for (const kept of ['♪ Never gonna give you up ♪', 'What the [ __ ] is that?', 'MAN: Get out!', "I'll come (if you want) later.", '(Why would you do that?)',
    'CHARLES (OLD)\nALOHA, MABEL!', 'JOHN (V.O.): Hello.', 'Well, I was born ... "', '- Who is it?\n- Me.'])
    assert.equal(text(kept), kept);
  assert.equal(C.parseSubtitles('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n[Music]\n\n00:00:02.000 --> 00:00:03.000\nHello.\n').length, 1, 'a line of only sounds is dropped');
});
