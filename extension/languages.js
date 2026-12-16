// Target languages, shared by the popup, settings and the background worker.
// Subtitles are translated from English, or from Chinese (Bilibili): English is a target for those. `code` is the stored setting, the Google
// Cloud Translation code and part of the episode hash; `name` is shown in the UI and used in
// model prompts.
(function (scope) {
  // "Where are you going tonight?" in each language: the settings preview shows it in the chosen one.
  const SAMPLES = {"en":"Where are you going tonight?", "zh-CN":"你今晚要去哪儿？", "zh-TW":"你今晚要去哪裡？", "yue":"你今晚去邊度呀？", "ja":"今夜はどこに行くの？", "ko":"오늘 밤에 어디 가?", "es":"¿Adónde vas esta noche?", "fr":"Tu vas où ce soir ?", "de":"Wohin gehst du heute Abend?", "it":"Dove vai stasera?", "pt":"Aonde você vai hoje à noite?", "ru":"Куда ты идёшь сегодня вечером?", "uk":"Куди ти йдеш сьогодні ввечері?", "pl":"Dokąd idziesz dziś wieczorem?", "cs":"Kam dnes večer jdeš?", "nl":"Waar ga je vanavond heen?", "tr":"Bu akşam nereye gidiyorsun?", "ar":"إلى أين أنت ذاهب الليلة؟", "he":"לאן אתה הולך הערב?", "fa":"امشب کجا می‌روی؟", "hi":"आज रात तुम कहाँ जा रहे हो?", "bn":"আজ রাতে তুমি কোথায় যাচ্ছ?", "ur":"آج رات تم کہاں جا رہے ہو؟", "mr":"आज रात्री तू कुठे जात आहेस?", "gu":"આજે રાત્રે તું ક્યાં જાય છે?", "ta":"இன்று இரவு நீ எங்கே போகிறாய்?", "te":"ఈ రాత్రి నువ్వు ఎక్కడికి వెళ్తున్నావు?", "th":"คืนนี้คุณจะไปไหน?", "vi":"Tối nay bạn đi đâu?", "id":"Kamu mau ke mana malam ini?", "ms":"Awak nak pergi ke mana malam ini?", "tl":"Saan ka pupunta mamayang gabi?", "km":"យប់នេះអ្នកទៅណា?", "my":"ဒီည မင်း ဘယ်သွားမလဲ။", "bo":"དོ་དགོང་ཁྱེད་རང་ག་པར་ཕེབས་ཀྱི་ཡིན།", "kk":"Бүгін кешке қайда барасың?", "mn":"Өнөө орой хаашаа явах вэ?", "ug":"بۈگۈن كەچتە نەگە بارىسىز؟", "sv":"Vart ska du i kväll?", "da":"Hvor skal du hen i aften?", "no":"Hvor skal du i kveld?", "fi":"Minne olet menossa tänä iltana?", "el":"Πού πας απόψε;", "hu":"Hová mész ma este?", "ro":"Unde mergi diseară?", "bg":"Къде отиваш тази вечер?", "hr":"Kamo ideš večeras?", "sr":"Где идеш вечерас?", "sk":"Kam ideš dnes večer?", "sl":"Kam greš nocoj?", "lt":"Kur eini šįvakar?", "lv":"Kurp tu šovakar ej?", "et":"Kuhu sa täna õhtul lähed?", "ca":"On vas aquesta nit?", "sw":"Unaenda wapi usiku wa leo?", "af":"Waarheen gaan jy vanaand?"};
  const list = [
    ['en', 'English'], ['zh-CN', 'Chinese (Simplified)'], ['zh-TW', 'Chinese (Traditional)'], ['yue', 'Cantonese'],
    ['ja', 'Japanese'], ['ko', 'Korean'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'],
    ['it', 'Italian'], ['pt', 'Portuguese'], ['ru', 'Russian'], ['uk', 'Ukrainian'], ['pl', 'Polish'],
    ['cs', 'Czech'], ['nl', 'Dutch'], ['tr', 'Turkish'], ['ar', 'Arabic'], ['he', 'Hebrew'],
    ['fa', 'Persian'], ['hi', 'Hindi'], ['bn', 'Bengali'], ['ur', 'Urdu'], ['mr', 'Marathi'],
    ['gu', 'Gujarati'], ['ta', 'Tamil'], ['te', 'Telugu'], ['th', 'Thai'], ['vi', 'Vietnamese'],
    ['id', 'Indonesian'], ['ms', 'Malay'], ['tl', 'Filipino'], ['km', 'Khmer'], ['my', 'Burmese'],
    ['bo', 'Tibetan'], ['kk', 'Kazakh'], ['mn', 'Mongolian'], ['ug', 'Uyghur'],
    ['sv', 'Swedish'], ['da', 'Danish'], ['no', 'Norwegian'], ['fi', 'Finnish'], ['el', 'Greek'], ['hu', 'Hungarian'],
    ['ro', 'Romanian'], ['bg', 'Bulgarian'], ['hr', 'Croatian'], ['sr', 'Serbian'], ['sk', 'Slovak'], ['sl', 'Slovenian'],
    ['lt', 'Lithuanian'], ['lv', 'Latvian'], ['et', 'Estonian'], ['ca', 'Catalan'], ['sw', 'Swahili'], ['af', 'Afrikaans']
  ].map(([code, name]) => Object.freeze({ code, name, sample: SAMPLES[code] }));
  const byCode = new Map(list.map(language => [language.code, language]));
  // The list's language for a browser language tag ('es-419' → es, 'zh-HK' → zh-TW, 'nb' → no), or null.
  const ALIASES = { 'zh-hk': 'zh-TW', 'zh-mo': 'zh-TW', 'zh-hant': 'zh-TW', 'zh-hans': 'zh-CN', zh: 'zh-CN', nb: 'no', nn: 'no', fil: 'tl', iw: 'he' };
  function match(tag) {
    const lower = String(tag || '').toLowerCase(), base = lower.split('-')[0];
    const code = ALIASES[lower] || byCode.get(tag)?.code || list.find(l => l.code.toLowerCase() === lower)?.code || ALIASES[base] || byCode.get(base)?.code;
    return code ? byCode.get(code) : null;
  }
  scope.SubtitleLanguages = Object.freeze({ list, get: code => byCode.get(code) || null, match });
})(globalThis);
