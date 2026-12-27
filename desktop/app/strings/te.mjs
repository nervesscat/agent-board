// The desktop app's own texts in te (see ../strings.mjs). Every key of en.mjs, the same {{placeholders}} and <tags>.
export default {
  open: 'తెరువు',
  openInBrowser: 'బ్రౌజర్‌లో తెరువు',
  retryNow: 'ఇప్పుడే మళ్లీ ప్రయత్నించు',
  startAtLogin: 'లాగిన్ వద్ద ప్రారంభించు',
  quit: 'నిష్క్రమించు',
  unsavedQuit: 'సేవ్ కాని వచనం ఉంది. అయినా నిష్క్రమించాలా?',
  unsavedQuitDetail:
    'నిష్క్రమిస్తే బోర్డు ఆగిపోతుంది. రద్దు చేస్తే యాప్, బోర్డు నడుస్తూనే ఉంటాయి, వచనం విండోలోనే ఉంటుంది.',
  cancel: 'రద్దు',
  openSettings: 'సెట్టింగ్‌ల ఫైల్‌ను తెరువు',
  openLogs: 'లాగ్‌ల ఫోల్డర్‌ను తెరువు',
  chooseFolder: 'ఫోల్డర్‌ను ఎంచుకోండి',
  openHome: 'యాప్ ఫోల్డర్‌ను తెరువు',
  startAtLoginFailed: 'లాగిన్ వద్ద ప్రారంభించడాన్ని మార్చలేకపోయాం.',
  cannotStart: 'బోర్డ్ ప్రారంభం కాలేదు.',
  settingsInvalid: 'బోర్డ్ సెట్టింగ్‌లు చెల్లవు.',
  homeUnusable:
    'యాప్ ఫోల్డర్ {{home}} వాడలేము: {{error}}\n\nAGENT_BOARD_HOMEను రాయగలిగే ఫోల్డర్‌కు సెట్ చేయండి, లేదా డిఫాల్ట్ వాడటానికి దాన్ని తీసివేయండి.',
  homeLine: '{{error}}\n\nయాప్ ఫోల్డర్: {{home}}',
  dataFolderUnusable:
    'దాని డేటా ఫోల్డర్ {{dir}} వాడలేము: {{error}}\n\n{{file}}లో, లేదా ఎన్విరాన్‌మెంట్‌లో మరో DATA_DIR సెట్ చేసి, యాప్‌ను మళ్లీ ప్రారంభించండి.',
  logsLine: '{{detail}}\n\nలాగ్‌లు: {{logs}}',
  stopped: 'బోర్డ్ ఆగింది.',
  restartedTimes_one: ' ఇది {{count}} సారి మళ్లీ ప్రారంభమైంది.',
  restartedTimes_other: ' ఇది {{count}} సార్లు మళ్లీ ప్రారంభమైంది.',
  noOutput: '(అవుట్‌పుట్ లేదు)',
  exitedSignal: '{{time}}కి దీన్ని {{signal}} ఆపేసింది.',
  exitedCode: '{{time}}కి ఇది {{code}} కోడ్‌తో ముగిసింది.',
  tooOld:
    'ఈ Linux CrossBoard కి చాలా పాతది. బోర్డుకు glibc {{needed}} లేదా అంతకంటే కొత్తది కావాలి, ఈ సిస్టమ్‌లో glibc {{system}} ఉంది, కాబట్టి బోర్డు ఇక్కడ ప్రారంభం కాదు. glibc {{needed}} లేదా అంతకంటే కొత్తది ఉన్న కొత్త Linux విడుదలలో CrossBoard ను ఇన్‌స్టాల్ చేయండి.',
  exited: '{{time}}కి ఇది ముగిసింది.',
  reasonCode: 'ఎగ్జిట్ కోడ్ {{code}}',
  reasonSignal: 'సిగ్నల్ {{signal}}',
  reasonNone: 'ఎగ్జిట్ కోడ్ లేదు',
  tipRestarting: '{{name}}: బోర్డ్ రీస్టార్ట్ అవుతోంది ({{reason}})',
  tipRestarted: '{{name}}: {{url}} ({{reason}} తర్వాత {{time}}కి రీస్టార్ట్ అయింది)',
  notifyRestarted: 'బోర్డ్ రీస్టార్ట్ అయింది ({{reason}}).',
  didNotStart: 'బోర్డ్ ప్రారంభం కాలేదు.',
  didNotAnswer: 'ఇది ఒక నిమిషంలో {{url}}పై స్పందించలేదు.',
  unreachableHeading: '<code>{{address}}</code> వద్ద బోర్డ్‌ను చేరుకోలేము.',
  unreachableBody:
    'బోర్డ్ వేరే మెషీన్‌లో నడుస్తుంది: ఈ మెషీన్ ఆన్‌లైన్‌లో ఉందో, అక్కడ బోర్డ్ నడుస్తోందో చూడండి. యాప్ తనే మళ్లీ ప్రయత్నిస్తుంది, {{retry}} వెంటనే ప్రయత్నిస్తుంది.',
  updateAvailable: '{{name}} {{version}} అందుబాటులో ఉంది',
  updateNotifyLocal: 'ఏమి మారిందో చూడటానికి దాన్ని తెరిచి, సెట్టింగ్‌లు, అప్‌డేట్‌ల నుండి ఇన్‌స్టాల్ చేయండి.',
  updateNotifyDownload:
    'ఈ కాపీ తనంతట తానే అప్‌డేట్‌ను ఇన్‌స్టాల్ చేయలేదు: రిలీజ్ పేజీ నుండి కొత్త రిలీజ్‌ను డౌన్‌లోడ్ చేయండి.',
  updateNotifyRemote:
    'ఏమి మారిందో చూడటానికి రిలీజ్ పేజీని తెరవండి. ఈ యాప్ చూపే బోర్డు అది నడిచే చోటే అప్‌డేట్ అవుతుంది.',
}
