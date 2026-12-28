// The desktop app's own texts in uk (see ../strings.mjs). Every key of en.mjs, the same {{placeholders}} and <tags>.
export default {
  open: 'Відкрити',
  openInBrowser: 'Відкрити в браузері',
  retryNow: 'Повторити зараз',
  startAtLogin: 'Запускати при вході',
  quit: 'Вийти',
  unsavedQuit: 'Є незбережений текст. Все одно вийти?',
  unsavedQuitDetail:
    'Вихід зупинить дошку. Скасування залишить застосунок і дошку працюючими, текст лишиться у вікні.',
  cancel: 'Скасувати',
  openSettings: 'Відкрити файл налаштувань',
  openLogs: 'Відкрити теку журналів',
  chooseFolder: 'Виберіть теку',
  openHome: 'Відкрити теку застосунку',
  startAtLoginFailed: 'Не вдалося змінити запуск при вході.',
  cannotStart: 'Дошка не може запуститися.',
  settingsInvalid: 'Налаштування дошки недійсні.',
  homeUnusable:
    'Теку застосунку {{home}} не можна використати: {{error}}\n\nЗадайте в AGENT_BOARD_HOME теку, до якої можна писати, або приберіть його, щоб використати типову.',
  homeLine: '{{error}}\n\nТека застосунку: {{home}}',
  dataFolderUnusable:
    'Її теку даних {{dir}} не можна використати: {{error}}\n\nЗадайте інший DATA_DIR у {{file}} або в середовищі й запустіть застосунок знову.',
  logsLine: '{{detail}}\n\nЖурнали: {{logs}}',
  stopped: 'Дошку зупинено.',
  restartedTimes_one: ' Її було запущено знову {{count}} раз.',
  restartedTimes_few: ' Її було запущено знову {{count}} рази.',
  restartedTimes_many: ' Її було запущено знову {{count}} разів.',
  restartedTimes_other: ' Її було запущено знову {{count}} раза.',
  noOutput: '(немає виводу)',
  exitedSignal: 'Її було завершено сигналом {{signal}} о {{time}}.',
  exitedCode: 'Вона завершилася з кодом {{code}} о {{time}}.',
  tooOld:
    'Цей Linux занадто старий для CrossBoard. Дошці потрібна glibc {{needed}} або новіша, а в цій системі glibc {{system}}, тому дошка тут не може запуститися. Встановіть CrossBoard на новішу версію Linux з glibc {{needed}} або новішою.',
  exited: 'Вона завершилася о {{time}}.',
  reasonCode: 'код виходу {{code}}',
  reasonSignal: 'сигнал {{signal}}',
  reasonNone: 'без коду виходу',
  tipRestarting: '{{name}}: перезапуск дошки ({{reason}})',
  tipRestarted: '{{name}}: {{url}} (перезапущено о {{time}} після: {{reason}})',
  notifyRestarted: 'Дошку перезапущено ({{reason}}).',
  didNotStart: 'Дошка не запустилася.',
  didNotAnswer: 'Вона не відповіла на {{url}} протягом хвилини.',
  unreachableHeading: 'Дошка на <code>{{address}}</code> недоступна.',
  unreachableBody:
    'Дошка працює на іншому комп’ютері: перевірте, що цей підключений до мережі і що дошка там запущена. Застосунок пробує знову сам, а {{retry}} пробує одразу.',
  updateAvailable: '{{name}} {{version}} доступна',
  updateNotifyLocal:
    'Відкрийте, щоб дізнатися, що змінилося, і встановіть її в розділі «Налаштування», «Оновлення».',
  updateNotifyDownload:
    'Ця копія не може встановити оновлення сама: завантажте нову версію зі сторінки релізу.',
  updateNotifyRemote:
    'Відкрийте сторінку випуску, щоб дізнатися, що змінилося. Дошка, яку показує цей застосунок, оновлюється там, де вона працює.',
}
